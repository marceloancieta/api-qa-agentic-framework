// Fixture: a script that builds on the layer, in every way an import can. A folder or a file whose
// name only looks like the layer's, and its path as data, are allowed.
import { run } from './ai/summarize.mjs'; // expect-finding: ai-layer-import
export { buildPrompt } from './ai/prompt.mjs'; // expect-finding: ai-layer-import
import { average } from './lib/ai/average.mjs';
import { notes } from './ai-notes.mjs';

const providers = require('./ai/providers.mjs'); // expect-finding: ai-layer-import

export const summary = () => import('./ai'); // expect-finding: ai-layer-import
export const EXAMPLE = "import { run } from './ai/summarize.mjs';";
export const parts = [run, providers, average, notes];
