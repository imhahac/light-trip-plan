import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PublicTemplateMarketPanel from '../PublicTemplateMarketPanel';
import { I18nProvider } from '../../../i18n';
import { STORAGE_KEYS } from '../../../constants/storageKeys';

const mockResolveSyncAuthContext = vi.fn();
const mockIsEffectivelyOffline = vi.fn();

vi.mock('../../../services/auth/teamAuthService', () => ({
    resolveSyncAuthContext: () => mockResolveSyncAuthContext(),
}));

vi.mock('../../../services/sync/offlineModeService', () => ({
    isEffectivelyOffline: () => mockIsEffectivelyOffline(),
}));

vi.mock('../../../services/db', () => ({
    placeItemRepo: { getByTrip: vi.fn().mockResolvedValue([]) },
}));

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function renderPanel(props = {}) {
    return render(
        <I18nProvider>
            <PublicTemplateMarketPanel {...props} />
        </I18nProvider>
    );
}

describe('PublicTemplateMarketPanel', () => {
    const origFetch = global.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.setItem(STORAGE_KEYS.LOCALE, 'zh-TW');
        mockIsEffectivelyOffline.mockReturnValue(false);
        mockResolveSyncAuthContext.mockReturnValue({
            endpointUrl: 'https://api.test',
            apiToken: 'tok_user',
            hasAuth: true,
        });
    });

    afterEach(() => {
        global.fetch = origFetch;
        window.localStorage.removeItem(STORAGE_KEYS.LOCALE);
    });

    it('shows delete button only when canDelete === true and posts /clone with optimistic count', async () => {
        const fetchMock = vi.fn(async (url, init = {}) => {
            if (init.method === 'POST' && String(url).includes('/clone')) {
                return { ok: true, json: async () => ({ success: true, cloneCount: 5 }) };
            }
            return {
                ok: true,
                json: async () => ({
                    templates: [
                        {
                            id: 'tpl_owned',
                            title: '我的東京私房路線',
                            destination: '東京',
                            region: 'japan',
                            season: 'winter',
                            days: 4,
                            tags: [],
                            cloneCount: 2,
                            canDelete: true,
                            payload: { trip: { title: '我的東京私房路線' }, days: [] },
                        },
                        {
                            id: 'tpl_other',
                            title: '他人京都賞楓路線',
                            destination: '京都',
                            region: 'japan',
                            season: 'autumn',
                            days: 5,
                            tags: [],
                            cloneCount: 0,
                            canDelete: false,
                            payload: { trip: { title: '他人京都賞楓路線' }, days: [] },
                        },
                    ],
                }),
            };
        });
        global.fetch = fetchMock;

        const onApply = vi.fn();
        renderPanel({ onApplyTemplateJson: onApply });

        await waitFor(() => {
            expect(screen.getByText('我的東京私房路線')).toBeTruthy();
            expect(screen.getByText('他人京都賞楓路線')).toBeTruthy();
        });

        // GET includes Authorization header and credentials
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok_user');
        expect(fetchMock.mock.calls[0][1].credentials).toBe('include');

        // Only 1 delete icon rendered (for tpl_owned, NOT tpl_other)
        expect(screen.getAllByLabelText('下架範本')).toHaveLength(1);

        // Clone community template triggers onApply + POST /clone + updates cloneCount
        const cloneBtns = screen.getAllByRole('button', { name: /套用匯入/ });
        fireEvent.click(cloneBtns[0]);
        expect(onApply).toHaveBeenCalledTimes(1);
        await waitFor(() => {
            expect(fetchMock).toHaveBeenCalledWith(
                'https://api.test/api/v1/templates/tpl_owned/clone',
                { method: 'POST' }
            );
            expect(screen.getByText(/已套用 5 次/)).toBeTruthy();
        });
    });

    it('renders official templates cleanly in en and ja locales without hardcoded 天', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ templates: [] }) });

        window.localStorage.setItem(STORAGE_KEYS.LOCALE, 'en');
        const { unmount } = renderPanel();
        await waitFor(() => {
            expect(screen.getAllByText(/days/).length).toBeGreaterThan(0);
        });
        expect(screen.queryByText(/· \d+ 天/)).toBeNull();
        unmount();

        window.localStorage.setItem(STORAGE_KEYS.LOCALE, 'ja');
        renderPanel();
        await waitFor(() => {
            expect(screen.getByText('公開ルートテンプレート市場')).toBeTruthy();
        });
        expect(screen.getAllByText(/· \d+ 日/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/· \d+ 天/)).toBeNull();
    });
});
