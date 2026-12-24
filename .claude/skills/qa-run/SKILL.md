---
name: qa-run
description: >-
  Phase 4 of API test work. Runs a pack's suite, or one lane of it, against the configured environment
  and reports the results to the test-management tool (npm test, then npm run tm:report). Use when the
  user asks to run, execute or re-run tests, run a lane such as smoke or known gaps, or report results.
  Includes a data gate before the run and a report of every pass, failure and skip with its reason.
  Execution mode: never edits specs, registries or case definitions.
---

# qa-run: run and report

**Mode: execution** (`.claude/rules/modes.md`). Run what exists; change nothing that defines it.

## Steps

1. **Pick the selection**: a pack (`--project=api-<pack>`), a lane (`--grep @smoke`,
   `npm run lanes:known-gap`, `npm run lanes:published`, each with `-- --service <pack>` for one
   pack), or named cases (`--grep TC-PET-0[1-3]`). If the selection matches no test (`--list` shows
   none), say so and stop; never widen it on your own. `@destructive` cases are left out of every
   run by the Playwright config; run them only with `npm run lanes:destructive`, last, which follows
   each with its pack's recovery (L-59) and adds its results to the run before it, so step 7 reports
   both. `@quarantine` cases are left out of every run too, lanes included; only
   `npm run lanes:flake` runs them, so report them as quarantined, never as missing. The tool lanes of [quality gates](../../../docs/quality-gates.md#lanes) run outside
   Playwright, each with `-- --service <pack> [--actor <name>]`: `npm run lanes:dast`,
   `npm run lanes:perf` and `npm run lanes:diff` (which also needs `--reference <env>`); then
   `npm run quality:gate` judges the run and the reports the lanes left. `npm run lanes:faults -- --service
   <pack>` runs the pack on the faulty and the sound environment its `faults.json` names, whatever
   `QA_ENV` says, and replaces the results of the run before it: run it before the suite, never
   between a run and its report.
2. **Check the environment**: `QA_ENV`, and the pack's entry in it: `base_url`, `allow_writes` and
   the variables its `auth` and `actors` name (`.claude/rules/service-packs.md`; a `login` pack's
   lanes need its users registered first, see the pack skill), and reachability
   (`.claude/rules/reachability.md`). Never run against an environment the user did not choose.
3. **Data gate.** State what data the selection needs and which cases will skip without it (the
   registry `test_data`, `skipUnless` reasons). For a write-heavy selection, show the environment and
   wait for "go".
4. **Run**: `npx playwright test <selection>`, never with `--reporter` (L-23). Each selected pack's
   `preflight-<pack>` project checks its configuration and host first. Note the printed `QA_SEED`
   and run id.
5. **Triage the failures**, if any: `npm run triage`. It gives each failure of the run a class
   (configuration, environment, contract drift, test error, defect candidate, a known gap that
   passed, unknown) and writes it to `reports/triage/`. The classes are advisory
   ([triage of a run](../../../docs/quality-gates.md#triage-of-a-run)): use them to order the
   summary, never to call a failure a defect.
6. **Scan what the run left**: `npm run scan:artifacts`. It looks for the values of the selected
   environment's credentials and for credential-shaped text in `allure-results/`,
   `playwright-report/` (traces included) and `reports/`, and names the variable or the format,
   never the value. A finding stops the phase: do not report the run or share its files; tell the
   user which file holds what, and propose the fix as a change of its own, outside this run (a
   redaction gap is a defect of the framework; a token the contract publishes as an example goes
   in the pack's `artifact-scan-ignore.tsv`, with its reason) ([credentials in what a run publishes](../../../docs/quality-gates.md#credentials-in-what-a-run-publishes)).
7. **Report to the tool**: `npm run tm:report -- --service <pack>`. It reuses the run id, lists the
   results it could not attribute, and closes the run even if reporting fails.
8. **Summarize** in the user's language:
   - per case: passed, failed (with the assertion and its triage class), failed as an armed known gap, or skipped with its
     reason;
   - what the run proved, from `npm run coverage:verified -- --service <pack>`: the claims it lists as
     `not-seen` ([verified coverage](../../../docs/quality-gates.md#verified-coverage)), as findings
     for a design change;
   - the run link from `reports/tm/report-<provider>.json`, and the seed;
   - definitions in the tool with no matching spec, and specs with no definition;
   - data the run created and did not remove.
9. **Follow-ups** are proposals, not actions: a design change (`qa-design`), a defect
   (`qa-report-bug`), a flaky case (`npm run lanes:flake`), or a known gap that started passing
   (check whether its issue is fixed before removing the arm, L-14). If `qa-publish` handed this
   run off for a results-first tool (Allure TestOps, an Allure report), return to `qa-publish`
   step 6 with `reports/tm/report-<provider>.json`; `qa-run` itself never moves a registry row.

## If it stops halfway

An interrupted run leaves `allure-results/` and its lock. The next run takes over a stale lock by
itself. Report what ran, and do not report a partial run to the tool as if it were complete: name it
as partial with `--name`.

## Do not

- Edit a spec, a registry or a definition because of what the run showed.
- Run lanes in parallel against the same results directory, or open a second report for the same run.
- Print tokens or attach unredacted bodies.
