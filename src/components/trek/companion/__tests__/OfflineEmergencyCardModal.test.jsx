/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import OfflineEmergencyCardModal from '../OfflineEmergencyCardModal';

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

describe('OfflineEmergencyCardModal', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('infers emergency hotlines per trip country and updates when switching trips', () => {
        const { rerender } = render(
            <OfflineEmergencyCardModal isOpen onClose={vi.fn()} activeTrip={{ id: 't1', title: '2026 東京自由行' }} />
        );
        expect(screen.getByText('110')).toBeTruthy();
        expect(screen.getByText('+818010097179')).toBeTruthy();

        rerender(
            <OfflineEmergencyCardModal isOpen onClose={vi.fn()} activeTrip={{ id: 't2', title: '首爾美食之旅' }} />
        );
        expect(screen.getByText('112')).toBeTruthy();
        expect(screen.getByText('1330')).toBeTruthy();
    });

    it('sanitizes tel: links and persists local-only insurance vault', () => {
        render(
            <OfflineEmergencyCardModal isOpen onClose={vi.fn()} activeTrip={{ id: 't1', title: 'Tokyo' }} />
        );

        fireEvent.change(screen.getByPlaceholderText(/保單號碼/), { target: { value: 'POL-999' } });
        fireEvent.change(screen.getByPlaceholderText(/24h 海外急難救助專線/), { target: { value: '+886 2-2755-1234 abc' } });
        fireEvent.change(screen.getByPlaceholderText(/緊急聯絡人電話/), { target: { value: '0912 345 678' } });
        fireEvent.change(screen.getByPlaceholderText(/信用卡掛失專線/), { target: { value: '0800-000-999' } });

        const dialLinks = screen.getAllByRole('link', { name: /撥打/i });
        expect(dialLinks.some((a) => a.getAttribute('href') === 'tel:+8862-2755-1234')).toBe(true);
        expect(dialLinks.some((a) => a.getAttribute('href') === 'tel:0800-000-999')).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: /儲存離線緊急小卡/i }));
        const saved = JSON.parse(localStorage.getItem('ltp-emergency-card-vault') || '{}');
        expect(saved.policyNumber).toBe('POL-999');
    });
});
