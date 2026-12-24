// Why each failure of a run failed (TM-11), decided by ordered rules over what the result recorded:
// its message, its steps and the exchanges its clients attached (helpers/evidence.ts names each one
// `<n> <METHOD> <path> -> <status>`). The same results always give the same classes; no model and no
// request is involved. The classes are a starting point for the triage of qa-report-bug, not a verdict.
//
// The first rule that applies decides:
//   resolved          a `test.fail` arm with a linked issue passed. Playwright reports it as failed and
//                     Allure keeps no message for it, which is how it is told apart
//   configuration     a variable, a pack's entry, an environment or an actor is missing
//   environment       a request got no answer, or the answer was 502, 503 or 504
//   contract-drift    a body does not match its schema or error envelope, and the status was the
//                     expected one (with a wrong status the body is a consequence, not a cause)
//   test-error        the case failed in a hook or a fixture, or on a precondition of its own
//   defect-candidate  the API answered a status the case did not expect
//   unknown           anything else: a wrong value, an exception in a spec, a case that hung
//
// Messages quote what an API answered, so each pattern is anchored to the words the framework,
// Playwright or Node put at the start of a line, and a status in an assertion counts only when an
// exchange of the case received it.

import { stripVTControlCharacters } from 'node:util';
import { groupRuns, IDENTITY, issueKeys, labelOf, lastAttempts, specOf } from './results.mjs';

export const CLASSES = [
  'resolved',
  'configuration',
  'environment',
  'contract-drift',
  'test-error',
  'defect-candidate',
  'unknown',
];

const GATEWAY = new Set([502, 503, 504]);
const EXCHANGE = /^\d+ ([A-Z]+) (\S+) -> (\d{3})$/;
const HOOKS = { 'Before Hooks': 'setup', 'After Hooks': 'teardown' };

const CONFIGURATION = [
  /^Error: Missing environment variables for pack ".*$/m,
  /^Error: .* needs the environment variable .*, which is not set\.$/m,
  /^Error: \S+: environment ".*" (?:has no entry for pack ".*|is not defined\. .*)$/m,
  /^Error: Actor ".*" is not defined in .*$/m,
  /^Error: knownGap\('.*'\) needs tracker\.key_pattern .*$/m,
];
const NO_ANSWER = [
  /^Error: \S+ \(pack ".*", environment ".*"\) is not reachable: .*$/m,
  new RegExp(
    String.raw`^(?:\w*Error: )apiRequestContext\.\w+: (?:.*\b(?:E(?:CONN\w+|HOST\w+|NET\w+|PIPE|TIMEDOUT|AI_AGAIN|NOTFOUND)|CERT_\w+)\b.*` +
      String.raw`|.*(?:socket hang up|certificate|SSL|TLS).*|Timeout \d+ms exceeded.*|Request context disposed.*)$`,
    'm',
  ),
];
const BODY_MISMATCH = [
  // An `expect` with a label puts it on the first line, so the matcher's text starts a later one.
  /^(?:Error: )?value does not match schema "[^"]*" \([^)]*\):$/m,
  /^Error: Response is not a ".*" error envelope:$/m,
];
const PRECONDITION = [/^Error: Precondition: .*$/m, /^Error: Cannot guard the .*$/m];

// Statuses named by a helper of the framework: no exchange has to confirm them.
const NAMED_STATUS = [
  /^Error: .*: expected HTTP \d{3}(?: or \d{3})*, got (\d{3})\. Body: /gm,
  /^ {2}shape: status (\d{3}), expected \d{3}/gm,
];
// Numbers of an `expect`: a status only when an exchange of the case received it.
const ASSERTED = [
  /^Expected: (?:[<>]=? )?\d{3}\nReceived: +(\d{3})$/gm,
  /^Expected: not (\d{3})$/gm,
  /^Expected value: (?:not )?(\d{3})\nReceived array: /gm,
];

const firstMatch = (patterns, text) => {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[0].replace(/^\w*Error: /, '');
  }
  return null;
};
const captures = (patterns, text) =>
  patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1])));

/** The exchanges attached to a result or a step and everything under it, in order. */
export function exchangesUnder(node) {
  const own = (node.attachments ?? []).flatMap((attachment) => {
    const match = EXCHANGE.exec(attachment.name ?? '');
    return match ? [{ method: match[1], path: match[2], status: Number(match[3]) }] : [];
  });
  return [...own, ...(node.steps ?? []).flatMap(exchangesUnder)];
}

