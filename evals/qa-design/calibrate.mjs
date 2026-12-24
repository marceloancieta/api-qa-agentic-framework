#!/usr/bin/env node
/**
 * Calibrate the graders of qa-design output (AGT-03) on a reviewed registry and on mutants of it,
 * each with one planted defect. The deterministic graders run on every subject and cost nothing.
 * With --judge, the model judge also reads the reviewed registry and the mutants meant for it.
 *
 *   npm run eval:design:calibrate [-- --judge] [--trials <n>] [--model <name>] [--out <dir>]
 *
 * Writes calibration.md to --out (default reports/evals/qa-design). Exit codes: 0 every subject is as
 * expected; 1 a grader missed its defect or flagged something else; 2 it could not run.
 */

import { parseRegistry } from '../../scripts/lib/registry.mjs';
import { checkSubject, judgeAsExpected, subjectsOf } from './lib/calibration.mjs';
import { DEFAULT_MODEL } from './lib/claude.mjs';
import { judgeRegistry } from './lib/judge.mjs';
import { cell, options, percent, run, save } from './lib/report.mjs';
import { loadSubject, REGISTRY } from './lib/subject.mjs';

// The cases the judge reads in every subject: the ones its mutants touch, plus controls that no
// mutant touches. A subset keeps the cost down; the controls measure false alarms.
const JUDGED = [
  'TC-STOR-18',
  'TC-STOR-22',
  'TC-STOR-25',
  'TC-STOR-01',
  'TC-STOR-05',
  'TC-STOR-16',
  'TC-STOR-21',
  'TC-STOR-23',
  'TC-STOR-28',
];

await run('eval:design:calibrate', async () => {
  const values = options({ judge: { type: 'boolean', default: false } });
  const { registry: reviewed, contract, context } = await loadSubject();
  const rows = [];
  let costUsd = 0;
  let failures = 0;
  for (const subject of subjectsOf(reviewed)) {
    const { flags, ok: deterministicOk } = checkSubject(subject, context);
    let ok = deterministicOk;
    let judged = 'not run';
    let agreement = '-';
    if (values.judge && subject.catcher !== 'deterministic') {
      const registry = parseRegistry(subject.text, `${subject.id}.md`);
      const result = await judgeRegistry(contract, registry, {
        ids: JUDGED,
        trials: values.trials,
        model: values.model,
      });
      costUsd += result.costUsd;
      agreement = percent(result.agreement);
      ok &&= judgeAsExpected(subject, result.verdicts);
      judged =
        result.verdicts
          .filter((verdict) => !verdict.pass)
          .map((v) => `${v.id} (${v.failed.join(', ')}; ${v.votes} pass): ${v.reason}`)
          .join('; ') || `all ${JUDGED.length} pass`;
    }
    if (!ok) failures += 1;
    const deterministic =
      flags.map((f) => `${f.check} ${f.case ?? ''}`.trim()).join('; ') || 'clean';
    const catcher = subject.check ?? subject.question ?? '-';
    rows.push([
      subject.id,
      subject.defect,
      catcher,
      deterministic,
      judged,
      agreement,
      ok ? 'ok' : 'FAIL',
    ]);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${subject.id}: ${deterministic}; judge: ${judged}`);
  }
  const summary = `${rows.length - failures}/${rows.length} subjects as expected`;
  const judge = values.judge
    ? `judge ${values.model ?? DEFAULT_MODEL}, ${values.trials} trials, USD ${costUsd.toFixed(2)}`
    : 'judge not run';
  save(values.out, 'calibration.md', [
    '# qa-design graders: calibration',
    '',
    `${new Date().toISOString()}, base \`${REGISTRY}\`, ${judge}. **${summary}.**`,
    '',
    '| Subject | Planted defect | Meant to be caught by | Deterministic | Judge | Agreement | Result |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ]);
  console.log(`\n${summary}; ${judge}`);
  return failures === 0 ? 0 : 1;
});
