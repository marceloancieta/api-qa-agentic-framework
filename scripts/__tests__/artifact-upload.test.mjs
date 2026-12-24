// No pipeline publishes what it did not scan (GATE-35, CI-23): in every workflow job the artifact scan
// comes right before the upload, and the upload waits for it to pass; in the Jenkinsfiles everything
// that archives or publishes is under the flag the scan sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { REPO_ROOT } from '../lib/cli.mjs';

const WORKFLOWS = join(REPO_ROOT, '.github', 'workflows');
const isUpload = (step) => step.uses?.startsWith('actions/upload-artifact@');

/** What is wrong with the uploads of a parsed workflow, as `<job>: <problem>`. */
function uploadProblems(workflow) {
  const problems = [];
  for (const [id, { steps = [] }] of Object.entries(workflow.jobs ?? {})) {
    steps.forEach((step, index) => {
      if (!isUpload(step)) return;
      const scan = steps[index - 1];
      if (scan?.run !== 'npm run scan:artifacts' || !scan.id) {
        problems.push(`${id}: no artifact scan right before the upload`);
        return;
      }
      if (!/^\$\{\{ always\(\) \}\}$/.test(scan.if ?? '')) {
        problems.push(`${id}: the scan does not run after a failed step`);
      }
      if (!step.if?.includes(`steps.${scan.id}.outcome == 'success'`)) {
        problems.push(`${id}: the upload does not wait for the scan to pass`);
      }
    });
  }
  return problems;
}

test('every workflow job that uploads an artifact scans it first', () => {
  let uploads = 0;
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    const workflow = parse(readFileSync(join(WORKFLOWS, file), 'utf8'));
    uploads += Object.values(workflow.jobs).flatMap((job) =>
      (job.steps ?? []).filter(isUpload),
    ).length;
    assert.deepEqual(uploadProblems(workflow), [], file);
  }
  assert.ok(uploads > 0, 'the workflows upload something, or this test checks nothing');
});

test('an upload without a scan, with a skipped one or that ignores its result is a problem', () => {
  const upload = { uses: 'actions/upload-artifact@v7', if: "${{ steps.s.outcome == 'success' }}" };
  const scan = { id: 's', run: 'npm run scan:artifacts', if: '${{ always() }}' };
  const problems = (...steps) => uploadProblems({ jobs: { j: { steps } } });
  assert.deepEqual(problems(scan, upload), []);
  assert.deepEqual(problems(upload), ['j: no artifact scan right before the upload']);
  assert.deepEqual(problems(scan, { run: 'npm run report:html' }, upload), [
    'j: no artifact scan right before the upload',
  ]);
  assert.deepEqual(problems({ ...scan, if: undefined }, upload), [
    'j: the scan does not run after a failed step',
  ]);
  assert.deepEqual(problems(scan, { ...upload, if: '${{ always() }}' }), [
    'j: the upload does not wait for the scan to pass',
  ]);
});

for (const file of ['Jenkinsfile', 'Jenkinsfile.drift']) {
  test(`${file} publishes only what its scan passed`, () => {
    const lines = readFileSync(join(REPO_ROOT, file), 'utf8').split(/\r?\n/);
    const publishing = lines.flatMap((line, index) =>
      /^\s*(archiveArtifacts|junit|allure)\(/.test(line) || line.includes('npm run tm:report')
        ? [index]
        : [],
    );
    assert.ok(publishing.length > 0);
    for (const index of publishing) {
      // The blocks around the line: each earlier line with a smaller indent than the last one kept.
      const indentOf = (line) => /^\s*/.exec(line)[0].length;
      let indent = indentOf(lines[index]);
      const around = [];
      for (let i = index - 1; i >= 0 && indent > 0; i -= 1) {
        if (!lines[i].trim() || indentOf(lines[i]) >= indent) continue;
        indent = indentOf(lines[i]);
        around.push(lines[i]);
      }
      assert.ok(
        around.some((line) => /\bif \(.*\bpublishable\b/.test(line)),
        `${file}:${index + 1} publishes without asking the scan: ${lines[index].trim()}`,
      );
    }
    // The values of a pack's credentials exist only inside its `with...` block, so it scans there.
    lines.forEach((line, index) => {
      if (!/^\s+with(ApiEnvironment|VampiUsers|KeycloakClients) \{$/.test(line)) return;
      assert.match(lines[index + 1], /^\s+scanned\('/, `${file}:${index + 2}`);
    });
  });
}
