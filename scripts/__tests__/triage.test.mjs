// The triage of a run (TM-11). The end-to-end test runs a Playwright suite that fails in every way
// the rules know, so a change in what Playwright or Allure record shows here; the other tests give
// the rules look-alikes a suite cannot produce on demand.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '../lib/cli.mjs';
import { CLASSES, classify, renderTriage, triageRun } from '../lib/triage.mjs';
import { reportName } from '../triage.mjs';

const work = mkdtempSync(join(tmpdir(), 'triage-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const cli = (...args) =>
  spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'triage.mjs'), ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });

const START = Date.UTC(2026, 0, 1);
/** A failed result of the pack `shop`; `exchanges` are statuses its client recorded. */
const result = ({ message, exchanges = [], ...rest } = {}) => ({
  name: 'TC-SHOP-01 a case',
  fullName: 'services/shop/specs/a.spec.ts › TC-SHOP-01 a case',
  historyId: 'shop-v1-TC-SHOP-01',
  testCaseId: 'shop-v1-TC-SHOP-01',
  status: 'failed',
  statusDetails: message === undefined ? {} : { message },
  steps: exchanges.map((status, i) => ({
    name: `${i + 1} GET /items -> ${status}`,
    attachments: [{ name: `${i + 1} GET /items -> ${status}` }],
  })),
  start: START,
  stop: START + 10,
  file: 'a-result.json',
  ...rest,
});
const classOf = (options) => classify(result(options)).class;

test('a real run gets exactly the class each case names, and passing cases are left out', () => {
  const results = join(work, 'allure-results');
  const env = { ...process.env, TRIAGE_RESULTS: results, QA_RUN_ID: 'fixture' };
  // node --test marks its children; Playwright's own run must not inherit it.
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(
    process.execPath,
    [
      // Resolved like an import: a git worktree has no node_modules of its own.
      createRequire(import.meta.url).resolve('@playwright/test/cli'),
      'test',
      '--config',
      'scripts/__fixtures__/triage/project/playwright.config.mjs',
    ],
    { cwd: REPO_ROOT, env, encoding: 'utf8' },
  );
  // Exit 1 is also how a Playwright that cannot start ends.
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /\d+ failed/, run.stdout + run.stderr);

  const out = join(work, 'out');
  const triaged = cli('--results', results, '--out', out, '--json');
  assert.equal(triaged.status, 0, triaged.stderr);
  const triage = JSON.parse(triaged.stdout);

  const spec = readFileSync(
    join(REPO_ROOT, 'scripts/__fixtures__/triage/project/services/shop/specs/failures.spec.ts'),
    'utf8',
  );
  const titles = [...spec.matchAll(/'(TC-SHOP-\d+ [^']*)'/g)].map((match) => match[1]);
  const expected = titles.filter((title) => title.includes(' => ')).sort();
  assert.deepEqual(
    triage.failures.map((f) => `${f.name.split(' => ')[0]} => ${f.class}`).sort(),
    expected,
  );
  assert.deepEqual(Object.keys(triage.classes), CLASSES, 'the suite covers every class');
  assert.deepEqual(triage.totals, {
    cases: titles.length,
    passed: 1,
    failed: expected.length,
    skipped: 1,
    notRun: 0,
  });
  const byId = (id) => triage.failures.find((f) => f.name.startsWith(id));
  assert.deepEqual(byId('TC-SHOP-01').issues, ['SHOP-1']);
  assert.deepEqual(byId('TC-SHOP-12').exchange, { method: 'GET', path: '/500', status: 500 });
  for (const [id, status] of [
    ['TC-SHOP-25', 404],
    ['TC-SHOP-27', 200],
    ['TC-SHOP-28', 200],
  ]) {
    assert.equal(byId(id).exchange.status, status, `${id}: not the exchange of the cleanup`);
  }
});