const HTTP_STEP = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD)(?: "|$)/;

/** The steps under `steps` in the order they ran, parents before their children. */
const stepsInOrder = (steps) => steps.flatMap((step) => [step, ...stepsInOrder(step.steps ?? [])]);

/**
 * The exchange before the step that failed. A case can clean up after its failure (`finally`), so
 * the last exchange is often not the one that matters. The evidence is attached apart from the steps,
 * in the same order as Playwright's own step for each request; when the two do not pair up (a request
 * outside the clients, or without an answer) or no step failed (a helper threw), the place is not
 * known: null, unless there is only one exchange.
 */
function exchangeBeforeFailure(steps, exchanges) {
  if (exchanges.length === 1) return exchanges[0];
  const ordered = stepsInOrder(steps);
  const failed = ordered.findIndex(
    (step) => step.status === 'failed' && !(step.steps ?? []).some((s) => s.status === 'failed'),
  );
  const requests = (list) => list.filter((step) => HTTP_STEP.test(step.name ?? '')).length;
  if (failed === -1 || requests(ordered) !== exchanges.length) return null;
  return exchanges[requests(ordered.slice(0, failed)) - 1] ?? null;
}

const messageOf = (node) => stripVTControlCharacters(node.statusDetails?.message ?? '').trim();

/**
 * Where a result failed: `setup`, `teardown` or `body`. A case can fail in its body and again in its
 * teardown; its message starts with the first failure, so the hook decides only when it is that one.
 */
function phaseOf(result, message) {
  for (const step of result.steps ?? []) {
    const hook = messageOf(step);
    if (HOOKS[step.name] && hook && message.startsWith(hook)) return HOOKS[step.name];
  }
  return 'body';
}

/**
 * `{ class, reason, phase, exchange }` for one failed result; `exchange` is the one the failure is
 * about, or null when the result does not tell.
 */
export function classify(result) {
  const message = messageOf(result);
  const phase = phaseOf(result, message);
  const steps = (result.steps ?? []).filter(
    (step) => phase === 'teardown' || HOOKS[step.name] !== 'teardown',
  );
  const exchanges = [...steps, { attachments: result.attachments }].flatMap(exchangesUnder);
  const failing = exchangeBeforeFailure(steps, exchanges);
  const as = (name, reason, exchange = failing) => ({ class: name, reason, phase, exchange });

  const issues = issueKeys(result);
  if (result.status === 'failed' && message === '') {
    return issues.length > 0
      ? as('resolved', `armed as a known gap of ${issues.join(', ')}, and it passed`)
      : as('unknown', 'no message: an expected failure without an issue passed');
  }

  const configuration = firstMatch(CONFIGURATION, message);
  if (configuration) return as('configuration', configuration);

  const noAnswer = firstMatch(NO_ANSWER, message);
  if (noAnswer) return as('environment', noAnswer);
  const received = new Set(exchanges.map((exchange) => exchange.status));
  const wrong = [
    ...captures(NAMED_STATUS, message),
    ...captures(ASSERTED, message).filter((status) => received.has(status)),
  ];
  const exchangeOf = (status) =>
    failing?.status === status ? failing : (exchanges.findLast((e) => e.status === status) ?? null);
  const gateway = [...wrong, (failing ?? exchanges.at(-1))?.status].find((status) =>
    GATEWAY.has(status),
  );
  if (gateway) return as('environment', `the API answered ${gateway}`, exchangeOf(gateway));

  const mismatch = firstMatch(BODY_MISMATCH, message);
  if (mismatch && wrong.length === 0) return as('contract-drift', mismatch.replace(/:$/, ''));

  if (phase !== 'body') return as('test-error', `failed in ${phase}: ${headline(message)}`);
  const precondition = firstMatch(PRECONDITION, message);
  if (precondition) return as('test-error', precondition);

  if (wrong.length > 0) {
    return as(
      'defect-candidate',
      `the API answered ${wrong[0]}, which the case did not expect`,
      exchangeOf(wrong[0]),
    );
  }
  return as('unknown', headline(message) || `status ${result.status} without a message`);
}

/** The start of a message, without the error's name: its first line, and the next after a label. */
const headline = (message) =>
  message
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(0, 2)
    .join(' ')
    .replace(/^Error: /, '');

const PACK_SPEC = /^services\/([^/]+)\/specs\//;
const PREFLIGHT = /^fixtures\/preflight\.setup\.ts$/;

/** The pack a result belongs to, from its spec or its preflight project; null for anything else. */
export function packOf(result) {
  const spec = specOf(result);
  const pack = PACK_SPEC.exec(spec)?.[1];
  if (pack) return pack;
  if (!PREFLIGHT.test(spec)) return null;
  const project = (result.parameters ?? []).find((p) => p.name === 'Project')?.value ?? '';
  return project.startsWith('preflight-') ? project.slice('preflight-'.length) : null;
}

const count = (items, keyOf) =>
  items.reduce((tally, item) => ({ ...tally, [keyOf(item)]: (tally[keyOf(item)] ?? 0) + 1 }), {});

/**
 * The latest run of the packs in `results` (as lib/results.mjs reads them): `{ latest, cases }`, its
 * results and one `{ result, attempts }` per case, retries collapsed to the last attempt. Null when
 * no result belongs to a pack. Results of the unit tests are left out, and `service` keeps one pack.
 */
export function latestPackRun(results, { service } = {}) {
  const ofPacks = results.filter((result) => {
    const pack = packOf(result);
    return pack !== null && (!service || pack === service);
  });
  const latest = groupRuns(ofPacks).at(-1);
  if (!latest) return null;
  const { byKey } = lastAttempts(latest, (r) => r.historyId ?? r.fullName ?? r.file);
  return { latest, cases: [...byKey.values()] };
}

/** The triage of the latest run in `results` (`latestPackRun`), or null when there is none. */
export function triageRun(results, options) {
  const run = latestPackRun(results, options);
  if (!run) return null;
  const { latest, cases } = run;
  const failures = cases
    .filter(({ result }) => !['passed', 'skipped'].includes(result.status))
    .map(({ result, attempts }) => ({
      case: IDENTITY.test(result.testCaseId ?? '') ? result.testCaseId : null,
      name: result.name ?? '(unnamed)',
      pack: packOf(result),
      operation: labelOf(result, 'story'),
      ...classify(result),
      issues: issueKeys(result),
      attempts,
      spec: specOf(result),
      file: result.file,
    }))
    .sort(
      (a, b) =>
        CLASSES.indexOf(a.class) - CLASSES.indexOf(b.class) ||
        a.pack.localeCompare(b.pack) ||
        a.name.localeCompare(b.name),
    );
  const skipped = cases.filter(({ result }) => result.status === 'skipped');
  return {
    runs: [...new Set(latest.map((r) => labelOf(r, 'run')).filter(Boolean))].sort(),
    startedAt: new Date(Math.min(...latest.map((r) => r.start ?? Infinity))).toISOString(),
    packs: [...new Set(latest.map(packOf))].sort(),
    totals: {
      cases: cases.length,
      passed: cases.filter(({ result }) => result.status === 'passed').length,
      failed: failures.length,
      skipped: skipped.filter(({ result }) => messageOf(result) !== '').length,
      // Playwright gives no reason for a case it never started, such as after a failed preflight.
      notRun: skipped.filter(({ result }) => messageOf(result) === '').length,
    },
    classes: count(failures, (failure) => failure.class),
    failures,
  };
}

const NEXT = {
  resolved:
    'Check that the issue is fixed and the case still reproduces it before removing the arm.',
  configuration: 'Set what is missing and run again.',
  environment: 'Check the service and the network path, then run again.',
  'contract-drift': 'Compare the contract with the answer: either one can be the wrong one.',
  'test-error': 'Fix the setup, the teardown or the data before reading anything into the result.',
  'defect-candidate': 'Start the triage of qa-report-bug: request, data and leftovers first.',
  unknown: 'Read the evidence; no rule applies.',
};

const REASON_LENGTH = 300;
// Reasons quote messages: keep them on one line, inside their cell and free of markup.
const cell = (text) => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  const shown = line.length > REASON_LENGTH ? `${line.slice(0, REASON_LENGTH)}...` : line;
  return shown.replace(/[\\|`*_<>[\]]/g, (char) => `\\${char}`);
};

/** The Markdown summary of a triage. */
export function renderTriage(triage) {
  const { totals } = triage;
  const lines = [
    `# Triage of run ${triage.runs.map(cell).join(', ') || `started ${triage.startedAt}`}`,
    '',
    `Packs: ${triage.packs.join(', ')}. ${totals.cases} result(s): ${totals.passed} passed, ` +
      `${totals.failed} failed, ${totals.skipped} skipped, ${totals.notRun} not run.`,
    '',
    'Advisory: the classes come from rules over the recorded results, and a person decides.',
  ];
  for (const name of CLASSES) {
    const failures = triage.failures.filter((failure) => failure.class === name);
    if (failures.length === 0) continue;
    lines.push('', `## ${name} (${failures.length})`, '', NEXT[name], '');
    lines.push('| Case | Pack | Exchange | Reason |', '|---|---|---|---|');
    for (const f of failures) {
      const exchange = f.exchange
        ? `${f.exchange.method} ${f.exchange.path} -> ${f.exchange.status}`
        : '-';
      lines.push(`| ${[f.name, f.pack, exchange, f.reason].map(cell).join(' | ')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}
