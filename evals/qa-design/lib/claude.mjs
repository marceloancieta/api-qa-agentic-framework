// One headless Claude Code call with structured output: the prompt goes in on stdin, the answer comes
// back validated against a JSON Schema. The call runs from the OS temp folder in safe mode, with no tools
// and no MCP servers, so it reads none of this repository's files and none of the user's memory, hooks
// or plugins: the model sees only what the prompt carries. One call may spend MAX_USD at most.

import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const MAX_USD = '1';
export const DEFAULT_MODEL = process.env.QA_EVAL_MODEL || 'sonnet';

/**
 * @param {string} prompt
 * @param {object} schema JSON Schema the answer must match
 * @param {{ model?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ output: any, costUsd: number, durationMs: number }>}
 */
export function askClaude(prompt, schema, { model = DEFAULT_MODEL, timeoutMs = 600_000 } = {}) {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    model,
    '--no-session-persistence',
    '--safe-mode',
    '--max-budget-usd',
    MAX_USD,
    '--strict-mcp-config',
    '--tools',
    '',
    '--json-schema',
    JSON.stringify(schema),
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, {
      cwd: tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let reply;
      try {
        reply = JSON.parse(out);
      } catch {
        reject(new Error(`claude exited ${code} without JSON: ${(err || out).slice(0, 400)}`));
        return;
      }
      if (reply.is_error || reply.structured_output === undefined) {
        reject(
          new Error(`claude returned no structured output: ${String(reply.result).slice(0, 400)}`),
        );
        return;
      }
      resolve({
        output: reply.structured_output,
        costUsd: reply.total_cost_usd ?? 0,
        durationMs: reply.duration_ms ?? 0,
      });
    });
    child.stdin.end(prompt);
  });
}