test('words quoted from an answer do not decide the class', () => {
  const received = (text) =>
    `Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: "ok"\nReceived: "${text}"`;
  assert.equal(classOf({ message: received('connect ECONNREFUSED 10.0.0.1:5432') }), 'unknown');
  assert.equal(
    classOf({ message: received('Missing environment variables for pack \\"x\\"') }),
    'unknown',
  );
  assert.equal(
    classOf({
      message:
        'Error: create the item: expected HTTP 200, got 500. Body: apiRequestContext.fetch: connect ECONNREFUSED',
    }),
    'defect-candidate',
  );
  assert.equal(
    classOf({ message: 'Error: apiRequestContext.fetch: Invalid URL' }),
    'unknown',
    'a request the case built wrong',
  );
});

test('a gateway status counts when it is the answer that failed the case', () => {
  const status = (expected, got) =>
    `Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: ${expected}\nReceived: ${got}`;
  assert.equal(classOf({ message: status(200, 502), exchanges: [502, 200] }), 'environment');
  assert.equal(classOf({ message: status(200, 404), exchanges: [503, 404] }), 'defect-candidate');
  assert.equal(classOf({ message: 'SyntaxError: bad JSON', exchanges: [504] }), 'environment');
});

test('colored messages are read like plain ones', () => {
  const message =
    'Error: \u001b[2mexpect(\u001b[22mreceived\u001b[2m)\u001b[22m\n\nExpected: \u001b[32m400\u001b[39m\nReceived: \u001b[31m500\u001b[39m';
  assert.equal(classOf({ message, exchanges: [500] }), 'defect-candidate');
});

test('the latest run of the packs is read: retries collapse, unit tests and old runs stay out', () => {
  const later = START + 60 * 60_000;
  const label = (run) => [{ name: 'run', value: run }];
  const results = [
    result({ message: 'Error: old', labels: label('old') }),
    result({ message: 'Error: first try', start: later, stop: later + 5, labels: label('new') }),
    result({ status: 'passed', start: later + 6, stop: later + 9, labels: label('new') }),
    result({
      historyId: 'pre',
      testCaseId: 'hash',
      fullName: 'fixtures/preflight.setup.ts › the API host is reachable',
      parameters: [{ name: 'Project', value: 'preflight-bank' }],
      message:
        'Error: http://x (pack "bank", environment "local") is not reachable: getaddrinfo ENOTFOUND x. Start it',
      start: later,
    }),
    result({
      historyId: 'unit',
      fullName: 'helpers/__tests__/a.spec.ts › x',
      message: 'Error: x',
      start: later + 60 * 60_000,
    }),
  ];
  const triage = triageRun(results);
  assert.deepEqual(triage.runs, ['new']);
  assert.deepEqual(triage.packs, ['bank', 'shop']);
  assert.deepEqual(
    triage.failures.map((f) => [f.pack, f.class, f.case]),
    [['bank', 'environment', null]],
  );
  assert.deepEqual(triageRun(results, { service: 'shop' }).failures, []);
  assert.equal(triageRun(results.slice(-1)), null);
});

test('the summary keeps each reason in its cell, and the file name inside its folder', () => {
  const triage = triageRun([
    result({
      message: 'Error: a | b <script>\nsecond line',
      labels: [{ name: 'run', value: '../x' }],
    }),
  ]);
  const row = renderTriage(triage)
    .split('\n')
    .find((line) => line.startsWith('| TC-SHOP-01'));
  assert.equal(row, '| TC-SHOP-01 a case | shop | - | a \\| b \\<script\\> second line |');
  assert.equal(reportName(triage), '-x');
  assert.match(reportName({ runs: [], startedAt: '2026-01-01T00:00:00.000Z' }), /^started-2026/);
});

test('no run to read is exit 2, never an empty report', () => {
  const empty = join(work, 'empty');
  mkdirSync(empty);
  assert.equal(cli('--results', empty, '--out', work).status, 2);
  writeFileSync(join(empty, 'broken-result.json'), '{');
  const broken = cli('--results', empty, '--out', work);
  assert.equal(broken.status, 2, broken.stdout);
});
