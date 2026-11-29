import { describe, expect, it } from 'vitest';
import { formatDuration } from './duration';

describe('formatDuration', () => {
  it('shows minutes and two-digit seconds', () => {
    expect(formatDuration(420)).toBe('7:00');
    expect(formatDuration(450)).toBe('7:30');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(1_800)).toBe('30:00');
  });
});
