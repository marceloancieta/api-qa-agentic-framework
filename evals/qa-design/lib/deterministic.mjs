// Deterministic graders for a qa-design registry: checks a script can decide without a model. They
// catch the answers that are wrong in a checkable way (an endpoint the API does not have, a
// requirement with no case, a broken row) and say nothing about whether a case is a good test; that
// is the judge's part (judge.mjs).
//
//   structure               what the registry parser reports
//   header-endpoints-exist  every endpoint of the header is an operation of the contract
//   case-complete           every case has details with a Request and an Expected
//   requirement-coverage    every requirement has a case
//   grounded-operation      no Request calls a path the contract does not have. Another method on a
//                           path it has is a probe (`OPTIONS /store/order`), and passes
//   grounded-status         a status the case asserts is declared by one of its operations, exactly
//                           or as a range (a `default` response names no status), or the case cites a
//                           note or measurement that the pack's documents record
//   grounded-envelope       an error envelope the case names is in the pack's error-envelopes.json
//
// What a case leaves out is a warning, not a failure: no operation, no status, or an error status
// without its envelope. Reviewed registries do all three, for good reasons a script cannot read
// ("each of the six operations", a parity check, an answer outside the catalogue).

import { assertedStatuses, claimsOf, matchTemplate } from '../../../scripts/lib/claims.mjs';
import { parseRegistry } from '../../../scripts/lib/registry.mjs';
import { declaredFor } from '../../../scripts/lib/verified-coverage.mjs';

const REQUEST = /`(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE)\s+(\/[^\s`?]*)[^`]*`/g;
// A recorded note or measurement a case cites for a departure: KN-02, M-11, PN-04, W-11c, A9.
const CITATION = /\b[A-Z]{1,3}-?\d{1,3}[a-z]?\b/g;
// "`404` `not-found`" and "the `input-error` envelope".
const ENVELOPE_AFTER_STATUS = /`[45]\d\d`\s+`([a-z][\w-]*)`/g;
const ENVELOPE_BY_NAME = /`([a-z][\w-]*)`\s+(?:error\s+)?envelope\b/g;

const captures = (pattern, text) => [...text.matchAll(pattern)].map((match) => match[1]);
/** `errorMessage` and `error-message` are one name: a registry may use the schema's spelling. */
const kebab = (name) => name.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase();
const segments = (path) => path.replace(/^\//, '').split('/').length;

/** True when the contract has the path, whole or by its end (`/users` for `/admin/.../users`). */
function pathExists(model, path) {
  const clean = path.replace(/(.)\/+$/, '$1');
  return model.operations.some(({ path: template }) => {
    if (matchTemplate(template, clean) >= 0) return true;
    const end = template.split('/').slice(-segments(clean));
    return !end[0].startsWith('{') && matchTemplate(`/${end.join('/')}`, clean) >= 0;
  });
}

/** The notes and measurements a text cites that `documents` records too. */
const recordedCitations = (text, documents) => {
  const recorded = new Set(documents.match(CITATION) ?? []);
  return (text.match(CITATION) ?? []).filter((id) => recorded.has(id));
};

/**
 * Grade one registry: `{ pass, checks: [{ id, pass, findings: [{ case, message }] }], warnings,
 * registry }`, where `case` is null for a finding about the whole registry.
 *
 * `model` is the normalized contract (loadModel), `envelopes` the names in the pack's
 * error-envelopes.json, and `documents` the text of the feature's contract doc and contract notes.
 */
export function gradeDeterministic(text, { model, envelopes, documents }, file = 'registry.md') {
  const registry = parseRegistry(text, file);
  const found = {
    structure: registry.problems.map(({ line, message }) => ({
      case: registry.cases.find((row) => row.line === line)?.id ?? null,
      message: `line ${line}: ${message}`,
    })),
    'header-endpoints-exist': [],
    'case-complete': [],
    'requirement-coverage': [],
    'grounded-operation': [],
    'grounded-status': [],
    'grounded-envelope': [],
  };
  const warnings = [];
  const operations = new Map(model.operations.map((operation) => [operation.key, operation]));

  for (const endpoint of registry.meta.endpoints ?? []) {
    if (!operations.has(String(endpoint).trim().replace(/\s+/, ' '))) {
      const message = `header endpoint ${endpoint} is not in the contract`;
      found['header-endpoints-exist'].push({ case: null, message });
    }
  }
  const covered = new Set(registry.cases.map((row) => row.requirement));
  for (const { id } of registry.requirements) {
    if (!covered.has(id)) {
      found['requirement-coverage'].push({ case: null, message: `${id} has no case` });
    }
  }

  for (const claim of claimsOf(registry, model)) {
    const add = (check, message) => found[check].push({ case: claim.id, message });
    const warn = (message) => warnings.push({ case: claim.id, message });
    const fields = registry.details.find((detail) => detail.id === claim.id)?.fields ?? {};
    const { Request: request = '', Expected: expected = '', Departure: departure = '' } = fields;
    if (!request.trim() || !expected.trim()) {
      add('case-complete', 'needs details with both a Request and an Expected');
      continue;
    }

    const invented = captures(REQUEST, request).filter((path) => !pathExists(model, path));
    for (const path of new Set(invented)) {
      add('grounded-operation', `the contract has no path ${path}`);
    }
    if (!claim.named && invented.length === 0) warn('its Request names no operation');

    const called = claim.operations.map((key) => operations.get(key));
    const statuses = assertedStatuses(expected).flatMap((status) => status.split('|'));
    if (statuses.length === 0) warn('its Expected gives no status');
    const cited = recordedCitations(`${expected} ${departure}`, documents);
    for (const status of new Set(statuses)) {
      if (/xx$/.test(status) || cited.length > 0) continue;
      const declared = called.map((operation) => declaredFor(operation, status));
      if (!declared.some((entry) => entry !== null && entry !== 'default')) {
        add(
          'grounded-status',
          `${status} is declared by no operation it calls, and no note is cited`,
        );
      }
    }

    const named = [
      ...captures(ENVELOPE_AFTER_STATUS, expected),
      ...captures(ENVELOPE_BY_NAME, expected),
    ];
    for (const name of new Set(named)) {
      if (!envelopes.some((known) => kebab(known) === kebab(name))) {
        add('grounded-envelope', `"${name}" is not in the pack's error-envelopes.json`);
      }
    }
    if (named.length === 0 && statuses.some((status) => /^[45]/.test(status))) {
      warn('it expects an error and names no envelope');
    }
  }

  const checks = Object.entries(found).map(([id, findings]) => ({
    id,
    pass: findings.length === 0,
    findings,
  }));
  return { pass: checks.every((check) => check.pass), checks, warnings, registry };
}
