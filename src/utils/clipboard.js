/**
 * clipboard.js
 * 一鍵複製小工具（含安全 fallback 與 Sonner Toast 提示）。
 */
import { toast } from 'sonner';

export async function copyToClipboard(text, label = '內容') {
    const value = String(text ?? '').trim();
    if (!value) {
        toast.info(`無可複製的${label}`);
        return false;
    }
    let copiedOk = false;
    if (navigator?.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            copiedOk = true;
        } catch {
            copiedOk = false;
        }
    }
    if (!copiedOk && typeof document !== 'undefined' && document.body) {
        try {
            const ta = document.createElement('textarea');
            ta.value = value;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            copiedOk = Boolean(document.execCommand('copy'));
            document.body.removeChild(ta);
        } catch {
            copiedOk = false;
        }
    }
    if (copiedOk) {
        toast.success(`已複製${label}`, { description: value, duration: 2200 });
        return true;
    }
    toast.error(`複製${label}失敗，請手動選取`);
    return false;
}
