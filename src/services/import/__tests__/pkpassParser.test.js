import { describe, it, expect, vi } from 'vitest';
import { logger } from '../../../utils/logger';

const mockLoadAsync = vi.fn();
vi.mock('jszip', () => ({
    default: { loadAsync: (...a) => mockLoadAsync(...a) },
}));

import { parsePKPass } from '../pkpassParser';

describe('pkpassParser', () => {
    it('rejects oversized files (>10MB) and oversized declared pass.json (>1MB)', async () => {
        const errSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
        try {
            const bigRes = await parsePKPass({ size: 11 * 1024 * 1024 });
            expect(bigRes.success).toBe(false);
            expect(bigRes.error).toContain('10MB');

            mockLoadAsync.mockResolvedValueOnce({
                file: () => ({ _data: { uncompressedSize: 2 * 1024 * 1024 } }),
            });
            const bombRes = await parsePKPass({ size: 1024 });
            expect(bombRes.success).toBe(false);
            expect(bombRes.error).toContain('1MB');
        } finally {
            errSpy.mockRestore();
        }
    });

    it('extracts IATA BCBP PNR (chars 23..30) instead of passenger name prefix', async () => {
        const bcbp = 'M1DOE/JOHN            EABC123 TPEHKGBR 0851 123Y012A0001 100';
        const passJson = JSON.stringify({
            organizationName: 'EVA Air',
            relevantDate: '2026-12-23T08:50:00Z',
            barcodes: [{ message: bcbp }],
            boardingPass: {
                transitType: 'PKTransitTypeAir',
                primaryFields: [{ key: 'origin', value: 'TPE' }, { key: 'destination', value: 'NRT' }],
                secondaryFields: [{ key: 'flight', value: 'BR198' }],
                auxiliaryFields: [],
            },
        });
        mockLoadAsync.mockResolvedValueOnce({
            file: () => ({
                _data: { uncompressedSize: passJson.length },
                async: async () => passJson,
            }),
        });
        const parsed = await parsePKPass({ size: 2048 });
        expect(parsed.success).toBe(true);
        expect(parsed.confirmationCode).toBe('ABC123');
        expect(parsed.flightDetails?.from).toBe('TPE');
    });
});
