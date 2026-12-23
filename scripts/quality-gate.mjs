#!/usr/bin/env node
// Quality gate (GATE-08, ADR 0007): turns the results of a run into one verdict a pipeline can act
// on. Each metric is a Strategy that reads its own source, validates it and judges it against the
// thresholds in `qa-config.quality_gate`:
//
//   pass_rate       share of executed tests that passed: Playwright JSON report or Allure results
//   p95_latency     95th percentile of latency. `format: k6-summary` reads the summary of the
//                   performance lane (`npm run lanes:perf`): every request counts, under a steady
//                   load. Each operation with a budget in the pack's perf.json is judged on its
//                   own p95 too, and the worst verdict wins. The default `allure-results`
//                   reads API case durations from Allure start/stop times: per test case, not
//                   per request, so a case that sends three requests counts once with its whole
//                   duration.
//   dast            alerts of a ZAP-style JSON report, counted per risk level
//   mutation_score  Stryker's mutation.json (`npm run mutation`)
//
// Verdicts. A check is PASS, REVIEW (worth a human look; the build stays green and the artifact is
// published) or FAIL. A configured check whose source does not exist is SKIPPED with the reason
// printed (L-05: nothing is left out silently), or FAIL when the check says `required: true`. A
// check with fewer samples than its `min_samples` (today p95_latency, the only check with a sample
// minimum) is treated the same way (GATE-21): SKIPPED with the count and the minimum, or FAIL when
// required, because too little evidence for a required check is no better than none. A source that
// exists but cannot be read or does not have the expected shape is a FAIL naming the problem: a
// broken report must never pass for a green one. The overall verdict is the worst evaluated check;
// SKIPPED checks do not count, and a run where every check was skipped is SKIPPED.
//
// Exit codes: 0 for PASS, REVIEW and SKIPPED (1 for REVIEW with --fail-on-review), 1 for FAIL
// (and for any verdict the gate does not know), 2 for a usage or configuration error.
//
// Usage:
//   node scripts/quality-gate.mjs [--config <qa-config>] [--out <file>] [--summary <file.md>]
//                                 [--fail-on-review]
// Defaults: qa-config.json, else qa-config.example.json; --out reports/quality-gate.json. Relative
// source paths resolve against the working directory.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { flattenReport } from './lib/playwright-lane.mjs';
import { configErrors } from './config-check.mjs';

export const RANK = { PASS: 0, REVIEW: 1, FAIL: 2 };
export const DEFAULT_OUT = join('reports', 'quality-gate.json');
export const DEFAULT_MUTATION_REPORT = join('reports', 'mutation', 'mutation.json');
const RISKS = ['informational', 'low', 'medium', 'high']; // index = ZAP riskcode
const HTTP_STORY = /^(GET|PUT|POST|DELETE|PATCH|HEAD|OPTIONS|TRACE) \//;

/** A source that exists but cannot be used. Becomes a FAIL with this message, never a crash. */
export class InputError extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

// ---------------------------------------------------------------------------------------------
// Readers: every shape problem is an InputError that says where and what.

