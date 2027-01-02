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
import { getDistanceFromLatLonInKm, getCityDefaultCoordinates, parseValidCoordPair, isValidCoordPair } from '../../utils/geoUtils';
import { queryPublicTransitRoute, getGoogleMapsTransitUrl } from '../map/transitousService';
import { searchPlaces } from '../places/placeSearchService';
import {
    cleanAiChatReply,
    extractJsonObjectFromText as extractJson,
    buildBalancedShares,
} from '@shared';
import { freezeExchangeRate } from '../costs/currencyService';

const ALLOWED_ACTIONS = new Set(['add_place', 'add_todo', 'add_expense', 'add_collection']);

function isValidCoord(p) {
    return isValidCoordPair(p);
}

/**
 * 裁剪精簡旅程摘要作為 AI 上下文（絕不傳送護照、確認碼等敏感資訊）
 * 同時帶入 address 與精簡 notes，確保模型讀得到車站／步行提示；相容 dayPlanId 與 dayIndex。
 */
export function buildCompactTripContext({ activeTrip, dayPlans = [], places = [], todos = [] }) {
    if (!activeTrip) return '目前尚未建立作用中旅程。';
    const lines = [
        `旅程名稱：${activeTrip.title || '未命名旅程'}`,
        `日期範圍：${activeTrip.startDate || '?'} ~ ${activeTrip.endDate || '?'} (共 ${dayPlans.length} 天)`,
        `預算：${activeTrip.budget || 0} ${activeTrip.baseCurrency || 'TWD'}`,
    ];
    if (Array.isArray(todos) && todos.length > 0) {
        lines.push(`行前待辦事項 (共 ${todos.length} 筆)：`);
        for (const td of todos.slice(0, 15)) {
            const status = (td.completed ?? td.isDone) ? '已完成' : '未完成';
            const due = td.dueDate ? ` (截止:${String(td.dueDate).slice(0, 10)})` : '';
            lines.push(`- [${status}] ${td.title || '未命名待辦'}${due}`);
        }
    }
    for (const d of dayPlans.slice(0, 14)) {
        const dayPlaces = places
            .filter((p) => p.dayPlanId === d.id || (p.dayIndex !== undefined && p.dayIndex === d.dayIndex))
            .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0))
            .map((p) => {
                const head = `${p.time ? `${p.time} ` : ''}${p.name}`;
                const meta = [];
                if (p.address) meta.push(`地址:${String(p.address).slice(0, 60)}`);
                if (p.notes) meta.push(`備註:${String(p.notes).replace(/\s+/g, ' ').slice(0, 100)}`);
                return meta.length > 0 ? `${head} (${meta.join('；')})` : head;
            })
            .join(' → ');
        lines.push(`Day ${d.dayIndex + 1} (${d.date || ''}): ${dayPlaces || '（空）'}`);
    }
    return lines.join('\n').slice(0, 9000);
}

const TRANSIT_INTENT_RE = /(交通|路線|怎麼去|如何去|搭車|轉乘|地鐵|電車|jr|route|transit|train|subway|metro|->|到)/i;

