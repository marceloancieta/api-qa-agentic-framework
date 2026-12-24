#!/usr/bin/env node
/**
 * Anti-flake lane: run a selection of tests several times in one Playwright process and report the
 * tests whose repeats disagree.
 *
 * Why. A retry turns an intermittent failure into a green run, so the failure is never looked at and
 * the randomness or timing problem behind it (L-27) stays in the suite. Gate lanes therefore run with
 * zero retries, and flakiness is measured on purpose here instead: `--repeat-each=N` executes every
 * selected test N times with retries forced to 0, and a test that both passed and failed is flaky.
 *
 * Seeds. A test derives its data from the root seed (QA_SEED) and its title (helpers/rng.ts), never
 * from the repeat, so every repeat of one process sends the same data and a case that fails only with
 * some data looks stable or broken. `--seeds N` runs the selection in N processes, each with a seed
 * of its own: a test that fails every repeat with some seeds and passes every repeat with others is
 * `seed-dependent` (its data decides, and the seed replays it), apart from a flaky one, whose repeats
 * disagree under one seed. The first seed is QA_SEED, or a random one, and the others derive from
 * it, so QA_SEED=<first seed> repeats the whole lane. Each failure is listed with its seeds.
 *
 * Quarantine convention.
 *   - A test confirmed flaky by this lane gets the tag `@quarantine` (in the title or in
 *     `{ tag: '@quarantine' }`) together with a link to the issue that tracks the fix.
 *   - Every other run leaves quarantined tests out: the suite, smoke, the known-gap, published and
 *     destructive lanes (the `grepInvert` of each `api-<pack>` project, `projectTagFilter` in
 *     scripts/lib/tags.mjs). This lane alone keeps them, by setting QA_INCLUDE_QUARANTINE=1 for its
 *     Playwright process; the variable is internal, never set by hand.
 *     Gate lanes run with zero retries, so nothing can hide behind a retry.
 *   - Quarantine is temporary: this lane keeps running the quarantined tests, and a quarantined test
 *     that passes every one of its N repeats is reported as a candidate for release.
 *
 *   node scripts/flake-lane.mjs [files...] [--service pack] [--project name] [--grep re]
 *                               [--grep-invert re] [--repeat-each 5] [--seeds 1]
 *                               [--quarantine-report] [--config file] [--json]
 *
 * With `--seeds`, `--repeat-each` is 2 unless given: the fewest repeats that can disagree.
 *
 * `--quarantine-report` adds what to change in the specs: flaky tests to quarantine and quarantined
 * ones to release. `npm run lanes:flake` always passes it.
 *
 * The selection runs in every pack's project (`api-*`), or in one pack's (`api-<pack>`) with
 * `--service`; an explicit `--project` replaces either.
 *
 * Exit codes: 0 every non-quarantined test was stable; 1 a non-quarantined test was flaky,
 * seed-dependent or failed in every repeat, or Playwright exited non-zero although no repeat failed (L-49); 2 the lane could
 * not run (bad arguments, retries enabled, no report, a Playwright process that was killed or could
 * not start).
 */

import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './lib/cli.mjs';
import {
  QUARANTINE_TAG,
  assertZeroRetries,
  GATE_ENV,
  retriedRecords,
  formatTable,
  errorLine,
  normalizeTags,
  laneProject,
  processReports,
  runLane,
  unexplainedExit,
} from './lib/playwright-lane.mjs';
import { RUN_ID_VARIABLE, runId } from './lib/log.mjs';
import { FLAKE_LANE_ENV } from './lib/tags.mjs';

export {
  QUARANTINE_TAG,
  assertZeroRetries,
  GATE_ENV,
  retriedRecords,
  formatTable,
  errorLine,
  normalizeTags,
};

export const DEFAULT_REPEATS = 5;
/** Repeats per seed with `--seeds`: the fewest that can disagree. */
export const REPEATS_PER_SEED = 2;
/** The variable helpers/rng.ts reads the root seed from; a unit test keeps the two equal. */
export const SEED_VARIABLE = 'QA_SEED';

/** The environment this lane hands to Playwright: zero retries, and the quarantined tests kept. */
export const LANE_ENV = Object.freeze({ ...GATE_ENV, [FLAKE_LANE_ENV]: '1' });

// ---------------------------------------------------------------------------------------------
// Verdicts

/** One repeat's result: `pass`, `fail` or `skip`, judged by Playwright's outcome for that run. */
export function repeatResult(record) {
  if (record.outcome === 'skipped') return 'skip';
  return record.outcome === 'expected' ? 'pass' : 'fail';
}

/**
 * Group the records of a repeated run per test and give each a verdict:
 *   stable          every executed repeat passed
 *   failing         every executed repeat failed (a real failure, not flakiness)
 *   flaky           the repeats disagree under one seed
 *   seed-dependent  the repeats of each seed agree, and the seeds disagree
 *   skipped         no repeat executed
 * `failedSeeds` lists the seeds with a failed repeat. A record without a `seed` counts as one seed.
 */
