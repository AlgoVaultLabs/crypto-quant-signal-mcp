/**
 * coin-names-api.ts — GET /api/bot/coin-names, the names for the Telegram bot (OPS-COIN-NAMES-W4).
 *
 * The bot is a separate process on this host. It gets ready tables, so it needs no look-up rule of its own; what they
 * hold is in `NameTables` (`coin-name-edge.ts`). Same key check as `/api/bot/validate-key`. Express tags the text and
 * answers a read of an unchanged one with 304.
 *
 * A registrar like `entitlement-api.ts`: `index.ts` boots the server, so no test can reach a handler in it.
 */
import type { Express } from 'express';
import { checkBotInternalAuth } from './bot-auth.js';
import { coinNames } from './coin-name-edge.js';

export function registerCoinNamesRoutes(app: Express): void {
  app.get('/api/bot/coin-names', async (req, res) => {
    const auth = checkBotInternalAuth(req.headers as Record<string, string | undefined>);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const names = await coinNames();
    return res.set('Cache-Control', 'no-store').type('json').send(names.tables());
  });
}
