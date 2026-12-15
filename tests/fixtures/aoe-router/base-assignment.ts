// AOE-ROUTER-W1 — the rule the router's fixtures stand on.
import type { VerdictRuleAssignment } from '../../../src/lib/verdict-rule-assignment.js';

/**
 * The assignment committed when the golden was recorded (AOE-ROUTER-W1's BASE), written out. The fixtures resolve
 * against THIS one, so a later verdict-rule switch moves no fixture and nobody re-records to follow it.
 */
export const BASE_ASSIGNMENT: VerdictRuleAssignment = {
  '3m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '5m': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '15m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '30m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '1h': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '2h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '4h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '8h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '12h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '1d': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
};
