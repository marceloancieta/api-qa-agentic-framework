import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { REPO_ROOT, servicePacks } from '../lib/cli.mjs';
import { existsSync } from 'node:fs';
import {
  caseStates,
  faultFileProblems,
  faultLane,
  judgeFaults,
  laneCode,
  PACK_FILE,
  readFaults,
  resolvePair,
} from '../fault-lane.mjs';

const PROJECT = join(REPO_ROOT, 'scripts', '__fixtures__', 'fault-lane', 'project');
const env = {}; // no QA_* variable of the machine that runs the tests

const record = (id, status = 'passed', overrides = {}) => ({
  title: `${id} a case`,
  project: 'api-demo',
  expectedStatus: 'passed',
  outcome: { passed: 'expected', skipped: 'skipped' }[status] ?? 'unexpected',
  attempts: [{ status, retry: 0, errors: status === 'failed' ? ['Error: boom\nstack'] : [] }],
  ...overrides,
});
const knownGap = (id) => record(id, 'failed', { expectedStatus: 'failed', outcome: 'expected' });
const fault = (...cases) => ({ id: 'f', fault: 'wrong', cases });
const judge = (faults, faulty, sound) => judgeFaults(faults, caseStates(faulty), caseStates(sound));

test('a fault is detected only when each of its cases fails on faulty and passes on sound', () => {
  const pass = record('TC-A-01');
  const fail = record('TC-A-01', 'failed');
  const cases = [
    [[fail], [pass], 'detected'],
    [[pass], [pass], 'missed'],
    [[fail], [fail], 'unproven'],
    [[pass], [fail], 'unproven'],
    [[], [pass], 'unproven'],
    [[fail], [], 'unproven'],
    [[record('TC-A-01', 'timedOut')], [pass], 'unproven'],
    [[record('TC-A-01', 'interrupted')], [pass], 'unproven'],
    [[record('TC-A-01', 'skipped')], [pass], 'unproven'],
    [[knownGap('TC-A-01')], [pass], 'unproven'],
    [[fail], [record('TC-A-01', 'skipped')], 'unproven'],
    [[fail], [knownGap('TC-A-01')], 'unproven'],
  ];
  for (const [faulty, sound, verdict] of cases) {
    const [result] = judge([fault('TC-A-01')], faulty, sound).faults;
    assert.equal(result.verdict, verdict, JSON.stringify(result.cases));
  }
});

test('one blind case among several makes the fault missed, and each case keeps its states', () => {
  const [result] = judge(
    [fault('TC-A-01', 'TC-A-02')],
    [record('TC-A-01', 'failed'), record('TC-A-02')],
    [record('TC-A-01'), record('TC-A-02')],
  ).faults;
  assert.equal(result.verdict, 'missed');
  assert.deepEqual(result.cases, [
    { id: 'TC-A-01', faulty: 'failed', sound: 'passed', error: 'Error: boom' },
    { id: 'TC-A-02', faulty: 'passed', sound: 'passed', error: '' },
  ]);
});

test('failures no fault names are unexpected, or broken when the sound version fails too', () => {
  const report = judge(
    [fault('TC-A-01')],
    [
      record('TC-A-01', 'failed'),
      record('TC-A-02', 'failed'),
      record('TC-A-03', 'failed'),
      record('TC-A-04', 'timedOut'),
      record('TC-A-05', 'skipped'),
      knownGap('TC-A-06'),
    ],
    [record('TC-A-01'), record('TC-A-02'), record('TC-A-03', 'failed'), record('TC-A-04')],
  );
  assert.deepEqual(
    report.unexpected.map((c) => c.id),
    ['TC-A-02', 'TC-A-04'],
  );
  assert.deepEqual(
    report.broken.map((c) => c.id),
    ['TC-A-03'],
  );
  assert.equal(laneCode(report), 1);
});

test('the lane passes only with every fault detected and nothing else failing', () => {
  const clean = { faults: [{ verdict: 'detected' }], unexpected: [], broken: [] };
  assert.equal(laneCode(clean), 0);
  assert.equal(laneCode({ ...clean, faults: [{ verdict: 'missed' }] }), 1);
  assert.equal(laneCode({ ...clean, faults: [{ verdict: 'unproven' }] }), 1);
  assert.equal(laneCode({ ...clean, unexpected: [{}] }), 1);
  assert.equal(laneCode({ ...clean, broken: [{}] }), 1);
});

