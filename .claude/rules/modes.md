# Modes: design and execution never mix

Work on an API under test happens in one of two modes. A request that needs both ("design the cases
and run them") is split: finish the first mode, show its result at its gate, then start the second
(L-58).

| | Design | Execution |
|---|---|---|
| Phases | intake, design, automate, publish (`qa-intake`, `qa-design`, `qa-automate`, `qa-publish`) | run (`qa-run`) |
| May call the API | **read-only**: `GET` and other safe methods, to measure behaviour, plus the credential exchange of the pack's auth strategy; running the specs being built, against data they create | the suite, as written, and the lanes ([quality gates](../../docs/quality-gates.md#lanes)) within their own write rules |
| May write files | contract docs, registries, specs, clients, builders, pack docs | run reports only |
| Test management | publish case definitions | report results of a run |
| Never | send a write request outside a spec run; report a run's results | edit a spec, a registry, a contract doc or a case definition from what a run showed |

Why:

- **Design never writes to the system under test.** A write needs cleanup and changes shared state,
  and the design phase has nothing that restores it. A write's behaviour is measured
  by `qa-automate`: the first run of the specs it builds sends the write, against data the case
  creates and cleans up, and the result goes into the contract doc. Until then the behaviour stays
  **unmeasured** there, and the case expects what the contract or a stated criterion says.
- **One exception, a measurement run.** When design cannot start without the answer, or the write may
  break the service for other callers (L-59), the write is measured before design by an
  execution-mode run of its own, which the user approves for that step: a throwaway script, where the
  pack's entry has `allow_writes: true`, on data it creates, with its cleanup, a health check and the
  entry's `recovery` when the service needs it. `qa-run` does not do this: it runs only what exists.
- **Execution never changes definitions.** A run that edits the spec it just ran turns a failure into
  a pass without anyone reviewing why. A failing run produces a report, and a report can lead to a
  design change, a defect or a known gap, each through its own phase.
- **Reporting a defect** (`qa-report-bug`) can follow either mode. It writes to the tracker, never to
  the system under test.

Two calls look like writes and are not:

- **The credential exchange.** A pack whose `auth` is `login` or `oauth2_client_credentials` gets
  its token with a `POST` (a login operation, a token endpoint). Design may send that one request,
  through `laneCredential` in `scripts/lib/auth-tokens.mjs`, because it changes no state of the
  system under test; every other call stays read-only.
- **The lanes are execution.** The DAST, performance and differential lanes send traffic no spec
  wrote. They run in execution mode, under the same environment rules as the suite: a DAST scan
  writes, so it runs only where the pack's entry has `allow_writes: true`, and the entry's
  `recovery`, when it names one, runs afterwards; the performance and differential lanes send only
  `GET` requests. The fault-detection lane runs the suite as written on two environments, and writes
  what its specs write.

Every phase ends at a **review gate**: the skill shows what it produced and waits for approval
before the next phase starts. A gate is skipped only when the user says so for that step.
