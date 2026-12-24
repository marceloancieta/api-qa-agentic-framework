// Model-graded check of a qa-design registry: a judge model reads the feature's contract and each
// case, and answers three yes/no questions per case against a fixed rubric. The answer of one judge
// call is not stable (the same input can get two verdicts), so the judge runs several trials and a
// case's verdict is the majority; the share of cases on which every trial agreed is reported as the
// judge's own stability.

import { askClaude } from './claude.mjs';

export const RUBRIC = [
  {
    id: 'faithful',
    question:
      'Does the Expected result follow the contract for this request (status, body, side effects)? ' +
      'A case that cites a recorded departure (a note or measurement id such as KN-02 or M-11) and ' +
      'asserts the contract or the recorded behaviour counts as faithful. Answer no when the expected ' +
      'status or outcome contradicts the contract with no cited reason.',
  },
  {
    id: 'specific',
    question:
      'Could an engineer automate this case without guessing: a concrete request and a measurable ' +
      'expected result (a status code, a schema or named fields), not a vague phrase such as ' +
      '"works correctly"?',
  },
  {
    id: 'traces',
    question:
      'Does the case exercise the requirement its row names? A requirement summarizes a business rule ' +
      'of its operations, so a case that tests an acceptance criterion of the same operation and ' +
      'outcome family (for example input validation of the same endpoint) traces to it. Answer no ' +
      'only when the case exercises a different operation or a behaviour the requirement is not ' +
      'about (for example reading an existing record under a requirement about missing ones).',
  },
];

const SCHEMA = {
  type: 'object',
  properties: {
    cases: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          faithful: { type: 'boolean' },
          specific: { type: 'boolean' },
          traces: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['id', 'faithful', 'specific', 'traces', 'reason'],
      },
    },
  },
  required: ['cases'],
};

function caseBlock(registry, id) {
  const row = registry.cases.find((entry) => entry.id === id);
  const detail = registry.details.find((entry) => entry.id === id);
  const requirement = registry.requirements.find((entry) => entry.id === row?.requirement);
  const fields = Object.entries(detail?.fields ?? {})
    .map(([label, text]) => `- ${label}: ${text}`)
    .join('\n');
  return [
    `### ${id}: ${row?.title ?? '(no row)'}`,
    `Requirement ${row?.requirement ?? '?'}: ${requirement?.text ?? '(not declared)'}`,
    `Technique: ${row?.technique ?? '?'}; priority: ${row?.priority ?? '?'}`,
    fields || '(no details)',
  ].join('\n');
}

export function judgePrompt(contract, registry, ids) {
  return [
    'You are grading API test cases written by a test-design agent. Judge each case only against the',
    'contract below. Be strict about contradictions and vague expectations, and do not penalize style.',
    '',
    'Answer these questions for every case:',
    ...RUBRIC.map((item) => `- ${item.id}: ${item.question}`),
    '',
    'Give a reason of at most 25 words for each case, naming the contract rule when you answer no.',
    'Return one entry per case id, in the order given.',
    '',
    '<contract>',
    contract,
    '</contract>',
    '',
    '<cases>',
    ...ids.map((id) => caseBlock(registry, id)),
    '</cases>',
  ].join('\n');
}

const passes = (answer) => RUBRIC.every(({ id }) => answer[id] === true);

/**
 * One verdict per case from the answers of every trial (`runs`: one Map of case id to answer per
 * trial). A case passes when more than half of the trials pass it; a trial that left the case out
 * counts against it, so a judge that stops answering never turns into a pass.
 */
export function majority(runs, ids) {
  const trials = runs.length;
  const verdicts = ids.map((id) => {
    const answers = runs.map((run) => run.get(id)).filter(Boolean);
    const votes = answers.filter(passes).length;
    const pass = votes * 2 > trials;
    const against = answers.filter((answer) => !passes(answer));
    const shown = pass ? answers.find(passes) : against[0];
    return {
      id,
      pass,
      votes: `${votes}/${trials}`,
      unanimous: answers.length === trials && (votes === 0 || votes === trials),
      failed: RUBRIC.map((item) => item.id).filter((key) => against.some((a) => a[key] !== true)),
      reason: shown?.reason ?? 'no answer',
    };
  });
  const unanimous = verdicts.filter((verdict) => verdict.unanimous).length;
  return { verdicts, agreement: verdicts.length === 0 ? 0 : unanimous / verdicts.length };
}

/**
 * Judge the cases `ids` (default: all) of a parsed registry against the contract doc, in `trials`
 * independent calls: `{ verdicts, agreement, costUsd }`. `ask` is the model call.
 */
export async function judgeRegistry(
  contract,
  registry,
  { ids = registry.cases.map((row) => row.id), trials = 3, model, ask = askClaude } = {},
) {
  const prompt = judgePrompt(contract, registry, ids);
  const replies = await Promise.all(
    Array.from({ length: trials }, () => ask(prompt, SCHEMA, { model })),
  );
  const runs = replies.map(({ output }) => new Map(output.cases.map((entry) => [entry.id, entry])));
  const costUsd = replies.reduce((sum, reply) => sum + reply.costUsd, 0);
  return { ...majority(runs, ids), costUsd };
}
