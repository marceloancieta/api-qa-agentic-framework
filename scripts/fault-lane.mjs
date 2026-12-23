#!/usr/bin/env node
/**
 * Fault-detection lane (FUT-17): does the suite find the faults it exists to find?
 *
 * Why. A green suite says that nothing it checks is broken, not that it would notice if something
 * were. When a pack has two versions of the same API, one with known faults and one without, the
 * same specs answer that: a case that names a fault must fail on the faulty version and pass on the
 * sound one. A case that fails on both proves nothing, and one that passes on both is blind.
 *
 * The pack declares the pair and its faults in services/<pack>/faults.json:
 *
 *   { "faulty": "<environment>", "sound": "<environment>",
 *     "faults": [{ "id": "...", "fault": "what is wrong", "cases": ["TC-<FEATURE>-NN"] }] }
 *
 * `faulty` and `sound` are qa-config environments with an entry for the pack; QA_ENV is not read.
 * The lane refuses a pair that resolves to one base URL (a QA_<PACK>_BASE_URL override applies to
 * both), and a case that no spec of the pack has.
 *
 * Run. The pack's whole project (`api-<pack>`) runs twice with zero retries: on the faulty version
 * first and on the sound one last, so `allure-results/` ends with the results of the sound one. As
 * in every run, `@destructive` and `@quarantine` cases are left out. A preflight that fails stops
 * the lane (reachability rule).
 *
 * Verdicts, one per declared fault:
 *   detected   every one of its cases failed on the faulty version and passed on the sound one
 *   missed     a case passed on the faulty version: the suite does not see the fault
 *   unproven   nothing can be said: a case did not pass on the sound version, or on the faulty one
 *              it was skipped, did not run, timed out or is armed as a known gap
 * and two lists of cases that no fault names:
 *   unexpected failed on the faulty version only: a fault to declare, or a failure of another kind
 *   broken     failed on the sound version: the pair is not a baseline until it is explained
 *
 * The report is reports/faults/<pack>.json. The quality gate's `fault_detection` check judges the
 * share of faults detected.
 *
 *   node scripts/fault-lane.mjs --service pack [--list]
 *
 * `--list` checks the pack's file and prints its faults without running anything (offline).
 *
 * Exit codes: 0 every fault detected and no case unexpected or broken; 1 otherwise; 2 the lane
 * could not run (bad arguments or pack file, an environment without the pack, an API that does not
 * answer, a Playwright process that did not finish).
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  packEnvironment,
  readService,
  readTextIfExists,
  REPO_ROOT,
  servicePacks,
} from './lib/cli.mjs';
import { loadCorpus } from './lib/corpus.mjs';
import { loadLocalEnv } from './lib/env.mjs';
import {
  assertZeroRetries,
  errorLine,
  exitDetail,
  formatTable,
  GATE_ENV,
  packProject,
  processReports,
  retriedRecords,
  runLane,
  unexplainedExit,
} from './lib/playwright-lane.mjs';

export const PACK_FILE = 'faults.json';
export const REPORTS_DIR = join('reports', 'faults');
export const SIDES = ['faulty', 'sound']; // the order they run in
const PACK_KEYS = ['$comment', ...SIDES, 'faults'];
const FAULT_KEYS = ['id', 'fault', 'cases'];
const CASE_ID = /^(TC-[A-Z][A-Z0-9]*-\d+)\b/;
const FAILURES = ['failed', 'errored'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const unknownKeys = (value, known, where) =>
  Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => `${where}unknown key "${key}" (known: ${known.join(', ')})`);

// ---------------------------------------------------------------------------------------------
// The pack's file

/** Every problem of a parsed faults.json; `known` holds the case ids of the pack's specs. */
export function faultFileProblems(config, known) {
  if (!isObject(config)) return ['it must hold an object'];
  const problems = unknownKeys(config, PACK_KEYS, '');
  for (const side of SIDES) {
    if (!isText(config[side])) problems.push(`"${side}" must name a qa-config environment`);
  }
  if (isText(config.faulty) && config.faulty === config.sound) {
    problems.push(`"faulty" and "sound" are the same environment, "${config.sound}"`);
  }
  if (!Array.isArray(config.faults) || config.faults.length === 0) {
    return [...problems, '"faults" must be a list with at least one fault'];
  }
  const ids = new Set();
  config.faults.forEach((fault, index) => {
    const where = `faults[${index}]: `;
    if (!isObject(fault)) {
      problems.push(`${where}must be an object`);
      return;
    }
    problems.push(...unknownKeys(fault, FAULT_KEYS, where));
    for (const key of ['id', 'fault']) {
      if (!isText(fault[key])) problems.push(`${where}"${key}" must be a text`);
    }
    if (ids.has(fault.id)) problems.push(`${where}id "${fault.id}" is repeated`);
    ids.add(fault.id);
    if (!Array.isArray(fault.cases) || fault.cases.length === 0) {
      problems.push(`${where}"cases" must list at least one case id`);
      return;
    }
    for (const id of fault.cases) {
      if (!known.has(id)) problems.push(`${where}no spec of the pack has case "${id}"`);
    }
  });
  return problems;
}