test('a case with several tests fails when any of them fails', () => {
  const states = caseStates([record('TC-A-01'), record('TC-A-01', 'failed'), record('TC-A-01')]);
  assert.deepEqual([states.size, states.get('TC-A-01').state], [1, 'failed']);
});

test('the pack file is checked, with every problem named', () => {
  const known = new Set(['TC-A-01']);
  const valid = { faulty: 'bad', sound: 'good', faults: [fault('TC-A-01')] };
  assert.deepEqual(faultFileProblems(valid, known), []);
  const problems = (overrides) => faultFileProblems({ ...valid, ...overrides }, known).join('\n');
  assert.match(problems({ sound: 'bad' }), /same environment, "bad"/);
  assert.match(problems({ faulty: undefined }), /"faulty" must name/);
  assert.match(problems({ fault: [] }), /unknown key "fault"/);
  assert.match(problems({ faults: [] }), /at least one fault/);
  assert.match(problems({ faults: [fault()] }), /at least one case id/);
  assert.match(problems({ faults: [fault('TC-A-99')] }), /no spec of the pack has case "TC-A-99"/);
  assert.match(problems({ faults: [fault('TC-A-01'), fault('TC-A-01')] }), /id "f" is repeated/);
  assert.match(problems({ faults: [{ ...fault('TC-A-01'), note: 'x' }] }), /unknown key "note"/);
  assert.deepEqual(faultFileProblems([], known), ['it must hold an object']);
});

test('every faults.json of the repository is valid and names two deployments', () => {
  const packs = servicePacks().filter((pack) =>
    existsSync(join(REPO_ROOT, 'services', pack, PACK_FILE)),
  );
  for (const pack of packs) resolvePair(pack, readFaults(pack), REPO_ROOT, env);
});

test('an override that sends both sides to one deployment is refused', () => {
  const config = readFaults('demo', PROJECT);
  assert.equal(resolvePair('demo', config, PROJECT, env).faulty.baseUrl, 'http://localhost:2');
  assert.throws(
    () => resolvePair('demo', config, PROJECT, { QA_DEMO_BASE_URL: 'http://localhost:3' }),
    /both resolve to http:\/\/localhost:3/,
  );
});

test('a run that says nothing about the suite stops the lane', () => {
  const lane = (overrides) => () => ({
    exitCode: 1,
    runnerError: null,
    records: [record('TC-DEMO-01', 'failed')],
    stdout: '',
    stderr: '',
    ...overrides,
  });
  const stops = (overrides, message) =>
    assert.throws(() => faultLane('demo', { root: PROJECT, env, run: lane(overrides) }), message);
  const preflight = { ...record('preflight', 'failed'), project: 'preflight-demo' };
  stops({ records: [preflight, record('TC-DEMO-01', 'skipped')] }, /preflight failed: Error: boom/);
  stops({ records: [] }, /although no case failed/);
  stops({ exitCode: 0, records: [] }, /no case ran/);
  stops({ runnerError: 'killed by SIGKILL' }, /did not finish: killed by SIGKILL/);
  stops({ records: [record('TC-DEMO-01')] }, /although no case failed/);
  const retried = record('TC-DEMO-01', 'failed', { attempts: [{}, {}] });
  stops({ records: [retried] }, /retried/);
  assert.throws(
    () => faultLane('demo', { root: PROJECT, env: { QA_RETRIES: '1' }, run: lane({}) }),
    /QA_RETRIES=1/,
  );
});

test('the faulty version runs first, so the results left on disk are the sound ones', () => {
  const seen = [];
  const run = (_root, args, given) => {
    seen.push([args[0], given.QA_ENV]);
    return { exitCode: 0, runnerError: null, records: [record('TC-DEMO-01')] };
  };
  faultLane('demo', { root: PROJECT, env, run });
  assert.deepEqual(seen, [
    ['--project=api-demo', 'faulty'],
    ['--project=api-demo', 'sound'],
  ]);
});

test('end to end: detected, missed, unproven, unexpected and broken in an offline project', () => {
  const report = faultLane('demo', { root: PROJECT, env });
  assert.deepEqual(
    report.faults.map((f) => [f.id, f.verdict]),
    [
      ['seen', 'detected'],
      ['unseen', 'missed'],
      ['always-red', 'unproven'],
    ],
  );
  assert.match(report.faults[0].cases[0].error, /the status/);
  assert.deepEqual(
    [report.unexpected, report.broken].map((list) => list.map((c) => c.id)),
    [['TC-DEMO-04'], ['TC-DEMO-05']],
  );
});
