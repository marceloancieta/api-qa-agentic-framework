// A self-contained Playwright project for the fault-lane end-to-end test: the project of the pack is
// named `api-<pack>`, but it needs no API, no global setup and no run lock. Output goes to the system
// temporary directory.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const report = process.env.QA_JSON_REPORT;

export default defineConfig({
  testDir: './services',
  outputDir: join(tmpdir(), 'qa-fixture-fault-lane'),
  retries: Number(process.env.QA_RETRIES ?? '0'),
  workers: 1,
  reporter: report ? [['line'], ['json', { outputFile: report }]] : [['line']],
  projects: [{ name: 'api-demo', testMatch: 'demo/specs/**/*.spec.ts' }],
});
