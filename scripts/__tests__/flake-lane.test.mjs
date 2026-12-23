import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../lib/cli.mjs';
import {
  assertZeroRetries,
  blockingVerdicts,
  errorLine,
  flakeLane,
  flakeVerdicts,
  formatTable,
  laneArgs,
  laneSeeds,
  parseRepeats,
  parseSeeds,
  quarantineReport,
  SEED_VARIABLE,
  seedEnv,
} from '../flake-lane.mjs';
import { laneProject } from '../lib/playwright-lane.mjs';

const FIXTURES = join(REPO_ROOT, 'scripts', '__fixtures__', 'flake-lane');
const records = JSON.parse(readFileSync(join(FIXTURES, 'records.json'), 'utf8'));
const byTitle = (verdicts) => Object.fromEntries(verdicts.map((v) => [v.title, v]));

test('repeats are grouped per test and judged stable, flaky, failing or skipped', () => {
  const verdicts = byTitle(flakeVerdicts(records));
  assert.deepEqual(
    Object.entries(verdicts).map(([title, v]) => [title, v.verdict, v.pass, v.fail, v.skip]),
    [
      ['steady', 'stable', 3, 0, 0],
      ['group > wobbly', 'flaky', 2, 1, 0],
      ['broken', 'failing', 0, 3, 0],
      ['data missing', 'skipped', 0, 0, 3],
      ['held back', 'stable', 3, 0, 0],
      ['held back, unsteady', 'flaky', 1, 2, 0],
      ['armed gap', 'stable', 3, 0, 0],
    ],
  );
  assert.ok(verdicts['held back'].quarantined);
  assert.deepEqual(verdicts['held back'].tags, ['@quarantine']);
});

test('the quarantine report lists what to tag and what to release', () => {
  const report = quarantineReport(flakeVerdicts(records), 3);
  assert.deepEqual(
    report.quarantine.map((v) => v.title),
    ['group > wobbly'],
  );
  assert.deepEqual(
    report.release.map((v) => v.title),
    ['held back'],
  );
  assert.deepEqual(
    report.stillUnsteady.map((v) => v.title),
    ['held back, unsteady'],
  );
  // Stable fewer times than asked for is not enough to release.
  assert.deepEqual(quarantineReport(flakeVerdicts(records), 5).release, []);
});

test('only non-quarantined flaky or failing tests block the lane', () => {
  assert.deepEqual(
    blockingVerdicts(flakeVerdicts(records)).map((v) => v.title),
    ['group > wobbly', 'broken'],
  );
});

test('gate lanes refuse a non-zero QA_RETRIES', () => {
  assert.doesNotThrow(() => assertZeroRetries({}));
  assert.doesNotThrow(() => assertZeroRetries({ QA_RETRIES: '0' }));
  assert.throws(() => assertZeroRetries({ QA_RETRIES: '2' }), /QA_RETRIES=2 .*zero retries/);
  assert.throws(() => flakeLane({ repeats: 2 }, REPO_ROOT, { QA_RETRIES: '1' }), /zero retries/);
});

test('arguments, repeat counts, errors and tables', () => {
  assert.deepEqual(
    laneArgs({
      files: ['a.spec.ts'],
      project: laneProject({}),
      grep: '@smoke',
      grepInvert: '@quarantine',
      repeats: 5,
    }),
    [
      '--project=api-*',
      '--grep',
      '@smoke',
      '--grep-invert',
      '@quarantine',
      '--repeat-each=5',
      'a.spec.ts',
    ],
  );
  assert.deepEqual(laneArgs({ project: laneProject({ service: 'shop' }), repeats: 2 }), [
    '--project=api-shop',
    '--repeat-each=2',
  ]);
  assert.deepEqual(
    laneArgs({ project: laneProject({ service: 'shop', project: 'x' }), repeats: 2 }),
    ['--project=x', '--repeat-each=2'],
  );
  assert.equal(parseRepeats('3'), 3);
  assert.throws(() => parseRepeats('1'), /at least 2/);
  assert.throws(() => parseRepeats('x'), /at least 2/);
  const colour = String.fromCharCode(27);
  assert.equal(
    errorLine({ errors: [`${colour}[31mError: red${colour}[39m\n  at x`] }),
    'Error: red',
  );
  assert.equal(errorLine(undefined), '');
  assert.equal(
    formatTable(
      [{ a: 'x', b: 'long value' }],
      [
        ['A', (r) => r.a],
        ['Bee', (r) => r.b],
      ],
    ),
    'A  Bee\n-  ----------\nx  long value',
  );
});

