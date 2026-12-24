#!/usr/bin/env node
/**
 * Summary of a run, a triage or a contract drift (FUT-18). The deterministic summary is always
 * written. When qa-config names a model provider (`ai.provider`, none by default), a text written by
 * the model follows it in a section marked as such. That text is advisory: nothing reads it, and it
 * decides no verdict, pass, failure or class.
 *
 *   node scripts/ai/summarize.mjs --kind run|triage|drift [--input path] [--out dir] [--dry-run]
 *
 *   --kind run      the latest run in allure-results/ (--input: another results folder)
 *   --kind triage   the latest report in reports/triage/ (--input: a .json that `npm run triage` wrote)
 *   --kind drift    reports/drift/digest.txt (--input: another file), the saved output of
 *                   `npm run --silent contract:digest:live -- --service <pack> > <file> 2>&1`
 *   --dry-run       print the exact prompt; send nothing and write nothing, whatever the provider
 *
 * Writes <kind>-<name>.md to reports/ai/ (or `--out`) and prints it. Prompts are built, cleaned and
 * scanned in prompt.mjs only.
 *
 * Exit codes: 0 the summary was written, with the model's text or without it (no provider, a prompt
 * the scan blocked, a call that failed, timed out or came back empty: the reason is one line on
 * stderr), or the prompt was printed; 1 a dry run whose prompt the scan blocked, which prints the
 * reason and not the prompt; 2 there is no input to read, or the input, qa-config or the options are
 * wrong.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { configErrors } from '../config-check.mjs';
import { activeEnvironment, readTextIfExists, REPO_ROOT } from '../lib/cli.mjs';
import { loadLocalEnv } from '../lib/env.mjs';
import { readResultFiles } from '../lib/results.mjs';
import { latestPackRun, renderTriage, triageRun } from '../lib/triage.mjs';
import { reportName } from '../triage.mjs';
import { buildPrompt, loadSafety, operationCounts, PROMPT_KINDS } from './prompt.mjs';
import { createProvider } from './providers.mjs';

const TOOL = 'ai-summary';
const MAX_ANSWER = 4000;

// Each reader returns `{ name, data, summary }`: the output's name, what the prompt is built from and
// the deterministic summary.

function readRun(root, input) {
  const dir = resolve(input ?? join(root, 'allure-results'));
  const results = readResultFiles(dir);
  const run = latestPackRun(results);
  if (!run) throw new Error(`no result of a pack in ${dir}; run the suite first.`);
  const triage = triageRun(results);
  const operations = operationCounts(run.cases);
  const table = operations.map(
    ({ operation, passed, failed, skipped }) =>
      `| ${operation.replace(/[\\|<>]/g, (char) => `\\${char}`)} | ${passed} | ${failed} | ${skipped} |`,
  );
  const summary = [
    renderTriage(triage),
    '## Cases by operation',
    '',
    '| Operation | Passed | Failed | Skipped or not run |',
    '|---|---|---|---|',
    ...table,
    '',
  ].join('\n');
  return { name: reportName(triage), data: { triage, operations }, summary };
}

function latestTriage(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
  const newest = files
    .map((name) => ({ path: join(dir, name), at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0];
  if (!newest) throw new Error(`no triage report in ${dir}; run \`npm run triage\` first.`);
  return newest.path;
}

function readTriage(root, input) {
  const file = resolve(input ?? latestTriage(join(root, 'reports', 'triage')));
  const triage = JSON.parse(readFileSync(file, 'utf8'));
  const lists = [triage?.runs, triage?.packs, triage?.failures];
  if (!lists.every(Array.isArray) || !triage.totals || !triage.classes) {
    throw new Error(`${file} is not a report of \`npm run triage\`.`);
  }
  return { name: reportName(triage), data: { triage }, summary: renderTriage(triage) };
}

function readDrift(root, input) {
  const file = resolve(input ?? join(root, 'reports', 'drift', 'digest.txt'));
  const text = stripVTControlCharacters(readTextIfExists(file) ?? '').trim();
  if (!text) {
    throw new Error(
      `no drift report in ${file}; save the output of \`npm run contract:digest:live\` there.`,
    );
  }
  const pack = /docs\/discovery\/([\w-]+)-digest\.json/.exec(text)?.[1] ?? 'contract';
  const body = text.replace(/^/gm, '    ');
  return { name: pack, data: { report: text }, summary: `# Contract drift: ${pack}\n\n${body}\n` };
}

const READERS = { run: readRun, triage: readTriage, drift: readDrift };

/**
 * The model's text as a marked section. It is untrusted too: every line is quoted, so none can pass
 * for a part of the report, and links, images and HTML are escaped.
 */
