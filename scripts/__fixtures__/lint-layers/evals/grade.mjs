// Fixture: an eval that reaches into the model layer. The shared command under scripts/lib/ is
// allowed.
import { buildPrompt } from '../scripts/ai/prompt.mjs'; // expect-finding: ai-layer-import
import { runClaude } from '../scripts/lib/claude-cli.mjs';

export const parts = [buildPrompt, runClaude];
