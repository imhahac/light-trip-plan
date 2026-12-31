/**
 * shareTarget.js
 * F22：PWA Web Share Target 解析器（手機從 Google Maps / Chrome / IG 分享進口袋庫）
 */

export function parseShareTargetParams(searchString = '') {
    const params = new URLSearchParams(String(searchString || ''));
    const title = String(params.get('title') || '').trim().slice(0, 120);
    const rawText = String(params.get('text') || '').trim();
    const rawUrl = String(params.get('url') || '').trim();
    const urlInTextMatch = rawText.match(/https?:\/\/[^\s)]+/i);
    const url = /^https?:\/\//i.test(rawUrl)
        ? rawUrl
        : (urlInTextMatch ? urlInTextMatch[0] : '');
    const cleanText = rawText.replace(urlInTextMatch?.[0] || '', '').trim().slice(0, 300);
    if (!title && !cleanText && !url) return null;
    return {
        title: title || cleanText.slice(0, 60) || '分享的地點',
        notes: cleanText,
        url,
        source: /maps\.app\.goo\.gl|google\.com\/maps/i.test(url) ? 'google_maps' : 'web_share',
    };
}
