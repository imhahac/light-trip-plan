/**
 * tripAssistantService.js
 * T2-1：內建 AI 旅遊規劃助手核心服務
 * - 支援雙軌引擎：預設 Cloudflare Workers AI (免 Key)，可選切 BYOK (Gemini / OpenAI)
 * - 嚴格白名單 Schema 驗證每筆 AI 提案，避免模型幻覺導致資料異常
 * - 提供 applyProposal() 並回傳 undo() 復原函式（15 分鐘內一鍵復原）
 */

import { placeItemRepo, todoRepo, expenseRepo, collectionRepo } from '../db';
import { getStoredApiSyncConfig } from '../api/ingestApiService';
import { getStoredTeamJwt, getStoredTeamUser, resolveTeamApiBaseUrl } from '../auth/teamAuthService';
import { insertPlaceByTime } from '../../utils/placeTimeSort';

const ALLOWED_ACTIONS = new Set(['add_place', 'add_todo', 'add_expense', 'add_collection']);

/**
 * 裁剪精簡旅程摘要作為 AI 上下文（絕不傳送護照、確認碼等敏感資訊）
 */
export function buildCompactTripContext({ activeTrip, dayPlans = [], places = [] }) {
    if (!activeTrip) return '目前尚未建立作用中旅程。';
    const lines = [
        `旅程名稱：${activeTrip.title || '未命名旅程'}`,
        `日期範圍：${activeTrip.startDate || '?'} ~ ${activeTrip.endDate || '?'} (共 ${dayPlans.length} 天)`,
        `預算：${activeTrip.budget || 0} ${activeTrip.baseCurrency || 'TWD'}`,
    ];
    for (const d of dayPlans.slice(0, 14)) {
        const dayPlaces = places
            .filter((p) => p.dayPlanId === d.id)
            .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0))
            .map((p) => `${p.time ? `${p.time} ` : ''}${p.name}`)
            .join(' → ');
        lines.push(`Day ${d.dayIndex + 1} (${d.date || ''}): ${dayPlaces || '（空）'}`);
    }
    return lines.join('\n').slice(0, 9000);
}

/**
 * 嚴格白名單驗證 AI 回傳的提案陣列，過濾不合法或缺少必要欄位的項目
 */
export function sanitizeAiProposals(rawProposals) {
    if (!Array.isArray(rawProposals)) return [];
    const valid = [];
    rawProposals.forEach((p, idx) => {
        if (!p || typeof p !== 'object') return;
        const action = String(p.action || '').trim();
        if (!ALLOWED_ACTIONS.has(action)) return;
        const payload = (p.payload && typeof p.payload === 'object') ? p.payload : null;
        if (!payload) return;

        if (action === 'add_place' && !String(payload.name || '').trim()) return;
        if (action === 'add_todo' && !String(payload.title || '').trim()) return;
        if (action === 'add_expense' && (!String(payload.title || '').trim() || !(Number(payload.amount) > 0))) return;
        if (action === 'add_collection' && !String(payload.name || '').trim()) return;

        valid.push({
            id: String(p.id || `prop_${Date.now()}_${idx}`),
            action,
            summary: String(p.summary || `${action}: ${payload.name || payload.title}`).slice(0, 140),
            payload,
        });
    });
    return valid.slice(0, 8);
}