export function flakeVerdicts(records) {
  const groups = new Map();
  for (const record of records) {
    const key = [record.project, record.file, record.line, record.titlePath.join(' > ')].join('|');
    if (!groups.has(key)) {
      groups.set(key, {
        title: record.titlePath.join(' > '),
        file: record.file,
        line: record.line,
        project: record.project,
        tags: normalizeTags(record.tags),
        pass: 0,
        fail: 0,
        skip: 0,
        bySeed: new Map(),
      });
    }
    const group = groups.get(key);
    const result = repeatResult(record);
    group[result] += 1;
    group.bySeed.set(record.seed, (group.bySeed.get(record.seed) ?? new Set()).add(result));
  }
  return [...groups.values()].map(({ bySeed, ...group }) => {
    const seeds = [...bySeed];
    const disagree = seeds.some(([, results]) => results.has('pass') && results.has('fail'));
    const verdict =
      group.pass + group.fail === 0
        ? 'skipped'
        : group.fail === 0
          ? 'stable'
          : group.pass === 0
            ? 'failing'
            : disagree
              ? 'flaky'
              : 'seed-dependent';
    return {
      ...group,
      failedSeeds: seeds.filter(([, results]) => results.has('fail')).map(([seed]) => seed),
      quarantined: group.tags.includes(QUARANTINE_TAG),
      verdict,
    };
  });
}

/**
 * What to change in the specs: flaky tests not yet quarantined, and quarantined tests that passed
 * all `repeats` runs (candidates to release, after the fix is confirmed). A seed-dependent test is
 * not one to tag: its seed replays it, so it can be fixed or filed at once.
 */
export function quarantineReport(verdicts, repeats) {
  return {
    quarantine: verdicts.filter((v) => v.verdict === 'flaky' && !v.quarantined),
    release: verdicts.filter(
      (v) => v.quarantined && v.verdict === 'stable' && v.pass >= repeats && v.skip === 0,
    ),
    stillUnsteady: verdicts.filter((v) => v.quarantined && v.verdict !== 'stable'),
  };
}

/** Tests that make the lane fail: flaky, seed-dependent or always failing, outside quarantine. */
export function blockingVerdicts(verdicts) {
  return verdicts.filter(
    (v) => !v.quarantined && ['flaky', 'seed-dependent', 'failing'].includes(v.verdict),
  );
}

/** Playwright arguments for a detection run. */
export function laneArgs({ files = [], project, grep, grepInvert, repeats, config }) {
  const args = [];
  if (config) args.push('--config', config);
  if (project) args.push(`--project=${project}`);
  if (grep) args.push('--grep', grep);
  if (grepInvert) args.push('--grep-invert', grepInvert);
  args.push(`--repeat-each=${repeats}`, ...files);
  return args;
}

// ---------------------------------------------------------------------------------------------
// Command line

export function parseRepeats(raw) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 2) {
    throw new Error(`--repeat-each must be an integer of at least 2, got "${raw}".`);
  }
  return value;
}

