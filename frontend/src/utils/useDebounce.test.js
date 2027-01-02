import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDebounce } from './useDebounce';

describe('useDebounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delays updates until the specified delay elapses and coalesces rapid changes', () => {
    const { result, rerender } = renderHook(
      ({ val }) => useDebounce(val, 300),
      { initialProps: { val: 'a' } }
    );

    expect(result.current).toBe('a');

    rerender({ val: 'ab' });
    act(() => { vi.advanceTimersByTime(150); });
    expect(result.current).toBe('a');

    rerender({ val: 'abc' });
    act(() => { vi.advanceTimersByTime(150); });
    expect(result.current).toBe('a');

    act(() => { vi.advanceTimersByTime(150); });
    expect(result.current).toBe('abc');
  });
});
