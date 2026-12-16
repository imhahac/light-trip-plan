/**
 * gdprDataExportService.js
 * M3 GDPR / PDPA 完整資料可攜匯出服務：
 * 一鍵打包本機所有 IndexedDB 旅程與個人全域資料為標準化 ZIP 檔案（內含 manifest.json 與各資料表 JSON）。
 */
import { exportAllIndexedDBData } from '../db';

export async function buildGdprExportArchivePayload() {
    const dbDump = await exportAllIndexedDBData();
    const exportedAt = new Date().toISOString();
    const tables = dbDump?.stores || dbDump || {};
    const counts = {};
    for (const [k, v] of Object.entries(tables)) {
        counts[k] = Array.isArray(v) ? v.length : 0;
    }
    return {
        manifest: {
            schema: 'light-trip-plan-gdpr-export-v1',
            version: '0.5.1',
            exportedAt,
            tableCounts: counts,
        },
        tables,
    };
}

export async function downloadGdprDataZip() {
    const { manifest, tables } = await buildGdprExportArchivePayload();
    const JSZipModule = await import('jszip');
    const JSZip = JSZipModule.default || JSZipModule;
    const zip = new JSZip();

    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    for (const [storeName, rows] of Object.entries(tables)) {
        zip.file(`data/${storeName}.json`, JSON.stringify(rows, null, 2));
    }

    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `light-trip-plan-gdpr-export-${dateTag}.zip`;
    const url = URL.createObjectURL(blob);
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    return { filename, tableCounts: manifest.tableCounts };
}