export function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new InputError(`cannot read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InputError(`${file} is not valid JSON: ${error.message}`);
  }
}

/** The `*-result.json` files of an Allure results directory, parsed and checked. */
export function readAllureResults(dir) {
  if (!statSync(dir).isDirectory()) throw new InputError(`${dir} is not a directory`);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('-result.json'))
    .sort();
  return files.map((name) => {
    const result = readJson(join(dir, name));
    if (!isObject(result) || typeof result.status !== 'string') {
      throw new InputError(`${join(dir, name)} is not an Allure result (no "status")`);
    }
    return { ...result, file: name };
  });
}

// ---------------------------------------------------------------------------------------------
// Measures: pure functions from parsed input to `{ value, detail }`.

const PLAYWRIGHT_OUTCOMES = ['expected', 'unexpected', 'flaky', 'skipped'];

/** Pass rate (percent) of a Playwright JSON report. Flaky counts as passed and is reported. */
export function passRateFromPlaywright(report) {
  if (!isObject(report) || !Array.isArray(report.suites)) {
    throw new InputError('not a Playwright JSON report (no "suites" array)');
  }
  const records = flattenReport(report);
  const odd = records.filter((record) => !PLAYWRIGHT_OUTCOMES.includes(record.outcome));
  if (odd.length > 0) {
    throw new InputError(
      `unknown test outcome "${odd[0].outcome}" for "${odd[0].titlePath.join(' > ')}"`,
    );
  }
  const count = (outcome) => records.filter((record) => record.outcome === outcome).length;
  return rateOf({
    passed: count('expected'),
    flaky: count('flaky'),
    failed: count('unexpected'),
    skipped: count('skipped'),
  });
}

const ALLURE_STATUSES = ['passed', 'failed', 'broken', 'skipped', 'unknown'];

/**
 * Pass rate (percent) of Allure results. Attempts of one case (same historyId) are grouped and the
 * last one decides; a case that failed and then passed is flaky and counts as passed.
 */
export function passRateFromAllure(results) {
  const odd = results.find((result) => !ALLURE_STATUSES.includes(result.status));
  if (odd) throw new InputError(`${odd.file}: unknown status "${odd.status}"`);
  const groups = new Map();
  for (const result of results) {
    const key =
      result.historyId ?? result.testCaseId ?? result.fullName ?? result.uuid ?? result.file;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const tally = { passed: 0, flaky: 0, failed: 0, skipped: 0 };
  for (const attempts of groups.values()) {
    attempts.sort((a, b) => (a.stop ?? a.start ?? 0) - (b.stop ?? b.start ?? 0));
    const last = attempts.at(-1).status;
    if (last === 'skipped') tally.skipped += 1;
    else if (last !== 'passed') tally.failed += 1;
    else if (attempts.some((attempt) => !['passed', 'skipped'].includes(attempt.status))) {
      tally.flaky += 1;
    } else tally.passed += 1;
  }
  return rateOf(tally);
}

function rateOf({ passed, flaky, failed, skipped }) {
  const executed = passed + flaky + failed;
  if (executed === 0) {
    throw new InputError(`no executed tests (${skipped} skipped): there is nothing to judge`);
  }
  return {
    value: round(((passed + flaky) / executed) * 100),
    detail: `${passed + flaky}/${executed} passed (${flaky} flaky), ${failed} failed, ${skipped} skipped`,
  };
}

/** Nearest-rank percentile of a non-empty list of numbers. */
export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

/**
 * p95 of API case durations (ms). An API case is a result labelled with its operation (a `story`
 * like "GET /pet/{petId}", written by the case metadata helper). Every executed attempt counts.
 * Returns `{ value: null }` with a reason when there are fewer samples than `minSamples`; exactly
 * `minSamples` samples are enough.
 */
export function p95FromAllure(results, minSamples = 5) {
  const api = results.filter(
    (result) =>
      result.status !== 'skipped' &&
      (result.labels ?? []).some(
        (label) => label?.name === 'story' && HTTP_STORY.test(String(label.value)),
      ),
  );
  const durations = api.map((result) => {
    const { start, stop } = result;
    if (!Number.isFinite(start) || !Number.isFinite(stop) || stop < start) {
      throw new InputError(`${result.file}: missing or inconsistent start/stop times`);
    }
    return stop - start;
  });
  const others = results.length - api.length;
  if (durations.length < minSamples) {
    return {
      value: null,
      detail: `only ${durations.length} timed API case(s) (${others} other result(s) ignored), fewer than min_samples ${minSamples}`,
    };
  }
  return {
    value: percentile(durations, 95),
    detail: `${durations.length} API case durations (per test, not per request), max ${Math.max(...durations)} ms; ${others} other result(s) ignored`,
  };
}

const K6_OPERATION = /^http_req_duration\{name:(.+)\}$/;

/** The `values` of one k6 summary metric, checked to hold finite numbers under `keys`. */
function k6Values(metrics, name, keys) {
  const values = metrics[name]?.values;
  if (!isObject(values)) throw new InputError(`metric ${name} has no "values"`);
  for (const key of keys) {
    if (!Number.isFinite(values[key])) {
      throw new InputError(`metric ${name} has no numeric "${key}"`);
    }
  }
  return values;
}

/**
 * Latency of a k6 end-of-test summary (handleSummary data, written by the performance lane), per
 * request: `{ requests, p95, max, operations, failedChecks, dropped }`. `operations` lists each
 * operation's submetric (`http_req_duration{name:<operation>}`) as `{ name, count, p95, max,
 * passes, fails }`, slowest p95 first. Throws an InputError for a summary of the wrong shape; a run
 * that sent no request has `p95` null.
 */
export function k6Latency(summary) {
  if (!isObject(summary) || !isObject(summary.metrics)) {
    throw new InputError('not a k6 summary (no "metrics" object)');
  }
  const { metrics } = summary;
  const requests = metrics.http_reqs ? k6Values(metrics, 'http_reqs', ['count']).count : 0;
  if (requests === 0) {
    return { requests, p95: null, max: null, operations: [], failedChecks: 0, dropped: 0 };
  }
  const overall = k6Values(metrics, 'http_req_duration', ['p(95)', 'max']);
  const operations = Object.keys(metrics)
    .map((name) => [name, K6_OPERATION.exec(name)?.[1]])
    .filter(([, operation]) => operation !== undefined)
    .map(([name, operation]) => {
      const values = k6Values(metrics, name, ['count', 'p(95)', 'max']);
      const checks = metrics[`checks{name:${operation}}`]?.values ?? {};
      return {
        name: operation,
        count: values.count,
        p95: values['p(95)'],
        max: values.max,
        passes: Number.isFinite(checks.passes) ? checks.passes : null,
        fails: Number.isFinite(checks.fails) ? checks.fails : null,
      };
    })
    .sort((a, b) => b.p95 - a.p95);
  return {
    requests,
    p95: overall['p(95)'],
    max: overall.max,
    operations,
    failedChecks: metrics.checks ? k6Values(metrics, 'checks', ['fails']).fails : 0,
    dropped: metrics.dropped_iterations?.values?.count ?? 0,
  };
}

/**
 * p95 of the request durations in a k6 summary (ms): every request counts, not every test case.
 * Returns `{ value: null }` with a reason when fewer than `minSamples` requests were sent; exactly
 * `minSamples` requests are enough.
 */
export function p95FromK6(summary, minSamples = 5) {
  const latency = k6Latency(summary);
  if (latency.requests < minSamples) {
    return {
      value: null,
      detail: `only ${latency.requests} request(s), fewer than min_samples ${minSamples}`,
    };
  }
  const slowest = latency.operations[0];
  return {
    value: round(latency.p95),
    detail:
      `${latency.requests} requests (per request), max ${round(latency.max)} ms` +
      (slowest ? `; slowest operation ${slowest.name} p95 ${round(slowest.p95)} ms` : '') +
      (latency.dropped > 0 ? `; ${latency.dropped} iteration(s) dropped` : ''),
  };
}

/** The plan the performance lane writes next to its summary: `<out>-plan.json` for `<out>.json`. */
export const planOf = (summaryFile) => summaryFile.replace(/(?:\.json)?$/, '-plan.json');

/**
 * Each budgeted operation of a run with its p95 and verdict, `{ name, count, p95, verdict,
 * fail_above_ms, review_above_ms }`. Throws an Error, which stops the gate, for a budget whose
 * operation the run did not send: it would otherwise read as kept.
 */
export function judgeBudgets(budgets, operations) {
  const sent = new Map(operations.filter((o) => o.count > 0).map((o) => [o.name, o]));
  const unsent = Object.keys(budgets).filter((name) => !sent.has(name));
  if (unsent.length > 0) {
    throw new Error(
      `the performance lane sent no request to ${unsent.join(', ')}, which has a budget in the ` +
        "pack's perf.json; run the lane as an actor that reaches it, or remove the budget",
    );
  }
  return Object.entries(budgets).map(([name, budget]) => {
    const { count, p95 } = sent.get(name);
    return {
      name,
      count,
      p95: round(p95),
      verdict: judgeAbove(p95, budget.fail_above_ms, budget.review_above_ms),
      ...budget,
    };
  });
}

/** `p95FromK6` of a summary file plus its `budgets`, read from the plan next to it. */
function p95WithBudgets(path, minSamples) {
  const summary = readJson(path);
  const measured = p95FromK6(summary, minSamples);
  if (measured.value === null) return measured;
  const planFile = planOf(path);
  if (!existsSync(planFile)) {
    return {
      ...measured,
      detail: `${measured.detail}; no plan next to it, so no budget is judged`,
    };
  }
  const plan = readJson(planFile);
  if (!isObject(plan) || !isObject(plan.budgets ?? {})) {
    throw new InputError(`${planFile} is not a plan of the performance lane`);
  }
  const budgets = judgeBudgets(plan.budgets ?? {}, k6Latency(summary).operations);
  if (budgets.length === 0) return measured;
  const missed = budgets.filter((budget) => budget.verdict !== 'PASS');
  const listed = missed.map((b) => {
    const limit = b.verdict === 'FAIL' ? b.fail_above_ms : b.review_above_ms;
    return `${b.name} p95 ${b.p95} ms is above ${limit} ms (${b.verdict})`;
  });
  return {
    ...measured,
    budgets,
    detail:
      `${measured.detail}; ${budgets.length - missed.length}/${budgets.length} operation ` +
      `budget(s) kept${listed.length > 0 ? `: ${listed.join(', ')}` : ''}`,
  };
}

/** Alert counts per risk of a ZAP-style JSON report: `site` (array or object) with `alerts`. */
export function dastCounts(report) {
  if (!isObject(report) || !('site' in report)) {
    throw new InputError('not a ZAP JSON report (no "site")');
  }
  const sites = Array.isArray(report.site) ? report.site : [report.site];
  const counts = Object.fromEntries(RISKS.map((risk) => [risk, 0]));
  const names = Object.fromEntries(RISKS.map((risk) => [risk, []]));
  sites.forEach((site, i) => {
    if (!isObject(site)) throw new InputError(`site[${i}] is not an object`);
    const alerts = site.alerts ?? [];
    if (!Array.isArray(alerts)) throw new InputError(`site[${i}].alerts is not an array`);
    alerts.forEach((alert, j) => {
      const raw = alert?.riskcode; // ZAP writes it as a string
      if (!/^[0-3]$/.test(typeof raw === 'number' || typeof raw === 'string' ? String(raw) : '')) {
        throw new InputError(`site[${i}].alerts[${j}] has no valid riskcode (0-3)`);
      }
      const code = Number(raw);
      counts[RISKS[code]] += 1;
      names[RISKS[code]].push(alert.name ?? alert.alert ?? `alert ${j}`);
    });
  });
  const listed = ['high', 'medium']
    .filter((risk) => names[risk].length > 0)
    .map((risk) => `${risk}: ${names[risk].join(', ')}`);
  return {
    value: counts,
    detail: `alerts by risk ${RISKS.map((r) => `${r} ${counts[r]}`).join(', ')}${listed.length ? `; ${listed.join('; ')}` : ''}`,
  };
}

const DETECTED = ['Killed', 'Timeout'];
const UNDETECTED = ['Survived', 'NoCoverage'];
const NOT_VALID = ['CompileError', 'RuntimeError', 'Ignored', 'Pending'];

/** Mutation score (percent) of a Stryker JSON report: detected over detected plus undetected. */
export function mutationScore(report) {
  if (!isObject(report) || !isObject(report.files)) {
    throw new InputError('not a Stryker mutation report (no "files" object)');
  }
  const tally = { detected: 0, undetected: 0, invalid: 0 };
  for (const [name, file] of Object.entries(report.files)) {
    if (!Array.isArray(file?.mutants))
      throw new InputError(`files["${name}"] has no mutants array`);
    for (const mutant of file.mutants) {
      if (DETECTED.includes(mutant?.status)) tally.detected += 1;
      else if (UNDETECTED.includes(mutant?.status)) tally.undetected += 1;
      else if (NOT_VALID.includes(mutant?.status)) tally.invalid += 1;
      else throw new InputError(`files["${name}"]: unknown mutant status "${mutant?.status}"`);
    }
  }
  const valid = tally.detected + tally.undetected;
  if (valid === 0) throw new InputError('no valid mutants: the score is undefined');
  return {
    value: round((tally.detected / valid) * 100),
    detail: `${tally.detected}/${valid} mutants detected, ${tally.undetected} undetected, ${tally.invalid} not counted (errors, ignored) in ${Object.keys(report.files).length} file(s)`,
  };
}

// ---------------------------------------------------------------------------------------------
// Judges.

/** Lower is worse: below `failBelow` FAIL, below `reviewBelow` REVIEW. */
export function judgeBelow(value, failBelow, reviewBelow) {
  if (value < failBelow) return 'FAIL';
  if (reviewBelow !== undefined && value < reviewBelow) return 'REVIEW';
  return 'PASS';
}

/** Higher is worse: above `failAbove` FAIL, above `reviewAbove` REVIEW. */
export function judgeAbove(value, failAbove, reviewAbove) {
  if (value > failAbove) return 'FAIL';
  if (reviewAbove !== undefined && value > reviewAbove) return 'REVIEW';
  return 'PASS';
}

/** Per-risk limits: the worst risk decides. */
export function judgeCounts(counts, failAbove = {}, reviewAbove = {}) {
  const verdicts = RISKS.map((risk) =>
    judgeAbove(counts[risk], failAbove[risk] ?? Infinity, reviewAbove[risk]),
  );
  return worst(verdicts) ?? 'PASS';
}

// ---------------------------------------------------------------------------------------------
// Strategies: one per configured check.

const pick = (settings, keys) =>
  Object.fromEntries(
    keys.filter((key) => settings[key] !== undefined).map((k) => [k, settings[k]]),
  );

export const STRATEGIES = {
  pass_rate: {
    check: 'pass-rate',
    source: (settings, env) =>
      settings.source ??
      ((settings.format ?? 'playwright-json') === 'allure-results'
        ? 'allure-results'
        : env.QA_JSON_REPORT),
    sourceHint:
      'set quality_gate.pass_rate.source (or QA_JSON_REPORT for playwright-json) and run the tests first',
    threshold: (settings) => pick(settings, ['fail_below_pct', 'review_below_pct']),
    measure: (path, settings) =>
      (settings.format ?? 'playwright-json') === 'allure-results'
        ? passRateFromAllure(readAllureResults(path))
        : passRateFromPlaywright(readJson(path)),
    judge: (value, settings) =>
      judgeBelow(value, settings.fail_below_pct, settings.review_below_pct),
  },
  p95_latency: {
    check: 'p95-latency',
    source: (settings) =>
      settings.source ??
      ((settings.format ?? 'allure-results') === 'allure-results' ? 'allure-results' : undefined),
    sourceHint:
      'run the API lane first (it writes allure-results), or the performance lane for k6-summary',
    threshold: (settings) => pick(settings, ['fail_above_ms', 'review_above_ms', 'min_samples']),
    measure: (path, settings) =>
      (settings.format ?? 'allure-results') === 'k6-summary'
        ? p95WithBudgets(path, settings.min_samples ?? 5)
        : p95FromAllure(readAllureResults(path), settings.min_samples ?? 5),
    judge: (value, settings, { budgets = [] }) =>
      worst([
        judgeAbove(value, settings.fail_above_ms, settings.review_above_ms),
        ...budgets.map((budget) => budget.verdict),
      ]),
  },
  dast: {
    check: 'dast',
    source: (settings) => settings.source,
    sourceHint: 'run the DAST scan first, or remove quality_gate.dast',
    threshold: (settings) => pick(settings, ['fail_above', 'review_above']),
    measure: (path) => dastCounts(readJson(path)),
    judge: (value, settings) => judgeCounts(value, settings.fail_above, settings.review_above),
  },
  mutation_score: {
    check: 'mutation-score',
    source: (settings) => settings.source ?? DEFAULT_MUTATION_REPORT,
    sourceHint: 'run `npm run mutation` first',
    threshold: (settings) => pick(settings, ['fail_below_pct', 'review_below_pct']),
    measure: (path) => mutationScore(readJson(path)),
    judge: (value, settings) =>
      judgeBelow(value, settings.fail_below_pct, settings.review_below_pct),
  },
};

/**
 * Run one strategy: `{ check, verdict, value, threshold, detail, source }`, with `budgets` when the
 * source has them. Throws only for a budget the run cannot judge (`judgeBudgets`). A measure
 * returns `value: null` only when it has fewer samples than `min_samples`; like a missing source,
 * that is SKIPPED, or FAIL when the check is required.
 */
export function runCheck(strategy, settings, { cwd = process.cwd(), env = process.env } = {}) {
  const threshold = strategy.threshold(settings);
  const configured = strategy.source(settings, env);
  const base = { check: strategy.check, value: null, threshold, source: configured ?? null };
  if (!configured || !existsSync(resolve(cwd, configured))) {
    const missing = configured ? `source ${configured} not found` : 'no source configured';
    return settings.required
      ? { ...base, verdict: 'FAIL', detail: `${missing} and the check is required` }
      : { ...base, verdict: 'SKIPPED', detail: `${missing}; ${strategy.sourceHint}` };
  }
  try {
    const measured = strategy.measure(resolve(cwd, configured), settings);
    const { value, detail, budgets } = measured;
    if (value === null) {
      return settings.required
        ? { ...base, verdict: 'FAIL', detail: `${detail} and the check is required` }
        : { ...base, verdict: 'SKIPPED', detail };
    }
    const verdict = strategy.judge(value, settings, measured);
    return { ...base, value, verdict, detail, ...(budgets ? { budgets } : {}) };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { ...base, verdict: 'FAIL', detail: `invalid input: ${error.message}` };
  }
}

/** Worst verdict of a list (SKIPPED ignored); null when nothing was evaluated. */
export function worst(verdicts) {
  const judged = verdicts.filter((verdict) => verdict in RANK);
  if (judged.length === 0) return null;
  return judged.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

/** Evaluate every configured check of a `quality_gate` section. */
export function evaluate(gate = {}, options = {}) {
  const checks = Object.entries(STRATEGIES)
    .filter(([key]) => gate[key] !== undefined)
    .map(([key, strategy]) => runCheck(strategy, gate[key], options));
  return { verdict: worst(checks.map((c) => c.verdict)) ?? 'SKIPPED', checks };
}

/** Fails closed: a verdict this table does not know is a failure, never a pass (L-49). */
export function exitCode(verdict, failOnReview = false) {
  if (verdict === 'PASS' || verdict === 'SKIPPED') return 0;
  if (verdict === 'REVIEW') return failOnReview ? 1 : 0;
  return 1;
}

const showValue = (value) =>
  value === null
    ? '-'
    : isObject(value)
      ? Object.entries(value)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ')
      : String(value);

const showThreshold = (threshold) =>
  Object.entries(threshold)
    .map(([key, value]) => `${key} ${showValue(value)}`)
    .join('; ') || '-';

const cell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');

/** Markdown summary for a CI job summary. */
export function renderSummary(result) {
  const lines = [
    `## Quality gate: ${result.verdict}`,
    '',
    '| Check | Verdict | Value | Threshold | Detail |',
    '| --- | --- | --- | --- | --- |',
    ...result.checks.map(
      (c) =>
        `| ${c.check} | ${c.verdict} | ${cell(showValue(c.value))} | ${cell(showThreshold(c.threshold))} | ${cell(c.detail)} |`,
    ),
  ];
  if (result.checks.length === 0)
    lines.push('', 'No check is configured in qa-config.quality_gate.');
  if (result.verdict === 'REVIEW') {
    lines.push('', 'REVIEW keeps the build green: a person should look at the checks above.');
  }
  return `${lines.join('\n')}\n`;
}

