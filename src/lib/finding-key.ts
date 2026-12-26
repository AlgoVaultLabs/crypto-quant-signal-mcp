/** finding-key: the key that a check gives a finding, in the characters the pager takes. */
import { createHash } from 'node:crypto';

/** The pager takes 128 characters; the canary may add `@7d`. */
const KEY_LENGTH = 125;

/** `<kind>:<part>:…`, every character the pager would not take written as its UTF-8 bytes (`+20`). */
export function findingKey(kind: string, ...parts: string[]): string {
  const key = [kind, ...parts].join(':').replace(/[^A-Za-z0-9._:|/-]/gu, (c) =>
    [...Buffer.from(c)].map((byte) => `+${byte.toString(16).toUpperCase().padStart(2, '0')}`).join(''));
  if (key.length <= KEY_LENGTH) return key;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 8);
  return `${key.slice(0, KEY_LENGTH - hash.length - 1)}.${hash}`;
}
