/**
 * AccessibleModal.jsx
 * WCAG 2.1 AA 共用無障礙對話框 Hook 與容器元件：
 * - role="dialog" + aria-modal="true" + aria-labelledby
 * - 按下 Escape 鍵自動關閉
 * - 關閉時自動將鍵盤焦點還原至原本觸發元件
 * - Tab / Shift+Tab 焦點循環鎖定（Focus Trap）
 */
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ');

// 全域引用計數器：確保巢狀 Modal 關閉時不會提早解鎖 body 捲動（RM-05）
let activeDialogLockCount = 0;
let previousBodyOverflow = '';

/**
 * 供既有 Modal / Drawer 快速接入 WCAG 2.1 AA 鍵盤行為（Escape 關閉 + 焦點還原 + Focus Trap + 背景捲動鎖）
 * @param {{ isOpen: boolean, onClose?: Function, trapFocus?: boolean, lockBodyScroll?: boolean }} options
 */
export function useAccessibleDialog({ isOpen, onClose, trapFocus = true, lockBodyScroll = true }) {
    const dialogRef = useRef(null);
    const prevFocusRef = useRef(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        if (!isOpen) return undefined;
        prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        if (lockBodyScroll && typeof document !== 'undefined' && document.body) {
            if (activeDialogLockCount === 0) {
                previousBodyOverflow = document.body.style.overflow;
                document.body.style.overflow = 'hidden';
            }
            activeDialogLockCount += 1;
        }

        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onCloseRef.current?.();
                return;
            }
            if (trapFocus && e.key === 'Tab' && dialogRef.current) {
                const nodes = Array.from(dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR));
                if (nodes.length === 0) return;
                const first = nodes[0];
                const last = nodes[nodes.length - 1];
                if (e.shiftKey) {
                    if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
                        e.preventDefault();
                        last.focus();
                    }
                } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            if (lockBodyScroll && typeof document !== 'undefined' && document.body) {
                activeDialogLockCount = Math.max(0, activeDialogLockCount - 1);
                if (activeDialogLockCount === 0) {
                    document.body.style.overflow = previousBodyOverflow;
                }
            }
            const prev = prevFocusRef.current;
            if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
                try { prev.focus(); } catch { /* ignore */ }
            }
        };
    }, [isOpen, trapFocus, lockBodyScroll]);

    return {
        dialogRef,
        dialogProps: {
            ref: dialogRef,
            role: 'dialog',
            'aria-modal': 'true',
        },
    };
}

export default function AccessibleModal({
    isOpen,
    onClose,
    labelledBy,
    ariaLabel,
    maxWidthClass = 'max-w-xl',
    zIndexClass = 'z-[80]',
    children,
}) {
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    return createPortal(
        <div
            className={`fixed inset-0 bg-slate-900/60 backdrop-blur-xs ${zIndexClass} flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain`}
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose?.();
            }}
        >
            <div
                {...dialogProps}
                aria-labelledby={labelledBy}
                aria-label={!labelledBy ? ariaLabel : undefined}
                className={`bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-3xl sm:rounded-2xl ${maxWidthClass} w-full max-h-[92dvh] sm:max-h-[90vh] pb-safe sm:pb-0 flex flex-col shadow-2xl overflow-hidden text-slate-800 dark:text-slate-100`}
            >
                <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0" aria-hidden="true">
                    <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600" />
                </div>
                {children}
            </div>
        </div>,
        document.body
    );
}
