# Adopt the template

The framework's GitHub repository is a template repository: **Use this template** creates a
repository of your own from it, where you add a service pack for each API you test. This guide
covers the steps from that new repository to green gates, and how to take a later framework release
into it.

Without GitHub first, `npm create api-qa <directory>` does steps 1 and 3 on your machine from a
framework release (the [`create-api-qa`](../../packages/create-api-qa/README.md) package): it
unpacks the release, starts your own backlog with `REPO-01` naming the release and its commit,
reduces the changelog to its header, names the package after the directory at version `0.0.0` with a
description to replace and your git `user.name` as author, makes the first commit on `main` and runs
`npm ci`. Then create the GitHub repository from that
clone and continue with step 2. Of step 3 three things remain, since there is no adoption pull
request: add your copyright line to `NOTICE`, point the community files at your project (item 5),
and move `REPO-01` to **Done** with the hash of that first commit.

The copy is yours from the start. Nothing links it back to the framework, so removing it, or the
framework no longer being a template, changes nothing in a copy that already exists.

## What the copy holds

GitHub creates the repository with the files of the template's default branch in a **single
commit** (GitHub's documentation, "Creating a repository from a template"). That decides the steps
below:

| Comes with the copy | Does not |
|---|---|
| every tracked file: the core, the three example packs, `.claude/`, the workflows, the docs | the commit history and the release tags |
| `.github/rulesets/main.json`, the branch rules of `main` as a file | the rules themselves, and the other repository settings |
| `.env.example`, `qa-config.example.json` | secrets, the local `.env`, a `qa-config.json` |

Because the history is not copied, the framework's backlog cites commits your repository does not
have. `npm run lint:docs` reports it as one `closing-commit` finding that names this guide, and
`npm run gates` fails until the backlog is your own (step 3).

GitHub runs the workflows on the first commit (FUT-13 saw it on a new private repository):

- `ci` fails in `gates` for that reason, until the adoption pull request is merged;
- `CodeQL` fails on a private repository without GitHub's code security licence (step 2);
- Dependabot opens its first update pull requests within minutes, and their `ci` fails the same
  way. Once the adoption is merged, Dependabot updates them on its own and they pass; comment
  `@dependabot rebase` on one that is left behind.

## 1. Create the repository

On the framework's GitHub page, choose **Use this template** > **Create a new repository**, or:

```sh
gh repo create <owner>/<name> --template <framework-owner>/<framework-repo> --private --clone
```

Leave **Include all branches** off. The copy holds the framework's default branch as it was at that
moment, which can be ahead of its latest release, so note the commit it came from; step 3 records
it, and step 5 starts from it. Run this right after creating the copy, because it prints the
framework's latest commit, not the one the copy was made from:

```sh
git ls-remote <framework-repository-url> HEAD
```

## 2. Set up the repository

The settings that make the process hold are not copied. Run these once from the clone, as an
administrator of the new repository:

```sh
# Squash merges only, titled by the pull request, and branches deleted after merging. The `title`
# check reads the pull-request title because it becomes the commit subject on main.
gh repo edit <owner>/<name> --enable-squash-merge --squash-merge-commit-message pr-title-commits \
  --enable-merge-commit=false --enable-rebase-merge=false --delete-branch-on-merge

# The rules of main: pull requests only, squash merges, linear history, no force push or deletion,
# and the required checks: `title`, `gates`, the Petstore and VAmPI `e2e` and `dast` jobs.
gh api -X POST repos/<owner>/<name>/rulesets --input .github/rulesets/main.json

# Private vulnerability reporting, which CONTRIBUTING points security reports to.
gh api -X PUT repos/<owner>/<name>/private-vulnerability-reporting
```

The ruleset can also be imported in **Settings** > **Rules** > **Rulesets** > **New ruleset** >
**Import a ruleset**. `scripts/__tests__/ruleset.test.mjs` keeps its required checks equal to names
that jobs report in workflows running on every pull request ([required checks](../ci.md#required-checks)).
If you rename a required job, update the file, the expected list in that test, and then the
ruleset on GitHub.

**A private repository on a free account** gets neither of the last two. GitHub refuses the ruleset
(`403`, "Upgrade to GitHub Pro or make this repository public") and has no private vulnerability
reporting for it (`404`). Without the ruleset nothing on GitHub stops a direct push or a merge with
failing checks: the local `git-policy` hook still checks commits (`npm run hooks:install`), and the
rest is review discipline. Make the repository public, or move it to a paid plan, to have the
rules enforced. Without private vulnerability reporting, point `SECURITY.md` and the security
paragraph of `CONTRIBUTING.md` at a private channel of your own; the
[adoption pull request](#3-the-adoption-pull-request) makes the rest of the community files yours.

Then decide on the parts that depend on the repository ([CI security](../ci-security.md)):

- **CodeQL** runs free on a public repository. A private one needs GitHub's code security licence,
  without which the upload step fails ("Code scanning is not enabled for this repository").
- **The lanes** run against the example packs: `drift.yml` daily, `perf.yml` and `diff.yml`
  weekly and on pull requests that touch their `paths`, and `dast.yml` weekly and on every pull
  request ([CI](../ci.md)), which a private
  repository pays for in Actions minutes.
- **Disable a workflow, do not delete it.** Under **Actions**, pick the workflow and choose
  **Disable workflow** (or `gh workflow disable <name>`): the file stays, and nothing else changes.
  Deleting the file breaks `npm run gates`, because the docs cite each workflow by path and
  `lint-docs` reports every dead path (FUT-13 measured 6 to 10 per file). Deleting `dast.yml` also
  removes required checks, so `.github/rulesets/main.json`, the expected list in
  `scripts/__tests__/ruleset.test.mjs` and the ruleset on GitHub change with it. If you delete one
  anyway, edit what `lint-docs` and the tests report in the same pull request.
- **The AI review** of pull requests runs only once you add the `ANTHROPIC_API_KEY` Actions secret.
- **Secret scanning and push protection** are repository settings under **Settings** >
  **Code security**; the gitleaks workflow runs either way.

## 3. The adoption pull request

Work on a branch, as for every change ([CONTRIBUTING](../../CONTRIBUTING.md#branches-and-pull-requests)).
Set up the clone first, as in the [README](../../README.md#first-10-minutes): `npm ci`, a local
`.env` from `.env.example`, and `npm run hooks:install` if you use the git hooks.

1. **Start your own backlog.** Replace `docs/backlog.md` with the template, which holds one open
   row, `REPO-01`, for this adoption, under `## v0.1.0`, the section of your first release, and
   write the framework commit from step 1 into it:

   ```sh
   cp docs/templates/backlog.md docs/backlog.md
   ```

   Ids such as `FUT-12` or `GATE-23` that the framework's docs and rules cite then refer to the
   framework's backlog, on its GitHub page.

2. **Start your own changelog.** Keep the header of `CHANGELOG.md` and delete the framework's
   release sections, from the first `## [` heading to the end; `npm run changelog:write` adds your
   first release below the header:

   ```sh
   sed -i '/^## \[/,$d' CHANGELOG.md
   ```

   Your first release also lists GitHub's `Initial commit` under "Not conventional". That commit
   holds the template's files, so it needs no other message.
3. **Name the project.** In `package.json`, set `name`, `description` and `author`, and `version`
   to `0.0.0`; your first release is then `0.1.0`
   ([releases](../../CONTRIBUTING.md#releases)). Keep `"private": true`. Then run
   `npm install --package-lock-only`, so `package-lock.json` carries the same name and version.
4. **Keep `LICENSE` and `NOTICE`.** The framework is under the Apache License 2.0, and a work
   derived from it carries both files. Add your own copyright line to `NOTICE` for what you add.
5. **Make the community files yours.** A copy, from the template or from `npm create api-qa`,
   carries unchanged the files that speak for the framework's owner: `SECURITY.md` (its reporting
   channel, a response target for one maintainer, its scope and the safeguard of publishing
   `create-api-qa`), the enforcement contact in `CODE_OF_CONDUCT.md`, the badges at the top of
   `README.md` (they read the framework's repository and the `create-api-qa` package) and the links
   in `.github/ISSUE_TEMPLATE/config.yml`. Point them at your repository and a contact of your own.
   `scripts/__tests__/community-files.test.mjs` checks their shape, not whose repository they name;
   if your files take another shape, change the test with them. The repository guard of
   `.github/workflows/publish.yml`, the `repository` of `packages/create-api-qa/package.json` and
   the `$id` of `schemas/qa-config.schema.json` name the framework on purpose: keep them.
6. **Run the gates.** `npm run gates` passes with no other change.
7. **Open the pull request** titled `chore(repo): REPO-01 adopt the template`. Once it is merged,
   move `REPO-01` to **Done** with the merge commit, in a later pull request, as the backlog header
   describes.

## 4. What to keep

- **Keep the example packs** while you build your own. `services/petstore/` is the worked example
  the guides and the onboarding tour walk through, and its suite in a container is the required
  `e2e (petstore)` check, which shows on every pull request that the core still works.
  `services/vampi/` shows login authentication, actors and an authorization matrix, and
  `services/keycloak/` OAuth 2.0 client credentials against an identity provider; its
  `e2e (keycloak)` job is not required. Their suites call nothing outside the containers CI
  starts. To drop one later, see
  [remove an example pack](#remove-an-example-pack).
- **Keep the framework's docs and rules**: `docs/lessons-learned.md`, the ADRs and `.claude/rules/`
  are what the checks and the skills cite. Number your own ADRs after the last one in
  `docs/adr/`.
- **Your first API** is a new pack: follow [add a service pack](add-a-service-pack.md).
- **`packages/create-api-qa/` publishes the framework itself.** It is harmless in your copy, where
  its tests pass, but its release step in CONTRIBUTING is for the framework's repository only:
  never publish it. `.github/workflows/publish.yml` publishes it from the framework's tags, and
  skips the job in any other repository. To delete the package, also delete that workflow,
  `scripts/build-create-package.mjs`, the `create:build` script,
  `scripts/__tests__/create-api-qa.test.mjs` and its `.gitignore` lines, then the links
  `lint-docs` reports. Later releases (step 5) leave the deleted paths out, and
  fetch from the `framework` remote, or from `--remote <url>` before the first update.

### Remove an example pack

Once your own pack runs, an example pack you do not want goes with one command, from a working
tree without changes:

```sh
npm run remove:service -- --name vampi --dry-run   # prints the plan, changes nothing
npm run remove:service -- --name vampi
```

It deletes `services/<pack>/`, the pack's skill and its digest, and edits what runs the pack: its
`package.json` scripts, its entries in `qa-config.example.json` and the environments only it used,
its services in `docker-compose.yml`, its jobs in the workflows and its stages in the Jenkinsfiles,
and its lines in `.env.example`, `.actrc`, `.gitleaksignore` and `NOTICE`. What is the pack's is
read from structure, never from its name in prose: its scripts and the containers they start, the
variables its qa-config entries name, and in CI text `services/<pack>/`, `--service <pack>`,
`api-<pack>`, a job or stage named `(<pack>)` and its entry in a `strategy.matrix` list. A job,
stage or line that also runs another pack is left to you. Each YAML and JSON edit is parsed back
and compared with the expected result; a file it cannot edit that way is listed for you instead.

It refuses:

- the last pack, and a pack whose name is also a word of the framework (`github`, `qa`, `api`, a
  namespace of the framework's scripts, ...), whose markers could not be told apart;
- a removal that would leave `api.default_environment` without a pack: make an environment that
  runs another pack the default first;
- a working tree with changes, so that `git restore .` undoes the removal (`--force` overrides
  that). Untracked or ignored files under the pack's directory are deleted too; the plan names
  them first.

It never edits `CHANGELOG.md`, `docs/backlog.md` or the ADRs, and only reports what your
`qa-config.json` still says about the pack. Then it prints what is left to you:

- every mention of the pack outside those history files, by file and line: the prose and examples;
- what fails right after it and blocks `npm run gates`: the dead links and paths `lint-docs`
  finds, and the failing tests of each test file that names the pack;
- notes on what other packs share: a workflow job or matrix that runs them too, a `quality_gate`
  source that read the pack's report, a Jenkinsfile function nothing calls any more.

Removing `vampi` leaves docs and notes: `lint-docs`, and with it its repository test, fails on the
dead links and paths into the removed files until you edit them. The framework's own backlog names
a VAmPI file, and the command never edits `docs/backlog.md`; after step 3 the backlog is your own
and that finding does not arise, otherwise edit that row by hand. `petstore` is also the example
the guides walk through and the data that some core tests read, so its removal also leaves those
tests, which the command names, to rewrite against your own pack.

In a Jenkinsfile, a line that runs the pack is removed only when the line before it shows it stands
alone (it opens or closes a block, or is a complete statement). A line that may be the body of an
`if`, `else`, `for` or `while` without braces is left and noted, because removing it would hand
that statement the next line.

When you later take a framework release (step 5), `npm run framework:update` leaves the removed
pack's files out. Hunks in the files this command edited (workflows, `docker-compose.yml`, the
Jenkinsfile) may conflict where they touch the lines it removed.

When the pack's jobs were required checks, as `e2e (petstore)` and `dast (petstore)` are, the
command removes them from `.github/rulesets/main.json` and from the list in
`scripts/__tests__/ruleset.test.mjs`. Change the ruleset on GitHub yourself, as in step 2, or every
pull request waits for a check that no job reports; make your own pack's jobs required in their
place.

## 5. Take a later framework release

The copy and the framework share no history, so a release is taken as the difference between the
framework release your repository is on and the new one, merged into your repository. On a branch
of its own, from a working tree without changes:

```sh
git switch -c chore/repo-nn-framework-<new>
npm run framework:update -- --to v<new> --dry-run   # prints what would change, changes nothing
npm run framework:update -- --to v<new>
```

**Where it starts.** The release `.framework-release` holds, at the root of your repository: each
update writes it and stages it with the changes, so the next one starts there. Before the first
update, the `REPO-01` row of your backlog: the release `npm create api-qa` unpacked, or the
framework commit of a template copy (step 1). No other row is read, so a row that plans a release
cannot move the start. Without either, name it with `--from v<x.y.z>` or `--from <commit>`.

**Where it fetches from.** The repository `packages/create-api-qa/package.json` names, through a
remote called `framework` that the first update adds; `--remote <url>` names another one, and is
needed once that package is gone. The framework's tags go to `refs/framework/tags/`, because your
own releases also start at `v0.1.0` and the names would collide. The dry run fetches into a
temporary repository instead, so your refs and remotes stay as they are, and it also runs on a
working tree with changes. The update refuses one, so that `git reset --hard` undoes it.

**What it leaves out**, and lists:

- `docs/backlog.md` and `CHANGELOG.md`, which yours replace (step 3), and `.framework-release`;
- the files of an example pack you removed: a pack the old release has under `services/` and your
  repository does not, with its skill and its digest;
- changes to files you deleted, such as `codeql.yml` or a scheduled lane in step 2, files the
  release adds under a directory you deleted, such as `packages/create-api-qa/`, and deletions of
  files you changed, which you decide on yourself. `git apply` changes nothing at all when one
  patched file is missing or does not match.

A file the release adds whose name points to a pack you removed (a workflow named after it, say) is
merged and marked, for you to delete if it serves only that pack. The update refuses to start when
the release adds a file you have on disk without tracking it, such as an ignored file, at its path
or where one of its directories goes, and lists them; move each out of the way first. Where the
file system ignores case (Windows, macOS), it also refuses a rename that changes only the case of a
path, which `git apply` cannot make there: make it with `git mv <old> <new>`, commit, and run the
update again.

Everything else is merged with `git apply -3`, which merges each change into files you edited as
well and leaves conflict markers where both sides changed the same lines. The command lists the
conflicted files and exits non-zero; the merged changes are staged.

**A copy on `v0.5.0` or earlier** has no `framework:update` yet, so it takes the next release by
hand. `<old>` is `refs/framework/tags/v<x.y.z>` for the release your `REPO-01` row names, or the
framework commit it names; never a bare `v<x.y.z>`, which is your own tag:

```sh
git remote add --no-tags framework <framework-repository-url>
git fetch framework '+refs/tags/*:refs/framework/tags/*'
git diff --binary <old> refs/framework/tags/v<new> -- . \
  ':(exclude)docs/backlog.md' ':(exclude)CHANGELOG.md' > framework.patch
git apply -3 --exclude=<path> framework.patch
rm framework.patch
```

Give one `--exclude` per file you deleted and one per removed pack's path
(`--exclude='services/<pack>/*' --exclude='.claude/skills/<pack>-api/*'
--exclude=docs/discovery/<pack>-digest.json`), since `git apply` changes nothing when a patched file
is missing. Then write `v<new>` into `.framework-release` and add it: later updates use the
command, which starts from that file and fetches through the `framework` remote added here.

Then:

1. Resolve the conflicts. For `package.json` and `package-lock.json`, keep your name and version,
   then run `npm install --package-lock-only` and `npm ci`.
2. Run `npm run gates`.
3. Read what the release needs from you in its changelog section, with
   `git show refs/framework/tags/v<new>:CHANGELOG.md`.
4. Open the pull request with a backlog id of your own. It carries `.framework-release`, from which
   the next update starts.
