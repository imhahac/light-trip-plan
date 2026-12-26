/**
 * QuickHelpModal.jsx
 * Built-in searchable offline Quick Help Center (opened from "?" in the top header).
 */
import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, Search, X, Keyboard } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useAccessibleDialog } from '../common/AccessibleModal';

const HELP_GUIDES = [
    {
        id: 'shortcuts',
        category: '規劃與捷徑',
        title: '全域快捷鍵（⌘K 快速跳轉、⌘J AI 助手、Undo / Redo）',
        body: '隨時按 Cmd+K (Windows 為 Ctrl+K) 開啟快速跳轉面板搜尋旅程、景點與分頁；按 Cmd+J 喚起 AI 規劃助手；調整景點後按 Ctrl+Z 復原、Ctrl+Shift+Z 重做。按 ? 可隨時開啟本說明中心。',
    },
    {
        id: 'map',
        category: '地圖與戶外',
        title: '3D 地形、周邊探索與 GPX 海拔剖面',
        body: '地圖上方工具列可快速探索景點／美食／超商，點擊「圖層」可切換底圖樣式、3D 地形、聚合標記、縮圖標記與全行程總覽。支援匯入 GPX 戶外軌跡檢視距離與總爬升。',
    },
    {
        id: 'transit',
        category: '交通與導航',
        title: '大眾運輸轉乘、7 款導航 App 與公路旅行模式',
        body: '每日時間軸支援查詢大眾運輸轉乘路線（無即時資料時可一鍵開啟 Google Maps）；每個景點可開啟 7 款導航 App；開啟「公路旅行」模式可自動計算行車 ETA 與超時警示。',
    },
    {
        id: 'booking',
        category: '預訂與財務',
        title: '憑證自動匯入、連動費用與 AI 收據掃描',
        body: '上傳 EML / PDF / PKPass 後會先進入審核視窗確認金額並同步建立連動消費。財務中心支援多人共同墊付、結算歷史日誌，並支援 AI 收據拍照自動填表。',
    },
    {
        id: 'offline',
        category: '離線與協作',
        title: '離線隨身模式、細粒度公開分享與旅伴共筆',
        body: '頂部列可隨時切換離線模式；分享設定可獨立勾選要公開的區塊（未勾選資料絕不外洩）；行程內的「旅伴共筆」支援共用筆記、連結、投票與行前討論。',
    },
    {
        id: 'sync',
        category: '同步與安全',
        title: 'Google Drive 完整備份與多裝置安全同步',
        body: '支援完整雲端備份、離線變更自動補送與限權分享金鑰，保障多裝置同時編輯不遺失資料。',
    },
];

export default function QuickHelpModal({ isOpen, onClose }) {
    const { t } = useI18n();
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const [query, setQuery] = useState('');

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return HELP_GUIDES;
        return HELP_GUIDES.filter(
            (g) => g.title.toLowerCase().includes(q) || g.body.toLowerCase().includes(q) || g.category.toLowerCase().includes(q)
        );
    }, [query]);

    if (!isOpen) return null;

    const content = (
        <div className="fixed inset-0 z-[85] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
            <div
                {...dialogProps}
                aria-label={t('help.title', '離線快捷說明中心')}
                className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] flex flex-col shadow-2xl border border-slate-200 text-slate-800 overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                    <h3 className="font-extrabold text-sm flex items-center gap-2">
                        <HelpCircle className="w-4 h-4 text-indigo-600" />
                        <span>{t('help.title', 'Light Trip Plan 快速上手指南 (離線可用)')}</span>
                    </h3>
                    <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="p-3 border-b border-slate-100 bg-slate-50">
                    <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={t('help.searchPlaceholder', '搜尋指南（例：GPX、離線、分帳、收據、子金鑰）...')}
                            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:border-indigo-500"
                        />
                    </div>
                </div>

                <div className="p-4 overflow-y-auto space-y-3 flex-1">
                    {filtered.length === 0 ? (
                        <p className="text-xs text-slate-400 text-center py-6">找不到符合「{query}」的說明項目</p>
                    ) : (
                        filtered.map((g) => (
                            <div key={g.id} className="p-3 rounded-xl border border-slate-200/80 bg-slate-50/50 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-extrabold text-xs text-slate-900">{g.title}</span>
                                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-bold shrink-0">
                                        {g.category}
                                    </span>
                                </div>
                                <p className="text-xs text-slate-600 leading-relaxed">{g.body}</p>
                            </div>
                        ))
                    )}

                    <div className="p-3 rounded-xl bg-slate-900 text-slate-200 text-[11px] space-y-1">
                        <div className="font-bold text-white flex items-center gap-1.5">
                            <Keyboard className="w-3.5 h-3.5 text-indigo-400" /> 常用快捷鍵
                        </div>
                        <div className="flex flex-wrap gap-3 text-slate-300">
                            <span><kbd className="px-1.5 py-0.5 bg-slate-700 rounded font-mono">Ctrl/Cmd + Z</kbd> 復原行程編輯</span>
                            <span><kbd className="px-1.5 py-0.5 bg-slate-700 rounded font-mono">Ctrl/Cmd + Shift + Z</kbd> 重做</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' && document.body ? createPortal(content, document.body) : content;
}
