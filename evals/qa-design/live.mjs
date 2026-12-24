#!/usr/bin/env node
/**
 * Grade fresh designs (AGT-03): a model designs the cases of some requirements several times, and
 * every attempt goes through the calibrated graders. The same prompt gives a different registry each
 * time, so the result is the share of attempts that pass, not whether one did.
 *
 *   npm run eval:design:live [-- --requirements REQ-STOR-04,REQ-STOR-05] [--attempts <n>]
 *     [--threshold <0-1>] [--designer <model>] [--model <judge>] [--trials <n>] [--out <dir>]
 *
 * Writes live.md and each attempt to --out (default reports/evals/qa-design). It costs model usage.
 * Exit codes: 0 at least --threshold of the attempts pass; 1 fewer do; 2 it could not run.
 */

import { stringify } from 'yaml';
import { parseRegistry, PRIORITIES, TECHNIQUES } from '../../scripts/lib/registry.mjs';
import { askClaude, DEFAULT_MODEL } from './lib/claude.mjs';
import { gradeDeterministic } from './lib/deterministic.mjs';
import { judgeRegistry } from './lib/judge.mjs';
import { cell, count, options, percent, run, save } from './lib/report.mjs';
import { loadSubject, REGISTRY } from './lib/subject.mjs';

const ANSWER = {
  type: 'object',
  properties: { markdown: { type: 'string' } },
  required: ['markdown'],
};

/** The header the designer starts from: the reviewed one, cut down to the chosen requirements. */
function headerFor(meta, requirements) {
  const { feature, title, endpoints, contract, auth, test_data } = meta;
  return { feature, title, endpoints, contract, auth, test_data, requirements };
}

function designPrompt(header, contract, envelopes) {
  return [
    'You are a senior API test designer. Design test cases for the requirements below, from the',
    'contract only. Cover positive, negative and boundary cases where the contract has a rule for them.',
    '',
    'Write Markdown that starts with the line "## Cases" and contains exactly:',
    '1. A table with the header `| ID | Title | Requirement | Technique | Priority | Status | Spec | Defect |`',
    `   and its separator row; ids TC-${header.feature}-01, -02 and so on; Status \`draft\`; Spec and Defect empty.`,
    `   Technique is one of: ${TECHNIQUES.join(', ')}. Priority is one of: ${PRIORITIES.join(', ')}.`,
    '2. A line "## Case details", then for each case a "### <ID>" heading followed by these bullets, each',
    '   starting with its bold label: `- **Preconditions**:`, `- **Request**:` (each operation as code,',
    '   `METHOD /path`, with placeholders from test_data), `- **Expected**:` (every status as code, the',
    '   schema or error envelope, what the body or state must show), `- **Verification**:`, `- **Tags**:`.',
    `Error envelopes are named as code, as the pack's catalogue does: ${envelopes.map((name) => `\`${name}\``).join(', ')}.`,
    'Do not invent endpoints, status codes or envelopes. When a case expects a status the contract does',
    'not declare for the operation, cite the note that records it.',
    '',
    '<registry-header>',
    stringify(header, { lineWidth: 0 }),
    '</registry-header>',
    '',
    '<contract>',
    contract,
    '</contract>',
  ].join('\n');
}

await run('eval:design:live', async () => {
  const values = options({
    requirements: { type: 'string', default: 'REQ-STOR-04,REQ-STOR-05' },
    attempts: { type: 'string', default: '3' },
    threshold: { type: 'string', default: '0.66' },
    designer: { type: 'string', default: DEFAULT_MODEL },
  });
  const attempts = count('attempts', values.attempts);
  const threshold = Number(values.threshold);
  if (!(threshold > 0 && threshold <= 1)) throw new Error('--threshold is a share: 0 < n <= 1');

  const { registry: reviewed, contract, context } = await loadSubject();
  const { meta, requirements } = parseRegistry(reviewed, REGISTRY);
  const wanted = values.requirements.split(',').map((id) => id.trim());
  const unknown = wanted.filter((id) => !requirements.some((requirement) => requirement.id === id));
  if (unknown.length > 0) throw new Error(`${REGISTRY} has no ${unknown.join(', ')}`);
  const header = headerFor(
    meta,
    meta.requirements.filter(({ id }) => wanted.includes(id)),
  );
  const front = `---\n${stringify(header, { lineWidth: 0 })}---\n\n# ${header.title}: test cases\n\n`;
  const prompt = designPrompt(header, contract, context.envelopes);

  const rows = [];
  let costUsd = 0;
  let passed = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const designed = await askClaude(prompt, ANSWER, { model: values.designer });
    costUsd += designed.costUsd;
    const text = `${front}${designed.output.markdown.trim()}\n`;
    save(values.out, `attempt-${attempt}.md`, [text.trimEnd()]);

    const { pass, checks, warnings, registry } = gradeDeterministic(text, context);
    const findings = checks.flatMap(({ id, findings: list }) =>
      list.map((finding) => `${id}: ${finding.case ?? ''} ${finding.message}`),
    );
    // A registry the parser cannot read, or an empty one, has nothing to judge: the attempt fails.
    const readable = checks.find(({ id }) => id === 'structure').pass && registry.cases.length > 0;
    let judged = 'not run';
    let judgePass = false;
    if (readable) {
      const result = await judgeRegistry(contract, registry, values);
      costUsd += result.costUsd;
      const against = result.verdicts.filter((verdict) => !verdict.pass);
      judgePass = against.length === 0;
      judged =
        against
          .map((v) => `${v.id} (${v.failed.join(', ')}; ${v.votes} pass): ${v.reason}`)
          .join('; ') || `all pass (agreement ${percent(result.agreement)})`;
    }
    const ok = pass && judgePass;
    if (ok) passed += 1;
    const deterministic = findings.join('; ') || 'clean';
    rows.push([
      attempt,
      registry.cases.length,
      deterministic,
      warnings.length,
      judged,
      ok ? 'pass' : 'FAIL',
    ]);
    console.log(
      `${ok ? 'pass' : 'FAIL'} attempt ${attempt}, ${registry.cases.length} cases: ${deterministic}; judge: ${judged}`,
    );
  }

  const summary = `${passed}/${attempts} attempts pass (threshold ${percent(threshold)})`;
  save(values.out, 'live.md', [
    '# qa-design live eval',
    '',
    `${new Date().toISOString()}, designer ${values.designer}, judge ${values.model ?? DEFAULT_MODEL}, ` +
      `${values.trials} trials, USD ${costUsd.toFixed(2)}. **${summary}.**`,
    '',
    `Requirements ${wanted.join(', ')} of \`${REGISTRY}\`.`,
    '',
    '| Attempt | Cases | Deterministic | Warnings | Judge | Result |',
    '|---|---|---|---|---|---|',
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ]);
  console.log(`\n${summary}; USD ${costUsd.toFixed(2)}`);
  return passed / attempts >= threshold ? 0 : 1;
});
