#!/usr/bin/env node
// Scan what a run publishes for credentials (GATE-35). The evidence of every exchange is redacted
// (L-42) and Playwright traces are not, but nothing measured either: this reads the folders a CI
// artifact uploads and the test-management tool receives, and fails when a credential is in them.
//
// What it looks for:
//   credential-value    the value of a secret variable that the `auth` or an actor of a pack in the
//                       active qa-config environment reads (scripts/lib/auth-tokens.mjs variablesOf,
//                       less the user name and the client id, which are not secret), as written,
//                       URL-encoded, JSON-escaped or base64-encoded, and a `basic` pair as the base64
//                       of `username:password`. Values are read in this process from the environment
//                       and the local env file, and never printed.
//   credential-pattern  a known credential format (.claude/hooks/lib/secrets.mjs findCredentials):
//                       JSON Web Tokens, bearer tokens and the other formats it knows. This is what
//                       finds the tokens a `login` or `oauth2_client_credentials` exchange issues,
//                       which no variable holds.
//   unreadable          an archive it could not open: an unread archive is never clean.
//
// What it reads: every file under the folders (default allure-results, playwright-report and
// reports, the paths the e2e jobs upload), inside every zip archive among them (the trace.zip files,
// at any depth) and inside the zip that Playwright's HTML report embeds as a base64 data URL. A
// finding names the file (`archive!entry` inside an archive), the line, the rule and what matched:
// the variable's name and the form, or the format. Never the value. A pack declares a public text of
// a credential's format in services/<pack>/artifact-scan-ignore.tsv (docs/quality-gates.md). Binary
// files that are not archives (screenshots) are skipped, and their count is printed.
//
// Usage:
//   node scripts/scan-artifacts.mjs [--dir <folder>]...   (default: the three folders above)
//   node scripts/scan-artifacts.mjs --self-test           exact-set check against the fixtures
//
// Exit codes: 0 nothing found, 1 findings (or an inexact self-test), 2 a usage or configuration error.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  credentialVariables,
  DEFAULT_DIRS,
  IGNORE_FILE,
  ignoredFingerprints,
  needlesFor,
  readIgnoreFile,
  scanArtifacts,
} from './lib/artifact-scan.mjs';
import { base64, variablesOf } from './lib/auth-tokens.mjs';
import { activeEnvironment, REPO_ROOT } from './lib/cli.mjs';
import { loadLocalEnv } from './lib/env.mjs';
import { report, selfTest } from './lib/lint.mjs';
import { writeZip } from './lib/zip.mjs';

export const TOOL = 'scan-artifacts';
export const FIXTURES = join(import.meta.dirname, '__fixtures__', 'scan-artifacts');

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? filesUnder(path) : [path];
    });
}

// Self-test. The fixtures hold no credential: placeholders stand for the values, and the self-test
// writes a copy with synthetic values before it scans, so neither the repository nor gitleaks ever
// sees a token-shaped string. `{{value:NAME}}`, `{{url:NAME}}`, `{{json:NAME}}`, `{{base64:NAME}}`
// and `{{basic:USER,PASS}}` take the forms of a variable of the fixture qa-config; `{{jwt}}` and
// `{{bearer}}` are tokens no variable holds, and `{{jwt:<subject>}}` a token whose fingerprint the
// fixture ignore file declares public. A folder named `<name>.zip.d` becomes the archive
// `<name>.zip`, and `<name>.html.d` becomes an HTML page that embeds the zip of its files as a data
// URL, as Playwright's report does; findings inside them map back to the files of the folder.

/** A synthetic value for a fixture variable: long enough, and changed by every encoding. */
const syntheticValue = (name) => `Fx-${name.toLowerCase()}/v"9+q`;

/** A token shaped like a JSON Web Token, built here so no file holds one; `subject` tells them apart. */
function syntheticToken(subject) {
  const part = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
  const signature = Buffer.from(`signature of ${subject}`).toString('base64url');
  return [part({ alg: 'HS256', typ: 'JWT' }), part({ sub: subject }), signature].join('.');
}

