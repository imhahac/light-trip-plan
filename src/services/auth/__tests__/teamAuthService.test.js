import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    loginWithGoogleIdToken,
    requestEmailMagicLink,
    verifyEmailMagicLink,
    fetchTeamAuthMe,
    logoutTeamSession,
    createInviteCode,
    listInviteCodes,
    revokeInviteCode,
    upsertTripMember,
    listTripMembers,
    removeTripMember,
    getStoredTeamJwt,
    getStoredTeamUser,
    clearStoredTeamSession,
} from '../teamAuthService';

describe('teamAuthService (v4.0 Multi-Tenant Auth & RBAC)', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        clearStoredTeamSession();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('sends Google ID token + inviteCode with credentials:include and stores session', async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                accessToken: 'jwt.mock.token',
                user: { id: 'usr_1', email: 'alice@example.com', displayName: 'Alice', role: 'user' },
            }),
        });

        const res = await loginWithGoogleIdToken({
            idToken: 'google.id.token',
            inviteCode: 'LTP-TOKYO26',
            endpointUrl: 'https://trip-api.imcloud.dev/',
        });

        expect(res.user.email).toBe('alice@example.com');
        expect(getStoredTeamJwt()).toBe('jwt.mock.token');
        expect(getStoredTeamUser()?.displayName).toBe('Alice');
        expect(globalThis.fetch).toHaveBeenCalledWith(
            'https://trip-api.imcloud.dev/api/v1/auth/google',
            expect.objectContaining({
                method: 'POST',
                credentials: 'include',
                body: JSON.stringify({ idToken: 'google.id.token', inviteCode: 'LTP-TOKYO26' }),
            })
        );
    });

    it('requests and verifies Email Magic Link and clears session on logout', async () => {
        globalThis.fetch = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, message: '登入連結已寄出' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    accessToken: 'jwt.magic.token',
                    user: { id: 'usr_2', email: 'bob@example.com', displayName: 'bob', role: 'user' },
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true }),
            });

        const sent = await requestEmailMagicLink({
            email: 'Bob@Example.com',
            inviteCode: 'LTP-1234',
            endpointUrl: 'https://trip-api.imcloud.dev',
        });
        expect(sent.success).toBe(true);

        const verified = await verifyEmailMagicLink({
            token: 'mlk_testtoken123',
            endpointUrl: 'https://trip-api.imcloud.dev',
        });
        expect(verified.user.email).toBe('bob@example.com');
        expect(getStoredTeamJwt()).toBe('jwt.magic.token');

        await logoutTeamSession({ endpointUrl: 'https://trip-api.imcloud.dev' });
        expect(getStoredTeamJwt()).toBe('');
        expect(getStoredTeamUser()).toBeNull();
    });

    it('manages invite codes and trip members RBAC with admin bearer header', async () => {
        globalThis.fetch = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                json: async () => ({ success: true, invite: { code: 'LTP-VIP', maxUses: 20 } }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, invites: [{ code: 'LTP-VIP', max_uses: 20, used_count: 1 }] }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, revokedCode: 'LTP-VIP' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, member: { email: 'bob@example.com', role: 'editor' } }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, members: [{ email: 'bob@example.com', role: 'editor' }] }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, removedUserId: 'usr_2' }),
            });

        const inv = await createInviteCode({ code: 'LTP-VIP', maxUses: 20, endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(inv.code).toBe('LTP-VIP');

        const list = await listInviteCodes({ endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(list).toHaveLength(1);

        const rev = await revokeInviteCode({ code: 'LTP-VIP', endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(rev.revokedCode).toBe('LTP-VIP');

        const mem = await upsertTripMember({ channel: 'tokyo2026', email: 'bob@example.com', role: 'editor', endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(mem.role).toBe('editor');

        const members = await listTripMembers({ channel: 'tokyo2026', endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(members).toHaveLength(1);

        const removed = await removeTripMember({ channel: 'tokyo2026', email: 'bob@example.com', endpointUrl: 'https://trip-api.imcloud.dev', adminToken: 'master_tok' });
        expect(removed.removedUserId).toBe('usr_2');
    });

    it('inspects auth/me cleanly', async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true, user: { id: 'usr_1', email: 'a@b.c', displayName: 'A', role: 'admin' } }),
        });
        const me = await fetchTeamAuthMe({ endpointUrl: 'https://trip-api.imcloud.dev' });
        expect(me.authenticated).toBe(true);
        expect(me.user.role).toBe('admin');
    });
});
