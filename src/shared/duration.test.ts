import { describe, expect, it } from 'vitest';
import { durationLimit, formatDuration } from './duration';

describe('formatDuration', () => {
  it('shows minutes and two-digit seconds', () => {
    expect(formatDuration(420)).toBe('7:00');
    expect(formatDuration(450)).toBe('7:30');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(1_800)).toBe('30:00');
  });
});

describe('durationLimit', () => {
  it('is the station limit when no shortest limit is set', () => {
    expect(durationLimit(1_200, 0, 10)).toBe(1_200);
  });

  it('shares the station limit among the queue in whole minutes, down to the shortest', () => {
    expect(durationLimit(1_200, 300, 0)).toBe(1_200);
    expect(durationLimit(1_200, 300, 1)).toBe(1_200);
    expect(durationLimit(1_200, 300, 2)).toBe(600);
    expect(durationLimit(1_200, 300, 3)).toBe(360);
    expect(durationLimit(1_200, 300, 10)).toBe(300);
  });

  it('never goes over the station limit', () => {
    expect(durationLimit(240, 300, 5)).toBe(240);
  });
});
