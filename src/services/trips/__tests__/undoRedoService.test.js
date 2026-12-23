import { describe, it, expect, vi } from 'vitest';
import { createUndoManager } from '../undoRedoService';

describe('undoRedoService', () => {
    it('pushes, undoes, redoes, respects maxHistory and clears redo stack on new push', async () => {
        const mgr = createUndoManager(2);
        const log = [];
        const mk = (id) => ({
            label: `op-${id}`,
            execute: async () => { log.push(`exec-${id}`); },
            undo: async () => { log.push(`undo-${id}`); },
        });

        await mgr.push(mk(1), true);
        await mgr.push(mk(2), true);
        await mgr.push(mk(3), true);
        expect(mgr.getState().undoCount).toBe(2);
        expect(mgr.getState().undoLabel).toBe('op-3');

        await mgr.undo();
        expect(mgr.getState().canRedo).toBe(true);
        await mgr.redo();
        expect(mgr.getState().canRedo).toBe(false);

        await mgr.undo();
        await mgr.push(mk(4), true);
        expect(mgr.getState().canRedo).toBe(false);
        expect(log).toEqual(['exec-1', 'exec-2', 'exec-3', 'undo-3', 'exec-3', 'undo-3', 'exec-4']);
    });

    it('restores stack on undo failure and serializes concurrent calls', async () => {
        const mgr = createUndoManager(10);
        const order = [];
        await mgr.push({
            label: 'first',
            execute: async () => {},
            undo: async () => {
                await new Promise((r) => setTimeout(r, 15));
                order.push('undo-1');
            },
        });
        await mgr.push({
            label: 'second',
            execute: async () => {},
            undo: async () => {
                await new Promise((r) => setTimeout(r, 15));
                order.push('undo-2');
            },
        });

        // Concurrent double undo must execute strictly LIFO
        await Promise.all([mgr.undo(), mgr.undo()]);
        expect(order).toEqual(['undo-2', 'undo-1']);

        // Throwing listener must not break others
        const goodListener = vi.fn();
        mgr.subscribe(() => { throw new Error('boom'); });
        mgr.subscribe(goodListener);
        await mgr.push({
            label: 'fail-undo',
            execute: async () => {},
            undo: async () => { throw new Error('db fail'); },
        });
        expect(goodListener).toHaveBeenCalled();
        await expect(mgr.undo()).rejects.toThrow('db fail');
        expect(mgr.getState().undoCount).toBe(1);
    });
});
