/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamAuthModal from '../TeamAuthModal';

const mockListInviteCodes = vi.fn();
const mockCreateInviteCode = vi.fn();
const mockGetStoredApiSyncConfig = vi.fn();

vi.mock('@react-oauth/google', () => ({
    GoogleLogin: () => <button type="button">MockGoogleLogin</button>,
}));

vi.mock('../../../i18n', () => ({
    useI18n: () => ({
        t: (key) => key,
        lang: 'zh-TW',
    }),
}));

vi.mock('../../../contexts/TrekContext', () => ({
    useTrek: () => ({
        activeTrip: { id: 'trip-1', syncChannel: 'tokyo-2026' },
    }),
}));

const mockAcceptTripInvite = vi.fn();

vi.mock('../../../services/api/ingestApiService', () => ({
    getStoredApiSyncConfig: () => mockGetStoredApiSyncConfig(),
    getLastSyncedRevision: () => 0,
}));

vi.mock('../../../services/auth/teamAuthService', () => ({
    resolveTeamApiBaseUrl: () => 'https://trip-api.imcloud.dev',
    fetchTeamAuthMe: vi.fn(),
    loginWithGoogleIdToken: vi.fn(),
    requestEmailMagicLink: vi.fn(),
    verifyEmailMagicLink: vi.fn(),
    logoutTeamSession: vi.fn().mockResolvedValue({ success: true }),
    listInviteCodes: (...args) => mockListInviteCodes(...args),
    createInviteCode: (...args) => mockCreateInviteCode(...args),
    revokeInviteCode: vi.fn(),
    listTripMembers: vi.fn().mockResolvedValue([]),
    upsertTripMember: vi.fn(),
    removeTripMember: vi.fn(),
    buildInviteLinkUrl: (code, ch) => `https://trip.imcloud.dev/?invite=${code}&ch=${ch || ''}`,
    acceptTripInvite: (...args) => mockAcceptTripInvite(...args),
}));

