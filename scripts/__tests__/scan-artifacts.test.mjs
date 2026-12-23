import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  credentialVariables,
  fingerprint,
  ignoredFingerprints,
  MIN_VALUE_LENGTH,
  needlesFor,
  readIgnoreFile,
  scanArtifacts,
  scanBuffer,
  scanText,
  secretVariablesOf,
} from '../lib/artifact-scan.mjs';
import { compareWithMarkers } from '../lib/lint.mjs';
import { writeZip } from '../lib/zip.mjs';
import { FIXTURES, scanFixtures } from '../scan-artifacts.mjs';

const SCRIPT = join(import.meta.dirname, '..', 'scan-artifacts.mjs');
// Values assembled here, so no file holds a credential-shaped literal.
const value = (what) => ['test', what, 'a1b2c3d4'].join('-');
const environment = {
  packs: {
    shop: {
      auth: { type: 'api_key', in: 'header', name: 'X-Api-Key', env: 'T_KEY' },
      actors: {
        viewer: { type: 'basic', username_env: 'T_USER', password_env: 'T_PASS' },
        service: {
          type: 'oauth2_client_credentials',
          token_url: 'https://auth.example.invalid/token',
          client_id_env: 'T_CLIENT',
          client_secret_env: 'T_SECRET',
        },
      },
    },
    other: { auth: { type: 'api_key', in: 'header', name: 'X-Api-Key', env: 'T_KEY' } },
    open: { auth: { type: 'none' } },
  },
};
const env = { T_KEY: value('key'), T_USER: value('user'), T_PASS: value('pass') };