/** The checked faults.json of a pack. Throws with every problem at once. */
export function readFaults(pack, root = REPO_ROOT) {
  readService(pack, root); // an unknown pack is named as such, not as a missing file
  const file = `services/${pack}/${PACK_FILE}`;
  const text = readTextIfExists(join(root, file));
  if (text === null) {
    throw new Error(`${file} does not exist: the pack declares no faulty and sound version`);
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`, { cause: error });
  }
  const known = new Set(
    loadCorpus(root, pack).flatMap((spec) => spec.tests.map((test) => test.caseId)),
  );
  const problems = faultFileProblems(config, known);
  if (problems.length > 0) throw new Error(`${file}:\n  - ${problems.join('\n  - ')}`);
  return config;
}

/** `{ faulty, sound }`, each `{ environment, baseUrl }`; throws when both are one deployment. */
export function resolvePair(pack, config, root = REPO_ROOT, env = process.env) {
  const [faulty, sound] = SIDES.map((side) => {
    const { name, baseUrl } = packEnvironment(pack, root, { ...env, QA_ENV: config[side] });
    return { environment: name, baseUrl };
  });
  if (faulty.baseUrl === sound.baseUrl) {
    throw new Error(
      `"${faulty.environment}" and "${sound.environment}" both resolve to ${sound.baseUrl}; the ` +
        'lane needs two deployments (a base URL override applies to both: unset it)',
    );
  }
  return { faulty, sound };
}

// ---------------------------------------------------------------------------------------------
// Classification

/** What one record says: passed, failed, skipped, known-gap (still fails as armed) or errored. */
function recordState(record) {
  if (record.outcome === 'skipped') return 'skipped';
  if (record.outcome === 'expected') {
    return record.expectedStatus === 'failed' ? 'known-gap' : 'passed';
  }
  // Only a failed assertion or call shows a fault: a timeout or an interruption can have any cause.
  return record.attempts.at(-1)?.status === 'failed' ? 'failed' : 'errored';
}

// A case with several tests takes the first of these that any of them has.
const PRECEDENCE = ['errored', 'failed', 'skipped', 'known-gap', 'passed'];

/** Map of case id to `{ state, title, error }` for the records of one side's run. */
export function caseStates(records) {
  const states = new Map();
  for (const record of records) {
    const id = CASE_ID.exec(record.title)?.[1] ?? record.title;
    const state = recordState(record);
    const before = states.get(id);
    if (before && PRECEDENCE.indexOf(before.state) <= PRECEDENCE.indexOf(state)) continue;
    const error = FAILURES.includes(state) ? errorLine(record.attempts.at(-1)) : '';
    states.set(id, { state, title: record.title, error });
  }
  return states;
}

const NOT_RUN = { state: 'not-run', title: null, error: '' };

function judgeFault(fault, faulty, sound) {
  const cases = fault.cases.map((id) => {
    const onFaulty = faulty.get(id) ?? NOT_RUN;
    const onSound = sound.get(id) ?? NOT_RUN;
    return { id, faulty: onFaulty.state, sound: onSound.state, error: onFaulty.error };
  });
  let verdict = 'detected';
  if (cases.some((c) => c.sound !== 'passed')) verdict = 'unproven';
  else if (cases.some((c) => c.faulty === 'passed')) verdict = 'missed';
  else if (cases.some((c) => c.faulty !== 'failed')) verdict = 'unproven';
  return { id: fault.id, fault: fault.fault, verdict, cases };
}

/** `{ faults, unexpected, broken }` from the case states of both sides (see the header). */
export function judgeFaults(faults, faulty, sound) {
  const declared = new Set(faults.flatMap((fault) => fault.cases));
  const undeclaredFailures = (states) =>
    [...states].filter(([id, { state }]) => !declared.has(id) && FAILURES.includes(state));
  const listed = ([id, { title, error }]) => ({ id, title, error });
  const failsOnSound = (id) => FAILURES.includes(sound.get(id)?.state);
  return {
    faults: faults.map((fault) => judgeFault(fault, faulty, sound)),
    unexpected: undeclaredFailures(faulty)
      .filter(([id]) => !failsOnSound(id))
      .map(listed),
    broken: undeclaredFailures(sound).map(listed),
  };
}

// ---------------------------------------------------------------------------------------------
// Running

/** The records of one side's cases; throws when the run says nothing about the suite. */
function runSide(side, { pack, target, root, env, run }) {
  const project = packProject(pack);
  const lane = run(root, [`--project=${project}`], {
    ...GATE_ENV,
    ...processReports(env, `${pack}-${side}`),
    QA_ENV: target.environment,
  });
  const where = `${side} version ("${target.environment}", ${target.baseUrl})`;
  if (retriedRecords(lane.records).length > 0) {
    throw new Error(`${where}: a case was retried although QA_RETRIES=0`);
  }
  const preflight = lane.records.find(
    (record) => record.project !== project && record.outcome === 'unexpected',
  );
  if (preflight) {
    throw new Error(`${where}: preflight failed: ${errorLine(preflight.attempts.at(-1))}`);
  }
  const records = lane.records.filter((record) => record.project === project);
  const failure = unexplainedExit(
    lane,
    records.some((record) => record.outcome === 'unexpected'),
  );
  if (failure) throw new Error(`${where}: ${failure}`);
  if (records.length === 0) throw new Error(`${where}: no case ran. ${exitDetail(lane)}`);
  return records;
}

/** Run both sides and return the report. `run` replaces `runLane` in tests. */
export function faultLane(
  pack,
  { root = REPO_ROOT, env = process.env, run = runLane, log = () => {} } = {},
) {
  assertZeroRetries(env);
  const config = readFaults(pack, root);
  const pair = resolvePair(pack, config, root, env);
  const states = {};
  for (const side of SIDES) {
    const target = pair[side];
    log(`fault-lane: ${pack} on the ${side} version, "${target.environment}" (${target.baseUrl})`);
    states[side] = caseStates(runSide(side, { pack, target, root, env, run }));
  }
  return { pack, ...pair, ...judgeFaults(config.faults, states.faulty, states.sound) };
}

/** 0 when every fault is detected and nothing else failed, else 1. */
export function laneCode({ faults, unexpected, broken }) {
  const clean = unexpected.length === 0 && broken.length === 0;
  return clean && faults.every((fault) => fault.verdict === 'detected') ? 0 : 1;
}

function printReport(report) {
  const rows = report.faults.flatMap((fault) =>
    fault.cases.map((entry) => ({ ...entry, fault: fault.id, verdict: fault.verdict })),
  );
  console.log(
    formatTable(rows, [
      ['Verdict', (r) => r.verdict],
      ['Fault', (r) => r.fault],
      ['Case', (r) => r.id],
      ['Faulty', (r) => r.faulty],
      ['Sound', (r) => r.sound],
      ['Failure on the faulty version', (r) => r.error],
    ]),
  );
  const list = (heading, cases) => {
    if (cases.length === 0) return;
    console.log(`\n${heading} (${cases.length}):`);
    for (const { title, error } of cases) console.log(`  ${title}\n    ${error}`);
  };
  list('Unexpected: failed on the faulty version only, and no fault names them', report.unexpected);
  list('Broken: failed on the sound version', report.broken);
  const count = (verdict) => report.faults.filter((fault) => fault.verdict === verdict).length;
  console.log(
    `\nfault-lane: ${count('detected')} of ${report.faults.length} fault(s) detected, ` +
      `${count('missed')} missed, ${count('unproven')} unproven; ` +
      `${report.unexpected.length} unexpected, ${report.broken.length} broken`,
  );
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: { service: { type: 'string' }, list: { type: 'boolean', default: false } },
  });
  const pack = values.service;
  if (!pack) {
    throw new Error(`name the pack with --service <name> (packs: ${servicePacks().join(', ')})`);
  }
  if (values.list) {
    const { faulty, sound, faults } = readFaults(pack);
    console.log(`fault-lane: ${pack}, faulty "${faulty}", sound "${sound}"`);
    for (const { id, fault, cases } of faults)
      console.log(`  ${id} [${cases.join(', ')}] ${fault}`);
    return 0;
  }
  loadLocalEnv();
  // Removed first, so a lane that stops halfway leaves no earlier report for the quality gate.
  const file = join(REPORTS_DIR, `${pack}.json`);
  const path = resolve(REPO_ROOT, file);
  rmSync(path, { force: true });
  const report = faultLane(pack, { log: console.log });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  printReport(report);
  console.log(`fault-lane: report ${file.replace(/\\/g, '/')}`);
  return laneCode(report);
}

const entryScript = process.argv[1];
if (entryScript && pathToFileURL(entryScript).href === import.meta.url) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`fault-lane: ${error.message}`);
    process.exitCode = 2;
  }
}
