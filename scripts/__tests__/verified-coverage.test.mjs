import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '../lib/cli.mjs';
import { normalize } from '../lib/openapi.mjs';
import { parseRegistry } from '../lib/registry.mjs';
import {
  basePaths,
  declaredFor,
  operationOf,
  packCoverage,
  renderVerified,
  satisfies,
  verifiedCoverage,
} from '../lib/verified-coverage.mjs';

const SCRIPT = join(REPO_ROOT, 'scripts', 'verified-coverage.mjs');
const responses = (...statuses) =>
  Object.fromEntries(statuses.map((status) => [status, { description: 'x' }]));
const model = normalize({
  openapi: '3.0.3',
  info: { title: 'Shop', version: '1' },
  servers: [{ url: 'https://shop.example/api' }],
  paths: {
    '/items': { post: { responses: responses('201', '4XX') } },
    '/items/{id}': {
      get: { responses: responses('200', '404') },
      delete: { responses: responses('204', 'default') },
    },
    '/items/search': { get: { responses: responses('200') } },
  },
});
const bases = basePaths(['http://localhost:9/v1'], model);

/** A registry of ITEM cases: `[id, status, request, expected]` each. */
const registryOf = (...cases) =>
  parseRegistry(
    [
      '---',
      'feature: ITEM',
      'title: Items',
      'endpoints:',
      '  - POST /items',
      '  - GET /items/{id}',
      '---',
      '## Cases',
      '| ID | Title | Requirement | Technique | Priority | Status | Spec | Defect |',
      '|---|---|---|---|---|---|---|---|',
      ...cases.map(([id, status]) => `| ${id} | t | | use-case | high | ${status} | s | |`),
      '',
      '## Case details',
      ...cases.flatMap(([id, , request, expected]) => [
        '',
        `### ${id}`,
        '',
        `- **Request**: ${request}`,
        `- **Expected**: ${expected}`,
      ]),
      '',
    ].join('\n'),
  );
const result = (status, exchanges, links = []) => ({
  status,
  links,
  steps: [{ name: 'step', attachments: [{ name: 'error-context' }] }],
  attachments: exchanges.map((text, i) => ({ name: `${i + 1} ${text}` })),
});
const cover = (cases, results) =>
  packCoverage({
    pack: 'shop',
    registries: [registryOf(...cases)],
    model,
    results: new Map(Object.entries(results)),
    bases,
  });
const GET_ONE = ['TC-ITEM-01', 'published', '`GET /items/<ID>`.', '`200`.'];
const row = (report, key) => report.operations.find((operation) => operation.key === key);
const unproven = (report) =>
  report.unproven.map((claim) => [claim.case, claim.status, claim.reason]);

test('a request maps to its operation whatever base path it was sent to', () => {
  const key = (method, path) => operationOf(model, method, path, bases)?.key ?? null;
  assert.deepEqual(bases, ['/api', '/v1', '']);
  assert.equal(key('GET', '/v1/items/7'), 'GET /items/{id}');
  assert.equal(key('GET', '/api/items/7'), 'GET /items/{id}');
  assert.equal(key('GET', '/items/7'), 'GET /items/{id}');
  assert.equal(key('GET', '/v1/items/search'), 'GET /items/search', 'the literal path wins');
  assert.equal(key('GET', '/v1/items/a%2Fb'), 'GET /items/{id}', 'an encoded slash is one segment');
  assert.equal(key('PUT', '/v1/items/7'), null, 'the path exists, the method does not');
  assert.equal(key('GET', '/v1/items/7/parts'), null);
  assert.equal(key('GET', '/v1items/7'), null, 'a base path ends at a slash');
});

test('an answer maps to the exact status, then its range, then default', () => {
  const operation = (key) => model.operations.find((o) => o.key === key);
  assert.equal(declaredFor(operation('POST /items'), 201), '201');
  assert.equal(declaredFor(operation('POST /items'), 409), '4XX');
  assert.equal(declaredFor(operation('POST /items'), 500), null);
  assert.equal(declaredFor(operation('DELETE /items/{id}'), 500), 'default');
});

