// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from './Toasts';

function Trigger({ message, tone }: { message: string; tone?: 'warning' | 'info' }) {
  const toast = useToast();
  return <button onClick={() => toast(message, tone)}>go</button>;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('toasts', () => {
  it('shows a warning as an alert and lets it go after a while', () => {
    render(<Trigger message="That track is blocked here." />, { wrapper: ToastProvider });
    fireEvent.click(screen.getByText('go'));
    expect(screen.getByRole('alert').textContent).toContain('That track is blocked here.');
    act(() => vi.advanceTimersByTime(10_001));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a toast while the pointer is on it, and closes it on request', () => {
    render(<Trigger message="Added it." tone="info" />, { wrapper: ToastProvider });
    fireEvent.click(screen.getByText('go'));
    const toast = screen.getByRole('status');
    fireEvent.pointerEnter(toast);
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole('status')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('replaces a repeat of the same message instead of stacking it', () => {
    render(<Trigger message="Slow down." />, { wrapper: ToastProvider });
    fireEvent.click(screen.getByText('go'));
    fireEvent.click(screen.getByText('go'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
