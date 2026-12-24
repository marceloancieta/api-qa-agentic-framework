// One headless Claude Code call with structured output: the prompt goes in on stdin, the answer comes
// back validated against a JSON Schema. How the CLI runs, and what it cannot read, is in
// scripts/lib/claude-cli.mjs.

import { runClaude } from '../../../scripts/lib/claude-cli.mjs';

export const DEFAULT_MODEL = process.env.QA_EVAL_MODEL || 'sonnet';

/**
 * @param {string} prompt
 * @param {object} schema JSON Schema the answer must match
 * @param {{ model?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ output: any, costUsd: number, durationMs: number }>}
 */
export async function askClaude(
  prompt,
  schema,
  { model = DEFAULT_MODEL, timeoutMs = 600_000 } = {},
) {
  const extra = ['--json-schema', JSON.stringify(schema)];
  const reply = await runClaude(prompt, { model, timeoutMs, extra });
  if (reply.is_error || reply.structured_output === undefined) {
    throw new Error(`claude returned no structured output: ${String(reply.result).slice(0, 400)}`);
  }
  return {
    output: reply.structured_output,
    costUsd: reply.total_cost_usd ?? 0,
    durationMs: reply.duration_ms ?? 0,
  };
}
