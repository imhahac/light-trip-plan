import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WebhookSettingsPanel from '../WebhookSettingsPanel';
import { I18nProvider } from '../../../i18n';

const mockResolveSyncAuthContext = vi.fn();
const mockIsEffectivelyOffline = vi.fn();

vi.mock('../../../services/auth/teamAuthService', () => ({
    resolveSyncAuthContext: () => mockResolveSyncAuthContext(),
}));

vi.mock('../../../services/sync/offlineModeService', () => ({
    isEffectivelyOffline: () => mockIsEffectivelyOffline(),
}));

vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    },
}));

function renderPanel(activeTrip = { syncChannel: 'tokyo-2026' }) {
    return render(
        <I18nProvider>
            <WebhookSettingsPanel activeTrip={activeTrip} />
        </I18nProvider>
    );
}

describe('WebhookSettingsPanel', () => {
    const origFetch = global.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        mockIsEffectivelyOffline.mockReturnValue(false);
        mockResolveSyncAuthContext.mockReturnValue({
            endpointUrl: 'https://api.test',
            apiToken: 'tok_admin',
            hasAuth: true,
        });
    });

    afterEach(() => {
        global.fetch = origFetch;
    });

    it('renders setup prompt when channel or auth is missing', () => {
        mockResolveSyncAuthContext.mockReturnValue({ endpointUrl: '', apiToken: '', hasAuth: false });
        renderPanel({ syncChannel: '' });
        expect(screen.getByText('請先為此旅程綁定雲端頻道並完成認證')).toBeTruthy();
    });

    it('loads webhooks, rejects http://, creates https://, tests, and deletes', async () => {
        const fetchMock = vi.fn(async (url, init = {}) => {
            if (!init.method || init.method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        webhooks: [
                            {
                                id: 'wh_existing',
                                provider: 'discord',
                                url: 'https://discord.com/api/webhooks/1/abc',
                                hasSecret: true,
                                events: ['trip.updated'],
                                lastStatus: 204,
                            },
                        ],
                    }),
                };
            }
            if (init.method === 'POST' && String(url).endsWith('/webhooks')) {
                return {
                    ok: true,
                    json: async () => ({
                        webhook: {
                            id: 'wh_new',
                            provider: 'json',
                            url: 'https://hooks.example.com/ltp',
                            hasSecret: false,
                            events: ['trip.updated', 'expense.added'],
                            lastStatus: null,
                        },
                    }),
                };
            }
            if (init.method === 'POST' && String(url).endsWith('/test')) {
                return {
                    ok: true,
                    json: async () => ({ ok: true, status: 204 }),
                };
            }
            if (init.method === 'DELETE') {
                return { ok: true, json: async () => ({ success: true }) };
            }
            return { ok: false, status: 500, json: async () => ({}) };
        });
        global.fetch = fetchMock;

        renderPanel();

        // Loaded existing webhook with HMAC badge & HTTP 204
        await waitFor(() => {
            expect(screen.getByText('https://discord.com/api/webhooks/1/abc')).toBeTruthy();
        });
        expect(screen.getByText('HMAC')).toBeTruthy();
        expect(screen.getByText('HTTP 204')).toBeTruthy();

        // Reject http:// client-side (no extra POST)
        const urlInput = screen.getByPlaceholderText('https://discord.com/api/webhooks/...');
        const callsBefore = fetchMock.mock.calls.length;
        fireEvent.change(urlInput, { target: { value: 'http://insecure.example.com/hook' } });
        fireEvent.submit(urlInput.closest('form'));
        expect(fetchMock.mock.calls.length).toBe(callsBefore);

        // Add valid https:// webhook
        fireEvent.change(urlInput, { target: { value: 'https://hooks.example.com/ltp' } });
        fireEvent.submit(urlInput.closest('form'));
        await waitFor(() => {
            expect(screen.getByText('https://hooks.example.com/ltp')).toBeTruthy();
        });

        // Test existing webhook
        const testButtons = screen.getAllByRole('button', { name: '測試' });
        fireEvent.click(testButtons[0]);
        await waitFor(() => {
            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining('/webhooks/wh_new/test'),
                expect.objectContaining({ method: 'POST' })
            );
        });

        // Delete webhook
        const delButtons = screen.getAllByLabelText('刪除 Webhook');
        fireEvent.click(delButtons[0]);
        await waitFor(() => {
            expect(screen.queryByText('https://hooks.example.com/ltp')).toBeNull();
        });
    });

    it('blocks mutations when offline', async () => {
        mockIsEffectivelyOffline.mockReturnValue(true);
        const fetchMock = vi.fn();
        global.fetch = fetchMock;

        renderPanel();
        const urlInput = screen.getByPlaceholderText('https://discord.com/api/webhooks/...');
        fireEvent.change(urlInput, { target: { value: 'https://hooks.example.com/offline' } });
        fireEvent.submit(urlInput.closest('form'));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('supports unified LINE Official Bot Push with custom group ID without URL or HMAC fields', async () => {
        const groupId = 'C0123456789abcdef0123456789abcdef';
        const fetchMock = vi.fn(async (url, init = {}) => {
            if (!init.method || init.method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        lineConfigured: true,
                        lineDefaultUserConfigured: true,
                        webhooks: [],
                    }),
                };
            }
            if (init.method === 'POST' && String(url).endsWith('/webhooks')) {
                const payload = JSON.parse(init.body);
                return {
                    ok: true,
                    json: async () => ({
                        webhook: {
                            id: 'wh_line_1',
                            provider: 'line',
                            url: `line://${payload.lineTarget}`,
                            lineTarget: payload.lineTarget,
                            hasSecret: false,
                            events: payload.events,
                            lastStatus: null,
                        },
                    }),
                };
            }
            if (init.method === 'POST' && String(url).endsWith('/test')) {
                return { ok: true, json: async () => ({ ok: true, status: 200, provider: 'line' }) };
            }
            return { ok: true, json: async () => ({}) };
        });
        global.fetch = fetchMock;

        renderPanel();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());

        fireEvent.change(screen.getByLabelText('Webhook 格式'), { target: { value: 'line' } });
        expect(screen.queryByPlaceholderText('https://discord.com/api/webhooks/...')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: '指定群組 / 個人 ID' }));
        const targetInput = screen.getByPlaceholderText(/輸入 LINE 群組 ID/);
        fireEvent.change(targetInput, { target: { value: groupId } });
        fireEvent.submit(targetInput.closest('form'));

        await waitFor(() => {
            expect(screen.getByText('LINE Bot')).toBeTruthy();
            expect(screen.getByText(`ID: ${groupId}`)).toBeTruthy();
        });

        fireEvent.click(screen.getByRole('button', { name: '測試' }));
        await waitFor(() => {
            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining('/webhooks/wh_line_1/test'),
                expect.objectContaining({ method: 'POST' })
            );
        });
    });
});
