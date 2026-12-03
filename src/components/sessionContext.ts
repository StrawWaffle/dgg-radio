import { createContext, useContext } from 'react';

/**
 * Whether the listener is signed in, as the app shell (RadioApp) knows from
 * its station snapshot, so a page asks for signed-in things only once it is
 * known they'll be answered. Unknown until the first snapshot. Outside the
 * shell (a test of one page) nothing is known, and a page asks as it would.
 */
export type SessionState = 'unknown' | 'signed-in' | 'signed-out' | 'no-shell';

export const SessionContext = createContext<SessionState>('no-shell');

export function useSessionState(): SessionState {
  return useContext(SessionContext);
}
