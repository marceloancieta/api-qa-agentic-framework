// Verified coverage (CON-10): what the passing cases of a run actually proved, next to what their
// registries claim. Nothing is sent: the evidence is the exchanges the clients attached to each
// result (helpers/evidence.ts names each one `<n> <METHOD> <path> -> <status>`), the claims come from
// the registries (claims.mjs), and the operations from the pack's contract (openapi.mjs).
//
// Only passing cases count. A case armed as a known gap ends as passed when it fails as expected, so
// a passed result that links an issue proves nothing. A claim is proven when the case that makes it
// passed and received that status from one of the operations its Request names. That the case
// asserted the status is for the spec's review to say: this shows that the answer was there.
//
// A claim that is not proven carries one reason:
//   not-seen     the case passed and never received the status: its registry or its spec is wrong
//   elsewhere    it passed, and received the status only from operations its Request does not name:
//                either a control read the Request should name, or a setup call that proves nothing
//   not-passed   the case failed or was skipped
//   known-gap    the case is armed as a known gap
//   not-run      the run has no result of the case

import { join } from 'node:path';
import { readService } from './cli.mjs';
import { claimsOf, matchTemplate } from './claims.mjs';
import { loadModel } from './openapi.mjs';
import { loadRegistries } from './registry.mjs';
import { groupRuns, IDENTITY, issueKeys, labelOf, lastAttempts } from './results.mjs';
import { exchangesUnder, packOf } from './triage.mjs';

export const REASONS = ['not-seen', 'elsewhere', 'not-passed', 'known-gap', 'not-run'];
const RUNNING = ['automated', 'published'];

const byText = (a, b) => a.localeCompare(b);
const sorted = (values) => [...new Set(values)].sort(byText);

// ---------------------------------------------------------------------------------------------
// Requests to operations, answers to statuses

