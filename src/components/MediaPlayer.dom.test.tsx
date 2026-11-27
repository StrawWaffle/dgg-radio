// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import MediaPlayer from './MediaPlayer';

const stored = () => JSON.parse(window.localStorage.getItem('dgg-radio.player') ?? 'null');
const slider = () => screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('muting the player', () => {
  it('mutes and comes back to the volume it had, and remembers it', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '35' } });

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(slider().value).toBe('0');
    expect(stored()).toMatchObject({ volume: 35, muted: true });

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(slider().value).toBe('35');
    expect(stored()).toMatchObject({ volume: 35, muted: false });
  });

  it('counts a slider at zero as muted, and unmutes it to something audible', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(Number(slider().value)).toBeGreaterThan(0);
  });

  it('starts muted when it was left muted', () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: true }));
    render(<MediaPlayer current={null} serverTime={null} />);
    expect(slider().value).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(slider().value).toBe('60');
  });

  it('works in the compact bar too', () => {
    render(<MediaPlayer current={null} serverTime={null} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(slider().value).toBe('0');
  });

  it('leaves the volume and mute alone while a preview silences it', () => {
    const { rerender } = render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '40' } });
    rerender(<MediaPlayer current={null} serverTime={null} silenced />);
    expect(slider().value).toBe('40');
    expect(screen.getByRole('button', { name: 'Mute' })).toBeDefined();
    expect(stored()).toMatchObject({ volume: 40, muted: false });
  });
});
