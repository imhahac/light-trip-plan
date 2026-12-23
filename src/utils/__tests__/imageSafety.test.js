import { describe, it, expect } from 'vitest';
import { sanitizeSafeHref, sanitizeImageUrl } from '../imageSafety';

describe('imageSafety XSS & URL sanitization', () => {
    it('blocks dangerous protocols in sanitizeSafeHref', () => {
        expect(sanitizeSafeHref('javascript:alert(1)')).toBe('');
        expect(sanitizeSafeHref('JAVASCRIPT:void(0)')).toBe('');
        expect(sanitizeSafeHref('vbscript:msgbox(1)')).toBe('');
        expect(sanitizeSafeHref('data:text/html,<script>alert(1)</script>')).toBe('');
        expect(sanitizeSafeHref('data:image/svg+xml;base64,PHN2Zz4=')).toBe('');
        expect(sanitizeSafeHref('')).toBe('');
        expect(sanitizeSafeHref(null)).toBe('');
    });

    it('permits safe href protocols and safe raster/PDF data URIs', () => {
        expect(sanitizeSafeHref('https://example.com/a.pdf')).toBe('https://example.com/a.pdf');
        expect(sanitizeSafeHref('http://example.com/a.jpg')).toBe('http://example.com/a.jpg');
        expect(sanitizeSafeHref('blob:http://localhost/1234')).toBe('blob:http://localhost/1234');
        expect(sanitizeSafeHref('data:image/png;base64,iVBORw0KGgo=')).toContain('data:image/png;base64,');
        expect(sanitizeSafeHref('data:application/pdf;base64,JVBERi0=')).toContain('data:application/pdf;base64,');
    });

    it('sanitizeImageUrl allows only https and raster image data URIs', () => {
        expect(sanitizeImageUrl('https://cdn.example.com/photo.jpg')).toBe('https://cdn.example.com/photo.jpg');
        expect(sanitizeImageUrl('data:image/webp;base64,UklGRg==')).toContain('data:image/webp;base64,');
        expect(sanitizeImageUrl('http://insecure.example.com/p.jpg')).toBe('');
        expect(sanitizeImageUrl('javascript:alert(1)')).toBe('');
        expect(sanitizeImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe('');
        expect(sanitizeImageUrl('data:application/pdf;base64,JVBERi0=')).toBe('');
    });
});
