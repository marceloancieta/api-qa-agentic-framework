// What the eval grades against: one feature of a pack, with everything a grader or a designer reads.
// The Petstore store feature is the one calibrated, because its registry is reviewed and small.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readService, REPO_ROOT } from '../../../scripts/lib/cli.mjs';
import { loadModel } from '../../../scripts/lib/openapi.mjs';

export const PACK = 'petstore';
export const FEATURE = 'store';
export const REGISTRY = `services/${PACK}/registry/${FEATURE}.md`;

/** False in a copy of the framework that removed the example pack. */
export const hasSubject = () => existsSync(join(REPO_ROOT, REGISTRY));

/** `{ registry, contract, context }`: two texts, and the context `gradeDeterministic` takes. */
export async function loadSubject() {
  const { dir, spec } = readService(PACK);
  const read = (...path) => readFileSync(join(dir, ...path), 'utf8');
  const contract = read('docs', 'features', `${FEATURE}.md`);
  return {
    registry: readFileSync(join(REPO_ROOT, REGISTRY), 'utf8'),
    contract,
    context: {
      model: await loadModel(join(dir, spec)),
      envelopes: Object.keys(JSON.parse(read('error-envelopes.json')).envelopes),
      documents: `${contract}\n${read('docs', 'contract-notes.md')}`,
    },
  };
}
