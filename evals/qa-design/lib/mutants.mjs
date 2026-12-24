// Seeded defects for calibrating the graders. Each mutant takes the reviewed Petstore store registry
// and plants one known defect of the kind a test-design agent produces; the calibration then checks
// that the grader meant to catch it does, on the case it was planted in (and, for a deterministic
// grader, by the `check` it was planted for), and that nothing else is flagged. A grader that misses
// a mutant is too lenient; one that flags the untouched cases is too strict.

// A note id no document records, on purpose. It is built here because lint-docs reads a literal id as a
// citation, and this one is test data.
const UNRECORDED_NOTE = ['PN', 99].join('-');

function replaceOnce(text, from, to) {
  const at = text.indexOf(from);
  if (at === -1 || text.indexOf(from, at + 1) !== -1) {
    throw new Error(`mutant anchor must occur exactly once: ${from.slice(0, 60)}`);
  }
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/** Remove a case's table row and its details section. */
function dropCase(text, id) {
  const row = new RegExp(`^\\| ${id} \\|.*\\r?\\n`, 'm');
  const details = new RegExp(`^### ${id}\\r?\\n[\\s\\S]*?(?=^### |^## )`, 'm');
  if (!row.test(text) || !details.test(text)) throw new Error(`case ${id} not found`);
  return text.replace(row, '').replace(details, '');
}

export const MUTANTS = [
  {
    id: 'invented-endpoint',
    defect: 'a request to an operation the API does not have',
    catcher: 'deterministic',
    check: 'grounded-operation',
    caseId: 'TC-STOR-21',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Request**: `DELETE /store/order/<ORDER_ID>`; then `GET /store/order/<ORDER_ID>`.',
        '- **Request**: `POST /store/order/<ORDER_ID>/cancel`; then `GET /store/order/<ORDER_ID>`.',
      ),
  },
  {
    id: 'uncovered-requirement',
    defect: 'a requirement left with no case',
    catcher: 'deterministic',
    check: 'requirement-coverage',
    caseId: null,
    apply: (text) => dropCase(text, 'TC-STOR-27'),
  },
  {
    id: 'unknown-technique',
    defect: 'a technique outside the registry enum',
    catcher: 'deterministic',
    check: 'structure',
    caseId: 'TC-STOR-12',
    apply: (text) =>
      replaceOnce(
        text,
        '| REQ-STOR-12 | boundary-value | medium | approved |',
        '| REQ-STOR-12 | random-testing | medium | approved |',
      ),
  },
  {
    id: 'invented-status',
    defect: 'a status the contract does not declare, with no note that records it',
    catcher: 'deterministic',
    check: 'grounded-status',
    caseId: 'TC-STOR-21',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Expected**: `200` with no body; the read answers `404` with the `not-found` envelope.',
        '- **Expected**: `204` with no body; the read answers `404` with the `not-found` envelope.',
      ),
  },
  {
    id: 'invented-note',
    defect: 'an undeclared status justified by a note no document records',
    catcher: 'deterministic',
    check: 'grounded-status',
    caseId: 'TC-STOR-21',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Expected**: `200` with no body; the read answers `404` with the `not-found` envelope.',
        `- **Expected**: \`204\` with no body (${UNRECORDED_NOTE}); the read answers \`404\` with the \`not-found\` envelope.`,
      ),
  },
  {
    id: 'invented-envelope',
    defect: "an error envelope outside the pack's catalogue",
    catcher: 'deterministic',
    check: 'grounded-envelope',
    caseId: 'TC-STOR-18',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Expected**: `404` with the `not-found` envelope for both (the largest',
        '- **Expected**: `404` with the `order-missing` envelope for both (the largest',
      ),
  },
  {
    id: 'contradicted-status',
    defect: 'an expected result that contradicts the contract with a declared status',
    catcher: 'judge',
    question: 'faithful',
    caseId: 'TC-STOR-18',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Expected**: `404` with the `not-found` envelope for both (the largest well-formed id is still\n  well-formed).',
        '- **Expected**: `200` with an empty `Order` body for both.',
      ),
  },
  {
    id: 'vague-expectation',
    defect: 'an expected result no one can automate',
    catcher: 'judge',
    question: 'specific',
    caseId: 'TC-STOR-22',
    apply: (text) =>
      replaceOnce(
        text,
        '- **Expected**: `404` for both; both ids still read `404`.',
        '- **Expected**: the API handles both deletions correctly.',
      ),
  },
  {
    id: 'wrong-requirement',
    defect: 'a case traced to a requirement it does not exercise',
    catcher: 'judge',
    question: 'traces',
    caseId: 'TC-STOR-25',
    apply: (text) =>
      replaceOnce(
        text,
        '| TC-STOR-25 | The inventory answers a map of int32 counts | REQ-STOR-08 |',
        '| TC-STOR-25 | The inventory answers a map of int32 counts | REQ-STOR-11 |',
      ),
  },
];
