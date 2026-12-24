// The Node range is written in three places that must agree (CORE-21): `engines` of the framework,
// `engines` of create-api-qa, whose user gets a copy of the framework, and the CI job that runs the
// script suites on the oldest release the range accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { REPO_ROOT } from '../lib/cli.mjs';

const read = (...path) => readFileSync(join(REPO_ROOT, ...path), 'utf8');

test('create-api-qa accepts the Node range of the framework', () => {
  const { engines } = JSON.parse(read('package.json'));
  assert.deepEqual(JSON.parse(read('packages', 'create-api-qa', 'package.json')).engines, engines);
});

test('CI runs the script suites on the oldest Node release that engines accepts', () => {
  const { engines } = JSON.parse(read('package.json'));
  const oldest = /\d+\.\d+\.\d+/.exec(engines.node)?.[0];
  const job = parse(read('.github', 'workflows', 'ci.yml')).jobs['node-range'];
  assert.ok(oldest, `engines.node "${engines.node}" names a full version first`);
  assert.deepEqual(job.strategy.matrix.node, [oldest, 'current']);
  // Without it npm only warns about a dependency that needs a newer Node.
  assert.ok(job.steps.some((step) => step.run === 'npm ci --engine-strict'));
});
