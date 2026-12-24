// The graders of the qa-design eval (evals/qa-design, AGT-03), without a model: the calibration of the
// deterministic graders, the judge's majority and its prompt. The eval is calibrated on the example
// pack, so a copy of the framework that removed it skips what needs it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkSubject,
  judgeAsExpected,
  subjectsOf,
} from '../../evals/qa-design/lib/calibration.mjs';
import { gradeDeterministic } from '../../evals/qa-design/lib/deterministic.mjs';
import { judgeRegistry, majority } from '../../evals/qa-design/lib/judge.mjs';
import { hasSubject, loadSubject } from '../../evals/qa-design/lib/subject.mjs';

const skip = hasSubject() ? false : 'the example pack was removed';

test(
  'the reviewed registry passes and each deterministic mutant is caught by its own check',
  { skip },
  async () => {
    const { registry, context } = await loadSubject();
    const subjects = subjectsOf(registry);
    assert.ok(subjects.some(({ catcher }) => catcher === 'deterministic'));
    for (const subject of subjects) {
      const { ok, flags } = checkSubject(subject, context);
      assert.ok(ok, `${subject.id}: ${JSON.stringify(flags)}`);
    }
  },
);

const operation = (method, path, statuses) => ({
  key: `${method} ${path}`,
  method,
  path,
  parameters: [],
  responses: statuses.map((status) => ({ status })),
});
const context = {
  model: {
    operations: [
      operation('GET', '/shop/things/{id}', ['200', '4XX']),
      operation('POST', '/shop/things', ['201', 'default']),
    ],
  },
  envelopes: ['error-message'],
  documents: '| N-01 | recorded |',
};
const registryOf = (request, expected) => `---
feature: THNG
title: Things
endpoints:
  - GET /shop/things/{id}
  - POST /shop/things
contract: docs/features/things.md
requirements:
  - id: REQ-THNG-01
    text: things
---

## Cases

| ID | Title | Requirement | Technique | Priority | Status | Spec | Defect |
|---|---|---|---|---|---|---|---|
| TC-THNG-01 | A thing | REQ-THNG-01 | use-case | high | draft | | |

## Case details

### TC-THNG-01

- **Request**: ${request}
- **Expected**: ${expected}
`;
const grounding = (request, expected) => {
  const { checks, warnings } = gradeDeterministic(registryOf(request, expected), context);
  return {
    failed: checks.filter(({ id, pass }) => id.startsWith('grounded') && !pass).map(({ id }) => id),
    warnings: warnings.length,
  };
};

test('grounding fails what the case invents and only warns about what it leaves out', () => {
  const read = '`GET /shop/things/<ID>`';
  const clean = { failed: [], warnings: 0 };
  assert.deepEqual(grounding(read, '`200`.'), clean);
  assert.deepEqual(grounding('`GET /things/<ID>`', '`200`.'), clean, 'a path by its end');
  assert.deepEqual(grounding(read, '`404` with the `error-message` envelope.'), clean, 'a range');
  assert.deepEqual(grounding(read, '`404` with the `errorMessage` envelope.'), clean, 'a spelling');
  assert.deepEqual(grounding(read, '`302` (N-01).'), clean, 'a recorded note');

  assert.deepEqual(grounding(read, '`302`.').failed, ['grounded-status']);
  assert.deepEqual(grounding(read, '`302` (N-02).').failed, ['grounded-status'], 'an unknown note');
  assert.deepEqual(
    grounding('`POST /shop/things`', '`202`.').failed,
    ['grounded-status'],
    'default',
  );
  assert.deepEqual(grounding(`${read}; \`GET /shop/other/<ID>/x\``, '`200`.').failed, [
    'grounded-operation',
  ]);
  assert.deepEqual(grounding(read, '`404` `gone`.').failed, ['grounded-envelope']);

  assert.deepEqual(
    grounding('`PATCH /shop/things`', '`201`.'),
    { failed: [], warnings: 1 },
    'a probe',
  );
  assert.deepEqual(grounding(read, '`404`.'), { failed: [], warnings: 1 }, 'no envelope');
  assert.deepEqual(grounding(read, 'the thing.'), { failed: [], warnings: 1 }, 'no status');
});

const yes = { faithful: true, specific: true, traces: true, reason: 'fine' };
const no = { ...yes, faithful: false, reason: 'contradicts rule 4' };
const runsOf = (...answers) => answers.map((a) => new Map(a ? [['A', a]] : []));

test('the judge decides by majority, and a missing answer never counts as a pass', () => {
  const verdict = (...answers) => majority(runsOf(...answers), ['A']).verdicts[0];
  assert.equal(verdict(yes, yes, no).pass, true);
  assert.equal(verdict(yes, yes, no).unanimous, false);
  assert.deepEqual(
    [verdict(yes, no, no).pass, verdict(yes, no, no).failed, verdict(yes, no, no).reason],
    [false, ['faithful'], 'contradicts rule 4'],
  );
  assert.equal(verdict(yes, null, null).pass, false);
  assert.equal(verdict(yes, null).pass, false, 'a tie');
  assert.equal(verdict(null, null, null).reason, 'no answer');
});

test('calibration wants the planted case flagged for the planted reason, and no other', () => {
  const subject = { catcher: 'judge', caseId: 'A', question: 'faithful' };
  const flagged = (id, failed) => ({ id, pass: false, failed });
  assert.ok(judgeAsExpected(subject, [flagged('A', ['faithful'])]));
  assert.ok(!judgeAsExpected(subject, [flagged('A', ['traces'])]));
  assert.ok(!judgeAsExpected(subject, [flagged('A', ['faithful']), flagged('B', ['faithful'])]));
  assert.ok(!judgeAsExpected(subject, []));
  assert.ok(judgeAsExpected({ catcher: null }, [{ id: 'A', pass: true, failed: [] }]));
});

test('the judge reads the contract and each case, once per trial', async () => {
  const { registry } = gradeDeterministic(registryOf('`GET /shop/things/<ID>`', '`200`.'), context);
  const prompts = [];
  const ask = async (prompt) => {
    prompts.push(prompt);
    return { output: { cases: [{ id: 'TC-THNG-01', ...yes }] }, costUsd: 0.5 };
  };
  const result = await judgeRegistry('THE CONTRACT', registry, { trials: 3, ask });
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /THE CONTRACT[\s\S]*TC-THNG-01: A thing[\s\S]*GET \/shop\/things/);
  assert.deepEqual([result.verdicts[0].pass, result.agreement, result.costUsd], [true, 1, 1.5]);
});
