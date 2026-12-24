---
paths:
  - 'services/**'
  - '.claude/skills/**'
  - 'qa-config*.json'
---

# Service packs

Each API under test is a pack in `services/<name>/` (ADR 0007). The core (`helpers/`, `fixtures/`,
`scripts/`) never imports from a pack; `npm run lint:layers` reports an import that does.

## Which pack, which environment

- **The pack** comes from the request: the user names the API, or the endpoints belong to exactly one
  pack's contract. When several packs could match, ask. The contract tools default to the only pack
  when there is one.
- **The environment** comes from qa-config: `QA_ENV` if set, otherwise `api.default_environment`.
  It holds one entry per pack it serves (`api.environments.<env>.packs.<pack>`, ADR 0009), and that
  entry's `base_url`, `spec_url` and `allow_writes` decide where the pack's cases run and whether
  writes are allowed. A pack without an entry cannot run there; there is no global fallback.
  `qa-config.json` is per machine; without it, `qa-config.example.json` applies.
- **Credentials** are named in the pack's entry (`auth` for the `default` actor, `actors` for the
  others) and read from the environment.
- **Run one pack** with `npx playwright test --project=api-<pack>`, or a lane with
  `--service <pack>`. `--project=api-*` and the known-gap, published, destructive and flake lanes
  without `--service` take every pack; the DAST, performance, differential and
  fault-detection lanes need `--service <pack>`.

## What a pack holds

| Path | Holds |
|---|---|
| `service.json` | name and version (part of every identity), title, optional description, identity fields to pseudonymize, extra `secret_keys` to mask in evidence, the contract file (`spec`), and `workers` when the service cannot take concurrent callers (Playwright workers and the DAST lane's scan threads) |
| `openapi.json` or `openapi.yaml` | the contract under test, the file `service.json` `spec` names |
| `generated/` | contract outputs; regenerate with the `contract:*` scripts, never edit |
| `error-envelopes.json` | the error formats the API answers with |
| `clients/`, `fixtures.ts`, `flows/`, `builders/`, `state-models.ts`, `guards.ts`, `assertions.ts` | the layers of `.claude/rules/generation.md` |
| `types.ts` | optional: request and response interfaces, and aliases of the generated value sets |
| `__tests__/` | optional: offline unit tests of the pack (`*.spec.ts`), run by the `unit` project in `npm run gates` |
| `*.mjs` | optional: provisioning or CI checks specific to this API, run through `package.json` scripts or a workflow, never imported by the core |
| `rules/` | decision tables as YAML |
| `registry/` | designed cases (`.claude/rules/registry.md`) |
| `services/<name>/docs/features/` | feature contracts written at intake |
| `services/<name>/docs/contract-notes.md` | where the API departs from its contract, with status; each entry's id (`PN-05`) uses a prefix no other pack uses and keeps it for good, and `lint-docs` note-citation checks every cited id |
| `specs/` | Playwright specs |
| `dast-rules.tsv`, `dast-exclude.txt`, `dast-false-positives.tsv`, `dast-params.json` | optional: the DAST lane's rule policy, the URLs a scan must not call, alerts shown to be false, each with its evidence, and the values ZAP sends for parameters the contract gives no example for |
| `diff.json` | optional: the differential lane's field models per operation and the differences the pack has reviewed, each with its contract note |
| `faults.json` | optional: the environments of a faulty and a sound version of the API, and the cases that must detect each fault, for the fault-detection lane |
| `perf.json` | optional: what the performance lane needs beyond the contract (parameter values, operations answered without credentials, operations it must not send) and the latency budgets of its operations |
| `artifact-scan-ignore.tsv` | optional: the sha256 of each public text that has a credential's format, with the reason, which `npm run scan:artifacts` leaves out |

The pack's `README.md` is the map. Its skill (`.claude/skills/<name>-api/SKILL.md`) records what an
agent must know about this API that the contract does not say.

## A new pack

`npm run scaffold:service -- --name <pack> --spec <file|url>` creates one from a contract. It
reports what it found and writes nothing until it is run again with `--write`: the pack, its
generated contract files and its skill, from
[the service skill template](../../docs/templates/service-skill.md). For a pack that exists without
a skill, `--write --skill-only` writes only the skill. Never copy another pack by hand. Facts
specific to that API would come along and be wrong.

`npm run remove:service -- --name <pack>` removes one, with `--dry-run` for the plan; never delete
a pack by hand. It lists what is left for a person
([remove an example pack](../../docs/guides/adopt-the-template.md#remove-an-example-pack)).