describe('TeamAuthModal 401 Invite Management Regression Tests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetStoredApiSyncConfig.mockReturnValue({
            endpointUrl: 'https://trip-api.imcloud.dev',
            apiToken: 'ltp_sk_subkey_should_not_prefill',
            channel: 'tokyo-2026',
        });
    });

    it('does NOT pre-fill ltp_sk_ sub-keys or fire 401 requests on every keystroke while typing Master Token', async () => {
        mockListInviteCodes.mockResolvedValue([
            { code: 'LTP-TOKYO26', max_uses: 10, used_count: 1, revoked: 0 },
        ]);

        render(
            <TeamAuthModal
                isOpen={true}
                onClose={vi.fn()}
                teamUser={null}
                onTeamUserChange={vi.fn()}
            />
        );

        // 切換至「邀請碼管理」分頁
        fireEvent.click(screen.getByText('teamAuth.tabInvites'));

        const tokenInput = screen.getByPlaceholderText('teamAuth.adminTokenPlaceholder');
        // 不應自動預填 ltp_sk_ 子金鑰，也不應一進分頁就自動發送請求
        expect(tokenInput.value).toBe('');
        expect(tokenInput.getAttribute('autocomplete')).toBe('new-password');
        expect(mockListInviteCodes).not.toHaveBeenCalled();

        // 逐字輸入 Master Token（含前後空白），過程中絕不能觸發任何 API 請求
        fireEvent.change(tokenInput, { target: { value: 'm' } });
        fireEvent.change(tokenInput, { target: { value: 'my_master' } });
        fireEvent.change(tokenInput, { target: { value: '  my_master_secret_token  ' } });
        expect(mockListInviteCodes).not.toHaveBeenCalled();

        // 點擊「載入」後才發送 1 次請求，且自動 trim 空白
        fireEvent.click(screen.getByText('teamAuth.loadBtn'));
        await waitFor(() => {
            expect(mockListInviteCodes).toHaveBeenCalledTimes(1);
        });
        expect(mockListInviteCodes).toHaveBeenCalledWith({
            endpointUrl: 'https://trip-api.imcloud.dev',
            adminToken: 'my_master_secret_token',
        });
        expect(await screen.findByText('LTP-TOKYO26')).toBeTruthy();
    });

    it('shows troubleshooting hint and clears stale invites on 401, and resets plaintext toggle on close', async () => {
        // 先成功載入一筆邀請碼，再模擬 401 失敗應清空舊清單並顯示排錯提示
        mockListInviteCodes
            .mockResolvedValueOnce([{ code: 'LTP-OLD1', max_uses: 5, used_count: 0, revoked: 0 }])
            .mockRejectedValueOnce(new Error('未授權存取 (401 Unauthorized)：無效或已撤銷的 API 金鑰'));

        const { rerender } = render(
            <TeamAuthModal
                isOpen={true}
                onClose={vi.fn()}
                teamUser={null}
                onTeamUserChange={vi.fn()}
            />
        );

        fireEvent.click(screen.getByText('teamAuth.tabInvites'));
        const tokenInput = screen.getByPlaceholderText('teamAuth.adminTokenPlaceholder');

        // 顯示明文切換
        expect(tokenInput.type).toBe('password');
        fireEvent.click(screen.getByLabelText('顯示金鑰'));
        expect(tokenInput.type).toBe('text');

        // 先載入成功
        fireEvent.change(tokenInput, { target: { value: 'good_master_token' } });
        fireEvent.click(screen.getByText('teamAuth.loadBtn'));
        expect(await screen.findByText('LTP-OLD1')).toBeTruthy();

        // 改輸入錯誤金鑰並按 Enter 觸發 401
        fireEvent.change(tokenInput, { target: { value: 'wrong_token' } });
        fireEvent.keyDown(tokenInput, { key: 'Enter' });

        await waitFor(() => {
            expect(screen.getByText(/請確認輸入的是 Cloudflare Worker 的 Master API_SECRET_TOKEN/)).toBeTruthy();
        });
        expect(screen.queryByText('LTP-OLD1')).toBeNull();

        // 關閉並重新開啟彈窗，明文切換應自動重設回 password
        rerender(
            <TeamAuthModal
                isOpen={false}
                onClose={vi.fn()}
                teamUser={null}
                onTeamUserChange={vi.fn()}
            />
        );
        rerender(
            <TeamAuthModal
                isOpen={true}
                onClose={vi.fn()}
                teamUser={null}
                onTeamUserChange={vi.fn()}
            />
        );
        const reopenedInput = screen.getByPlaceholderText('teamAuth.adminTokenPlaceholder');
        expect(reopenedInput.type).toBe('password');
    });

    it('does NOT pre-fill 3-part User JWT stored in apiToken', () => {
        mockGetStoredApiSyncConfig.mockReturnValue({
            endpointUrl: 'https://trip-api.imcloud.dev',
            apiToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSJ9.signature',
            channel: 'tokyo-2026',
        });

        render(
            <TeamAuthModal
                isOpen={true}
                onClose={vi.fn()}
                teamUser={null}
                onTeamUserChange={vi.fn()}
            />
        );

        fireEvent.click(screen.getByText('teamAuth.tabInvites'));
        const tokenInput = screen.getByPlaceholderText('teamAuth.adminTokenPlaceholder');
        expect(tokenInput.value).toBe('');
    });

    it('shows 1-click pending invite redemption button when already logged in with initialInviteCode', async () => {
        mockAcceptTripInvite.mockResolvedValue({ success: true, channel: 'tokyo-2026', role: 'editor' });
        const onClose = vi.fn();
        render(
            <TeamAuthModal
                isOpen={true}
                onClose={onClose}
                teamUser={{ id: 'usr_1', email: 'friend@test.dev', displayName: 'Friend', role: 'user' }}
                onTeamUserChange={vi.fn()}
                initialInviteCode="LTP-JOIN99"
                initialInviteChannel="tokyo-2026"
            />
        );

        const redeemBtn = screen.getByText(/立即兌換邀請碼並加入「tokyo-2026」/);
        fireEvent.click(redeemBtn);
        await waitFor(() => {
            expect(mockAcceptTripInvite).toHaveBeenCalledWith({
                inviteCode: 'LTP-JOIN99',
                endpointUrl: 'https://trip-api.imcloud.dev',
            });
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
