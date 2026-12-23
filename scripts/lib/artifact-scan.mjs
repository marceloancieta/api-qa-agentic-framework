// The scan behind `npm run scan:artifacts` (scripts/scan-artifacts.mjs, GATE-35): what to search
// for in what a run publishes, and the search itself. The script's header comment describes the rules
// and what is read; this module holds them so a unit test of the evidence (helpers/__tests__) can run
// the same search on what attachExchange records. It takes the repository root as an argument and
// imports nothing that reads `import.meta`, which the Playwright test runner does not load.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { credentialMatches } from '../../.claude/hooks/lib/secrets.mjs';
import { base64, variablesOf } from './auth-tokens.mjs';
import { finding } from './lint.mjs';
import { looksLikeZip, readZip } from './zip.mjs';

export const DEFAULT_DIRS = ['allure-results', 'playwright-report', 'reports'];
/** A value shorter than this would match by chance; it is reported as not scanned for. */
export const MIN_VALUE_LENGTH = 8;
/** The file in a pack, and in the fixtures, that names public texts by fingerprint. */
export const IGNORE_FILE = 'artifact-scan-ignore.tsv';

const EMBEDDED_ZIP = /data:application\/zip;base64,([A-Za-z0-9+/]+=*)/g;

/**
 * The variables of an `auth` entry that hold a secret: every variable it reads but the user name and
 * the client id, which identify an account and appear in answers (a user listing, a token request)
 * without being a credential.
 */
export function secretVariablesOf(auth) {
  return variablesOf(auth).filter(
    (name) => name !== auth.username_env && name !== auth.client_id_env,
  );
}

/**
 * The credential variables of an environment (`activeEnvironment()`): `{ variables, pairs }`, where
 * `variables` is `[{ name, where }]` (one per variable, `where` naming the pack and actor that read
 * it) and `pairs` is `[{ username, password, where }]` for the `basic` entries.
 */
export function credentialVariables(environment) {
  const variables = new Map();
  const pairs = [];
  for (const [pack, entry] of Object.entries(environment.packs)) {
    const auths = [['default', entry.auth], ...Object.entries(entry.actors ?? {})];
    for (const [actor, auth] of auths) {
      if (!auth) continue;
      const where = actor === 'default' ? `${pack} auth` : `${pack} actor ${actor}`;
      for (const name of secretVariablesOf(auth)) {
        if (!variables.has(name)) variables.set(name, where);
      }
      if (auth.type === 'basic') {
        pairs.push({ username: auth.username_env, password: auth.password_env, where });
      }
    }
  }
  return { variables: [...variables].map(([name, where]) => ({ name, where })), pairs };
}

/**
 * What to search for: `{ needles, notices }`. A needle is `{ text, label }`, `label` naming the
 * variable and the form but never the value. A variable that is not set has nothing to leak; one
 * shorter than MIN_VALUE_LENGTH is left out with a notice.
 */
export function needlesFor({ variables, pairs }, env) {
  const needles = [];
  const notices = [];
  const seen = new Set();
  const add = (text, label) => {
    if (seen.has(text)) return;
    seen.add(text);
    needles.push({ text, label });
  };
  const valueOf = (name) => env[name]?.trim() ?? '';
  for (const { name, where } of variables) {
    const value = valueOf(name);
    if (!value) continue;
    if (value.length < MIN_VALUE_LENGTH) {
      notices.push(
        `${name} (${where}) is shorter than ${MIN_VALUE_LENGTH} characters: not scanned for.`,
      );
      continue;
    }
    add(value, `the value of ${name} (${where})`);
    add(encodeURIComponent(value), `the value of ${name} (${where}), URL-encoded`);
    add(JSON.stringify(value).slice(1, -1), `the value of ${name} (${where}), JSON-escaped`);
    add(base64(value), `the value of ${name} (${where}), base64-encoded`);
  }
  for (const { username, password, where } of pairs) {
    if (valueOf(username) && valueOf(password).length >= MIN_VALUE_LENGTH) {
      add(
        base64(`${valueOf(username)}:${valueOf(password)}`),
        `the Basic credential of ${username} and ${password} (${where})`,
      );
    }
  }
  return { needles, notices };
}

