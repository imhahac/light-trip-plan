/**
 * BookingDropzoneModal.jsx
 * F08：確認信拖放解析中心（.eml / .pdf / 純文字貼上 ＋ 免 CASA 審查方案）
 * - 純前端 Regex 離線快速萃取（PNR、航班號、日期、金額），並預覽確認後再寫入
 */

import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Mail, FileUp, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { useI18n } from '../../i18n';

const NON_AIRLINE_PREFIXES = new Set([
    'IN', 'ON', 'AT', 'TO', 'BY', 'NO', 'NT', 'US', 'JP', 'TW', 'KR', 'PM', 'AM',
    'ID', 'PO', 'ST', 'RD', 'FL', 'RM', 'OK', 'UP', 'OF', 'AS', 'IS', 'IT', 'OR',
]);

export function parseQuickConfirmationText(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return null;
    const pnrMatch = text.match(/(?:PNR|Confirmation(?:\s*(?:No|Code|#))?|確認碼|訂位代號|予約番号)[:：\s#]*([A-Z0-9]{5,12})/i);
    const flightMatches = Array.from(text.matchAll(/\b([A-Z]{2})\s?(\d{2,4})\b/g));
    const validFlightMatch = flightMatches.find((m) => !NON_AIRLINE_PREFIXES.has(m[1]));
    const dateMatches = Array.from(text.matchAll(/(\d{4}[-/]\d{2}[-/]\d{2})/g)).map((m) => m[1].replace(/\//g, '-'));
    const priceMatch = text.match(/(?:Total|合計|金額|Amount)[:：\s]*(TWD|JPY|USD|EUR|KRW|THB|NT\$|¥|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i);

    let currency = 'TWD';
    let cost = 0;
    if (priceMatch) {
        const curRaw = (priceMatch[1] || 'TWD').toUpperCase();
        if (curRaw === '¥' || curRaw === 'JPY') currency = 'JPY';
        else if (curRaw === '$' || curRaw === 'USD') currency = 'USD';
        else if (curRaw === 'NT$' || curRaw === 'TWD') currency = 'TWD';
        else currency = curRaw;
        cost = Number(String(priceMatch[2]).replace(/,/g, '')) || 0;
    }

    const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l.length >= 4 && l.length <= 80) || '';
    const isHotel = Boolean(/hotel|check[- ]?in|check[- ]?out|agoda|booking\.com|rakuten|飯店|住宿|チェックイン/i.test(text));
    const isFlight = Boolean((validFlightMatch && /flight|boarding|airline|airport|機票|航班|航空|出發|抵達/i.test(text)) || (!isHotel && validFlightMatch));

    return {
        type: isFlight ? 'flight' : (isHotel ? 'accommodation' : 'activity'),
        title: firstLine,
        confirmationCode: pnrMatch ? pnrMatch[1].toUpperCase() : '',
        startDate: dateMatches[0] || '',
        endDate: dateMatches[1] || '',
        checkInDate: isHotel ? (dateMatches[0] || '') : '',
        checkOutDate: isHotel ? (dateMatches[1] || '') : '',
        cost,
        currency,
        flightNumber: isFlight && validFlightMatch ? `${validFlightMatch[1]}${validFlightMatch[2]}` : '',
        hotelName: isHotel ? firstLine : '',
        notes: text.slice(0, 260),
    };
}

export function BookingDropzoneModal({ isOpen, onClose, onParsedDraft }) {
    const { t } = useI18n();
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const { dialogProps } = useAccessibleDialog({
        isOpen,
        onClose: () => onCloseRef.current?.(),
    });

    const [rawText, setRawText] = useState('');
    const [dragOver, setDragOver] = useState(false);

    if (!isOpen) return null;

    const handleReadFile = async (file) => {
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            toast.error(t('bookingDrop.fileTooLarge', '檔案超過 5MB 上限'));
            return;
        }
        try {
            const text = await file.text();
            setRawText(text.slice(0, 20000));
            toast.success(t('bookingDrop.fileLoaded', '已讀取確認信內容，請點擊解析預覽'));
        } catch {
            toast.error(t('bookingDrop.fileReadError', '無法讀取此檔案，請直接貼上信件文字'));
        }
    };

    const handleParse = () => {
        const draft = parseQuickConfirmationText(rawText);
        if (!draft) {
            toast.error(t('bookingDrop.emptyText', '請先貼上確認信文字或拖放 .eml / .txt 檔案'));
            return;
        }
        onParsedDraft?.({
            ...draft,
            title: draft.title || t('bookingDrop.defaultTitle', '確認信預訂項目'),
        });
        setRawText('');
        onCloseRef.current?.();
    };

    const modal = (
        <div
            className="fixed inset-0 z-[1040] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
            onClick={() => onCloseRef.current?.()}
        >
            <div
                {...dialogProps}
                aria-label={t('bookingDrop.dialogAria', '確認信快速匯入')}
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl w-full max-w-lg p-5 space-y-4"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                        <span className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300">
                            <Mail className="w-4 h-4" />
                        </span>
                        <div>
                            <h2 className="text-sm font-black">{t('bookingDrop.title', '確認信拖放解析中心')}</h2>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {t('bookingDrop.subtitle', '免綁 Gmail OAuth！支援拖放 .eml / .txt 或貼上訂房／機票信件')}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => onCloseRef.current?.()}
                        aria-label={t('bookingDrop.closeAria', '關閉解析中心')}
                        className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <label
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                        e.preventDefault();
                        setDragOver(false);
                        handleReadFile(e.dataTransfer?.files?.[0]);
                    }}
                    className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-4 cursor-pointer transition text-center ${
                        dragOver
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40'
                            : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:border-indigo-400'
                    }`}
                >
                    <FileUp className="w-6 h-6 text-indigo-500" />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {t('bookingDrop.dropHint', '拖放 .eml / .txt 確認信至此，或點擊選檔')}
                    </span>
                    <input
                        type="file"
                        accept=".eml,.txt,.html,.csv"
                        className="hidden"
                        onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            handleReadFile(f);
                        }}
                    />
                </label>

                <textarea
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    rows={6}
                    placeholder={t('bookingDrop.pastePlaceholder', '或直接貼上航空公司 / Agoda / Booking / Klook 確認信全文...')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />

                <div className="flex justify-end gap-2">
                    <button
                        type="button"
                        onClick={() => onCloseRef.current?.()}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        {t('bookingDrop.cancel', '取消')}
                    </button>
                    <button
                        type="button"
                        onClick={handleParse}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition"
                    >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{t('bookingDrop.parseBtn', '智慧解析並預覽')}</span>
                    </button>
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

export default BookingDropzoneModal;