function extractPartialReply(rawText) {
    if (typeof rawText !== 'string') return '';
    const stripped = rawText.replace(/^```(?:json)?\s*/i, '').trim();
    const keyMatch = stripped.match(/"reply"\s*:\s*"/);
    if (!keyMatch || keyMatch.index === undefined) return '';
    const startIdx = keyMatch.index + keyMatch[0].length;
    let out = '';
    let escaped = false;
    for (let i = startIdx; i < stripped.length; i++) {
        const ch = stripped[i];
        if (escaped) {
            if (ch === 'n') out += '\n';
            else if (ch === 'r') out += '\r';
            else if (ch === 't') out += '\t';
            else out += ch;
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '"') break;
        out += ch;
    }
    return out.trim();
}

/**
 * 雙重防護清理 AI 回覆：剝除殘留 {"reply": "..."} 外殼、還原跳脫換行並截斷跳針重複列舉
 */
export function cleanAiReplyText(rawText, parsed = null) {
    let reply = '';
    if (parsed && typeof parsed === 'object' && parsed.reply !== undefined && parsed.reply !== null) {
        reply = typeof parsed.reply === 'string' ? parsed.reply : JSON.stringify(parsed.reply);
    } else if (typeof rawText === 'string') {
        const trimmed = rawText.trim();
        const nestedParsed = extractJson(trimmed);
        if (nestedParsed?.reply) {
            reply = typeof nestedParsed.reply === 'string' ? nestedParsed.reply : JSON.stringify(nestedParsed.reply);
        } else {
            reply = extractPartialReply(trimmed) || trimmed;
        }
    } else if (rawText !== undefined && rawText !== null) {
        reply = String(rawText);
    }

    reply = reply.replace(/\\n/g, '\n').trim();
    if (!reply) return '';

    const lines = reply.split(/\r?\n/);
    const deduped = [];
    const seenNormalized = new Set();
    let numberedCount = 0;
    let truncated = false;

    for (const line of lines) {
        const t = line.trim();
        const isNumbered = /^\d+[.)、]\s*/.test(t);
        const norm = t.replace(/^\d+[.)、]\s*/, '').replace(/\s+/g, ' ').toLowerCase();
        if (norm && norm.length >= 8 && seenNormalized.has(norm)) {
            truncated = true;
            break;
        }
        if (isNumbered) {
            numberedCount += 1;
            if (numberedCount > 8) {
                truncated = true;
                break;
            }
        }
        if (norm) seenNormalized.add(norm);
        deduped.push(line);
    }

    let result = deduped.join('\n').trim();
    if (truncated && result) {
        result += '\n\n（已自動精簡重複／過多列舉方案）';
    }
    return result;
}

function extractJson(text) {
    const str = String(text || '').trim();
    const fence = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fence ? fence[1].trim() : str;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        return JSON.parse(candidate.slice(start, end + 1));
    } catch {
        return null;
    }
}

/**
 * 呼叫 AI 規劃助手（Workers AI 免 Key 或 BYOK Gemini/OpenAI）
 */
export async function askTripAssistant({
    provider = 'workers-ai',
    byokApiKey = '',
    message,
    tripContext,
    includeDocs = false,
}) {
    if (!String(message || '').trim()) {
        throw new Error('請輸入問題或規劃需求');
    }

    if (provider === 'workers-ai') {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const effectiveToken = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
        const hasTeamSession = Boolean(getStoredTeamUser());
        if (!endpointUrl || (!effectiveToken && !hasTeamSession)) {
            throw new Error('使用 Cloudflare Workers AI 請先登入團隊帳號或於「匯入匯出 → API 寫入接口」設定 Worker 端點與金鑰，或切換 BYOK 模式');
        }
        const headers = { 'Content-Type': 'application/json' };
        if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;
        const res = await fetch(`${endpointUrl}/api/v1/ai/chat?channel=${encodeURIComponent(cfg?.channel || 'default')}`, {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({ message, tripContext, includeDocs: Boolean(includeDocs) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Workers AI 對話失敗 (HTTP ${res.status})`);
        return {
            provider: 'workers-ai',
            reply: cleanAiReplyText(data.reply || ''),
            proposals: sanitizeAiProposals(data.proposals),
            docSources: Array.isArray(data.docSources) ? data.docSources : [],
            remainingToday: data.remainingToday,
        };
    }

    if (!byokApiKey.trim()) {
        throw new Error('請先輸入您的 BYOK API Key（金鑰僅存本機）');
    }

    const systemPrompt =
        'You are a concise Traditional Chinese travel assistant. Return ONLY valid JSON: {"reply": string, "proposals": Array}. ' +
        'Allowed actions: add_place ({dayIndex, name, time?, address?, notes?}), add_todo ({title, dueDate?, priority?}), ' +
        'add_expense ({title, amount, currency, category?}), add_collection ({name, listName?, address?, notes?}). Each proposal has {id, action, summary, payload}.';

    const geminiModels = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
    const openaiModels = ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-4o-mini'];

    if (provider === 'gemini') {
        let lastError = null;
        for (const model of geminiModels) {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': byokApiKey.trim(),
                    },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: `${systemPrompt}\n\nContext:\n${tripContext}\n\nUser:\n${message}` }] }],
                    }),
                }
            );
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                const parsed = extractJson(raw);
                return {
                    provider: 'gemini',
                    model,
                    reply: cleanAiReplyText(raw, parsed),
                    proposals: sanitizeAiProposals(parsed?.proposals),
                };
            }
            lastError = new Error(data?.error?.message || `Gemini 請求失敗 (${res.status})`);
            if (res.status === 401 || res.status === 403 || res.status === 429) throw lastError;
        }
        throw lastError || new Error('Gemini 候選模型皆無法回應');
    }

    if (provider === 'openai') {
        let lastError = null;
        for (const model of openaiModels) {
            const res = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${byokApiKey.trim()}`,
                },
                body: JSON.stringify({
                    model,
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: `Context:\n${tripContext}\n\nUser:\n${message}` },
                    ],
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const raw = data?.choices?.[0]?.message?.content || '';
                const parsed = extractJson(raw);
                return {
                    provider: 'openai',
                    model,
                    reply: cleanAiReplyText(raw, parsed),
                    proposals: sanitizeAiProposals(parsed?.proposals),
                };
            }
            lastError = new Error(data?.error?.message || `OpenAI 請求失敗 (${res.status})`);
            if (res.status === 401 || res.status === 403 || res.status === 429) throw lastError;
        }
        throw lastError || new Error('OpenAI 候選模型皆無法回應');
    }

    throw new Error(`不支援的 AI 供應商：${provider}`);
}

/**
 * 套用單筆 AI 變更提案，並回傳 15 分鐘內可執行的 undo() 函式
 */
export async function applyAiProposal(proposal, { activeTrip, dayPlans = [], refreshTrips }) {
    const { action, payload } = proposal;

    if (action === 'add_place') {
        if (!activeTrip || dayPlans.length === 0) throw new Error('目前無作用中旅程日程');
        const idx = Math.max(0, Math.min(dayPlans.length - 1, Number(payload.dayIndex) || 0));
        const day = dayPlans[idx];
        const allTripPlaces = await placeItemRepo.getByTrip(activeTrip.id).catch(() => []);
        const existing = allTripPlaces.filter((p) => (p.dayIndex ?? -1) === idx || p.dayPlanId === day.id);
        const beforeSnapshot = existing.map((p, i) => ({ ...p, orderIndex: p.orderIndex ?? i }));
        const id = `place_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const newPlace = {
            id,
            tripId: activeTrip.id,
            dayIndex: idx,
            dayPlanId: day.id,
            name: String(payload.name).trim(),
            address: String(payload.address || '').trim(),
            time: String(payload.time || '').trim(),
            notes: String(payload.notes || '').trim(),
            orderIndex: existing.length,
            isLocked: false,
        };
        const updatedList = insertPlaceByTime(beforeSnapshot, newPlace);
        await placeItemRepo.saveBatch(updatedList);
        await refreshTrips?.(activeTrip.id);
        return async () => {
            await placeItemRepo.delete(id);
            if (beforeSnapshot.length > 0) {
                await placeItemRepo.saveBatch(beforeSnapshot);
            }
            await refreshTrips?.(activeTrip.id);
        };
    }

    if (action === 'add_todo') {
        if (!activeTrip) throw new Error('目前無作用中旅程');
        const id = `todo_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await todoRepo.save({
            id,
            tripId: activeTrip.id,
            title: String(payload.title).trim(),
            dueDate: String(payload.dueDate || '').slice(0, 10),
            priority: ['low', 'medium', 'high'].includes(payload.priority) ? payload.priority : 'medium',
            isDone: false,
        });
        return async () => {
            await todoRepo.delete(id);
        };
    }

    if (action === 'add_expense') {
        if (!activeTrip) throw new Error('目前無作用中旅程');
        const id = `exp_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await expenseRepo.save({
            id,
            tripId: activeTrip.id,
            title: String(payload.title).trim(),
            amount: Number(payload.amount),
            currency: String(payload.currency || activeTrip.baseCurrency || 'TWD').toUpperCase(),
            category: String(payload.category || 'other'),
            date: new Date().toISOString().slice(0, 10),
        });
        return async () => {
            await expenseRepo.delete(id);
        };
    }

    if (action === 'add_collection') {
        const saved = await collectionRepo.save({
            name: String(payload.name).trim(),
            listName: String(payload.listName || 'AI 推薦口袋名單').trim(),
            address: String(payload.address || '').trim(),
            notes: String(payload.notes || '').trim(),
            status: 'want',
        });
        return async () => {
            await collectionRepo.delete(saved.id);
        };
    }

    throw new Error(`未支援的提案動作：${action}`);
}