test('a claim is a status, a class or alternatives', () => {
  assert.ok(satisfies('200', 200) && !satisfies('200', 201));
  assert.ok(satisfies('4xx', 415) && !satisfies('4xx', 500));
  assert.ok(satisfies('400|422', 422) && !satisfies('400|422', 404));
});

test('a claim is proven by the case that makes it, on the operation it names', () => {
  const report = cover([GET_ONE], {
    'TC-ITEM-01': result('passed', ['POST /v1/items -> 201', 'GET /v1/items/7 -> 200']),
  });
  assert.deepEqual(report.unproven, []);
  assert.deepEqual(row(report, 'GET /items/{id}').proven, ['200']);
  assert.deepEqual(row(report, 'POST /items').seen, ['201'], 'setup is seen, not proven');
  assert.deepEqual(row(report, 'POST /items').claimed, []);
  assert.deepEqual([report.totals.claims, report.totals.proven], [1, 1]);
});

test('neither another case nor another operation proves a claim', () => {
  const other = ['TC-ITEM-02', 'published', '`GET /items/<ID>`.', '`404`.'];
  const report = cover([GET_ONE, other], {
    'TC-ITEM-01': result('passed', ['GET /v1/items/7 -> 404', 'GET /v1/items/search -> 200']),
    'TC-ITEM-02': result('passed', ['GET /v1/items/7 -> 404', 'GET /v1/items/8 -> 200']),
  });
  assert.deepEqual(unproven(report), [['TC-ITEM-01', '200', 'elsewhere']]);
  assert.deepEqual(report.unproven[0].from, ['GET /items/search']);
  assert.deepEqual(row(report, 'GET /items/{id}').claimed, ['200', '404']);
  assert.deepEqual(row(report, 'GET /items/{id}').proven, ['404']);
  assert.deepEqual(row(report, 'GET /items/{id}').seen, ['200']);
});

test('only a passing case proves; each other state gives its reason', () => {
  const cases = ['01', '02', '03', '04'].map((n) => [`TC-ITEM-${n}`, ...GET_ONE.slice(1)]);
  const sent = ['GET /v1/items/7 -> 200'];
  const report = cover(cases, {
    'TC-ITEM-01': result('failed', sent),
    'TC-ITEM-02': result('skipped', []),
    'TC-ITEM-03': result('passed', sent, [{ type: 'issue', name: 'LOCAL-1' }]),
  });
  assert.deepEqual(unproven(report), [
    ['TC-ITEM-01', '200', 'not-passed'],
    ['TC-ITEM-02', '200', 'not-passed'],
    ['TC-ITEM-03', '200', 'known-gap'],
    ['TC-ITEM-04', '200', 'not-run'],
  ]);
  assert.deepEqual(row(report, 'GET /items/{id}').proven, []);
  assert.deepEqual(row(report, 'GET /items/{id}').seen, [], 'nor does it count as seen');
});

test('a claim over several operations goes to the one that answered it', () => {
  const both = [
    'TC-ITEM-01',
    'automated',
    '`POST /items`, then `GET /items/<ID>`.',
    '`201`, `200`.',
  ];
  const report = cover([both], { 'TC-ITEM-01': result('passed', ['POST /v1/items -> 201']) });
  assert.deepEqual(row(report, 'POST /items').proven, ['201']);
  assert.deepEqual(unproven(report), [['TC-ITEM-01', '200', 'not-seen']]);
  assert.deepEqual(report.unproven[0].operations, ['POST /items', 'GET /items/{id}']);
});

