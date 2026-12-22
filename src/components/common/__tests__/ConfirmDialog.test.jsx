/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useConfirmDialog } from '../ConfirmDialog';

function Harness({ onResult }) {
    const { confirm, ConfirmDialogElement } = useConfirmDialog();
    return (
        <div>
            <button
                type="button"
                onClick={async () => {
                    const ok = await confirm({
                        title: '刪除行程',
                        message: '確定要刪除此行程嗎？',
                        confirmLabel: '確定刪除',
                        danger: true,
                    });
                    onResult(ok);
                }}
            >
                開啟確認
            </button>
            {ConfirmDialogElement}
        </div>
    );
}

describe('ConfirmDialog & useConfirmDialog', () => {
    it('resolves true on confirm and false on cancel', async () => {
        const results = [];
        render(<Harness onResult={(r) => results.push(r)} />);

        fireEvent.click(screen.getByText('開啟確認'));
        expect(screen.getByText('確定要刪除此行程嗎？')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
        await waitFor(() => expect(results).toEqual([true]));

        fireEvent.click(screen.getByText('開啟確認'));
        fireEvent.click(screen.getByRole('button', { name: '取消' }));
        await waitFor(() => expect(results).toEqual([true, false]));
    });
});
