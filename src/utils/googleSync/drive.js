import { logger } from '../logger';
import { exportAllIndexedDBData } from '../../services/db';

async function findDriveFile(accessToken) {
    const query = encodeURIComponent(`name="reverse-tickets.json" and trashed=false`);
    const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${query}&spaces=drive`, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    
    if (searchRes.status === 401) return { expired: true };
    if (!searchRes.ok) throw new Error(`搜尋 Drive 失敗: [${searchRes.status}] ${await searchRes.text()}`);
    
    let searchData;
    try {
        searchData = await searchRes.json();
    } catch (e) {
        throw new Error('Google Drive 搜尋回傳格式錯誤 (非 JSON)');
    }

    const files = Array.isArray(searchData.files) ? searchData.files : [];
    return { files };
}

/**
 * 上傳/覆寫資料到 Google Drive 的 reverse-tickets.json
 */
export const syncToDrive = async (tickets, tripLabels, hotels = [], accessToken, activities = [], tripBudgets = {}, tripOverrides = {}) => {
    try {
        const findRes = await findDriveFile(accessToken);
        if (findRes.expired) return { success: false, expired: true };
        
        const files = findRes.files;
        const existingFile = files.length > 0 ? files[0] : null;

        // 同步納入 IndexedDB 全部核心旅程 Stores（trips/dayPlans/placeItems/reservations/expenses/packingItems/todos）
        const trekData = await exportAllIndexedDBData().catch(() => null);
        const fileContent = {
            schemaVersion: 2,
            tickets,
            tripLabels,
            hotels,
            activities,
            tripBudgets,
            tripOverrides,
            ...(trekData ? { trekData } : {}),
        };

        let uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=media';
        let method = 'POST';
        
        if (existingFile) {
            uploadUrl = `https://www.googleapis.com/upload/drive/v3/files/${existingFile.id}?uploadType=media`;
            method = 'PATCH';
        }

        const res = await fetch(uploadUrl, {
            method,
            headers: { 
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(fileContent)
        });

        if (method === 'POST' && res.ok) {
            const uploadedData = await res.json();
            const renameRes = await fetch(`https://www.googleapis.com/drive/v3/files/${uploadedData.id}`, {
                method: 'PATCH',
                headers: { 
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ name: 'reverse-tickets.json' })
            });
            if (!renameRes.ok) {
                if (renameRes.status === 401) return { success: false, expired: true };
                throw new Error(`重新命名檔案失敗: [${renameRes.status}] ${await renameRes.text()}`);
            }
            return { success: true, fileId: uploadedData.id };
        } else if (res.ok) {
            const resData = await res.json();
            return { success: true, fileId: resData.id };
        } else {
            if (res.status === 401) return { success: false, expired: true };
            throw new Error(`上傳檔案失敗: [${res.status}] ${await res.text()}`);
        }
    } catch (e) {
        logger.error('Drive API Error:', e);
        return { success: false, error: e.message };
    }
};

/**
 * 從 Google Drive 下載 reverse-tickets.json
 */
export const loadFromDrive = async (accessToken) => {
    try {
        const findRes = await findDriveFile(accessToken);
        if (findRes.expired) return { success: false, expired: true };
        
        const files = findRes.files;
        if (files.length === 0) {
            return { success: false, error: `雲端找不到 reverse-tickets.json 的檔案。\n近期您是否有清除資料或變更帳號？` };
        }

        const existingFile = files[0];
        const allFoundFiles = files.map(f => `${f.name} (ID: ${f.id})`).join('\n');

        const downloadRes = await fetch(`https://www.googleapis.com/drive/v3/files/${existingFile.id}?alt=media`, {
            headers: { Authorization: `Bearer ${accessToken}` }
        });
        
        if (downloadRes.status === 401) return { success: false, expired: true };
        if (!downloadRes.ok) {
            throw new Error(`下載 Content 失敗: [${downloadRes.status}] ${await downloadRes.text()}`);
        }
        
        let data;
        try {
            data = await downloadRes.json();
        } catch (e) {
            throw new Error('雲端檔案內容解析失敗 (非有效 JSON)');
        }
        
        let tickets = [];
        let tripLabels = {};
        let tripBudgets = {};
        let hotels = [];
        let activities = [];
        let tripOverrides = {};
        
        if (Array.isArray(data)) {
            tickets = data;
        } else if (data && typeof data === 'object') {
            tickets = Array.isArray(data.tickets) ? data.tickets : [];
            tripLabels = (data.tripLabels && typeof data.tripLabels === 'object') ? data.tripLabels : {};
            tripBudgets = (data.tripBudgets && typeof data.tripBudgets === 'object') ? data.tripBudgets : {};
            hotels = Array.isArray(data.hotels) ? data.hotels : [];
            activities = Array.isArray(data.activities) ? data.activities : [];
            tripOverrides = (data.tripOverrides && typeof data.tripOverrides === 'object') ? data.tripOverrides : {};
        } else {
            throw new Error('雲端檔案內容格式毀損或不相容');
        }

        const trekData = (data && typeof data === 'object' && data.trekData && typeof data.trekData === 'object')
            ? data.trekData
            : null;

        return {
            success: true,
            tickets,
            tripLabels,
            hotels,
            activities,
            tripBudgets,
            tripOverrides,
            trekData,
            foundFilesLog: allFoundFiles,
        };
    } catch (e) {
        logger.error('Drive API Error:', e);
        return { success: false, error: e.message };
    }
};
