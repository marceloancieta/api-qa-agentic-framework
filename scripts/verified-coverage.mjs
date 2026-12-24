#!/usr/bin/env node
/**
 * Verified coverage of the latest run (CON-10): per operation, the statuses that passing cases
 * proved next to those the registries claim, and apart, each claim no passing case proved with its
 * reason. `coverage:status` checks what the registries say about themselves; this checks it against
 * what was sent. The rules are in scripts/lib/verified-coverage.mjs and scripts/lib/claims.mjs.
 *
 *   node scripts/verified-coverage.mjs [--service pack] [--results dir] [--out dir] [--json]
 *
 * Reads allure-results/ (or `--results`), sends nothing, writes verified.json and verified.md to
 * reports/coverage/ (or `--out`) and prints the summary (`--json`: the report).
 *
 * Exit codes: 0 the run was read, whatever it proved (advisory: a claim is read from prose); 2 there
 * is no run of a designed case to read, or the results or the options are wrong.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { packVariable, readService, readTextIfExists, REPO_ROOT } from './lib/cli.mjs';
import { readResultFiles } from './lib/results.mjs';
import { renderVerified, verifiedCoverage } from './lib/verified-coverage.mjs';

function readConfig(root) {
  const own = readTextIfExists(join(root, 'qa-config.json'));
  return JSON.parse(own ?? readFileSync(join(root, 'qa-config.example.json'), 'utf8'));
}

async function main() {
  const { values } = parseArgs({
    options: {
      service: { type: 'string' },
      results: { type: 'string' },
      out: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const { service } = values;
  if (service) readService(service);
  const dir = resolve(values.results ?? join(REPO_ROOT, 'allure-results'));
  const report = await verifiedCoverage(readResultFiles(dir), {
    root: REPO_ROOT,
    config: readConfig(REPO_ROOT),
    service,
    overrideOf: (pack) => process.env[packVariable(pack, 'BASE_URL')],
  });
  if (!report) {
    const whose = service ? ` of pack "${service}"` : '';
    throw new Error(`no result of a designed case${whose} in ${dir}; run the suite first.`);
  }
  const out = resolve(values.out ?? join(REPO_ROOT, 'reports', 'coverage'));
  const file = join(out, 'verified');
  const summary = renderVerified(report);
  mkdirSync(out, { recursive: true });
  writeFileSync(`${file}.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(`${file}.md`, summary);
  console.log(values.json ? JSON.stringify(report, null, 2) : summary);
  if (!values.json) {
    const shown = relative(REPO_ROOT, file).replace(/\\/g, '/');
    console.log(`verified-coverage: wrote ${shown}.json and .md`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`verified-coverage: ${error.message}`);
    process.exitCode = 2;
  });
}
