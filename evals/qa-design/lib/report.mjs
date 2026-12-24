// What both runners of the eval share: options, exit codes and the files they write.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from '../../../scripts/lib/cli.mjs';
import { hasSubject, REGISTRY } from './subject.mjs';

const COMMON = {
  trials: { type: 'string', default: '3' },
  model: { type: 'string' },
  out: { type: 'string', default: join('reports', 'evals', 'qa-design') },
};

/** A whole number of 1 or more, or an error that names the option. */
export function count(name, value) {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`--${name} takes a whole number of 1 or more`);
  return Number(value);
}

/** The command line: the common options plus `extra`, with --trials as a number. */
export function options(extra = {}) {
  const { values } = parseArgs({ options: { ...COMMON, ...extra } });
  return { ...values, trials: count('trials', values.trials) };
}

/** Run `main` and exit with its code; an error is exit 2, never a verdict about the graders. */
export async function run(name, main) {
  try {
    if (!hasSubject()) throw new Error(`${REGISTRY} is missing: the eval is calibrated on it`);
    process.exitCode = await main();
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    process.exitCode = 2;
  }
}

export function save(out, name, lines) {
  const dir = resolve(REPO_ROOT, out);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${lines.join('\n')}\n`);
}

export const percent = (share) => `${Math.round(share * 100)}%`;
export const cell = (text) =>
  String(text)
    .replace(/[\\|]/g, '\\$&')
    .replace(/\s*\n\s*/g, ' ');
