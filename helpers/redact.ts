// Redaction for anything that becomes evidence. Two kinds of keys, matched by name at any depth,
// case-insensitively:
//   secrets  - credentials; the value is replaced by a fixed mask.
//   identity - values that are not secret but identify a person or another party's data (email,
//              phone, account id); the value is replaced by a stable pseudonym, so the same value
//              still correlates across one run's evidence without being readable.
// A key name does not help when an answer repeats a secret inside a text, as a database error page
// that prints its query does. `secretValues` collects what a request sent under secret keys, and the
// policy masks those values wherever a text holds them.
// Secret key names have a built-in baseline; identity fields come from the service pack.

import { createHmac, randomBytes } from 'node:crypto';

export const MASK = '***';
export const SALT_VARIABLE = 'QA_ANON_SALT';

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|credential|api[-_]?key/i;

export interface RedactionPolicy {
  /** Extra secret key names, e.g. a custom auth header. */
  secretKeys?: readonly string[];
  /** Keys whose values identify a party; pseudonymized rather than masked. */
  identityFields?: readonly string[];
  /** Values masked inside any text, whatever its key (see `secretValues`). */
  secretValues?: readonly string[];
}

/** A shorter value would match by chance; the artifact scan has the same minimum. */
const MIN_SECRET_LENGTH = 8;

const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&#34;',
  "'": '&#39;',
};

/** The ways a text can spell `value`: as is, JSON-escaped, HTML-escaped, URL-encoded, base64. */
function spellings(value: string): string[] {
  return [
    value,
    JSON.stringify(value).slice(1, -1),
    value.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char] ?? char),
    encodeURIComponent(value),
    Buffer.from(value, 'utf8').toString('base64'),
  ];
}

/**
 * The values `sent` (headers, a body) holds under secret keys, in every spelling, longest first so
 * that no spelling is left half masked. A header such as `Bearer <token>` also gives its token.
 */
export function secretValues(sent: unknown, policy: RedactionPolicy = {}): string[] {
  const classify = classifier(policy);
  const found = new Set<string>();
  const walk = (node: unknown, secret: boolean): void => {
    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        walk(child, secret || classify(key) === 'secret');
      }
    } else if (secret && (typeof node === 'string' || typeof node === 'number')) {
      const text = String(node);
      for (const value of [text, ...text.split(/\s+/)]) {
        if (value.length < MIN_SECRET_LENGTH) continue;
        for (const spelling of spellings(value)) found.add(spelling);
      }
    }
  };
  walk(sent, false);
  return [...found].sort((a, b) => b.length - a.length);
}

// One salt per run: global setup puts it in the environment so workers share it. It is never
// printed, so a pseudonym of a short value (a phone number) cannot be reversed by trying them all.
let fallbackSalt: string | undefined;
function salt(): string {
  const fromEnv = process.env[SALT_VARIABLE];
  if (fromEnv) return fromEnv;
  fallbackSalt ??= randomBytes(16).toString('hex');
  return fallbackSalt;
}

/** A stable, non-reversible stand-in for `value` within one run. */
export function pseudonym(value: unknown): string {
  const digest = createHmac('sha256', salt()).update(String(value)).digest('hex');
  return `anon:${digest.slice(0, 12)}`;
}

function lowered(keys: readonly string[] = []): ReadonlySet<string> {
  return new Set(keys.map((key) => key.toLowerCase()));
}

type Treatment = 'secret' | 'identity' | 'keep';

function classifier(policy: RedactionPolicy): (key: string) => Treatment {
  const secrets = lowered(policy.secretKeys);
  const identities = lowered(policy.identityFields);
  return (key) => {
    const name = key.toLowerCase();
    if (SECRET_KEY.test(key) || secrets.has(name)) return 'secret';
    if (identities.has(name)) return 'identity';
    return 'keep';
  };
}

/** A deep copy of `value` with secrets masked and identity values pseudonymized. */
export function redact(value: unknown, policy: RedactionPolicy = {}): unknown {
  const classify = classifier(policy);
  const maskValues = (text: string) =>
    (policy.secretValues ?? []).reduce((masked, value) => masked.replaceAll(value, MASK), text);
  const walk = (node: unknown, treatment: Treatment): unknown => {
    if (treatment === 'secret') return MASK;
    if (Array.isArray(node)) return node.map((item) => walk(item, treatment));
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([key, child]) => {
          const own = classify(key);
          return [key, walk(child, own === 'keep' ? treatment : own)];
        }),
      );
    }
    if (treatment === 'identity' && node !== null) return pseudonym(node);
    return typeof node === 'string' ? maskValues(node) : node;
  };
  return walk(value, 'keep');
}

/** `url` with sensitive query values redacted the same way. Unparseable input comes back as is. */
export function redactUrl(url: string, policy: RedactionPolicy = {}): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const classify = classifier(policy);
  for (const key of [...parsed.searchParams.keys()]) {
    const treatment = classify(key);
    if (treatment === 'secret') parsed.searchParams.set(key, MASK);
    if (treatment === 'identity') {
      parsed.searchParams.set(key, pseudonym(parsed.searchParams.get(key)));
    }
  }
  return parsed.toString();
}
