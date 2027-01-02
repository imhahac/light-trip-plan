import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockExportAllIndexedDBData = vi.fn();

vi.mock('../../db', () => ({
    exportAllIndexedDBData: () => mockExportAllIndexedDBData(),
}));

import { buildGdprExportArchivePayload, downloadGdprDataZip } from '../gdprDataExportService';
import { generateRecapStoryPosterBlob, downloadRecapStoryPoster } from '../recapPosterService';

describe('gdprDataExportService & recapPosterService', () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;

    beforeEach(() => {
        vi.clearAllMocks();
        URL.createObjectURL = vi.fn(() => 'blob:mock-url');
        URL.revokeObjectURL = vi.fn();
        mockExportAllIndexedDBData.mockResolvedValue({
            stores: {
                trips: [{ id: 't1', title: 'Tokyo 2026' }],
                places: [{ id: 'p1', name: 'Senso-ji' }, { id: 'p2', name: 'Shibuya' }],
                expenses: [],
            },
        });
    });

    afterEach(() => {
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toBlob = origToBlob;
    });

    it('buildGdprExportArchivePayload returns manifest counts and tables', async () => {
        const res = await buildGdprExportArchivePayload();
        expect(res.manifest.schema).toBe('light-trip-plan-gdpr-export-v1');
        expect(res.manifest.version).toBe('0.5.1');
        expect(res.manifest.tableCounts).toEqual({
            trips: 1,
            places: 2,
            expenses: 0,
        });
        expect(res.tables.trips).toHaveLength(1);
    });

    it('downloadGdprDataZip builds ZIP blob and triggers download link', async () => {
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const out = await downloadGdprDataZip();
        expect(out.filename).toMatch(/^light-trip-plan-gdpr-export-\d{4}-\d{2}-\d{2}\.zip$/);
        expect(out.tableCounts.places).toBe(2);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        clickSpy.mockRestore();
    });

    it('generateRecapStoryPosterBlob and downloadRecapStoryPoster render 1080x1920 PNG fallback without cover image', async () => {
        const fakeCtx = {
            createLinearGradient: () => ({ addColorStop: vi.fn() }),
            fillStyle: '',
            font: '',
            textAlign: '',
            fillRect: vi.fn(),
            fillText: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
            clip: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            arcTo: vi.fn(),
            closePath: vi.fn(),
            fill: vi.fn(),
            drawImage: vi.fn(),
        };
        HTMLCanvasElement.prototype.getContext = vi.fn(() => fakeCtx);
        HTMLCanvasElement.prototype.toBlob = vi.fn((cb) => cb(new Blob(['png'], { type: 'image/png' })));
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        const blob = await generateRecapStoryPosterBlob({
            title: 'Tokyo Winter',
            dateRange: '2026-12-23 ~ 2027-01-03',
            stats: { daysCount: 12, placesCount: 30, photosCount: 10 },
            highlights: ['淺草寺', '湯澤高原', '東京鐵塔'],
        });
        expect(blob.type).toBe('image/png');
        expect(fakeCtx.fillText).toHaveBeenCalledWith('LIGHT TRIP PLAN · TRAVEL RECAP', 88, 950);

        await downloadRecapStoryPoster({ title: 'Tokyo Winter' });
        expect(clickSpy).toHaveBeenCalledTimes(1);
        clickSpy.mockRestore();
    });
});
