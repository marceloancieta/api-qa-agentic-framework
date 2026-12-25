# Quality gates

What `npm run gates` checks, the lanes that run outside it, and the conventions they rely on. Every
linter ships fixtures with the defect and with look-alike correct code, and its self-test must report
exactly the marked lines (`expect-finding: <rule>`), no more and no fewer.

## `npm run gates`

Runs before a push ([`pre-push` hook](../CONTRIBUTING.md#git-hooks)) and needs no API:

| Step | Checks |
|---|---|
| `lint`, `format:check`, `types:check` | ESLint, Prettier (`npm run format` rewrites the files it reports; the check keeps a content cache under `node_modules/.cache`, so unchanged files are not read again), TypeScript |
| `config:check` | qa-config against its schema, plus cross-field rules |
| `test:hooks`, `test:scripts` | the Claude Code hooks, every script and library, and the community files (`scripts/__tests__/community-files.test.mjs`); `test:scripts` runs every suite once under a decoy of the variables a git hook exports, and fails when a git command changed the decoy repository (`scripts/test-scripts.mjs`) |
| `contract:check` | tracked digest, probe matrix, value sets and decision tables are current ([contract tooling](contract-tooling.md)) |
| `lint:qa` | `lint-harness`, `lint-suite`, `lint-docs`, `lint-layers` on the repository, then each linter's self-test (`lint:self-test`) |
| `coverage:status` | every registry row against the specs and the latest run of its spec |
| `test:unit` | offline unit tests of helpers and packs |
| `scan:denylist:self-test` | the denylist scanner itself |
| `scan:artifacts:self-test` | the artifact scan ([below](#credentials-in-what-a-run-publishes)) against its fixtures |

How long it takes, measured on 2026-10-22 on an 8-core Windows machine (GATE-31): 207 s before,
about 135 s after, with every check kept. `test:scripts` went from 137 s to 79 s: its git suites
had run twice, once on their own and once more under the decoy inside a test, and now run once
under the decoy; the framework-update suite, the slowest file, is split into four files the runner
takes in parallel. `format:check` went from 19 s to about 5 s once its cache is warm. CI starts
without the cache and checks every file.

## Linters

| Linter | Reads | Looks for |
|---|---|---|
| `lint-harness` | specs, through the TypeScript syntax tree | harness misuse: known gaps armed too early or untracked, metadata after a skip, assertions that cannot fail, shared fixtures mutated, I/O at module scope, unnormalized comparisons, tags outside the taxonomy, destructive cases sharing a file |
| `lint-suite` | specs, registries and docs | real e-mail addresses, hosts, IPs, phone numbers, JWTs, UUIDs and long ids. Only reserved values are accepted (RFC 2606/6761 names, RFC 5737 ranges, 555-01xx, nil UUID, `<placeholders>`); there is no allow-list |
| `lint-docs` | tracked Markdown; for note ids, the tracked code and data files too | dead links and paths, orphan docs, backlog rows, closing commits missing from the history, numbering, cited contract notes their pack does not define, the ADR index, lesson guards, registry shape, destructive cases without a recovery |
| `lint-layers` | the core and the specs, through the TypeScript syntax tree | the layer boundaries of [ADR 0007](adr/0007-layered-test-architecture.md): a core file that imports from `services/`, a spec that sends a request without a client; and an import of `scripts/ai/` from outside it ([summaries](#summaries-written-by-a-model)) |

Each linter's header lists its rule names and documents each one; `--self-test` proves them
against the fixtures in `scripts/__fixtures__/`.

## Registries, coverage and traceability

Designed cases live in `services/<pack>/registry/<feature>.md`. The format and the status lifecycle
are defined in `scripts/lib/registry.mjs` and explained in
[the registry rule](../.claude/rules/registry.md). `npm run coverage:status` enforces the lifecycle
against the specs and the latest results, and compares each registry with the floor of its endpoints.
`npm run traceability` prints the requirement → case → technique → spec → status → result → defect
matrix, and `traceability:write` writes it to `docs/traceability/<pack>.md`.

### Verified coverage

`coverage:status` counts what the registries say. `npm run coverage:verified` (CON-10) compares it
with what the latest run in `allure-results/` proved. It sends nothing, takes `--service <pack>`,
`--results <dir>`, `--out <dir>` and `--json`, and writes `reports/coverage/verified.json` and a
Markdown summary next to it.

- **What counts as proof**: the exchanges attached to the cases that passed. Each request is mapped to
  its operation through the OpenAPI normalizer, path templates included, and each answer to a status
  the contract declares: the exact one, a range such as `4XX`, or `default`.
- **What counts as a claim**: the operations a case's **Request** names in its registry and the
  statuses its **Expected** gives (`scripts/lib/claims.mjs`). A negated or hypothetical status is no
  claim, and alternatives ("`400` (or `422`)") are one claim.

For each operation the report lists the statuses:

| Column | Holds |
|---|---|
| declared | what the contract declares |
| claimed | what the registries claim |
| proven | claimed, and received by a passing case that claims it |
| also seen | received in a passing case, but claimed by none of them, such as the answers of setup calls |
| undeclared | received, but not in the contract |

A claim no passing case proved is listed apart with its reason:

| Reason | Means |
|---|---|
| `not-seen` | the case passed without receiving the status: its registry entry or its spec is wrong |
| `elsewhere` | the case passed and received the status only from an operation its **Request** does not name: name the control read there, or the status came from a setup call and proves nothing |
| `not-passed` | the case failed or was skipped |
| `known-gap` | the case is armed and failed as expected, which proves nothing |
| `not-run` | the case has no result in this run |

Cases not automated yet are only counted, and requests that match no operation of the contract are
listed too. The report is advisory: it exits 0 whatever it found, and 2 when there is no run of a
designed case to read or the options are wrong. Start with `not-seen` and `elsewhere`: the other reasons say
something about the run, these two about the registry or the spec.

## Lanes

| Command | Runs |
|---|---|
| `npm run lanes:known-gap` | Every case armed with `test.fail(true, await knownGap(...))`, each in its own Playwright process. A gap that starts passing is reported for investigation before the arm is removed. |
| `npm run lanes:published` | Registry cases with status `published`, zero retries. `lanes:published:changed` runs only those whose endpoints changed against the tracked digest (`:live` compares with the pack's `spec_url` in the environment). |
| `npm run lanes:destructive` | Every `@destructive` case (L-59), each alone in its own Playwright process in its pack's `api-<pack>` project, followed by the `recovery` command of that pack's entry in the active qa-config environment and a wait until the pack's base URL answers below 500, for up to `recovery.ready_timeout_s` seconds (default 60). Every other run leaves these cases out (each `api-<pack>` project's `grepInvert`), so the known-gap and published lanes skip them too, and so does the flake lane. A failed recovery stops the lane. Before any case runs, it refuses a pack the environment does not configure or whose entry has `allow_writes` false or no recovery. Its results join the latest run in `allure-results/` (same run id, nothing cleared), so `tm:report` reports the shared run and the destructive cases together; `--new-run` starts a run of its own. With `QA_JUNIT_REPORT` or `PLAYWRIGHT_HTML_OUTPUT_DIR` set, each case writes its own JUnit file or HTML folder (`<name>-<project>-<case>`), so no case overwrites another's ([Jenkins](ci.md#jenkins)). |
| `npm run lanes:flake` | A selection repeated N times (`--repeat-each`, default 5) with retries forced to 0. Reports tests whose repeats disagree and what to quarantine or release. `--seeds N` repeats it with N data seeds ([seeds](#seeds)). The only run that includes `@quarantine` cases ([quarantine](#quarantine)). |
| `npm run lanes:dast -- --service <pack>` | An OWASP ZAP API scan of the pack (FUT-01): the OpenAPI document is fetched from the pack's `spec_url` (at most 16 MiB; a larger one stops the lane with 2), ZAP (the `zap` compose service, pinned by digest, profile `dast`, started with `-silent` so a scan neither downloads add-ons nor calls ZAP's online services, and runs only the rules the image holds) attacks the pack's base URL, injecting into the query, the body and the URL path, and writes `reports/dast/<pack>.json` and `.html` for the quality gate's `dast` check. The pack's policy is `services/<pack>/dast-rules.tsv` (ZAP's IGNORE, WARN and FAIL per rule) and `services/<pack>/dast-exclude.txt` (URLs a scan must not call: ZAP skips them in the spider and the active scan, and the lane removes the matching paths from the definition, because ZAP's import sends every operation once whatever the exclusions say), and `services/<pack>/dast-false-positives.tsv` (alerts the pack has shown to be false, each rule and URL with the evidence: ZAP marks them False Positive, so neither its exit nor the report the quality gate counts includes them, and the lane lists them), and `services/<pack>/dast-params.json` (values by parameter name, which the lane sets as the examples of the definition it saves; ZAP otherwise sends a parameter's own name, such as a realm called `realm`, and a name no parameter has stops the lane with 2). Exit 1 means an alert of a FAIL rule. An active scan writes to the API, so the lane scans only where the pack's entry has `allow_writes: true`, with the pack's `workers` (service.json) as ZAP's threads per host when it sets them, and runs the entry's `recovery` after the scan (for the Petstore, a container restart); a recovery that fails ends the lane with 2. The header of `scripts/dast-lane.mjs` has the details. |
| `npm run lanes:perf -- --service <pack>` | A performance smoke of the pack (FUT-02), described [below](#performance-lane). k6 (the `k6` compose service, pinned by digest, profile `perf`) sends the pack's GET operations at a steady rate and writes `reports/perf/<pack>.json` for the quality gate's `p95_latency` check. Exit 1 means a request answered something other than the success status its operation declares. |
| `npm run lanes:diff -- --service <pack> --reference <env>` | A differential comparison of two deployments of the pack (FUT-06), described [below](#differential-lane): the same read-only requests to a reference and a candidate environment, every difference in status, media type, body or contract reported, and those the pack accepted in `services/<pack>/diff.json` told apart. |
| `npm run lanes:faults -- --service <pack>` | The pack's suite on a faulty and on a sound version of the same API (FUT-17), described [below](#fault-detection-lane): the cases `services/<pack>/faults.json` names must fail on the first and pass on the second. Writes `reports/faults/<pack>.json` for the quality gate's `fault_detection` check. |

Every Playwright lane runs the `api-<pack>` project of every pack by default; `--service <pack>`
scopes it to that pack's project (`npm run lanes:published -- --service petstore`). The DAST and
performance lanes run in a container against one pack, and the differential lane compares one
pack's deployments, so all three need `--service`. So does the fault-detection lane, which runs one
pack's project on two environments.

In CI the destructive lane runs after the suite on every pull request and every push to `main`, and
so does the fault-detection lane before the VAmPI suite, the
known-gap and published lanes run daily, the DAST lane weekly and on every pull request, and the
performance and differential lanes weekly and on pull requests that touch them
([continuous integration](ci.md)).

### Credentials in the DAST, performance and differential lanes

The DAST, performance and differential lanes send the credential of one actor of the pack (FUT-10):
`--actor <name>`, by default `default` (the pack entry's `auth`), `anonymous` for none, or any name
in the entry's `actors`. The credential is obtained from the host through
`scripts/lib/auth-tokens.mjs`, the same code the test runner's strategies use, so every `auth` type
works except an API key in the query, which a lane refuses (exit 2): a tool's requests can carry a
fixed header, not a query parameter. A `login` or OAuth 2.0 token is due for renewal a margin before
it expires (10% of its lifetime, at most 30 s), from the `expires_in` of the answer or the `exp`
claim of a JWT. The lanes print the actor, the auth type and the header name, never the value. A
message about a missing variable names it only when the name has the shape of one
(`scripts/lib/env-names.mjs`), so a secret pasted into a `*_env` field by mistake is never printed.

- **DAST.** ZAP's API is published on a loopback port of the host. Once it answers, about a minute
  after the container starts, the lane obtains a fresh credential and sets a replacer rule that
  puts the header on every request ZAP sends, the import included; at each renewal it swaps the
  rule. A rule that was never set, or a renewal that failed, makes the scan untrusted (exit 2): the
  rest of it ran without a valid credential. The usual cause is an attacked operation that changed
  or removed the scan user's credentials, such as a password change of the caller's own account;
  keep it out with `dast-exclude.txt`. A renewal that falls due while ZAP shuts down finds its API
  closed; that is a failure only when the scan is still running a minute later (GATE-40). The lane
  also obtains the credential once before the scan, so a refused login stops it before ZAP starts.
- **Performance.** The credential reaches k6 through the environment of the `docker compose run`
  call only (`QA_PERF_AUTH_HEADER`, `QA_PERF_AUTH_VALUE`), never the command line or the plan file,
  because `reports/` is uploaded as a CI artifact. k6 cannot renew a token, so the lane refuses
  (exit 2) a run that would outlast it: a token due for renewal before the run and k6's start-up
  are over. The host preflight carries the credential too.

**Liveness.** During every DAST scan, with or without a credential, the lane requests the pack's
base URL from the host every 15 s (10 s timeout; any HTTP status is an answer). After four checks
in a row without an answer it stops the scan container and exits 1: an availability finding, not
an alert of a FAIL rule, whether or not ZAP wrote a report (one that exists may be incomplete). An authenticated payload can hang a fragile API
(VAmPI's vulnerable mode, VN-15), and ZAP would otherwise wait for it indefinitely.

Every Playwright lane refuses a non-zero `QA_RETRIES`: a retry turns an intermittent failure into a
pass.

**Exit codes (L-49).** Every lane and wrapper exits non-zero when what it runs fails. Playwright's
exit code has the last word: a run that exits non-zero while every case looks fine (a global setup
or teardown error, a failed dependency project that skipped the cases, a worker crash) fails the
lane: `errored` in the known-gap lane, `failed` in the destructive lane, a run failure in the
published and flake lanes. A Playwright process killed by a signal, timed out or unable to start is
never read as a pass. Child processes are mapped through `scripts/lib/spawn.mjs` (`exitCodeOf`),
and `scripts/__tests__/package-scripts.test.mjs` keeps every npm script chain on `&&`.

### Quarantine

A test that `lanes:flake` confirms as flaky gets the tag `@quarantine` and a link to the issue that
tracks the fix. Every run leaves it out: the suite, `--grep @smoke` and any other selection, and the
known-gap, published and destructive lanes. The `grepInvert` of each `api-<pack>` project does it,
the same filter that leaves `@destructive` cases out (`projectTagFilter` in `scripts/lib/tags.mjs`),
so a command-line `--grep` cannot bring a quarantined case back. The published lane reports a
quarantined case as `quarantined`; the known-gap and destructive lanes do not select it.

Quarantine is temporary, so the flake lane is the one run that keeps quarantined tests: it sets
`QA_INCLUDE_QUARANTINE=1` for its own Playwright process (an internal variable, never set by hand)
and lists those that passed every repeat as candidates for release. A quarantined `@destructive`
case runs nowhere until its quarantine ends. `scripts/__tests__/quarantine.test.mjs` checks both
sides against the repository's own configuration.

### Seeds

A case takes its data from the root seed (`QA_SEED`) and its title, so all its repeats in one process
send the same data. `npm run lanes:flake -- --seeds 5` runs the selection in five processes, each
with a seed of its own, printed as it starts, and twice per seed unless `--repeat-each` says
otherwise. A test that disagrees with itself under one seed is `flaky`. One that always fails with
some seeds and always passes with others is `seed-dependent`: its data decides, so it is not
quarantined but replayed and fixed, or filed when the API is wrong. Both fail the lane.

Every failure is listed with the seeds that replay its data: run the case again with `QA_SEED` set
to one of them. The seeds derive from the first, so `QA_SEED=<first seed>` repeats the whole lane.
The processes share one run id and keep each other's results. State that a case leaves behind can
look like a seed: replay a `seed-dependent` case alone before believing it.

### Performance lane

`npm run lanes:perf -- --service <pack>` measures latency on many requests under a steady load,
because one timing is noise. A spec's duration is no measure either, since a case that sends three
requests counts once. `scripts/perf-lane.mjs` has the details in its header.

**What it sends.** The plan comes from the pack's tracked contract, read through the OpenAPI
normalizer: every `GET` operation, with the lowest 2xx status the contract declares as its expected
answer. A required path or query parameter takes the pack's value first, then the schema's example,
its default, its first enum value. The pack's `services/<pack>/perf.json` is optional and has four
parts:

| Key | Holds |
|---|---|
| `params` | values by parameter name, for parameters the contract gives no value for (seed ids, a seed user) |
| `anonymous` | operations the contract secures but the API answers without credentials, each with the contract note that records it; they are planned even for an actor without a credential |
| `exclude` | operations the lane must not send, each with its reason: one that resets data, one that answers with secrets, one the actor's roles refuse or the API does not implement |
| `budgets` | the latency limits of an operation: `fail_above_ms`, and optionally `review_above_ms` ([budgets](#latency-budgets)) |

An operation is left out when the pack excludes it, when the contract requires credentials and the
actor sends no credential and the pack does not list it in `anonymous`, when a required
parameter has no value or is a header or cookie, or when the contract declares no 2xx answer. The
lane prints every operation it leaves out with its reason, and refuses a `perf.json` that names an
operation the contract does not have. The plan is written to `reports/perf/<pack>-plan.json`.

**How it sends.** k6 runs `scripts/k6/smoke.js`, a fixed script that reads the plan. It uses an open
model (`constant-arrival-rate`): `--rate` requests a second (default 20) for `--duration` (default
`30s`), whatever the latency, so a slow answer cannot slow the load down and hide itself. Each
request is the next operation in turn, so every operation gets the same share. `--vus` (default 10)
caps the virtual users; when they cannot keep the rate, k6 drops iterations and the lane reports
it. Response bodies are discarded. Before k6 starts, the lane sends the first planned request from
the host, and an API that does not answer stops it (exit 2).

**What it judges.** The lane fails (exit 1) when a request answers something other than its expected
status, and names the operations. Latency is judged once, by the quality gate's `p95_latency`
check with `format: k6-summary`, on the p95 of every request in `reports/perf/<pack>.json` and of
each operation with a [budget](#latency-budgets). Its detail names the slowest operation. The lane prints the p95 of each operation too.

#### Latency budgets

One p95 for a whole run hides a slow operation behind fast ones. A budget in `perf.json` gives an
operation, named as the contract does (`"GET /pet/{petId}"`), limits of its own:

- `p95_latency` judges the p95 of each budgeted operation besides the overall one, and the worst
  verdict wins. Its detail names every budget that was not kept, and `reports/quality-gate.json`
  lists them all under `budgets`.
- The lane copies the budgets into its plan, `reports/perf/<pack>-plan.json`, and the gate reads them
  there, so a run is judged by the budgets it ran with. Run the lane again after changing one.
- A budget for an operation the run did not send (left out for this actor, excluded) stops the gate
  with exit 2, because it would otherwise read as kept. The lane warns about it before it starts.
- `min_samples` counts the requests of the whole run. Every operation gets the same share of them, so
  divide it by the number of operations to know how many a budget rests on.

Set a budget from measured runs, with room for a slower machine: it is a limit for that operation,
not a record of its best time.

#### Comparison with the previous run

A budget catches an operation that is slow, not one that got slower. With `regression` in
`quality_gate.p95_latency`, the gate also compares each operation's p95 with the previous run:

- The lane keeps every run that passes in `reports/perf/history/<pack>.<environment>.json` (how it
  ran, and the count and p95 of each operation). The next run copies that record into its plan
  before replacing it, so judging the same run twice gives the same answer. A run that fails is not
  kept, because error answers are fast.
- An operation is slower when its p95 rose by more than the percentage **and** by more than
  `min_increase_ms`. On an API that answers in 2 ms, noise alone moves a p95 by half, so set the
  minimum above the noise your runs show. A short run or a busy machine makes it much louder: two
  10-second runs of the same Petstore, on a laptop that was also running the tests, gave p95s of 12
  and 43 ms for one operation. Compare runs of the default duration, and keep the FAIL percentage
  for a rise no noise explains; REVIEW is there for the rest.
- Two runs are compared only when their pack, environment, base URL, load and actor are equal.
  Otherwise, and when there is no previous run, the comparison is SKIPPED with the reason in the
  check's detail, and the other limits decide. An operation the previous run did not measure is named.
- The comparison is with the last passing run, not with the best one: a slow rise spread over many
  runs passes, and so does a second local run after a regression. The budget is the fixed limit.

`reports/` is not committed. [CI](ci.md#perfyml) takes the history from the last green run on `main`.

The lane sends only reads, but it is still a load: point it at local containers or an environment
meant for it, never at a shared or production one.

### Differential lane

`npm run lanes:diff -- --service <pack> --reference <env>` compares two deployments of one pack:
a release with the one before it, a new build with the running one, two regions. The specs check
what someone wrote a case for; this lane shows every change of behaviour between the two, expected
or not, so each one is reviewed. `scripts/diff-lane.mjs` has the details in its header.

**The two sides** are qa-config environments with an entry for the pack: `--reference <env>`, and
`--candidate <env>` or the active environment. The `QA_<PACK>_BASE_URL` and `QA_<PACK>_SPEC_URL`
overrides apply to the candidate only. Both sides get the credential of the same actor
(`--actor`, as in the other lanes) and `Accept: application/json`. The lane refuses (exit 2) when
the two sides are the same environment or one of them has no `spec_url`. `--out <name>` names the
report (default: the pack).

**What it compares.**

- The contracts: both `spec_url` documents go through the normalizer and are compared by their
  digests, as `contract:digest` compares the tracked one with the live one. Every structural change
  is a difference, named `contract <drift class> <where>`; prose changes are printed only.
- The answers: the performance lane's plan of `GET` requests, from the tracked contract and
  `perf.json`, plus the same request without each required query parameter, since how an API refuses
  a request is behaviour too. Only reads are sent, so the lane may run against a shared
  environment. For each request it compares the status, the media type and the body. A JSON body is
  compared with the bucket model the specs use (`scripts/lib/state-compare.mjs`): every field is
  `business`, unless `diff.json` `models` puts it in another bucket for that operation, such as
  `volatile` for a value each deployment sets when it starts. Arrays are compared item by item,
  other bodies as text (`$body`). The lane prints field paths, never values.

**What it judges.** `diff.json` `accepted` lists the differences the pack has reviewed, keyed as the
lane prints them, each with the contract note that explains it. The lane exits 1 for a difference
not accepted and for an accepted one that no longer shows up (stale: the change it describes is
gone), 0 otherwise, and 2 when it cannot run. The report lands in `reports/diff/<out>.json`.

### Fault-detection lane

A green suite says that nothing it checks is broken, not that it would notice. When a pack has a
version of its API with known faults and one without them (a deliberately vulnerable mode, a build
with a defect put back), `npm run lanes:faults -- --service <pack>` runs the same specs on both and
answers that. `scripts/fault-lane.mjs` has the details in its header.

**What the pack declares.** `services/<pack>/faults.json`; `--list` checks it and prints it offline:

| Key | Holds |
|---|---|
| `faulty`, `sound` | the two qa-config environments, each with an entry for the pack. `QA_ENV` is not read, and a pair that resolves to one base URL is refused |
| `faults` | each fault: an `id`, the `fault` in words, and the `cases` that must fail on the faulty version and pass on the sound one |

**What it runs.** The pack's whole project, with zero retries: the faulty version first and the sound
one last, so `allure-results/` ends with the sound run. It replaces the results of the run before
it, and it writes what the specs write, on both versions. `@destructive` and `@quarantine` cases
are left out, so a fault that only such a case sees is unproven.

**What it judges.** Each fault gets one verdict:

- `detected`: every one of its cases failed on the faulty version and passed on the sound one;
- `missed`: a case passed on the faulty version, so the suite does not see the fault;
- `unproven`: a case did not pass on the sound version, or on the faulty one it was skipped, did not
  run, timed out or is an armed known gap. None of those shows the fault.

The failures no fault names are listed too: `unexpected` on the faulty version only (a fault to
declare, or a failure of another kind), `broken` on the sound one. The lane prints the first line of
each failure on the faulty version: read it, since a case can also fail there for a reason that is
not the fault. Exit 0 means every fault was detected and no other case failed, 1 anything else, and 2
that the lane could not run, which includes a preflight that failed.

## Quality gate

`npm run quality:gate` evaluates the checks configured in `qa-config.quality_gate`. Every check is
optional, and each one is a separate strategy:

- `pass_rate`, from the Playwright JSON report or Allure results;
- `p95_latency`, from the requests of the performance lane (`format: k6-summary`; the example
  reads the Petstore run, so it is SKIPPED wherever that run did not happen), or from the duration
  of API cases (`format: allure-results`, per test case rather than per request);
- `dast`, from a ZAP JSON report (`npm run lanes:dast`; the example reads the VAmPI secure-mode
  scan, so it is SKIPPED wherever that scan did not run);
- `mutation_score`, from Stryker's JSON report (`npm run mutation`, below);
- `fault_detection`, the share of declared faults detected, from the report of the
  [fault-detection lane](#fault-detection-lane) (the example reads the VAmPI one, so it is SKIPPED
  wherever that lane did not run). An unproven fault counts as not detected, and an unexpected or
  broken case makes the check REVIEW at least.

Each check is PASS, REVIEW or FAIL. A missing source is SKIPPED with its reason, or FAIL when the
check is `required`; malformed input is a FAIL with the reason. Too few samples count as no
evidence: a latency source with fewer than `min_samples` samples is SKIPPED, or FAIL when the check
is `required`, and the reason gives the count and the minimum (`only 6 timed API case(s) (2 other
result(s) ignored), fewer than min_samples 7 and the check is required`). Exactly `min_samples`
samples are enough to judge. The worst check decides the verdict; SKIPPED checks do not count, and
a run where every check was skipped is SKIPPED. REVIEW writes the artifact
(`reports/quality-gate.json`) and a Markdown summary without failing the build; `--fail-on-review`
makes it fail.

The keys of each check, whose values qa-config holds:

| Key | Checks | Required | Means |
|---|---|---|---|
| `format` | `pass_rate` (`playwright-json`, the default, or `allure-results`), `p95_latency` (`allure-results`, the default, or `k6-summary`) | no | how to read the input |
| `source` | every check | `dast`; `fault_detection`; `p95_latency` with `format: k6-summary` | where the input is. Defaults: `pass_rate` reads `$QA_JSON_REPORT` (`playwright-json`) or `allure-results`; `p95_latency` reads `allure-results`; `mutation_score` reads `reports/mutation/mutation.json` |
| `required` | every check | no | a missing source, or fewer samples than `min_samples`, is FAIL instead of SKIPPED |
| `fail_below_pct`, `review_below_pct` | `pass_rate`, `mutation_score`, `fault_detection` | `fail_below_pct` | FAIL or REVIEW when the percentage is strictly below the value |
| `fail_above_ms`, `review_above_ms` | `p95_latency` | `fail_above_ms` | FAIL or REVIEW when the 95th percentile is above the value |
| `regression` | `p95_latency` with `format: k6-summary` | no | `fail_above_pct` (required), `review_above_pct` and `min_increase_ms` (default 0): FAIL or REVIEW when an operation's p95 rose by more than that since [the previous run](#comparison-with-the-previous-run) |
| `min_samples` | `p95_latency` | no | fewest timed samples to judge (default 5): requests for `k6-summary`, API cases for `allure-results`; fewer is SKIPPED, or FAIL when `required` |
| `fail_above`, `review_above` | `dast` | `fail_above` | per risk level (`high`, `medium`, `low`, `informational`), FAIL or REVIEW when the count of alerts is above the value; a risk with no value has no limit |

Exit codes: 0 for PASS, REVIEW and SKIPPED, 1 for FAIL (and for REVIEW with `--fail-on-review`), 2
for a usage or configuration error. `--config <file>`, `--out <file>` and `--summary <file.md>`
change the inputs and outputs (`scripts/quality-gate.mjs` has the details in its header).

## Mutation testing

`npm run mutation` runs Stryker over the framework's shared libraries (`scripts/lib` and
`.claude/hooks/lib`) against the `node:test` suites; [`stryker.config.mjs`](../stryker.config.mjs)
holds the scope and explains how to narrow a run to one file (`--mutate <file>`, with
`MUTATION_TESTS` naming the suites to run instead of all of them). Stryker has no `node:test`
runner, so every mutant reruns the suites as a whole: the run is slow, it is not part of
`npm run gates`, and it is meant before a release or after changing a library. Its JSON report is
the source of the `mutation_score` check above.

`npm run mutation:dry-run` runs only Stryker's initial test run: the suites once, in its sandbox
copy of the repository, without mutants, in a few minutes. Every suite has to pass there, or no
mutant is tested. A sandbox is not a checkout: it lives under `reports/`, which git ignores, and
Stryker changes the files it copies, so a suite that reads the repository's git or its own files
can pass in the gates and fail there (GATE-39). The `mutation (dry run)` job of `ci.yml` runs it
on every pull request, so such a break shows before someone needs a mutation score.
The local env files of the root stay out of the sandbox, so no suite can depend on them (GATE-41).

## Triage of a run

`npm run triage` (`scripts/triage.mjs`, TM-11) says why each failure of the latest run in
`allure-results/` failed, so nobody starts from a guess. It reads the results of the packs' specs and
preflights, whichever test-management provider is configured, and sends no request. The first rule
that applies gives the class:

| Class | The result shows |
|---|---|
| `resolved` | a known gap that passed: an expected failure with a linked issue and no error |
| `configuration` | a missing variable, or a pack, environment or actor that qa-config does not define |
| `environment` | a request without an answer (refused, reset, timed out, DNS, TLS), or an answer 502, 503 or 504 |
| `contract-drift` | a body that does not match its schema or its error envelope, with the status the case expected |
| `test-error` | a failure in a hook or a fixture, or data in the wrong state for the case |
| `defect-candidate` | a status the case did not expect |
| `unknown` | anything else: a wrong value, an exception in the spec, a case that hung |

It writes `reports/triage/<run>.json` and `<run>.md`, named after the run id (`started-<time>` when
no result carries one, as when a preflight stopped every case), and counts the cases that never ran.
`--service <pack>` keeps one pack, `--results <dir>` and `--out <dir>` change the folders. Exit 0
whatever failed, 2 when there is no run to read: it judges nothing, the suite and the quality gate do.

The classes are **advisory**, and three limits are worth knowing. A service that crashes under a
request looks like `environment`. A wrong value in a right answer is `unknown`, because no rule can
tell a defect from a wrong expectation. A known gap that still fails is a passing result, so it is
not listed, even when it fails for a new reason; `npm run lanes:known-gap` checks those. `qa-run`
runs it before the artifact scan, which reads its report too, and `qa-report-bug` starts from it.

The rules match the messages of the framework's helpers and the names of the evidence attachments.
`scripts/__tests__/triage.test.mjs` runs a suite that fails in each of these ways, so a change in
those messages, in Playwright or in the Allure reporter fails the gates.

## Summaries written by a model

`npm run ai:summary -- --kind <kind>` (`scripts/ai/summarize.mjs`, FUT-18) writes a summary to
`reports/ai/` (or `--out <dir>`) and prints it:

| `--kind` | Reads (`--input` names another) | Deterministic summary |
|---|---|---|
| `run` | the latest run in `allure-results/` | the [triage](#triage-of-a-run) of the run, and its cases by operation |
| `triage` | the latest report in `reports/triage/` | that report |
| `drift` | `reports/drift/digest.txt`, the saved output of `npm run --silent contract:digest:live -- --service <pack>` (`> <file> 2>&1`) | that output |

The deterministic summary is always written, and by default it is all there is. With a provider in
qa-config, a text by a model follows it in a section that says so and names the model:

| Key of `ai` | Means |
|---|---|
| `provider` | `none` (the default, also without the section) or `claude-cli`, which runs the `claude` command with your own login, no tools and a spending limit per call |
| `model` | the model the provider asks for; `claude-cli` defaults to `sonnet` |

The model's text is **advisory**. It decides no verdict, pass, failure or class, and nothing reads it:
`lint-layers` (`ai-layer-import`) reports any import of `scripts/ai/` from outside the layer.

Every prompt is built in `scripts/ai/prompt.mjs`:

- **Little is sent.** Case ids, titles, operations, statuses, classes, counts and shortened reasons;
  for a drift, the lines of the comparison. No request or response body.
- **It is redacted** with `helpers/redact.ts`: the values of the active environment's credential
  variables, and what the packs' `service.json` calls secret or identity, in a URL query or in a quoted
  `"key": "value"` pair. A personal value in free text, such as a name in a title, is not recognized.
- **It is scanned** for what redaction left, with the rules of the
  [artifact scan](#credentials-in-what-a-run-publishes) and, except for a drift, for a
  secret-sounding name followed by a value. A finding blocks the call and names the kind, never the
  value.
- **An API's text is data.** It goes in a delimited block that the prompt calls untrusted.

`--dry-run` prints the exact prompt and sends nothing, with any provider. Run it before turning a
provider on: with one, that text leaves the machine.

Without a provider, or when the prompt is blocked, the call fails or times out, or the answer is empty
or holds a credential, the output is the deterministic summary, with the reason on stderr. Exit 0 in
all of these; 1 for a dry run whose prompt is blocked; 2 when there is no input to read, or the input,
the options or qa-config are wrong.

## Credentials in what a run publishes

The evidence of every exchange is redacted (L-42), and Playwright traces are not. `npm run
scan:artifacts` (`scripts/scan-artifacts.mjs`, GATE-35) measures what a run leaves where others read
it: it reads `allure-results/`, `playwright-report/` and `reports/` (or the folders `--dir` names),
including every zip among them at any depth (the `trace.zip` files) and the zip that Playwright's
HTML report embeds as a data URL. It reports:

| Rule | A line that holds |
|---|---|
| `credential-value` | the value of a secret variable that an `auth` or an actor of a pack in the active environment reads (the key, the password, the client secret; not the user name or the client id), as written, URL-encoded, JSON-escaped or base64-encoded, or a `basic` pair as the base64 of `username:password` |
| `credential-pattern` | a known credential format (`.claude/hooks/lib/secrets.mjs`): a JSON Web Token, a bearer token and the other formats it knows, which is how it finds the tokens a `login` or `oauth2_client_credentials` exchange issued |
| `unreadable` | an archive it could not open: an unread archive is never clean |

A finding names the file (`archive!entry` inside an archive), the line, the variable's name or the
format; it never prints a value. A value shorter than 8 characters is not searched for, with a
notice. Exit 0 when clean, 1 with findings, 2 for a usage or configuration error.

A text that has a credential's format and is public, such as an example token that a contract
publishes, goes in the pack's `artifact-scan-ignore.tsv`: its sha256 (never the text), a tab and
the reason. `services/vampi/artifact-scan-ignore.tsv` holds the example token of the contract VAmPI
serves, which the DAST lane copies into `reports/dast/`.

The `qa-run` skill runs it after the suite and before the test-management report. In CI, every job
that uploads an artifact runs it last before the upload, and `e2e` also before its test-management
report: with a finding the job fails, and nothing is reported or uploaded ([CI](ci.md#artifacts)).
Both Jenkins pipelines do the same before they archive or publish ([Jenkins](ci.md#jenkins)). A failed test keeps
its trace (`QA_TRACE`, default `retain-on-failure`), so a failure with a real credential is a
finding by design; set `QA_TRACE: off` before using one.
`scan:artifacts:self-test` in `npm run gates` runs it against `scripts/__fixtures__/scan-artifacts/`,
whose placeholders it fills with synthetic values at run time, so no file holds a credential-shaped
text, and `helpers/__tests__/evidence-scan.spec.ts` sends a canary credential through a client and
scans what `attachExchange` recorded.