/** The path of a base URL without its final slash ('' for the root), or null when it has none. */
function basePath(url) {
  try {
    return new URL(url, 'http://localhost').pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * The base paths a pack's requests can start with, longest first: those of the given base URLs and
 * of the contract's servers, and the root.
 */
export function basePaths(urls, model) {
  const paths = [...urls, ...model.servers].map(basePath).filter((path) => path !== null);
  return [...new Set([...paths, ''])].sort((a, b) => b.length - a.length);
}

/**
 * The operation of the model a request called, or null. The longest base path that leads to an
 * operation decides, and among its templates the one with the most literal segments.
 */
export function operationOf(model, method, path, bases) {
  for (const base of bases) {
    if (base && !path.startsWith(`${base}/`)) continue;
    const rest = path.slice(base.length);
    let best = null;
    for (const operation of model.operations) {
      if (operation.method !== method) continue;
      const literals = matchTemplate(operation.path, rest);
      if (literals >= 0 && literals > (best?.literals ?? -1)) best = { operation, literals };
    }
    if (best) return best.operation;
  }
  return null;
}

/** The response the contract declares for a status: exact, a range (`4XX`) or `default`; or null. */
export function declaredFor(operation, status) {
  const declared = operation.responses.map((response) => response.status);
  const range = `${String(status)[0]}XX`;
  return (
    declared.find((entry) => entry === String(status)) ??
    declared.find((entry) => entry.toUpperCase() === range) ??
    declared.find((entry) => entry === 'default') ??
    null
  );
}

/** True when a received status satisfies a claim: `200`, a class `4xx`, or alternatives `400|422`. */
export function satisfies(claim, status) {
  return claim
    .split('|')
    .some((part) => (/^\dxx$/i.test(part) ? part[0] === String(status)[0] : part === `${status}`));
}

// ---------------------------------------------------------------------------------------------
// One pack

const stateOf = (result) => {
  if (!result) return 'not-run';
  if (result.status !== 'passed') return 'not-passed';
  return issueKeys(result).length > 0 ? 'known-gap' : 'passed';
};

/**
 * The verified coverage of one pack: `{ pack, operations, unproven, unmapped, unread, totals }`.
 * `results` maps a case id to its last result in the run; `bases` comes from `basePaths`.
 */
export function packCoverage({ pack, registries, model, results, bases }) {
  const rows = new Map();
  const rowOf = (key) => {
    if (!rows.has(key)) {
      rows.set(key, { claimed: [], proven: [], seen: [], undeclared: [] });
    }
    return rows.get(key);
  };
  const claims = registries.flatMap((registry) => claimsOf(registry, model));
  for (const registry of registries) (registry.meta.endpoints ?? []).forEach(rowOf);

  // What each passing case received, by operation.
  const received = new Map();
  const unmapped = [];
  for (const [id, result] of results) {
    if (stateOf(result) !== 'passed') continue;
    const answers = [];
    for (const { method, path, status } of exchangesUnder(result)) {
      const operation = operationOf(model, method, path, bases);
      if (!operation) {
        unmapped.push({ case: id, method, path, status });
        continue;
      }
      answers.push({ key: operation.key, status: String(status) });
      if (declaredFor(operation, status) === null) {
        rowOf(operation.key).undeclared.push(String(status));
      }
    }
    received.set(id, answers);
  }

  const unproven = [];
  const running = claims.filter((claim) => RUNNING.includes(claim.status));
  let proven = 0;
  const claimedAnswers = new Set();
  for (const { id, operations, statuses } of running) {
    const state = stateOf(results.get(id));
    const answers = received.get(id) ?? [];
    const own = answers.filter((answer) => operations.includes(answer.key));
    for (const status of statuses) {
      const matching = own.filter((answer) => satisfies(status, answer.status));
      if (matching.length > 0) proven += 1;
      else {
        const from = sorted(answers.filter((a) => satisfies(status, a.status)).map((a) => a.key));
        const reason = state !== 'passed' ? state : from.length > 0 ? 'elsewhere' : 'not-seen';
        unproven.push({ case: id, status, operations, reason, from });
      }
      for (const answer of matching) {
        rowOf(answer.key).claimed.push(status);
        rowOf(answer.key).proven.push(answer.status);
        claimedAnswers.add(`${id} ${answer.key} ${answer.status}`);
      }
      // A claim over several operations belongs to the one that answered it; with none, only a
      // claim over a single operation can be placed.
      if (matching.length === 0 && operations.length === 1) {
        rowOf(operations[0]).claimed.push(status);
      }
    }
  }
  for (const [id, answers] of received) {
    for (const { key, status } of answers) {
      if (!claimedAnswers.has(`${id} ${key} ${status}`)) rowOf(key).seen.push(status);
    }
  }

  const operations = model.operations
    .filter((operation) => rows.has(operation.key))
    .map((operation) => {
      const row = rows.get(operation.key);
      const provenHere = sorted(row.proven);
      return {
        key: operation.key,
        declared: sorted(operation.responses.map((response) => response.status)),
        claimed: sorted(row.claimed),
        proven: provenHere,
        seen: sorted(row.seen).filter((status) => !provenHere.includes(status)),
        undeclared: sorted(row.undeclared),
      };
    });
  unproven.sort(
    (a, b) =>
      REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) ||
      byText(a.case, b.case) ||
      byText(a.status, b.status),
  );
  return {
    pack,
    operations,
    unproven,
    unmapped,
    // Running cases whose Expected names no status: nothing can be verified for them.
    unread: running.filter((claim) => claim.statuses.length === 0).map((claim) => claim.id),
    totals: {
      claims: proven + unproven.length,
      proven,
      passedCases: received.size,
      notAutomated: claims.length - running.length,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// A run

/** The base URLs a run may have used: every environment's entry for the pack, and the override. */
function baseUrls(config, pack, override) {
  const environments = Object.values(config.api?.environments ?? {});
  const urls = environments.map((environment) => environment.packs?.[pack]?.base_url);
  return [...urls, override].filter(Boolean);
}

/**
 * The verified coverage of the latest run in `results` (as lib/results.mjs reads them), or null when
 * no result of a designed case is there. `config` is the parsed qa-config; `service` keeps one pack.
 */
export async function verifiedCoverage(results, { root, config, service, overrideOf }) {
  const ofCases = results.filter(
    (result) =>
      IDENTITY.test(result.testCaseId ?? '') &&
      packOf(result) !== null &&
      (!service || packOf(result) === service),
  );
  const latest = groupRuns(ofCases).at(-1);
  if (!latest) return null;
  const packs = [];
  for (const pack of sorted(latest.map(packOf))) {
    const info = readService(pack, root);
    const model = await loadModel(join(info.dir, info.spec ?? 'openapi.json'));
    const prefix = `${info.name}-${info.version}-`;
    const own = latest.filter((r) => packOf(r) === pack && r.testCaseId.startsWith(prefix));
    const { byKey } = lastAttempts(own, (r) => r.testCaseId.slice(prefix.length));
    packs.push(
      packCoverage({
        pack,
        registries: loadRegistries(root, pack),
        model,
        results: new Map([...byKey].map(([id, { result }]) => [id, result])),
        bases: basePaths(baseUrls(config, pack, overrideOf?.(pack)), model),
      }),
    );
  }
  return {
    runs: sorted(latest.map((result) => labelOf(result, 'run')).filter(Boolean)),
    startedAt: new Date(Math.min(...latest.map((r) => r.start ?? Infinity))).toISOString(),
    packs,
  };
}

// ---------------------------------------------------------------------------------------------
// Markdown

const MEANS = {
  'not-seen': 'passed without receiving the status: the registry or the spec is wrong',
  elsewhere:
    'received only from an operation the Request does not name: name it, or check the spec',
  'not-passed': 'failed or was skipped',
  'known-gap': 'armed as a known gap',
  'not-run': 'no result in this run',
};
const cell = (values) => values.map((value) => value.replaceAll('|', ' or ')).join(', ') || '-';

function renderPack({ pack, operations, unproven, unmapped, unread, totals }) {
  const lines = [
    `### ${pack}: ${totals.proven} of ${totals.claims} claimed statuses proven`,
    '',
    `${totals.passedCases} passing case(s); ${totals.notAutomated} designed case(s) not automated yet, not counted.`,
    '',
    '| Operation | Declared | Claimed | Proven | Also seen | Undeclared |',
    '|---|---|---|---|---|---|',
    ...operations.map(
      (o) =>
        `| \`${o.key}\` | ${cell(o.declared)} | ${cell(o.claimed)} | ${cell(o.proven)} | ${cell(o.seen)} | ${cell(o.undeclared)} |`,
    ),
  ];
  for (const reason of REASONS) {
    const of = unproven.filter((claim) => claim.reason === reason);
    if (of.length === 0) continue;
    lines.push('', `Not proven, \`${reason}\` (${MEANS[reason]}):`, '');
    for (const claim of of) {
      const where = claim.operations.map((key) => `\`${key}\``).join(', ');
      const from = claim.from.map((key) => `\`${key}\``).join(', ');
      lines.push(
        `- ${claim.case}: ${cell([claim.status])} of ${where}${from ? `; received from ${from}` : ''}`,
      );
    }
  }
  if (unread.length > 0) lines.push('', `No status read from Expected: ${unread.join(', ')}.`);
  if (unmapped.length > 0) {
    lines.push('', 'Requests that match no operation of the contract:', '');
    for (const { case: id, method, path, status } of unmapped) {
      lines.push(`- ${id}: \`${method} ${path}\` -> ${status}`);
    }
  }
  return lines;
}

export function renderVerified(report) {
  const run = report.runs.join(', ') || `started ${report.startedAt}`;
  return [`## Verified coverage: ${run}`, ...report.packs.flatMap((p) => ['', ...renderPack(p)])]
    .join('\n')
    .concat('\n');
}
