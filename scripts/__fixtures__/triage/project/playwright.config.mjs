// A self-contained Playwright project for the triage end-to-end test: every way a case can fail, in
// the layout of a pack (services/<pack>/specs), against a server the spec starts itself. The results
// go where TRIAGE_RESULTS says, never to the repository's allure-results/.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', // Allure records spec paths from here, and the triage reads the pack in them
  outputDir: join(tmpdir(), 'qa-fixture-triage'),
  timeout: 5_000,
  // A failed test ends its worker, and nearly every test here fails: share the restarts.
  fullyParallel: true,
  workers: 4,
  reporter: [['line'], ['allure-playwright', { resultsDir: process.env.TRIAGE_RESULTS }]],
  projects: [{ name: 'api-shop', testMatch: 'services/shop/specs/**/*.spec.ts' }],
});