function expand(text, env) {
  return text.replace(/\{\{(\w+)(?::([\w,]+))?\}\}/g, (whole, kind, arg) => {
    switch (kind) {
      case 'value':
        return env[arg];
      case 'url':
        return encodeURIComponent(env[arg]);
      case 'json':
        return JSON.stringify(env[arg]).slice(1, -1);
      case 'base64':
        return base64(env[arg]);
      case 'basic': {
        const [user, pass] = arg.split(',');
        return base64(`${env[user]}:${env[pass]}`);
      }
      case 'jwt':
        return syntheticToken(arg ?? 'fixture-subject');
      case 'bearer':
        return `Bearer ${'fixtureBearerValue0123456789'.repeat(2)}`;
      default:
        throw new Error(`Unknown placeholder ${whole} in the ${TOOL} fixtures.`);
    }
  });
}

/** Write the fixture folder `from` into `to`, expanded, with `.zip.d` and `.html.d` folders packed. */
function materialize(from, to, env) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const { name } = entry;
    const path = join(from, name);
    if (!entry.isDirectory()) {
      writeFileSync(join(to, name), expand(readFileSync(path, 'utf8'), env));
      continue;
    }
    const packed = /^(.+\.(zip|html))\.d$/.exec(name);
    if (!packed) {
      materialize(path, join(to, name), env);
      continue;
    }
    const zip = writeZip(
      filesUnder(path).map((file) => ({
        path: relative(path, file).replace(/\\/g, '/'),
        data: expand(readFileSync(file, 'utf8'), env),
      })),
    );
    writeFileSync(
      join(to, packed[1]),
      packed[2] === 'zip'
        ? zip
        : `<html><script>window.playwrightReportBase64 = "data:application/zip;base64,${zip.toString('base64')}";</script></html>\n`,
    );
  }
}

/** The fixture findings, paths relative to the artifacts fixture folder, mapped back into `.d` folders. */
export function scanFixtures(fixtures = FIXTURES) {
  // A qa-config's shape; not named qa-config.json, which git ignores at any depth.
  const config = JSON.parse(readFileSync(join(fixtures, 'config.json'), 'utf8'));
  const environment = { packs: config.api.environments.fixture.packs };
  const credentials = credentialVariables(environment);
  // Every variable gets a value, the user names and client ids too, so a fixture can show that they
  // are not reported.
  const names = Object.values(environment.packs)
    .flatMap((entry) => [entry.auth, ...Object.values(entry.actors ?? {})])
    .flatMap(variablesOf);
  const env = Object.fromEntries(names.map((name) => [name, syntheticValue(name)]));
  env[config.short_variable] = 'short';
  const { needles } = needlesFor(credentials, env);
  const ignored = readIgnoreFile(join(fixtures, IGNORE_FILE));
  const work = mkdtempSync(join(tmpdir(), `${TOOL}-`));
  try {
    materialize(join(fixtures, 'artifacts'), work, env);
    const { findings } = scanArtifacts({ dirs: ['.'], root: work, search: { needles, ignored } });
    return findings.map((f) => ({
      ...f,
      file: f.file.replace(/^(.+?\.(?:zip|html))!/, '$1.d/').replace(/!/g, '/'),
    }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      'self-test': { type: 'boolean', default: false },
      dir: { type: 'string', multiple: true },
    },
    allowPositionals: false,
  });
  if (values['self-test']) {
    process.exitCode = selfTest(TOOL, join(FIXTURES, 'artifacts'), scanFixtures());
    return;
  }
  loadLocalEnv();
  const environment = activeEnvironment();
  const credentials = credentialVariables(environment);
  const { needles, notices } = needlesFor(credentials, process.env);
  const ignored = ignoredFingerprints(Object.keys(environment.packs), REPO_ROOT);
  const result = scanArtifacts({
    dirs: values.dir ?? DEFAULT_DIRS,
    root: REPO_ROOT,
    search: { needles, ignored },
  });
  for (const notice of [...notices, ...result.notices]) console.log(`${TOOL}: ${notice}`);
  console.log(
    `${TOOL}: ${result.scanned} file(s) read, ${result.binary} binary file(s) skipped, ` +
      `${needles.length} form(s) of ${credentials.variables.length} secret variable(s) searched, ` +
      `${result.ignored} match(es) of ${ignored.size} public fingerprint(s) ignored.`,
  );
  process.exitCode = report(TOOL, result.findings);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`${TOOL}: ${error.message}`);
    process.exitCode = 2;
  }
}
