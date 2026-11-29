/**
 * TaxiCardModal.jsx
 * 「給計程車司機／飯店櫃檯看」高對比全螢幕大字地址卡。
 * 在國外搭車或問路時，一鍵放大顯示地點名稱、當地地址與訂房確認號。
 */
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Copy, MapPin, Hash, Car } from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';

export function TaxiCardModal({ isOpen, onClose, title, address, confirmationNo, subtitle }) {
    useEffect(() => {
        if (!isOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') onClose?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const modal = (
        <div
            className="fixed inset-0 z-[1000] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-150"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label="計程車大字地址卡"
        >
            <div
                className="bg-white text-slate-950 rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl border-4 border-amber-400 relative"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-3 mb-5 pb-3 border-b border-slate-200">
                    <div className="flex items-center gap-2 text-amber-600 font-black text-sm">
                        <Car className="w-5 h-5" />
                        <span>出示給司機 / 櫃檯 · Show to Driver / Staff</span>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition"
                        aria-label="關閉大字卡"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="space-y-5">
                    <div>
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
                            目的地 / Destination
                        </div>
                        <h2 className="text-2xl sm:text-4xl font-black text-slate-950 leading-tight break-words">
                            {title || '未命名地點'}
                        </h2>
                        {subtitle && (
                            <p className="text-sm font-semibold text-slate-500 mt-1">{subtitle}</p>
                        )}
                    </div>

                    {address && (
                        <div className="bg-slate-50 rounded-2xl p-4 sm:p-5 border-2 border-slate-200">
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                    <MapPin className="w-3.5 h-3.5 text-rose-500" />
                                    地址 / Address
                                </span>
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(address, '地址')}
                                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-600 flex items-center gap-1 transition"
                                >
                                    <Copy className="w-3.5 h-3.5" />
                                    複製地址
                                </button>
                            </div>
                            <p className="text-xl sm:text-3xl font-extrabold text-slate-900 leading-snug break-words select-all">
                                {address}
                            </p>
                        </div>
                    )}

                    {confirmationNo && (
                        <div className="bg-indigo-50 rounded-2xl p-4 border border-indigo-200 flex items-center justify-between gap-3 flex-wrap">
                            <div>
                                <div className="text-xs font-bold text-indigo-500 flex items-center gap-1">
                                    <Hash className="w-3.5 h-3.5" />
                                    訂房確認號 / Confirmation No.
                                </div>
                                <div className="text-2xl sm:text-3xl font-mono font-black text-indigo-950 tracking-wider mt-0.5 select-all">
                                    {confirmationNo}
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => copyToClipboard(confirmationNo, '確認號')}
                                className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 transition"
                            >
                                <Copy className="w-3.5 h-3.5" />
                                複製確認號
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );

    if (typeof document !== 'undefined' && document.body) {
        return createPortal(modal, document.body);
    }
    return modal;
}