function matchPlaceInQuery(place, queryLower) {
    const name = String(place?.name || '').toLowerCase();
    const addr = String(place?.address || '').toLowerCase();
    const notes = String(place?.notes || '').toLowerCase();
    if (!name && !addr) return { score: -1, firstHitIndex: -1 };
    if (name && queryLower.includes(name)) {
        return { score: 100 + name.length, firstHitIndex: queryLower.indexOf(name) };
    }
    const tokens = `${name} ${addr} ${notes}`
        .split(/[\s,，、()（）/・|]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
    let score = 0;
    let firstHitIndex = Infinity;
    for (const tok of tokens) {
        const idx = queryLower.indexOf(tok);
        if (idx !== -1) {
            score += tok.length;
            if (idx < firstHitIndex) firstHitIndex = idx;
        }
        if (tok.length > 3) {
            const sub3 = tok.slice(0, 3);
            const subIdx = queryLower.indexOf(sub3);
            if (subIdx !== -1 && idx === -1) {
                score += 3;
                if (subIdx < firstHitIndex) firstHitIndex = subIdx;
            }
        }
    }
    return score > 0 ? { score, firstHitIndex } : { score: -1, firstHitIndex: -1 };
}

export function resolveTripBiasCenter(activeTrip = null, places = []) {
    const valid = (places || []).filter(isValidCoord);
    if (valid.length > 0) {
        return {
            lat: valid.reduce((s, p) => s + Number(p.lat), 0) / valid.length,
            lng: valid.reduce((s, p) => s + Number(p.lng), 0) / valid.length,
        };
    }
    const cityFallback = getCityDefaultCoordinates(activeTrip?.destination || activeTrip?.title || '');
    return cityFallback ? { lat: cityFallback.lat, lng: cityFallback.lng } : null;
}

function extractOriginDestQueries(message) {
    const cleaned = String(message || '')
        .replace(/\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2}|day\s*\d+/gi, ' ')
        .replace(/(交通規劃|怎麼去|如何去|搭車|轉乘|路線|請問|幫我|規劃|從)/g, ' ')
        .trim();
    const arrowMatch = cleaned.match(/([^\n,，。!?？]{2,30}?)\s*(?:->|→|到|至)\s*([^\n,，。!?？]{2,30})/);
    if (!arrowMatch) return null;
    const fromQ = arrowMatch[1].trim();
    const toQ = arrowMatch[2].replace(/(怎麼去|交通|路線|方式|嗎|呢).*$/, '').trim();
    if (fromQ.length < 2 || toQ.length < 2) return null;
    return { fromQ, toQ };
}