const temporary = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-artifacts-test-'));
  temporary.push(dir);
  return dir;
};
test.after(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('the self-test fixtures yield exactly their markers', () => {
  assert.deepEqual(compareWithMarkers(join(FIXTURES, 'artifacts'), scanFixtures()), {
    missed: [],
    unexpected: [],
  });
});

test('only the secret variables are searched: a user name and a client id are not', () => {
  assert.deepEqual(secretVariablesOf(environment.packs.shop.actors.viewer), ['T_PASS']);
  assert.deepEqual(secretVariablesOf(environment.packs.shop.actors.service), ['T_SECRET']);
  const { variables, pairs } = credentialVariables(environment);
  // A variable two packs read is searched once, named after the first.
  assert.deepEqual(variables, [
    { name: 'T_KEY', where: 'shop auth' },
    { name: 'T_PASS', where: 'shop actor viewer' },
    { name: 'T_SECRET', where: 'shop actor service' },
  ]);
  assert.deepEqual(pairs, [{ username: 'T_USER', password: 'T_PASS', where: 'shop actor viewer' }]);
});

test('each value is searched as written and in the forms a request carries it, never printed', () => {
  const tricky = `${value('key')}/"+`;
  const { needles, notices } = needlesFor(credentialVariables(environment), {
    ...env,
    T_KEY: tricky,
  });
  assert.deepEqual(notices, []);
  const texts = needles.map((needle) => needle.text);
  for (const form of [
    tricky,
    encodeURIComponent(tricky),
    JSON.stringify(tricky).slice(1, -1),
    Buffer.from(tricky).toString('base64'),
    Buffer.from(`${env.T_USER}:${env.T_PASS}`).toString('base64'),
  ]) {
    assert.ok(texts.includes(form));
  }
  // T_SECRET is not set: nothing to search for. Labels name variables, never values.
  assert.equal(
    needles.some((needle) => needle.label.includes('T_SECRET')),
    false,
  );
  for (const { label } of needles) assert.equal(label.includes(value('key')), false);
});

test('a value too short to search for is left out with a notice, and so is its Basic pair', () => {
  const short = 'x'.repeat(MIN_VALUE_LENGTH - 1);
  const { needles, notices } = needlesFor(credentialVariables(environment), {
    ...env,
    T_PASS: short,
  });
  assert.deepEqual(notices, [
    `T_PASS (shop actor viewer) is shorter than ${MIN_VALUE_LENGTH} characters: not scanned for.`,
  ]);
  assert.equal(
    needles.some((needle) => needle.text.includes(short) || needle.label.includes('Basic')),
    false,
  );
});

test('a line is reported once per rule, with its number; a masked value is not a finding', () => {
  const { needles } = needlesFor(credentialVariables(environment), env);
  const text = ['X-Api-Key: ***', `"key": "${value('key')}"`, 'nothing here'].join('\n');
  assert.deepEqual(
    scanText(text, 'a.json', { needles }).map((f) => [f.rule, f.line]),
    [['credential-value', 2]],
  );
});

test('a known credential format is reported unless its fingerprint is declared public', () => {
  const part = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
  const token = [part({ alg: 'HS256' }), part({ sub: 'someone-0001' }), part({ s: 'ignature' })];
  const jwt = token.join('.');
  const state = { binary: 0, ignored: 0 };
  assert.deepEqual(
    scanText(`"example": "${jwt}"`, 'a', { needles: [] }).map((f) => f.message),
    ['a JSON Web Token'],
  );
  assert.deepEqual(
    scanText(
      `"example": "${jwt}"`,
      'a',
      { needles: [], ignored: new Set([fingerprint(jwt)]) },
      state,
    ),
    [],
  );
  assert.equal(state.ignored, 1);
});

test('a secret assignment is described by its name, never by its value', () => {
  // Not built with value(): a value that starts with "test" reads as a placeholder.
  const assigned = ['run', 'Secret9', 'a1b2c3d4'].join('-');
  const [found] = scanText(`client_secret=${assigned}`, 'a.log', { needles: [] });
  assert.equal(found.message, 'a secret assignment to client_secret');
});

test('archives are opened at any depth, embedded report zips too, and binaries are counted', () => {
  const { needles } = needlesFor(credentialVariables(environment), env);
  const inner = writeZip([{ path: 'x.trace', data: `h: ${value('key')}` }]);
  const outer = writeZip([
    { path: 'nested/trace.zip', data: inner },
    { path: 'shot.png', data: Buffer.from([0x89, 0x50, 0x00, 0x01]) },
  ]);
  const state = { binary: 0, ignored: 0 };
  assert.deepEqual(
    scanBuffer(outer, 'data/report.zip', { needles }, state).map((f) => f.file),
    ['data/report.zip!nested/trace.zip!x.trace'],
  );
  assert.equal(state.binary, 1);
  const page = `<script>window.playwrightReportBase64 = "data:application/zip;base64,${inner.toString('base64')}";</script>`;
  assert.deepEqual(
    scanBuffer(Buffer.from(page), 'index.html', { needles }).map((f) => f.file),
    ['index.html!x.trace'],
  );
});

test('an archive that cannot be read is a finding, never a clean file', () => {
  const broken = Buffer.concat([writeZip([{ path: 'a', data: 'b' }]).subarray(0, 30)]);
  assert.deepEqual(
    scanBuffer(broken, 'trace.zip', { needles: [] }).map((f) => [f.rule, f.file]),
    [['unreadable', 'trace.zip']],
  );
});

test('a missing folder is a notice; files are read under the folders that exist', () => {
  const root = tempDir();
  mkdirSync(join(root, 'allure-results'));
  writeFileSync(join(root, 'allure-results', 'r.json'), `{"k":"${value('key')}"}`);
  const { needles } = needlesFor(credentialVariables(environment), env);
  const result = scanArtifacts({ root, search: { needles } });
  assert.deepEqual(
    result.findings.map((f) => f.file),
    ['allure-results/r.json'],
  );
  assert.equal(result.scanned, 1);
  assert.deepEqual(result.notices, [
    'playwright-report: not there, nothing to scan.',
    'reports: not there, nothing to scan.',
  ]);
});

test('an ignore file needs a fingerprint and a reason on every entry', () => {
  const root = tempDir();
  const file = (pack, text) => {
    mkdirSync(join(root, 'services', pack), { recursive: true });
    writeFileSync(join(root, 'services', pack, 'artifact-scan-ignore.tsv'), text);
  };
  const hash = fingerprint('a public example');
  file('one', `# comment\n\n${hash}\tthe example of the contract\n`);
  assert.deepEqual([...ignoredFingerprints(['one', 'absent'], root)], [hash]);
  file('two', `${hash}\n`);
  assert.throws(() => readIgnoreFile(join(root, 'services', 'two', 'artifact-scan-ignore.tsv')), {
    message: /two.artifact-scan-ignore\.tsv:1: expected "<sha256>\\t<reason>"/,
  });
  file('three', `not-a-hash\twhy\n`);
  assert.throws(() => ignoredFingerprints(['three'], root), /three.artifact-scan-ignore\.tsv:1/);
});

const run = (args, extraEnv = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });

test('cli: exit 0 when clean, 1 with findings that name the variable but not the value', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'clean.json'), '{"X-Api-Key":"***"}');
  const clean = run(['--dir', dir], { API_KEY: value('cli') });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /scan-artifacts: clean\./);
  writeFileSync(join(dir, 'leak.json'), `{"api_key":"${value('cli')}"}`);
  const leak = run(['--dir', dir], { API_KEY: value('cli') });
  assert.equal(leak.status, 1);
  assert.match(
    leak.stdout,
    /leak\.json:1 {2}credential-value {2}the value of API_KEY \(petstore auth\)/,
  );
  assert.equal(leak.stdout.includes(value('cli')), false);
});

test('cli: the self-test is exact, and an unknown option is a usage error', () => {
  assert.equal(run(['--self-test']).status, 0);
  assert.equal(run(['--unknown']).status, 2);
});
