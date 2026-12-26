/**
 * coin-names-api.ts — GET /api/bot/coin-names, the names for the Telegram bot (OPS-COIN-NAMES-W4).
 *
 * The bot is a separate process on this host. It gets ready tables, so it needs no look-up rule of its own; what they
 * hold is in `NameTables` (`coin-name-edge.ts`). Same key check as `/api/bot/validate-key`. Express tags the text and
 * answers a read of an unchanged one with 304.
 *
 * ON, BUT NOT READ YET, IS A 503. The bot takes any 200 for the truth and shows its users what it says, so `{"on":false}`
 * right after a start would put exchanges' codes into its messages. After any other status it keeps the tables it has.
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
    const tables = (await coinNames()).tables();
    res.set('Cache-Control', 'no-store');
    if (tables === null) return res.status(503).json({ error: 'names_not_read_yet' });
    return res.type('json').send(tables);
  });
}
