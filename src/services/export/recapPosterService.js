/**
 * recapPosterService.js
 * ⭐4 純前端 Canvas 9:16 限動分享圖卡（1080×1920 PNG）產生器：
 * - A-04 防護：若傳入遠端圖片 URL，先以 fetch → Blob → createObjectURL 載入，徹底避免 Tainted Canvas SecurityError；
 *   若圖片載入失敗或離線，自動優雅降級為高質感漸層文字里程碑海報。
 */

async function loadSafeImageForCanvas(url) {
    if (!url || typeof window === 'undefined' || typeof fetch === 'undefined') return null;
    let objUrl = null;
    try {
        if (String(url).startsWith('data:')) {
            return await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => resolve({ img, revoke: () => {} });
                img.onerror = () => resolve(null);
                img.src = url;
            });
        }
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
        let res;
        try {
            res = await fetch(url, controller ? { mode: 'cors', signal: controller.signal } : { mode: 'cors' });
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (!res.ok) return null;
        const blob = await res.blob();
        objUrl = URL.createObjectURL(blob);
        return await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve({
                img,
                revoke: () => {
                    try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
                },
            });
            img.onerror = () => {
                try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
                resolve(null);
            };
            img.src = objUrl;
        });
    } catch {
        if (objUrl) {
            try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
        }
        return null;
    }
}

function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

/**
 * 產出 1080×1920 (9:16) 旅行限動海報 PNG Blob
 */
export async function generateRecapStoryPosterBlob({
    title = 'My Journey',
    dateRange = '',
    stats = {},
    highlights = [],
    coverPhotoUrl = '',
} = {}) {
    const W = 1080;
    const H = 1920;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    // 1. 深邃夜空漸層背景
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.5, '#1e1b4b');
    grad.addColorStop(1, '#064e3b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 2. 封面照片區（安全防 Tainted Canvas，無圖時顯示裝飾漸層卡）
    const loaded = coverPhotoUrl ? await loadSafeImageForCanvas(coverPhotoUrl) : null;
    try {
        const cardX = 80;
        const cardY = 140;
        const cardW = W - 160;
        const cardH = 720;
        ctx.save();
        drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 44);
        ctx.clip();
        if (loaded?.img && loaded.img.width > 0 && loaded.img.height > 0) {
            const img = loaded.img;
            const scale = Math.max(cardW / img.width, cardH / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            ctx.drawImage(img, cardX + (cardW - dw) / 2, cardY + (cardH - dh) / 2, dw, dh);
        } else {
            const cardGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
            cardGrad.addColorStop(0, '#4f46e5');
            cardGrad.addColorStop(1, '#10b981');
            ctx.fillStyle = cardGrad;
            ctx.fillRect(cardX, cardY, cardW, cardH);
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.font = 'bold 120px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('✈️', W / 2, cardY + cardH / 2 + 40);
        }
        ctx.restore();
    } finally {
        loaded?.revoke?.();
    }

    // 3. 標題與日期
    ctx.textAlign = 'left';
    ctx.fillStyle = '#a5b4fc';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillText('LIGHT TRIP PLAN · TRAVEL RECAP', 88, 950);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 66px system-ui, sans-serif';
    ctx.fillText(String(title || 'My Journey').slice(0, 22), 88, 1035, W - 176);

    if (dateRange) {
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '600 36px system-ui, sans-serif';
        ctx.fillText(String(dateRange), 88, 1098);
    }

    // 4. 三格里程碑統計卡
    const statItems = [
        { label: 'DAYS', value: String(stats.daysCount || 0) },
        { label: 'PLACES', value: String(stats.placesCount || 0) },
        { label: 'PHOTOS', value: String(stats.photosCount || 0) },
    ];
    const boxW = 285;
    statItems.forEach((s, i) => {
        const bx = 88 + i * (boxW + 24);
        const by = 1155;
        ctx.save();
        drawRoundedRect(ctx, bx, by, boxW, 170, 28);
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#34d399';
        ctx.font = '900 62px system-ui, sans-serif';
        ctx.fillText(s.value, bx + 32, by + 95);

        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 26px system-ui, sans-serif';
        ctx.fillText(s.label, bx + 32, by + 140);
    });

    // 5. 精選地標清單（最多 5 站）
    const topPlaces = (highlights || []).filter(Boolean).slice(0, 5);
    if (topPlaces.length > 0) {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = 'bold 32px system-ui, sans-serif';
        ctx.fillText('HIGHLIGHTS', 88, 1410);

        topPlaces.forEach((name, idx) => {
            ctx.fillStyle = '#f8fafc';
            ctx.font = '600 34px system-ui, sans-serif';
            ctx.fillText(`•  ${String(name).slice(0, 28)}`, 96, 1472 + idx * 62);
        });
    }

    // 6. 底部簽名
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '600 28px system-ui, sans-serif';
    ctx.fillText('Crafted with Light Trip Plan', 88, 1845);

    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('無法匯出 9:16 限動海報 PNG'));
        }, 'image/png');
    });
}

export async function downloadRecapStoryPoster(options = {}) {
    const blob = await generateRecapStoryPosterBlob(options);
    const url = URL.createObjectURL(blob);
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${String(options.title || 'trip-recap').replace(/[^\w\u4e00-\u9fff-]+/g, '_')}_story_9x16.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}
