/**
 * pkpassParser.js
 * 純前端 Apple Wallet PKPass 登機證與票券解壓縮與解析服務 (免後端)
 */

import { logger } from '../../utils/logger';

const MAX_PKPASS_FILE_BYTES = 10 * 1024 * 1024; // 10 MB 檔案上限
const MAX_PASS_JSON_CHARS = 1 * 1024 * 1024;    // 1 MB 解壓後 pass.json 上限（防範 Zip Bomb）

export async function parsePKPass(file) {
    try {
        if (file && typeof file.size === 'number' && file.size > MAX_PKPASS_FILE_BYTES) {
            throw new Error('pkpass 檔案過大（上限 10MB）');
        }
        const JSZip = (await import('jszip')).default;
        const zip = await JSZip.loadAsync(file);

        const passJsonFile = zip.file('pass.json');
        if (!passJsonFile) {
            throw new Error('無效的 pkpass 檔案：未找到 pass.json');
        }

        const declaredSize = Number(passJsonFile?._data?.uncompressedSize || 0);
        if (declaredSize > MAX_PASS_JSON_CHARS) {
            throw new Error('pass.json 解壓後超過安全大小上限（1MB）');
        }
        let passJsonText = '';
        if (typeof passJsonFile.internalStream === 'function') {
            passJsonText = await new Promise((resolve, reject) => {
                const chunks = [];
                let totalBytes = 0;
                let failed = false;
                const stream = passJsonFile.internalStream('uint8array');
                stream.on('data', (chunk) => {
                    if (failed) return;
                    const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
                    totalBytes += u8.byteLength;
                    if (totalBytes > MAX_PASS_JSON_CHARS) {
                        failed = true;
                        if (typeof stream.pause === 'function') stream.pause();
                        reject(new Error('pass.json 解壓後超過安全大小上限（1MB）'));
                        return;
                    }
                    chunks.push(u8);
                });
                stream.on('error', (err) => {
                    if (!failed) {
                        failed = true;
                        reject(err);
                    }
                });
                stream.on('end', () => {
                    if (failed) return;
                    const merged = new Uint8Array(totalBytes);
                    let offset = 0;
                    for (const c of chunks) {
                        merged.set(c, offset);
                        offset += c.byteLength;
                    }
                    resolve(new TextDecoder('utf-8').decode(merged));
                });
                stream.resume();
            });
        } else {
            passJsonText = await passJsonFile.async('text');
            if (passJsonText.length > MAX_PASS_JSON_CHARS) {
                throw new Error('pass.json 解壓後超過安全大小上限（1MB）');
            }
        }
        const pass = JSON.parse(passJsonText);

        const orgName = pass.organizationName || pass.logoText || '票券';
        const description = pass.description || '';
        const barcodeValue = String(pass.barcode?.message || pass.barcodes?.[0]?.message || '');
        const extractBarcodePnr = (val, fallbackLen = 6) => {
            if (!val) return '';
            // IATA BCBP 登機證條碼格式：chars 23..30 為 PNR（前段為乘客姓名 M1LAST/FIRST）
            if (val.startsWith('M1') && val.length >= 30) {
                return val.slice(23, 30).trim();
            }
            return val.slice(0, fallbackLen).trim();
        };

        // 1. 判斷是否為登機證 (boardingPass)
        if (pass.boardingPass) {
            const bp = pass.boardingPass;
            const transitType = bp.transitType; // PKTransitTypeAir, PKTransitTypeTrain, etc.

            const primary = bp.primaryFields || [];
            const secondary = bp.secondaryFields || [];
            const auxiliary = bp.auxiliaryFields || [];

            const fromField = primary.find(f => f.key === 'origin' || f.key === 'from') || primary[0];
            const toField = primary.find(f => f.key === 'destination' || f.key === 'to') || primary[1];

            const flightField = secondary.find(f => f.key === 'flight' || f.key === 'flightNumber' || f.key === 'flight-number');
            const passengerField = secondary.find(f => f.key === 'passenger' || f.key === 'passenger-name');
            const seatField = secondary.find(f => f.key === 'seat');
            const gateField = auxiliary.find(f => f.key === 'gate');
            const classField = auxiliary.find(f => f.key === 'class');
            const pnrField = auxiliary.find(f => f.key === 'pnr' || f.key === 'booking-ref' || f.key === 'confirmationCode');

            const isTrain = transitType === 'PKTransitTypeTrain';
            const resType = isTrain ? 'train' : 'flight';

            return {
                success: true,
                type: resType,
                title: `${orgName} ${fromField?.value || ''} → ${toField?.value || ''}`,
                confirmationCode: pnrField?.value || extractBarcodePnr(barcodeValue, 6) || '',
                travellers: passengerField?.value ? [passengerField.value] : [],
                flightDetails: resType === 'flight' ? {
                    airline: orgName,
                    flightNumber: flightField?.value || '',
                    from: fromField?.value || fromField?.label || '',
                    to: toField?.value || toField?.label || '',
                    seat: seatField?.value || '',
                    gate: gateField?.value || '',
                    cabinClass: classField?.value || 'Economy',
                    departureTime: pass.relevantDate || ''
                } : null,
                trainDetails: resType === 'train' ? {
                    trainNumber: flightField?.value || '',
                    fromStation: fromField?.value || '',
                    toStation: toField?.value || '',
                    seat: seatField?.value || '',
                    departureTime: pass.relevantDate || ''
                } : null
            };
        }

        // 2. 一般活動/票券 (eventTicket, generic)
        const generic = pass.eventTicket || pass.generic || pass.coupon || {};
        return {
            success: true,
            type: 'activity',
            title: description || orgName,
            confirmationCode: extractBarcodePnr(barcodeValue, 8) || '',
            activityDetails: {
                title: description || orgName,
                date: pass.relevantDate ? String(pass.relevantDate).slice(0, 10) : ''
            }
        };
    } catch (err) {
        logger.error('PKPass parse error:', err);
        return { success: false, error: err.message };
    }
}
