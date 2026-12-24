# Evals of the design agent (qa-design)

`qa-design` is a model writing test cases, so the same request gives a different registry each time.
A registry can be wrong in ways a script sees (an endpoint the API does not have, a requirement with
no case) and in ways it cannot (an expected result that contradicts the contract, a case no one can
automate, a case traced to the wrong requirement). This eval checks both, and checks the checkers.

## The graders

| Grader | Catches | Cost |
|---|---|---|
| Deterministic ([`lib/deterministic.mjs`](lib/deterministic.mjs)) | broken structure, header endpoints outside the contract, cases with no Request or Expected, requirements with no case, and cases that are not grounded | free |
| Judge ([`lib/judge.mjs`](lib/judge.mjs)) | per case, against the contract doc: is the expected result **faithful** to it, is it **specific** enough to automate, does it **trace** to the requirement its row names | one model call per trial |

**Grounding** fails what a case invents:

- a request to a path the contract does not have (another method on a path it has is a probe);
- a status none of its operations declares, unless the case cites a note or measurement that the
  pack's documents record. A `default` response does not count as declaring a status;
- an error envelope that is not in the pack's `error-envelopes.json`.

What a case leaves out (an operation, a status, the envelope of an error) is a warning: reviewed
registries do it for reasons a script cannot read. The claims come from
[`scripts/lib/claims.mjs`](../../scripts/lib/claims.mjs), as in
[verified coverage](../../docs/quality-gates.md#verified-coverage).

The judge is a model too, so its verdict is not stable either. It answers in several trials (3 by
default), a case passes when more than half of them pass it, and the report gives the share of cases
on which every trial agreed. It runs through Claude Code headless, with no tools and none of the
user's settings, so it sees only the prompt.

## Calibration

A grader is only useful if it catches the bad answer without flagging the good one. Calibration runs
the graders on the reviewed Petstore store registry and on mutants of it, each with one planted
defect ([`lib/mutants.mjs`](lib/mutants.mjs)). The grader meant for a defect must flag the planted
case, for the planted reason, and nothing else.

```bash
npm run eval:design:calibrate               # deterministic graders, free
npm run eval:design:calibrate -- --judge    # also the judge
```

The deterministic part also runs in the gates (`scripts/__tests__/design-eval.test.mjs`). Run the
judge's after a change to its rubric, its model or the mutants.

## Live

A model designs the cases of chosen requirements from the contract, several times, and every attempt
is graded. The result is the share of attempts that pass, against a threshold.

```bash
npm run eval:design:live
npm run eval:design:live -- --requirements REQ-STOR-08 --attempts 5 --designer haiku
```

Both commands write their report to `reports/evals/qa-design/`, which git ignores, and print what the
run cost. The judge and the live mode need Claude Code signed in, and they spend model usage, so they
run on demand and never in the gates or in CI. `QA_EVAL_MODEL` changes the default model.

## Results of 2026-12-23

Judge and designer: `sonnet`, 3 trials.

- **Calibration**: 10 of 10 subjects as expected, with and without the judge.
- **Live**, REQ-STOR-04 and REQ-STOR-05: 1 of 3 attempts passed.
  - One attempt traced the read of an existing order to the requirement about missing and malformed
    ids, a defect of the design.
  - The other failed on a case whose expected result was a table after a blank line, which the
    registry parser dropped. The parser was at fault and now reads it. That attempt passes the
    deterministic graders since; the judge has not read it again.

## Limits

- The designer's prompt holds the registry format and the contract. It is not the whole `qa-design`
  skill, which also reads the coverage floor and the probe matrix and stops at a review gate, so the
  live score measures the model's case design, not the phase.
- The judge reads one feature's contract doc. A case that is only right given another document can be
  judged wrong.
- Calibration has one base registry. A new kind of defect needs its mutant before the graders can
  claim to catch it.
- Grounding reads prose. A status or an operation described without code spans is not seen.
