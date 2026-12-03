/* global __APP_VERSION__, __BUILD_SHA__, __BUILD_TIME__ */
/**
 * BuildFooter.jsx
 * 首頁頁腳：顯示目前編譯版本號、Git Commit SHA 與編譯時間，並即時比對遠端 version.json
 * 確認瀏覽器是否為最新靜態編譯版本（若偵測到新版本可一鍵清除 PWA 快取並重整）。
 */

import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, CheckCircle2, ArrowUpCircle, WifiOff } from 'lucide-react';
import { useI18n } from '../../i18n';

const LOCAL_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.4.2';
const LOCAL_SHA = typeof __BUILD_SHA__ !== 'undefined' ? __BUILD_SHA__ : 'dev';
const LOCAL_BUILT_AT = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

function formatLocalBuildTime(iso) {
    if (!iso) return 'dev';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function BuildFooter() {
    const { t } = useI18n();
    const [status, setStatus] = useState('checking'); // checking | latest | outdated | offline | dev
    const [remoteInfo, setRemoteInfo] = useState(null);
    const [isUpdating, setIsUpdating] = useState(false);

    const checkLatestBuild = useCallback(async () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setStatus('offline');
            return;
        }
        if (import.meta.env.DEV) {
            setStatus('dev');
            return;
        }
        setStatus('checking');
        try {
            const base = import.meta.env.BASE_URL || '/';
            const res = await fetch(`${base}version.json?t=${Date.now()}`, { cache: 'no-store' });
            if (!res.ok) {
                setStatus('offline');
                return;
            }
            const data = await res.json();
            setRemoteInfo(data);
            const isSame = data?.commit === LOCAL_SHA && data?.builtAt === LOCAL_BUILT_AT;
            setStatus(isSame ? 'latest' : 'outdated');
        } catch {
            setStatus('offline');
        }
    }, []);

    useEffect(() => {
        checkLatestBuild();
    }, [checkLatestBuild]);

    const handleForceUpdate = async () => {
        setIsUpdating(true);
        try {
            if ('serviceWorker' in navigator) {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map((r) => r.update().catch(() => {})));
                await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
            }
            if ('caches' in window) {
                const keys = await caches.keys();
                await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
            }
        } catch {
            // ignore
        }
        window.location.reload();
    };

    return (
        <footer className="mt-10 pb-6 md:pb-8 text-center text-[11px] text-slate-400 font-medium">
            <div className="inline-flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-4 py-2 rounded-2xl bg-white/80 border border-slate-200/70 shadow-2xs">
                <span>
                    &copy; {new Date().getFullYear()} Light Trip Plan <strong className="text-slate-600">v{LOCAL_VERSION}</strong>
                </span>
                <span className="text-slate-300">·</span>
                <span className="font-mono text-slate-500" title={`Built at ${LOCAL_BUILT_AT}`}>
                    Build #{LOCAL_SHA} ({formatLocalBuildTime(LOCAL_BUILT_AT)})
                </span>
                <span className="text-slate-300">·</span>

                {status === 'latest' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-bold">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>{t('footer.latest')}</span>
                    </span>
                )}

                {status === 'outdated' && (
                    <button
                        type="button"
                        disabled={isUpdating}
                        onClick={handleForceUpdate}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white font-bold shadow-xs animate-pulse transition"
                        title={t('footer.remoteLatestTitle', {
                            commit: remoteInfo?.commit || '',
                            time: formatLocalBuildTime(remoteInfo?.builtAt),
                        })}
                    >
                        <ArrowUpCircle className="w-3 h-3" />
                        <span>
                            {isUpdating
                                ? t('footer.updating')
                                : t('footer.updateAvailable', { commit: remoteInfo?.commit || '' })}
                        </span>
                    </button>
                )}

                {status === 'dev' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-bold">
                        <span>{t('footer.devMode')}</span>
                    </span>
                )}

                {status === 'offline' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 font-bold">
                        <WifiOff className="w-3 h-3" />
                        <span>{t('footer.offlineCache')}</span>
                    </span>
                )}

                {status === 'checking' && (
                    <span className="inline-flex items-center gap-1 text-slate-400">
                        <RefreshCw className="w-3 h-3 animate-spin" />
                        <span>{t('footer.checking')}</span>
                    </span>
                )}

                <button
                    type="button"
                    onClick={checkLatestBuild}
                    disabled={status === 'checking'}
                    title={t('footer.recheck')}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition"
                >
                    <RefreshCw className={`w-3 h-3 ${status === 'checking' ? 'animate-spin' : ''}`} />
                </button>
            </div>
        </footer>
    );
}