/** The sha256 of a matched text: how an ignore file names it without holding it. */
export const fingerprint = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The fingerprints a pack declares public in `services/<pack>/artifact-scan-ignore.tsv`: one
 * `<sha256>\t<reason>` per line, `#` starting a comment. The reason is required: an entry says why
 * the text is not a credential (an example token its contract publishes), as .gitleaksignore does.
 */
export function readIgnoreFile(path) {
  const ignored = new Set();
  if (!existsSync(path)) return ignored;
  readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .forEach((line, index) => {
      if (!line.trim() || line.startsWith('#')) return;
      const [hash, reason] = line.split('\t');
      if (!/^[0-9a-f]{64}$/.test(hash ?? '') || !reason?.trim()) {
        throw new Error(
          `${path}:${index + 1}: expected "<sha256>\\t<reason>", a fingerprint and why it is public.`,
        );
      }
      ignored.add(hash);
    });
  return ignored;
}

const newState = () => ({ binary: 0, ignored: 0 });

/**
 * Findings in one text. `search` is `{ needles, ignored }`: every line that holds a needle, or a
 * known credential format whose fingerprint is not in `ignored`, is a finding. `state.ignored`
 * counts the ignored matches.
 */
export function scanText(text, file, { needles, ignored = new Set() }, state = newState()) {
  const found = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const { text: needle, label } of needles) {
      if (line.includes(needle)) found.push(finding('credential-value', file, index + 1, label));
    }
    for (const { what, match } of credentialMatches(line)) {
      if (ignored.has(fingerprint(match))) state.ignored += 1;
      else found.push(finding('credential-pattern', file, index + 1, what));
    }
  });
  return found;
}

/**
 * Findings in one file's bytes, opening archives and embedded report zips. `state` counts the
 * binary files skipped and the ignored matches.
 */
export function scanBuffer(buffer, file, search, state = newState()) {
  if (looksLikeZip(buffer)) return scanArchive(buffer, file, search, state);
  if (buffer.includes(0)) {
    state.binary += 1;
    return [];
  }
  const text = buffer.toString('utf8');
  // An embedded zip is read as an archive; its base64 text is left out of the line scan, where a
  // long random string could match a credential format by chance.
  const lines = text.replace(EMBEDDED_ZIP, 'data:application/zip;base64,');
  const found = scanText(lines, file, search, state);
  for (const [, data] of text.matchAll(EMBEDDED_ZIP)) {
    found.push(...scanArchive(Buffer.from(data, 'base64'), file, search, state));
  }
  return found;
}

function scanArchive(buffer, file, search, state) {
  let entries;
  try {
    entries = readZip(buffer);
  } catch (error) {
    return [finding('unreadable', file, 1, `an archive that cannot be read: ${error.message}`)];
  }
  return entries.flatMap(({ path, data }) => scanBuffer(data, `${file}!${path}`, search, state));
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? filesUnder(path) : [path];
    });
}

/**
 * Scan `dirs` (relative to `root`) for `search` (`{ needles, ignored }`):
 * `{ findings, notices, scanned, binary, ignored }`. A folder that does not exist is reported in the
 * notices: a run that wrote no report has nothing to publish there.
 */
export function scanArtifacts({ dirs = DEFAULT_DIRS, root, search }) {
  const findings = [];
  const notices = [];
  const state = newState();
  let scanned = 0;
  for (const dir of dirs) {
    const absolute = resolve(root, dir);
    if (!existsSync(absolute)) {
      notices.push(`${dir}: not there, nothing to scan.`);
      continue;
    }
    for (const path of filesUnder(absolute)) {
      scanned += 1;
      const file = relative(root, path).replace(/\\/g, '/');
      findings.push(...scanBuffer(readFileSync(path), file, search, state));
    }
  }
  return { findings, notices, scanned, ...state };
}

/** The fingerprints every pack of `packs` declares public (readIgnoreFile), in one set. */
export function ignoredFingerprints(packs, root) {
  const ignored = new Set();
  for (const pack of packs) {
    for (const hash of readIgnoreFile(join(root, 'services', pack, IGNORE_FILE))) ignored.add(hash);
  }
  return ignored;
}