function modelSection(text, { name, model }) {
  const quoted = text
    .replace(/[\\<>[\]]/g, (char) => `\\${char}`)
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd());
  return [
    '',
    '## Written by a model (advisory)',
    '',
    `The text below was written by the model \`${model}\` (${name}) from the data above. It can be`,
    'wrong, and it changes no result, class or verdict.',
    '',
    ...quoted,
    '',
  ].join('\n');
}

/**
 * The text of `provider` for a built prompt, or why there is none: `{ section }` or `{ reason }`. A
 * prompt with findings never reaches the provider.
 */
async function askModel({ prompt, findings }, provider, scan) {
  if (!provider) return { reason: 'no model provider is configured (ai.provider)' };
  if (findings.length > 0) {
    return { reason: `the prompt was not sent, it holds ${findings.join('; ')}` };
  }
  let answer;
  try {
    answer = await provider.complete(prompt);
  } catch (error) {
    const why = stripVTControlCharacters(String(error?.message ?? error));
    const leaked = scan(why).length > 0;
    return {
      reason: `the call failed: ${leaked ? '(message withheld, it holds a credential)' : why}`,
    };
  }
  const text = stripVTControlCharacters(String(answer?.text ?? '')).trim();
  if (!text) return { reason: 'the model answered nothing' };
  const held = scan(text);
  if (held.length > 0) return { reason: `the answer was dropped, it holds ${held.join('; ')}` };
  const shown = text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER)}...` : text;
  return {
    section: modelSection(shown, { name: provider.name, model: answer.model ?? provider.model }),
  };
}

/**
 * Run the command and return its exit code. Tests replace `root`, `env`, `out` and `providerOf`,
 * which makes the provider from the `ai` section of qa-config.
 */
export async function run(
  argv,
  { root = REPO_ROOT, env = process.env, out = console, providerOf = createProvider } = {},
) {
  const { values } = parseArgs({
    args: argv,
    options: {
      kind: { type: 'string' },
      input: { type: 'string' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const { kind } = values;
  if (!PROMPT_KINDS.includes(kind)) throw new Error(`--kind needs ${PROMPT_KINDS.join(', ')}.`);
  const environment = activeEnvironment(root, env);
  const config = JSON.parse(readFileSync(join(root, environment.source), 'utf8'));
  const problems = configErrors(config);
  if (problems.length > 0) throw new Error(`${environment.source}: ${problems.join('; ')}`);

  const { name, data, summary } = READERS[kind](root, values.input);
  const safety = await loadSafety({ root, env });
  const built = buildPrompt(kind, data, safety);
  if (values['dry-run']) {
    if (built.findings.length > 0) {
      out.error(`${TOOL}: the prompt is blocked, it holds ${built.findings.join('; ')}.`);
      return 1;
    }
    out.log(built.prompt);
    return 0;
  }

  const provider = providerOf(config.ai, { environment, env });
  const { section, reason } = await askModel(built, provider, safety.scan);
  if (reason) {
    const line = reason.replace(/\s+/g, ' ').slice(0, 300);
    out.error(`${TOOL}: deterministic summary only: ${line}`);
  }
  const text = `${summary}${section ?? ''}`;
  const dir = resolve(values.out ?? join(root, 'reports', 'ai'));
  const file = join(dir, `${kind}-${name}.md`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
  out.log(text);
  out.log(`${TOOL}: wrote ${relative(root, file).replace(/\\/g, '/')}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  loadLocalEnv();
  run(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`${TOOL}: ${error.message}`);
      process.exitCode = 2;
    },
  );
}
