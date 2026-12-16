/**
 * TurnstileWidget.jsx
 * M2 FinOps：零依賴 Cloudflare Turnstile 人機驗證共用元件
 * - 讀取 VITE_TURNSTILE_SITE_KEY；若未設定則自動靜默隱藏（不阻斷本機開發）
 * - 驗證通過後透過 onToken(token) 回傳一次性憑證，過期或重設時呼叫 onToken('')
 */
import React, { useEffect, useRef } from 'react';

const SCRIPT_ID = 'cf-turnstile-api-script';
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export default function TurnstileWidget({ siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || '', onToken, theme = 'auto' }) {
    const containerRef = useRef(null);
    const widgetIdRef = useRef(null);
    const onTokenRef = useRef(onToken);
    onTokenRef.current = onToken;

    useEffect(() => {
        const cleanKey = String(siteKey || '').trim();
        if (!cleanKey || typeof document === 'undefined' || !containerRef.current) return undefined;

        let cancelled = false;
        const renderWidget = () => {
            if (cancelled || !containerRef.current || !window.turnstile) return;
            try {
                widgetIdRef.current = window.turnstile.render(containerRef.current, {
                    sitekey: cleanKey,
                    theme,
                    callback: (tok) => onTokenRef.current?.(String(tok || '')),
                    'expired-callback': () => onTokenRef.current?.(''),
                    'error-callback': () => onTokenRef.current?.(''),
                });
            } catch {
                // ignore widget render errors
            }
        };

        let attachedScript = null;
        if (window.turnstile) {
            renderWidget();
        } else {
            let script = document.getElementById(SCRIPT_ID);
            if (!script) {
                script = document.createElement('script');
                script.id = SCRIPT_ID;
                script.src = SCRIPT_SRC;
                script.async = true;
                script.defer = true;
                document.head.appendChild(script);
            }
            script.addEventListener('load', renderWidget);
            attachedScript = script;
        }

        return () => {
            cancelled = true;
            if (attachedScript) {
                attachedScript.removeEventListener('load', renderWidget);
            }
            if (widgetIdRef.current !== null && window.turnstile?.remove) {
                try {
                    window.turnstile.remove(widgetIdRef.current);
                } catch {
                    // ignore
                }
                widgetIdRef.current = null;
            }
        };
    }, [siteKey, theme]);

    if (!String(siteKey || '').trim()) return null;
    return <div ref={containerRef} className="my-2 flex justify-center" />;
}
