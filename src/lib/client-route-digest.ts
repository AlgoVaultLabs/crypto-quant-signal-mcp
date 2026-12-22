/**
 * The daily digest's lines about clients the nightly check switched to the safe line
 * (OPS-CLIENT-ROUTE-AUTO-SWITCH-W1). PURE: rows in, lines out. The words are the approved copy.
 *
 * A row switched by hand is left out. Someone chose that state and it stays, so the last sentence
 * would be false for it.
 */
import type { RouteState } from './integrations-data/types.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One line per client on the safe line by the nightly check. None: no lines, so no section. */
export function formatClientRoutes(clients: ReadonlyArray<{ displayName: string; routeState: RouteState }>): string[] {
  return clients
    .filter(({ routeState }) => routeState.state === 'safe' && routeState.by === 'nightly')
    .map(({ displayName, routeState: { since, why } }) => {
      const [, month, day] = since.split('-').map(Number);
      return `Client setup: ${displayName} shows the safe line since ${day} ${MONTHS[month - 1]} (${why}). `
        + 'Nothing to do. It switches back by itself when the page matches again.';
    });
}
