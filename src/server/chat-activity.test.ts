import { afterEach, describe, expect, it } from 'vitest';
import { chatActivityWanted, lastChatMessageAt, noteChatMessage, setChatActivityNicks } from './chat-activity';

describe('chat as activity', () => {
  afterEach(() => setChatActivityNicks([]));

  it('notes only the seat holders it was told about, by the time alone', () => {
    expect(chatActivityWanted()).toBe(false);
    noteChatMessage('SomeChatter', 1_000);
    expect(lastChatMessageAt('somechatter')).toBeNull();

    setChatActivityNicks(['seatholder']);
    expect(chatActivityWanted()).toBe(true);
    noteChatMessage('SeatHolder', 2_000);
    noteChatMessage('SomeChatter', 2_000);
    expect(lastChatMessageAt('SEATHOLDER')).toEqual(new Date(2_000));
    expect(lastChatMessageAt('somechatter')).toBeNull();
  });

  it('forgets someone once they no longer hold such a seat', () => {
    setChatActivityNicks(['seatholder']);
    noteChatMessage('seatholder', 3_000);
    setChatActivityNicks([]);
    expect(lastChatMessageAt('seatholder')).toBeNull();
    setChatActivityNicks(['seatholder']);
    expect(lastChatMessageAt('seatholder')).toBeNull();
  });
});