async function geocodeUnknownPlace(query, biasCenter) {
    if (!query || query.length < 2) return null;
    try {
        const res = await Promise.race([
            searchPlaces(query, {
                biasLat: biasCenter?.lat,
                biasLng: biasCenter?.lng,
            }),
            new Promise((resolve) => setTimeout(() => resolve([]), 3000)),
        ]);
        const hit = Array.isArray(res) ? res.find(isValidCoord) : null;
        if (!hit) return null;
        return {
            id: `osm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            name: hit.name || query,
            address: hit.cleanAddress || hit.address || '',
            lat: Number(hit.lat),
            lng: Number(hit.lng),
        };
    } catch {
        return null;
    }
}

/**
 * 當問題涉及交通路線且行程中有相符起訖景點（或為尚未加入行程的新地點）時，
 * 透過行程座標或免費 OSM 定位並即時查詢 Transitous 真實轉乘與距離作為 Grounding，
 * 避免 AI 在無路線資訊下憑空編造地鐵線與步行時間。
 */
export async function buildTransitGroundingHint(message, places = [], dayPlans = [], activeTrip = null) {
    const msg = String(message || '').trim();
    if (!msg || !TRANSIT_INTENT_RE.test(msg)) {
        return '';
    }
    const queryLower = msg.toLowerCase();
    const safePlaces = Array.isArray(places) ? places : [];
    const biasCenter = resolveTripBiasCenter(activeTrip, safePlaces);

    // 1. 優先以名稱／地址關鍵字比對行程中兩個不同景點，並依在問句中出現的先後順序排列起訖
    const scored = safePlaces
        .map((p) => ({ place: p, ...matchPlaceInQuery(p, queryLower) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);

    let fromPlace = null;
    let toPlace = null;
    if (scored.length >= 2) {
        const p1 = scored[0];
        const p2 = scored.find((x) => x.place.id !== p1.place.id);
        if (p1 && p2) {
            if (p1.firstHitIndex !== -1 && p2.firstHitIndex !== -1 && p2.firstHitIndex < p1.firstHitIndex) {
                fromPlace = p2.place;
                toPlace = p1.place;
            } else {
                fromPlace = p1.place;
                toPlace = p2.place;
            }
        }
    } else if (scored.length === 1) {
        fromPlace = scored[0].place;
    }

    // 2. 若問句包含「A 到 B」但其中一點或兩點不在現有行程（新行程／新地點），自動以 OSM 實地定位
    if (!fromPlace || !toPlace) {
        const od = extractOriginDestQueries(msg);
        if (od) {
            const [geoFrom, geoTo] = await Promise.all([
                fromPlace && matchPlaceInQuery(fromPlace, od.fromQ.toLowerCase()).score > 0
                    ? Promise.resolve(fromPlace)
                    : geocodeUnknownPlace(od.fromQ, biasCenter),
                toPlace && matchPlaceInQuery(toPlace, od.toQ.toLowerCase()).score > 0
                    ? Promise.resolve(toPlace)
                    : geocodeUnknownPlace(od.toQ, biasCenter),
            ]);
            if (geoFrom && geoTo) {
                fromPlace = geoFrom;
                toPlace = geoTo;
            }
        }
    }

    // 3. 若仍未同時命中兩站但提到了日期（如 12/27）或 Day N，取該日有座標的相鄰站作為輔助參考
    if ((!fromPlace || !toPlace) && Array.isArray(dayPlans) && dayPlans.length > 0 && safePlaces.length >= 2) {
        const md = msg.match(/(\d{1,2})\/(\d{1,2})/);
        const dayNum = msg.match(/day\s*(\d+)/i);
        let targetDay = null;
        if (md) {
            const mmdd = `${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
            targetDay = dayPlans.find((d) => String(d.date || '').endsWith(mmdd));
        } else if (dayNum) {
            targetDay = dayPlans.find((d) => Number(d.dayIndex) + 1 === Number(dayNum[1]));
        }
        if (targetDay) {
            const dayPlaces = safePlaces
                .filter((p) => p.dayPlanId === targetDay.id || p.dayIndex === targetDay.dayIndex)
                .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
            if (dayPlaces.length >= 2) {
                fromPlace = fromPlace || dayPlaces[0];
                toPlace = toPlace || dayPlaces.find((p) => p.id !== fromPlace.id) || dayPlaces[1];
            }
        }
    }

    if (!fromPlace || !toPlace || (fromPlace.id && fromPlace.id === toPlace.id)) return '';

    const lines = [`[實查交通參考] ${fromPlace.name} → ${toPlace.name}`];
    if (isValidCoord(fromPlace) && isValidCoord(toPlace)) {
        const distKm = getDistanceFromLatLonInKm(
            Number(fromPlace.lat),
            Number(fromPlace.lng),
            Number(toPlace.lat),
            Number(toPlace.lng)
        );
        lines.push(`直線距離：約 ${distKm.toFixed(1)} km${distKm >= 2 ? '（不建議全程步行）' : ''}`);
        const transit = await Promise.race([
            queryPublicTransitRoute(fromPlace, toPlace),
            new Promise((resolve) => setTimeout(() => resolve({ ok: false, itineraries: [] }), 4500)),
        ]);
        if (transit?.ok && Array.isArray(transit.itineraries) && transit.itineraries.length > 0) {
            transit.itineraries.slice(0, 2).forEach((it, idx) => {
                const legsText = (it.legs || [])
                    .map((l) => `${l.mode}${l.routeShortName ? ` ${l.routeShortName}` : ''}(${l.durationMin}m)`)
                    .join(' → ');
                lines.push(`Transitous 實查方案 ${idx + 1}：總計約 ${it.durationMin} 分鐘（轉乘 ${it.transfers} 次）：${legsText}`);
            });
        } else {
            const gUrl = getGoogleMapsTransitUrl(fromPlace, toPlace);
            if (gUrl) lines.push(`Transitous 暫無即時時刻表，建議引導使用者於行程點擊 Google Maps 轉乘：${gUrl}`);
        }
    }
    return lines.join('\n');
}

/**
 * 新行程提案實地驗證：透過 OSM Nominatim 驗證 AI 建議的景點名稱與位置，
 * 自動補齊真實座標 (lat/lng) 與標準化地址；採每批併發 2 筆、上限 5 筆以防觸發 Nominatim 429 限流。
 */
export async function verifyAiProposalsWithOsm(proposals = [], biasCenter = null) {
    if (!Array.isArray(proposals) || proposals.length === 0) return [];
    const targetList = proposals.slice(0, 8);
    const out = [];
    let verifiedBudget = 5;

    for (let i = 0; i < targetList.length; i += 2) {
        const chunk = targetList.slice(i, i + 2);
        const chunkRes = await Promise.all(
            chunk.map(async (prop) => {
                if (!prop || (prop.action !== 'add_place' && prop.action !== 'add_collection')) {
                    return prop;
                }
                if (verifiedBudget <= 0) return prop;
                verifiedBudget -= 1;
                const name = String(prop.payload?.name || '').trim();
                if (!name) return prop;
                const query = prop.payload?.address ? `${name} ${prop.payload.address}` : name;
                let hit = await geocodeUnknownPlace(query, biasCenter);
                if (!hit && prop.payload?.address) {
                    hit = await geocodeUnknownPlace(name, biasCenter);
                }
                if (!hit) {
                    return {
                        ...prop,
                        osmVerified: false,
                    };
                }
                return {
                    ...prop,
                    osmVerified: true,
                    payload: {
                        ...prop.payload,
                        lat: hit.lat,
                        lng: hit.lng,
                        address: prop.payload.address || hit.address || '',
                    },
                };
            })
        );
        out.push(...chunkRes);
    }
    return out;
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

/**
 * 雙重防護清理 AI 回覆（由 @shared 單一真相匯入）
 */
export function cleanAiReplyText(rawText, parsed = null) {
    return cleanAiChatReply(rawText, parsed);
}

const MAX_CLIENT_HISTORY_MESSAGES = 12; // 最近 6 輪（user + assistant）
const MAX_CLIENT_HISTORY_CHARS = 600;

/**
 * 清理送往 AI 的多輪對話歷史（僅允許 user / assistant，限制最多 12 則、單則 600 字）
 */
export function sanitizeClientHistory(rawHistory) {
    if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
    const cleaned = [];
    for (const item of rawHistory) {
        if (!item || typeof item !== 'object') continue;
        const role = item.role === 'user' ? 'user' : item.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        const content = String(item.content ?? item.text ?? '').trim();
        if (!content) continue;
        cleaned.push({ role, content: content.slice(0, MAX_CLIENT_HISTORY_CHARS) });
    }
    return cleaned.slice(-MAX_CLIENT_HISTORY_MESSAGES);
}

/**
 * 呼叫 AI 規劃助手（Workers AI 免 Key 或 BYOK Gemini/OpenAI）
 */
export async function askTripAssistant({
    provider = 'workers-ai',
    byokApiKey = '',
    message,
    tripContext,
    history = [],
    includeDocs = false,
}) {
    if (!String(message || '').trim()) {
        throw new Error('請輸入問題或規劃需求');
    }
    const safeHistory = sanitizeClientHistory(history);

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
            body: JSON.stringify({ message, tripContext, history: safeHistory, includeDocs: Boolean(includeDocs) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Workers AI 對話失敗 (HTTP ${res.status})`);
        return {
            provider: 'workers-ai',
            model: data.model || null,
            reply: cleanAiReplyText(data.reply || ''),
            proposals: sanitizeAiProposals(data.proposals),
            docSources: Array.isArray(data.docSources) ? data.docSources : [],
            grounding: data.grounding || null,
            remainingToday: data.remainingToday,
        };
    }

    if (!byokApiKey.trim()) {
        throw new Error('請先輸入您的 BYOK API Key（金鑰僅存本機）');
    }

    const systemPrompt =
        'You are a concise, well-organized Traditional Chinese travel assistant. ' +
        'STRICT FACTUALITY: Base route, transit, address, and walking time answers ONLY on the Trip Context (addresses, notes, and any Transitous Verified Transit Route data provided); NEVER invent subway lines or walking times. ' +
        'Format "reply" clearly with at most 3 numbered options (include line/transfer station, travel time, and exit/walking tips, <= 500 Chinese characters total) plus a 1-line summary recommendation at the end. ' +
        'Return ONLY valid JSON: {"reply": string, "proposals": Array}. ' +
        'Allowed actions: add_place ({dayIndex, name, time?, address?, notes?}), add_todo ({title, dueDate?, priority?}), ' +
        'add_expense ({title, amount, currency, category?}), add_collection ({name, listName?, address?, notes?}). Each proposal has {id, action, summary, payload}.';

    const geminiModels = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
    const openaiModels = ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-4o-mini'];

    if (provider === 'gemini') {
        // 確保 Gemini contents 嚴格交替 user/model，並以原生 systemInstruction 傳遞規則與行程上下文
        const geminiContents = [];
        for (const h of safeHistory) {
            const role = h.role === 'assistant' ? 'model' : 'user';
            const last = geminiContents[geminiContents.length - 1];
            if (last && last.role === role) {
                last.parts[0].text += `\n${h.content}`;
            } else {
                geminiContents.push({ role, parts: [{ text: h.content }] });
            }
        }
        const lastTurn = geminiContents[geminiContents.length - 1];
        if (lastTurn && lastTurn.role === 'user') {
            lastTurn.parts[0].text += `\n${message}`;
        } else {
            geminiContents.push({ role: 'user', parts: [{ text: message }] });
        }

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
                        systemInstruction: {
                            parts: [{ text: `${systemPrompt}\n\nContext:\n${tripContext}` }],
                        },
                        contents: geminiContents,
                        generationConfig: { temperature: 0.3 },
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
                    temperature: 0.3,
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: `Context:\n${tripContext}` },
                        ...safeHistory,
                        { role: 'user', content: message },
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
        const coords = parseValidCoordPair(payload.lat, payload.lng);
        const newPlace = {
            id,
            tripId: activeTrip.id,
            dayIndex: idx,
            dayPlanId: day.id,
            name: String(payload.name).trim(),
            address: String(payload.address || '').trim(),
            time: String(payload.time || '').trim(),
            notes: String(payload.notes || '').trim(),
            lat: coords ? coords.lat : null,
            lng: coords ? coords.lng : null,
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
            completed: false,
        });
        return async () => {
            await todoRepo.delete(id);
        };
    }

    if (action === 'add_expense') {
        if (!activeTrip) throw new Error('目前無作用中旅程');
        const id = `exp_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const amount = Number(payload.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error('支出金額必須大於 0');
        const baseCurrency = String(activeTrip.baseCurrency || 'TWD').toUpperCase();
        const currency = String(payload.currency || baseCurrency).toUpperCase();
        const payer = (Array.isArray(activeTrip.members) && activeTrip.members[0]) ? String(activeTrip.members[0]).trim() : '我';
        const participants = Array.isArray(activeTrip.members) && activeTrip.members.length > 0 ? activeTrip.members : [payer];
        const frozen = await freezeExchangeRate(amount, currency, baseCurrency).catch(() => null);
        const baseAmount = frozen && Number(frozen.baseAmount) > 0 ? frozen.baseAmount : amount;
        const rateToTripBase = frozen && Number(frozen.rateToTripBase) > 0 ? frozen.rateToTripBase : 1;
        await expenseRepo.save({
            id,
            tripId: activeTrip.id,
            title: String(payload.title).trim(),
            amount,
            currency,
            baseCurrency,
            baseAmount,
            rateToTripBase,
            rateSource: frozen?.rateSource || 'fallback',
            paidBy: payer,
            participants,
            shares: buildBalancedShares(baseAmount, participants, baseCurrency),
            splitType: 'equal',
            category: String(payload.category || 'other'),
            date: new Date().toISOString().slice(0, 10),
        });
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('treklite:expense-updated'));
        }
        return async () => {
            await expenseRepo.delete(id);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('treklite:expense-updated'));
            }
        };
    }

    if (action === 'add_collection') {
        const colCoords = parseValidCoordPair(payload.lat, payload.lng);
        const saved = await collectionRepo.save({
            name: String(payload.name).trim(),
            listName: String(payload.listName || 'AI 推薦口袋名單').trim(),
            address: String(payload.address || '').trim(),
            notes: String(payload.notes || '').trim(),
            ...(colCoords ? { lat: colCoords.lat, lng: colCoords.lng } : {}),
            status: 'want',
        });
        return async () => {
            await collectionRepo.delete(saved.id);
        };
    }

    throw new Error(`未支援的提案動作：${action}`);
}
