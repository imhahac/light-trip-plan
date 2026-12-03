import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { useLocalStorage } from '../useLocalStorage';

const TEST_KEY = 'test_selected_day_by_trip';

function SiblingWriter() {
    const [map, setMap] = useLocalStorage(TEST_KEY, {});
    return (
        <div>
            <span data-testid="writer-day">{map.trip1 ?? 0}</span>
            <button
                type="button"
                data-testid="select-day-5"
                onClick={() => setMap((prev) => ({ ...(prev || {}), trip1: 4 }))}
            >
                Day 5
            </button>
        </div>
    );
}

function SiblingReader() {
    const [map] = useLocalStorage(TEST_KEY, {});
    return <span data-testid="reader-day">{map.trip1 ?? 0}</span>;
}

describe('useLocalStorage same-tab cross-component sync', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('synchronizes functional updater writes across sibling components in the same tab', async () => {
        const { getByTestId } = render(
            <div>
                <SiblingWriter />
                <SiblingReader />
            </div>
        );

        expect(getByTestId('writer-day').textContent).toBe('0');
        expect(getByTestId('reader-day').textContent).toBe('0');

        fireEvent.click(getByTestId('select-day-5'));

        await waitFor(() => {
            expect(getByTestId('writer-day').textContent).toBe('4');
            expect(getByTestId('reader-day').textContent).toBe('4');
        });
    });
});
