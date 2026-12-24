// Fixture: pack code that reaches into the model layer, and an import inside the pack that does not.
import { run } from '../../scripts/ai/summarize.mjs'; // expect-finding: ai-layer-import
import { summarize } from './scripts/ai/summarize';

export const parts = [run, summarize];