test('undeclared answers, unknown requests, unread and unautomated cases are reported', () => {
  const draft = ['TC-ITEM-02', 'approved', '`GET /items/<ID>`.', '`404`.'];
  const silent = ['TC-ITEM-03', 'published', '`GET /items/<ID>`.', 'the same answer twice.'];
  const report = cover([GET_ONE, draft, silent], {
    'TC-ITEM-01': result('passed', [
      'GET /v1/items/7 -> 200',
      'GET /v1/items/8 -> 418',
      'GET /x -> 404',
    ]),
    'TC-ITEM-03': result('passed', []),
  });
  assert.deepEqual(row(report, 'GET /items/{id}').undeclared, ['418']);
  assert.deepEqual(report.unmapped, [
    { case: 'TC-ITEM-01', method: 'GET', path: '/x', status: 404 },
  ]);
  assert.deepEqual(report.unread, ['TC-ITEM-03']);
  assert.equal(report.totals.notAutomated, 1);
  assert.deepEqual(report.unproven, []);
  const text = renderVerified({ runs: ['r1'], startedAt: null, packs: [report] });
  assert.match(text, /### shop: 1 of 1 claimed statuses proven/);
  assert.match(text, /\| `GET \/items\/\{id\}` \| 200, 404 \| 200 \| 200 \| 418 \| 418 \|/);
  assert.match(text, /No status read from Expected: TC-ITEM-03\./);
  assert.match(text, /- TC-ITEM-01: `GET \/x` -> 404/);
});

// ---- the repository's own pack -------------------------------------------------------------------

const vampi = (id, status, exchanges, start) => ({
  ...result(status, exchanges),
  testCaseId: `vampi-v0-${id}`,
  fullName: 'services/vampi/specs/books-authorization.spec.ts › x',
  labels: [{ name: 'run', value: `run-${start}` }],
  start,
  stop: start + 1,
});
const config = {
  api: { environments: { a: { packs: { vampi: { base_url: 'http://h/base' } } } } },
};

test('the latest run is read, with the last attempt of each case', async () => {
  const hour = 3_600_000;
  const report = await verifiedCoverage(
    [
      vampi('TC-BOOK-01', 'passed', ['GET /base/books/v1/x -> 200'], 1),
      vampi('TC-BOOK-03', 'failed', ['GET /base/books/v1/x -> 200'], hour),
      vampi('TC-BOOK-03', 'passed', ['GET /base/books/v1/x -> 401'], hour + 5),
    ],
    { root: REPO_ROOT, config },
  );
  const [pack] = report.packs;
  assert.deepEqual([pack.pack, pack.totals.proven, pack.totals.passedCases], ['vampi', 1, 1]);
  assert.ok(pack.unproven.some((c) => c.case === 'TC-BOOK-01' && c.reason === 'not-run'));
  assert.equal(await verifiedCoverage([], { root: REPO_ROOT, config }), null);
  const other = { root: REPO_ROOT, config, service: 'petstore' };
  assert.equal(await verifiedCoverage([vampi('TC-BOOK-01', 'passed', [], 1)], other), null);
});

test('the command writes both reports, and exits 2 without a run', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'verified-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const results = join(dir, 'results');
  mkdirSync(results);
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [SCRIPT, '--results', results, '--out', join(dir, 'out'), ...args],
      {
        encoding: 'utf8',
      },
    );
  const empty = run();
  assert.deepEqual([empty.status, /no result of a designed case/.test(empty.stderr)], [2, true]);
  assert.equal(run('--service', 'nope').status, 2);
  const passed = vampi('TC-BOOK-05', 'passed', ['GET /books/v1/x -> 404'], 1);
  writeFileSync(join(results, 'a-result.json'), JSON.stringify(passed));
  const done = run('--json');
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(
    JSON.parse(done.stdout),
    JSON.parse(readFileSync(join(dir, 'out', 'verified.json'), 'utf8')),
  );
  assert.match(readFileSync(join(dir, 'out', 'verified.md'), 'utf8'), /1 of 5 claimed/);
});