function loadConfig(file) {
  const path = file ?? ['qa-config.json', 'qa-config.example.json'].find((f) => existsSync(f));
  if (!path) throw new Error('No qa-config.json or qa-config.example.json found (use --config).');
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: cannot read/parse: ${error.message}`, { cause: error });
  }
  const errors = configErrors(config);
  if (errors.length > 0) {
    throw new Error(`${path} is invalid (run npm run config:check):\n  - ${errors.join('\n  - ')}`);
  }
  return { path, gate: config.quality_gate ?? {} };
}

function writeFile(file, text) {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, text);
}

function main() {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      out: { type: 'string', default: DEFAULT_OUT },
      summary: { type: 'string' },
      'fail-on-review': { type: 'boolean', default: false },
    },
  });
  const { path, gate } = loadConfig(values.config);
  const result = { config: path, ...evaluate(gate) };
  for (const c of result.checks) {
    console.log(`quality-gate: ${c.check.padEnd(14)} ${c.verdict.padEnd(7)} ${c.detail}`);
  }
  if (result.checks.length === 0) console.log(`quality-gate: no check configured in ${path}`);
  writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`);
  if (values.summary) writeFile(values.summary, renderSummary(result));
  console.log(`quality-gate: ${result.verdict} (artifact ${values.out})`);
  process.exitCode = exitCode(result.verdict, values['fail-on-review']);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`quality-gate: ${error.message}`);
    process.exitCode = 2;
  }
}
