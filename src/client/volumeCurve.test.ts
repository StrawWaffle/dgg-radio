import { describe, expect, it } from 'vitest';
import { curvedVolume } from './volumeCurve';

describe('the curve', () => {
  it('keeps full and silence where they are', () => {
    expect(curvedVolume(100)).toBe(100);
    expect(curvedVolume(0)).toBe(0);
  });

  it('puts half way 20 dB down instead of 6', () => {
    expect(curvedVolume(50)).toBe(10);
    expect(curvedVolume(75)).toBe(32);
    expect(curvedVolume(25)).toBe(3);
  });

  it('never rounds an audible slider down to 0, which YouTube would play at 5', () => {
    expect(curvedVolume(1)).toBe(1);
    expect(curvedVolume(5)).toBe(1);
  });

  it('rises with the slider all the way', () => {
    const levels = Array.from({ length: 101 }, (_, slider) => curvedVolume(slider));
    for (let slider = 1; slider <= 100; slider += 1) expect(levels[slider]).toBeGreaterThanOrEqual(levels[slider - 1]);
  });
});
