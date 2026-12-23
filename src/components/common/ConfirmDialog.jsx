/**
 * ConfirmDialog.jsx
 * WCAG 2.1 AA 無障礙確認視窗（取代原生阻塞式 window.confirm()），支援深淺色模式與鍵盤 Esc 取消。
 */
import React, { useState, useCallback } from 'react';
import AccessibleModal from './AccessibleModal';
import { useI18n } from '../../i18n';

export default function ConfirmDialog({
    isOpen,
    title,
    message = '',
    confirmLabel,
    cancelLabel,
    danger = false,
    onConfirm,
    onCancel,
}) {
    const i18n = useI18n?.() || null;
    const t = i18n?.t;
    const resolvedTitle = title || (t ? t('common.confirmTitle', '確認操作') : '確認操作');
    const resolvedConfirm = confirmLabel || (t ? t('common.confirm', '確認') : '確認');
    const resolvedCancel = cancelLabel || (t ? t('common.cancel', '取消') : '取消');
    return (
        <AccessibleModal
            isOpen={isOpen}
            onClose={onCancel}
            ariaLabel={resolvedTitle}
            maxWidthClass="max-w-sm"
        >
            <div className="p-5 space-y-4">
                <div className="space-y-1.5">
                    <h3 className="text-base font-black text-slate-900 dark:text-white">{resolvedTitle}</h3>
                    {message && (
                        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 whitespace-pre-line">
                            {message}
                        </p>
                    )}
                </div>
                <div className="flex items-center justify-end gap-2">
                    <button
                        type="button"
                        onClick={onCancel}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        {resolvedCancel}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        className={`min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-extrabold text-white transition ${
                            danger
                                ? 'bg-rose-600 hover:bg-rose-500'
                                : 'bg-indigo-600 hover:bg-indigo-500'
                        }`}
                    >
                        {resolvedConfirm}
                    </button>
                </div>
            </div>
        </AccessibleModal>
    );
}

/**
 * 便利 Hook：以 Promise 取代原生阻塞對話框
 */
export function useConfirmDialog() {
    const [state, setState] = useState(null);

    const requestConfirm = useCallback((options = {}) => (
        new Promise((resolve) => {
            setState({
                title: options.title,
                message: options.message || '',
                confirmLabel: options.confirmLabel,
                cancelLabel: options.cancelLabel,
                danger: Boolean(options.danger),
                resolve,
            });
        })
    ), []);

    const handleConfirm = useCallback(() => {
        setState((prev) => {
            prev?.resolve?.(true);
            return null;
        });
    }, []);

    const handleCancel = useCallback(() => {
        setState((prev) => {
            prev?.resolve?.(false);
            return null;
        });
    }, []);

    const ConfirmDialogElement = (
        <ConfirmDialog
            isOpen={Boolean(state)}
            title={state?.title}
            message={state?.message}
            confirmLabel={state?.confirmLabel}
            cancelLabel={state?.cancelLabel}
            danger={state?.danger}
            onConfirm={handleConfirm}
            onCancel={handleCancel}
        />
    );

    return { confirm: requestConfirm, ConfirmDialogElement };
}