export function parseSeeds(raw) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--seeds must be a positive integer, got "${raw}".`);
  }
  return value;
}

/** `count` distinct root seeds: QA_SEED or a random one, then seeds derived from it. */
export function laneSeeds(count, env = process.env) {
  const first = env[SEED_VARIABLE]?.trim() || String(Math.floor(Math.random() * 1_000_000_000));
  return Array.from({ length: count }, (_, i) => (i === 0 ? first : `${first}-${i}`));
}

/**
 * The environment of the process at `index`. The processes are one run: they share its id, each
 * keeps the results of the ones before it, and each writes its own JUnit and HTML reports.
 */
export function seedEnv(seeds, index, env = process.env) {
  const own = { ...LANE_ENV, [SEED_VARIABLE]: seeds[index] };
  if (seeds.length === 1) return own;
  return {
    ...own,
    [RUN_ID_VARIABLE]: runId(env),
    ...(index > 0 ? { QA_KEEP_RESULTS: '1' } : {}),
    ...processReports(env, `seed-${index + 1}`),
  };
}

/** One seed's records, each with its `seed`, and its unexplained failure; throws like flakeLane. */
function runSeed(lane, seed) {
  if (lane.runnerError) {
    throw new Error(`${unexplainedExit(lane, false)}.\n${lane.stderr || lane.stdout}`.trim());
  }
  if (lane.records.length === 0) {
    throw new Error(
      `Playwright produced no report (exit ${lane.exitCode}).\n${lane.stderr || lane.stdout}`.trim(),
    );
  }
  const retried = retriedRecords(lane.records);
  if (retried.length > 0) {
    throw new Error(
      `${retried.length} test(s) were retried although QA_RETRIES=0; a configuration sets retries ` +
        'another way. Gate lanes must run without retries.',
    );
  }
  // A failed repeat, quarantined or not, accounts for a non-zero exit; nothing else does.
  const failure = unexplainedExit(
    lane,
    lane.records.some((record) => repeatResult(record) === 'fail'),
  );
  return {
    records: lane.records.map((record) => ({ ...record, seed })),
    failure: failure && `${failure} (${SEED_VARIABLE}=${seed})`,
  };
}

/**
 * Run the lane and return `{ code, report }`; the caller prints. Throws when it cannot run, which
 * includes a Playwright process that did not finish (killed, could not start): its repeats are
 * incomplete. `report.failure` is set, and the code is 1, when Playwright exited non-zero although
 * no repeat failed (L-49). `run` replaces `runLane` in tests, and `log` announces each seed.
 */
export function flakeLane(
  options,
  root = REPO_ROOT,
  env = process.env,
  run = runLane,
  log = () => {},
) {
  assertZeroRetries(env);
  const seeds = laneSeeds(options.seeds ?? 1, env);
  const runs = seeds.map((seed, index) => {
    log(`flake-lane: process ${index + 1} of ${seeds.length}, ${SEED_VARIABLE}=${seed}`);
    return runSeed(run(root, laneArgs(options), seedEnv(seeds, index, env)), seed);
  });
  const verdicts = flakeVerdicts(runs.flatMap(({ records }) => records));
  const failure =
    runs
      .map((result) => result.failure)
      .filter(Boolean)
      .join('; ') || null;
  const report = {
    repeats: options.repeats,
    seeds,
    verdicts,
    quarantine: options.quarantineReport
      ? quarantineReport(verdicts, options.repeats * seeds.length)
      : null,
    failure,
  };
  return { code: blockingVerdicts(verdicts).length > 0 || failure ? 1 : 0, report };
}

function printReport(report) {
  const columns = [
    ['Verdict', (v) => v.verdict],
    ['Pass', (v) => v.pass],
    ['Fail', (v) => v.fail],
    ['Skip', (v) => v.skip],
    ['Q', (v) => (v.quarantined ? 'Q' : '')],
    ['Test', (v) => `[${v.project}] ${v.file}:${v.line} ${v.title}`],
  ];
  const total = report.repeats * report.seeds.length;
  console.log(
    `flake-lane: ${report.verdicts.length} test(s), ${report.repeats} repeats each` +
      (report.seeds.length > 1 ? ` with each of ${report.seeds.length} seeds` : ''),
  );
  console.log(formatTable(report.verdicts, columns));
  const counts = Object.groupBy(report.verdicts, (v) => v.verdict);
  console.log(
    ['stable', 'flaky', 'seed-dependent', 'failing', 'skipped']
      .map((verdict) => `${verdict}: ${counts[verdict]?.length ?? 0}`)
      .join(', '),
  );
  const failed = report.verdicts.filter((v) => v.fail > 0);
  if (failed.length > 0) console.log('\nFailures, with the seeds that replay their data:');
  for (const v of failed) {
    const seeds = v.failedSeeds.map((seed) => `${SEED_VARIABLE}=${seed}`).join(' ');
    console.log(`  ${v.verdict}  ${v.file}:${v.line} ${v.title}\n    ${seeds}`);
  }
  if (report.failure) console.log(`\nThe run failed: ${report.failure}`);
  if (!report.quarantine) return;
  const list = (heading, items, hint) => {
    console.log(`\n${heading} (${items.length})${items.length > 0 ? `: ${hint}` : ''}`);
    for (const v of items) console.log(`  ${v.file}:${v.line} ${v.title} (${v.pass}/${v.fail})`);
  };
  list(
    'Flaky, not quarantined',
    report.quarantine.quarantine,
    `tag ${QUARANTINE_TAG} with the issue that tracks the fix`,
  );
  list(
    `Quarantined and stable ${total} times`,
    report.quarantine.release,
    `candidates to drop ${QUARANTINE_TAG} once the fix is confirmed`,
  );
  list('Quarantined and still unsteady', report.quarantine.stillUnsteady, 'keep the quarantine');
}

function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      service: { type: 'string' },
      project: { type: 'string' },
      grep: { type: 'string' },
      'grep-invert': { type: 'string' },
      'repeat-each': { type: 'string' },
      seeds: { type: 'string', default: '1' },
      'quarantine-report': { type: 'boolean', default: false },
      config: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const seeds = parseSeeds(values.seeds);
  const repeats = values['repeat-each'] ?? (seeds > 1 ? REPEATS_PER_SEED : DEFAULT_REPEATS);
  const options = {
    files: positionals,
    project: laneProject(values),
    grep: values.grep,
    grepInvert: values['grep-invert'],
    repeats: parseRepeats(repeats),
    seeds,
    quarantineReport: values['quarantine-report'],
    config: values.config,
  };
  // On stderr, so `--json` keeps stdout to the report.
  const { code, report } = flakeLane(options, REPO_ROOT, process.env, runLane, console.error);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  return code;
}

const entryScript = process.argv[1];
if (entryScript && pathToFileURL(entryScript).href === import.meta.url) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(`flake-lane: ${error.message}`);
    process.exit(2);
  }
}
