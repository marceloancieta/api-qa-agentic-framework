// One headless `claude` call (Claude Code), shared by the evals (evals/qa-design/lib/claude.mjs) and
// the summaries of scripts/ai/: the prompt goes in on stdin and the CLI's JSON reply comes back. The
// call runs from the OS temp folder in safe mode, with no tools and no MCP servers, so it reads none
// of this repository's files and none of the user's memory, hooks or plugins: the model sees only
// what the prompt carries. One call may spend MAX_USD at most.

import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const MAX_USD = '1';

/** The arguments of a call; `extra` ones go last. */
export const claudeArgs = (model, extra = []) => [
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
  ...extra,
];

/**
 * Send `prompt` and resolve with the CLI's reply as parsed JSON; the caller reads `is_error`. Rejects
 * when the CLI cannot start, times out or answers no JSON. `env` replaces the environment the CLI
 * inherits; `start` replaces `spawn`, for tests.
 *
 * @param {string} prompt
 * @param {{ model: string, timeoutMs: number, extra?: string[], env?: NodeJS.ProcessEnv, start?: typeof spawn }} options
 * @returns {Promise<any>}
 */
export function runClaude(prompt, { model, timeoutMs, extra, env = process.env, start = spawn }) {
  return new Promise((resolve, reject) => {
    const child = start('claude', claudeArgs(model, extra), {
      cwd: tmpdir(),
      env,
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
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`claude exited ${code} without JSON: ${(err || out).slice(0, 400)}`));
      }
    });
    // A CLI that ends before it reads the prompt breaks the pipe; `close` or `error` says why.
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}
