#!/usr/bin/env node
/**
 * Triage of the latest run (TM-11): the class of each failure in allure-results/, from the ordered
 * rules of scripts/lib/triage.mjs. It reads results whichever test-management provider is
 * configured, calls nothing and files nothing: `qa-report-bug` starts from its report.
 *
 *   node scripts/triage.mjs [--service pack] [--results dir] [--out dir] [--json]
 *
 * Writes <run>.json and <run>.md to reports/triage/ (or `--out`), where <run> is the run id, or the
 * start time of a run whose results carry none (every case stopped by its preflight), and prints the
 * summary (`--json`: the report).
 *
 * Exit codes: 0 the run was triaged, whatever failed in it (advisory: `npm test` and the quality
 * gate judge the run); 2 there is no run of a pack to read, or the results or the options are wrong.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readService, REPO_ROOT } from './lib/cli.mjs';
import { readResultFiles } from './lib/results.mjs';
import { renderTriage, triageRun } from './lib/triage.mjs';

/** The report's file name without extension; a run id set by hand can hold any character. */
export function reportName(triage) {
  const id = triage.runs.join('+') || `started-${triage.startedAt}`;
  return id.replace(/[^\w.+-]/g, '-').replace(/^\.+/, '');
}

function main() {
  const { values } = parseArgs({
    options: {
      service: { type: 'string' },
      results: { type: 'string' },
      out: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const dir = resolve(values.results ?? join(REPO_ROOT, 'allure-results'));
  if (values.service && !values.results) readService(values.service);
  const triage = triageRun(readResultFiles(dir), { service: values.service });
  if (!triage) {
    const whose = values.service ? `pack "${values.service}"` : 'a pack';
    throw new Error(`no result of ${whose} in ${dir}; run the suite first.`);
  }
  const out = resolve(values.out ?? join(REPO_ROOT, 'reports', 'triage'));
  const file = join(out, reportName(triage));
  const summary = renderTriage(triage);
  mkdirSync(out, { recursive: true });
  writeFileSync(`${file}.json`, `${JSON.stringify(triage, null, 2)}\n`);
  writeFileSync(`${file}.md`, summary);
  console.log(values.json ? JSON.stringify(triage, null, 2) : summary);
  if (!values.json) {
    console.log(`triage: wrote ${relative(REPO_ROOT, file).replace(/\\/g, '/')}.json and .md`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.error(`triage: ${error.message}`);
    process.exitCode = 2;
  }
}