test('a non-zero Playwright exit that no failed repeat explains fails the lane; a killed run throws', () => {
  const repeat = (outcome, tags = []) => ({
    title: 't',
    titlePath: ['t'],
    file: 'a.spec.ts',
    line: 1,
    project: 'offline',
    tags,
    outcome,
    attempts: [{ status: outcome === 'expected' ? 'passed' : 'failed', retry: 0 }],
  });
  const lane = (overrides) => () => ({
    exitCode: 0,
    runnerError: null,
    records: [repeat('expected'), repeat('expected')],
    stdout: '',
    stderr: '',
    ...overrides,
  });
  const run = (fake) => flakeLane({ project: 'offline', repeats: 2 }, REPO_ROOT, {}, fake);

  assert.equal(run(lane({})).code, 0);
  const teardown = run(lane({ exitCode: 1, stderr: 'Error in global teardown' }));
  assert.equal(teardown.code, 1);
  assert.match(teardown.report.failure, /exited 1 although no case failed/);
  const quarantined = run(
    lane({
      exitCode: 1,
      records: [repeat('expected', ['@quarantine']), repeat('unexpected', ['@quarantine'])],
    }),
  );
  assert.deepEqual(
    [quarantined.code, quarantined.report.failure],
    [0, null],
    'a failing quarantined repeat explains the exit and does not block',
  );
  assert.throws(
    () => run(lane({ exitCode: 1, runnerError: 'killed by SIGTERM' })),
    /Playwright did not finish: killed by SIGTERM/,
  );
});

test('end to end: repeated runs of an offline project expose the flaky tests', () => {
  const { code, report } = flakeLane(
    {
      project: 'offline',
      repeats: 4,
      grepInvert: '@seeds',
      quarantineReport: true,
      config: 'scripts/__fixtures__/flake-lane/project/playwright.config.mjs',
    },
    REPO_ROOT,
    {},
  );
  assert.equal(code, 1);
  assert.deepEqual(
    report.verdicts.map((v) => [v.title, v.verdict, v.pass, v.fail]),
    [
      ['always passes', 'stable', 4, 0],
      ['passes on even repeats only', 'flaky', 2, 2],
      ['always fails', 'failing', 0, 4],
      ['held back but steady', 'stable', 4, 0],
      ['held back and still unsteady @quarantine', 'flaky', 1, 3],
    ],
  );
  assert.deepEqual(
    report.quarantine.quarantine.map((v) => v.title),
    ['passes on even repeats only'],
  );
  assert.deepEqual(
    report.quarantine.release.map((v) => v.title),
    ['held back but steady'],
  );
});

test('seeds: distinct, derived from QA_SEED, and named as helpers/rng.ts reads them', () => {
  assert.deepEqual(laneSeeds(3, { QA_SEED: '42' }), ['42', '42-1', '42-2']);
  assert.match(laneSeeds(1, {})[0], /^\d+$/);
  assert.equal(parseSeeds('3'), 3);
  assert.throws(() => parseSeeds('0'), /positive integer/);
  assert.throws(() => parseSeeds('2.5'), /positive integer/);
  const rng = readFileSync(join(REPO_ROOT, 'helpers', 'rng.ts'), 'utf8');
  assert.match(rng, new RegExp(`SEED_VARIABLE = '${SEED_VARIABLE}'`));
});

test('the processes of the seeds are one run and overwrite nothing of each other', () => {
  const env = { QA_RUN_ID: 'r1', QA_JUNIT_REPORT: 'reports/junit.xml' };
  const [first, second] = [0, 1].map((i) => seedEnv(['a', 'a-1'], i, env));
  assert.deepEqual([first.QA_SEED, second.QA_SEED], ['a', 'a-1']);
  assert.deepEqual([first.QA_RUN_ID, second.QA_RUN_ID], ['r1', 'r1']);
  assert.deepEqual([first.QA_KEEP_RESULTS, second.QA_KEEP_RESULTS], [undefined, '1']);
  assert.equal(second.QA_JUNIT_REPORT, 'reports/junit-seed-2.xml');
  // One seed is the lane as it was: the caller's reports keep their names.
  assert.equal(seedEnv(['a'], 0, env).QA_JUNIT_REPORT, undefined);
});

test('end to end: seed-dependent tests are told apart from flaky ones, with their seeds', () => {
  const announced = [];
  const { code, report } = flakeLane(
    {
      project: 'offline',
      repeats: 2,
      seeds: 3,
      quarantineReport: true,
      config: 'scripts/__fixtures__/flake-lane/project/playwright.config.mjs',
    },
    REPO_ROOT,
    { QA_SEED: 'fixture', QA_RUN_ID: 'fixture' },
    undefined,
    (line) => announced.push(line),
  );
  const all = ['fixture', 'fixture-1', 'fixture-2'];
  assert.equal(code, 1);
  assert.deepEqual(
    announced.map((line) => line.split('QA_SEED=')[1]),
    all,
  );
  assert.deepEqual(
    report.verdicts.map((v) => [v.title, v.verdict, v.failedSeeds]),
    [
      ['always passes', 'stable', []],
      ['passes on even repeats only', 'flaky', all],
      ['always fails', 'failing', all],
      ['held back but steady', 'stable', []],
      ['held back and still unsteady @quarantine', 'flaky', all],
      ['fails with one seed @seeds', 'seed-dependent', ['fixture-1']],
      ['flaky with one seed only @seeds', 'flaky', ['fixture-2']],
    ],
  );
  assert.deepEqual(
    report.quarantine.quarantine.map((v) => v.title),
    ['passes on even repeats only', 'flaky with one seed only @seeds'],
    'a seed-dependent test is fixed or filed, not quarantined',
  );
  assert.deepEqual(
    report.quarantine.release.map((v) => v.title),
    ['held back but steady'],
  );
});
