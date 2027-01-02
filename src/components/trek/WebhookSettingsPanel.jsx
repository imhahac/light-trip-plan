/**
 * WebhookSettingsPanel.jsx
 * F21：開放自動化 Webhook 設定 UI（Discord / LINE / JSON，上限 3 組，SSRF 防護＋HMAC-SHA256 簽章）
 */

import React, { useState, useEffect, useCallback } from 'react';
import { Bell, Plus, Trash2, Send, Loader2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { useI18n } from '../../i18n';

const ALL_EVENTS = [
    { id: 'trip.updated', labelKey: 'webhooks.eventTripUpdated', fallback: '行程更新' },
    { id: 'expense.added', labelKey: 'webhooks.eventExpenseAdded', fallback: '新增支出' },
    { id: 'meeting_point.shared', labelKey: 'webhooks.eventMeetingPoint', fallback: '集合點分享' },
    { id: 'booking.countdown', labelKey: 'webhooks.eventBookingCountdown', fallback: '搶票倒數' },
    { id: 'flight.alert', labelKey: 'webhooks.eventFlightAlert', fallback: '航班提醒' },
];

export default function WebhookSettingsPanel({ activeTrip }) {
    const { t } = useI18n();
    const channel = String(activeTrip?.syncChannel || '').trim();
    const authCtx = resolveSyncAuthContext();

    const [webhooks, setWebhooks] = useState([]);
    const [isLoading, setIsLoading] = useState(false);
    const [provider, setProvider] = useState('discord');
    const [url, setUrl] = useState('');
    const [secret, setSecret] = useState('');
    const [lineConfigured, setLineConfigured] = useState(true);
    const [lineDefaultUserConfigured, setLineDefaultUserConfigured] = useState(true);
    const [lineTargetMode, setLineTargetMode] = useState('default'); // 'default' | 'custom'
    const [lineTarget, setLineTarget] = useState('');
    const [events, setEvents] = useState(['trip.updated', 'expense.added']);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [testingId, setTestingId] = useState(null);

    const buildHeaders = useCallback((withJson = false) => {
        const headers = {};
        if (withJson) headers['Content-Type'] = 'application/json';
        if (authCtx.apiToken) headers.Authorization = `Bearer ${authCtx.apiToken}`;
        return headers;
    }, [authCtx.apiToken]);

    const loadWebhooks = useCallback(async () => {
        if (!channel || !authCtx.endpointUrl || !authCtx.hasAuth || isEffectivelyOffline()) return;
        setIsLoading(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const resp = await fetch(`${base}/api/v1/trips/${encodeURIComponent(channel)}/webhooks`, {
                headers: buildHeaders(false),
                credentials: 'include',
            });
            if (!resp.ok) return;
            const data = await resp.json();
            if (Array.isArray(data?.webhooks)) setWebhooks(data.webhooks);
            if (typeof data?.lineConfigured === 'boolean') setLineConfigured(data.lineConfigured);
            if (typeof data?.lineDefaultUserConfigured === 'boolean') {
                setLineDefaultUserConfigured(data.lineDefaultUserConfigured);
                if (!data.lineDefaultUserConfigured) setLineTargetMode('custom');
            }
        } catch {
            // 優雅降級
        } finally {
            setIsLoading(false);
        }
    }, [channel, authCtx.endpointUrl, authCtx.hasAuth, buildHeaders]);

    useEffect(() => {
        loadWebhooks();
    }, [loadWebhooks]);

    const handleToggleEvent = (evId) => {
        setEvents((prev) => prev.includes(evId) ? prev.filter((x) => x !== evId) : [...prev, evId]);
    };

    const handleAdd = async (e) => {
        e.preventDefault();
        if (isSubmitting) return;
        const isLine = provider === 'line';
        if (!isLine && !url.trim()) return;
        if (isEffectivelyOffline()) {
            toast.error(t('webhooks.offlineError', '離線模式無法新增 Webhook'));
            return;
        }
        let bodyPayload;
        if (isLine) {
            if (!lineConfigured) {
                toast.error(t('webhooks.lineNotConfigured', '後端尚未設定 LINE_CHANNEL_ACCESS_TOKEN，請先於 Cloudflare Secrets 完成設定'));
                return;
            }
            const trimmedTarget = lineTargetMode === 'default' ? 'default' : lineTarget.trim();
            if (lineTargetMode === 'custom' && !/^[UCR][0-9a-f]{32}$/i.test(trimmedTarget)) {
                toast.error(t('webhooks.lineInvalidTarget', 'LINE ID 格式不正確，請輸入 U/C/R 開頭的 33 碼 ID（群組通常為 C...）'));
                return;
            }
            if (lineTargetMode === 'default' && !lineDefaultUserConfigured) {
                toast.error(t('webhooks.lineNoDefaultUser', '尚未設定預設 LINE_USER_ID，請切換為「指定群組 / 個人 ID」'));
                return;
            }
            bodyPayload = { provider: 'line', lineTarget: trimmedTarget, events };
        } else {
            if (!/^https:\/\//i.test(url.trim())) {
                toast.error(t('webhooks.httpsOnly', '僅允許 https:// 開頭的公開 Webhook 網址'));
                return;
            }
            bodyPayload = { provider, url: url.trim(), secret: secret.trim(), events };
        }
        setIsSubmitting(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const resp = await fetch(`${base}/api/v1/trips/${encodeURIComponent(channel)}/webhooks`, {
                method: 'POST',
                headers: buildHeaders(true),
                credentials: 'include',
                body: JSON.stringify(bodyPayload),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
            setWebhooks((prev) => [data.webhook, ...prev]);
            setUrl('');
            setSecret('');
            setLineTarget('');
            toast.success(t('webhooks.addedToast', '已新增通知端點'));
        } catch (err) {
            toast.error(err?.message || t('webhooks.addFailed', '新增通知端點失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id) => {
        if (isSubmitting) return;
        if (isEffectivelyOffline()) {
            toast.error(t('webhooks.offlineError', '離線模式無法移除 Webhook'));
            return;
        }
        setIsSubmitting(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const resp = await fetch(`${base}/api/v1/trips/${encodeURIComponent(channel)}/webhooks/${encodeURIComponent(id)}`, {
                method: 'DELETE',
                headers: buildHeaders(false),
                credentials: 'include',
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            setWebhooks((prev) => prev.filter((w) => w.id !== id));
            toast.success(t('webhooks.deletedToast', '已移除 Webhook'));
        } catch (err) {
            toast.error(err?.message || t('webhooks.deleteFailed', '移除失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleTest = async (id) => {
        if (testingId) return;
        if (isEffectivelyOffline()) {
            toast.error(t('webhooks.offlineError', '離線模式無法發送測試推播'));
            return;
        }
        setTestingId(id);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const resp = await fetch(`${base}/api/v1/trips/${encodeURIComponent(channel)}/webhooks/${encodeURIComponent(id)}/test`, {
                method: 'POST',
                headers: buildHeaders(false),
                credentials: 'include',
            });
            const data = await resp.json().catch(() => ({}));
            if (data?.ok) {
                toast.success(t('webhooks.testSuccess', { status: data.status }));
            } else {
                toast.error(t('webhooks.testFailStatus', { status: data?.status || resp.status }));
            }
            await loadWebhooks();
        } catch {
            toast.error(t('webhooks.testFailed', '測試推播連線失敗'));
        } finally {
            setTestingId(null);
        }
    };

    if (!channel || !authCtx.endpointUrl || !authCtx.hasAuth) {
        return (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-5 text-center space-y-2 text-xs">
                <ShieldAlert className="w-6 h-6 text-amber-600 dark:text-amber-300 mx-auto" />
                <div className="font-bold text-slate-800 dark:text-slate-100">
                    {t('webhooks.needChannel', '請先為此旅程綁定雲端頻道並完成認證')}
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                    {t('webhooks.needChannelDesc', 'Webhook 由 Cloudflare Worker 安全派送（強制 HTTPS、SSRF 防護與 HMAC-SHA256 簽章）。')}
                </p>
            </div>
        );
    }

    return (
        <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 flex items-center gap-2">
                <Bell className="w-4 h-4 text-indigo-600 dark:text-indigo-300 shrink-0" />
                <div>
                    <h4 className="font-black text-slate-900 dark:text-slate-100">
                        {t('webhooks.title', '自動化 Webhook 中心')} ({webhooks.length}/3)
                    </h4>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                        {t('webhooks.subtitle', '頻道：')}<span className="font-mono font-bold">{channel}</span> · {t('webhooks.securityNote', '強制 HTTPS ＋ 私網封鎖 ＋ HMAC 簽章')}
                    </p>
                </div>
            </div>

            <form onSubmit={handleAdd} className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                        value={provider}
                        onChange={(e) => setProvider(e.target.value)}
                        aria-label={t('webhooks.providerAria', 'Webhook 格式')}
                        className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                        <option value="discord">Discord</option>
                        <option value="line">{t('webhooks.providerLineOfficial', 'LINE 官方帳號推播')}</option>
                        <option value="json">Generic JSON / n8n</option>
                    </select>
                    {provider === 'line' ? (
                        <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setLineTargetMode('default')}
                                disabled={!lineDefaultUserConfigured}
                                className={`px-2.5 py-2 rounded-xl border font-bold transition disabled:opacity-40 ${
                                    lineTargetMode === 'default'
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                }`}
                            >
                                {t('webhooks.lineModeDefault', '預設個人 (LINE_USER_ID)')}
                            </button>
                            <button
                                type="button"
                                onClick={() => setLineTargetMode('custom')}
                                className={`px-2.5 py-2 rounded-xl border font-bold transition ${
                                    lineTargetMode === 'custom'
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                }`}
                            >
                                {t('webhooks.lineModeCustom', '指定群組 / 個人 ID')}
                            </button>
                        </div>
                    ) : (
                        <input
                            type="url"
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            placeholder="https://discord.com/api/webhooks/..."
                            className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono"
                        />
                    )}
                </div>
                {provider === 'line' ? (
                    <div className="space-y-2">
                        {!lineConfigured && (
                            <p className="text-[11px] rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-3 py-2 text-amber-800 dark:text-amber-200">
                                {t('webhooks.lineNotConfigured', '後端尚未設定 LINE_CHANNEL_ACCESS_TOKEN，請先於 Cloudflare Secrets 完成設定')}
                            </p>
                        )}
                        {lineTargetMode === 'custom' ? (
                            <input
                                type="text"
                                value={lineTarget}
                                onChange={(e) => setLineTarget(e.target.value)}
                                placeholder={t('webhooks.lineTargetPlaceholder', '輸入 LINE 群組 ID (C...) 或個人 ID (U...)，共 33 碼')}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono"
                            />
                        ) : (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 px-1">
                                {t('webhooks.lineSharedHint', '共用 Worker LINE 官方帳號憑證，無需填寫網址；航班提醒若已由每日排程推播至預設 LINE_USER_ID 將自動去重。')}
                            </p>
                        )}
                    </div>
                ) : (
                    <input
                        type="password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        placeholder={t('webhooks.secretPlaceholder', 'HMAC-SHA256 Secret（選填，將附帶 X-LTP-Signature-256 標頭）')}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    />
                )}
                <div className="flex flex-wrap gap-1.5">
                    {ALL_EVENTS.map((ev) => (
                        <button
                            key={ev.id}
                            type="button"
                            onClick={() => handleToggleEvent(ev.id)}
                            className={`px-2.5 py-1 rounded-lg border font-bold transition ${
                                events.includes(ev.id)
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            }`}
                        >
                            {t(ev.labelKey, ev.fallback)}
                        </button>
                    ))}
                </div>
                <button
                    type="submit"
                    disabled={isSubmitting || webhooks.length >= 3 || (provider === 'line' ? (lineTargetMode === 'custom' && !lineTarget.trim()) : !url.trim())}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                    {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>{t('webhooks.addBtn', '新增 Webhook')}</span>
                </button>
            </form>

            <div className="space-y-2">
                {isLoading && <Loader2 className="w-4 h-4 animate-spin text-indigo-500 mx-auto" />}
                {!isLoading && webhooks.length === 0 ? (
                    <p className="text-center text-slate-400 dark:text-slate-500 py-3">
                        {t('webhooks.empty', '尚未設定任何 Webhook 端點')}
                    </p>
                ) : (
                    webhooks.map((wh) => (
                        <div
                            key={wh.id}
                            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 p-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2"
                        >
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                    <span className={`px-1.5 py-0.5 rounded text-white text-[10px] font-black uppercase ${
                                        wh.provider === 'line' && String(wh.url || '').startsWith('line://')
                                            ? 'bg-emerald-600'
                                            : 'bg-slate-900 dark:bg-indigo-600'
                                    }`}>
                                        {wh.provider === 'line' && String(wh.url || '').startsWith('line://') ? 'LINE Bot' : wh.provider}
                                    </span>
                                    {wh.hasSecret && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 text-[10px] font-bold">
                                            HMAC
                                        </span>
                                    )}
                                    {wh.lastStatus && (
                                        <span className={`text-[10px] font-mono font-bold ${wh.lastStatus >= 200 && wh.lastStatus < 300 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                            HTTP {wh.lastStatus}
                                        </span>
                                    )}
                                </div>
                                <div className="font-mono text-[11px] text-slate-700 dark:text-slate-200 truncate mt-1">
                                    {wh.provider === 'line' && String(wh.url || '').startsWith('line://')
                                        ? (wh.lineTarget === 'default' || wh.url === 'line://default'
                                            ? t('webhooks.lineModeDefault', '預設個人 (LINE_USER_ID)')
                                            : `ID: ${wh.lineTarget || String(wh.url).replace(/^line:\/\//i, '')}`)
                                        : wh.url}
                                </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                    type="button"
                                    disabled={testingId === wh.id}
                                    onClick={() => handleTest(wh.id)}
                                    className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 font-bold inline-flex items-center gap-1 hover:bg-indigo-50"
                                >
                                    {testingId === wh.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                                    <span>{t('webhooks.testBtn', '測試')}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleDelete(wh.id)}
                                    aria-label={t('webhooks.deleteAria', '刪除 Webhook')}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}
