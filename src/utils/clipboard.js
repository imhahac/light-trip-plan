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
    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
        } else {
            const ta = document.createElement('textarea');
            ta.value = value;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        toast.success(`已複製${label}`, { description: value, duration: 2200 });
        return true;
    } catch {
        toast.error(`複製${label}失敗，請手動選取`);
        return false;
    }
}
