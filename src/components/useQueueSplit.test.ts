import { describe, expect, it } from 'vitest';
import { splitRoom } from './useQueueSplit';

describe('sharing the queue column between the two lists', () => {
  it('gives each long list half', () => {
    expect(splitRoom(800, 2_000, 3_000)).toEqual([400, 400]);
  });

  it('gives a short list what it needs and the other the rest', () => {
    expect(splitRoom(800, 150, 3_000)).toEqual([150, 650]);
    expect(splitRoom(800, 3_000, 200)).toEqual([600, 200]);
  });

  it('gives all of it to the only list showing', () => {
    expect(splitRoom(800, 0, 3_000)).toEqual([72, 800]);
    expect(splitRoom(800, 3_000, 0)).toEqual([800, 72]);
  });

  it('keeps one row of each when there is hardly any room', () => {
    expect(splitRoom(100, 2_000, 3_000)).toEqual([72, 72]);
  });
});
