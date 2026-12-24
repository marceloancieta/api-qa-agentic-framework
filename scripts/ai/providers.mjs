// The model providers of scripts/ai/, chosen by `ai.provider` in qa-config. A provider is
//
//   { name, model, complete(prompt) -> Promise<{ text, model }> }
//
// where the returned `model` names what answered. `complete` rejects when the call fails or takes
// longer than TIMEOUT_MS; the caller then uses the deterministic summary. To add one, write its
// factory here and add its name to `ai.provider` in schemas/qa-config.schema.json.

import { credentialVariables } from '../lib/artifact-scan.mjs';
import { runClaude } from '../lib/claude-cli.mjs';

export const DEFAULT_MODEL = 'sonnet';
export const TIMEOUT_MS = 120_000;

/** The `claude` command, with the user's own login: no key is read or kept here. */
function claudeCli({ model = DEFAULT_MODEL }, { environment, env, start }) {
  // The command needs none of the credentials of the APIs under test.
  const own = { ...env };
  for (const { name } of credentialVariables(environment).variables) delete own[name];
  return {
    name: 'claude-cli',
    model,
    async complete(prompt) {
      const reply = await runClaude(prompt, { model, timeoutMs: TIMEOUT_MS, env: own, start });
      if (reply?.is_error || typeof reply?.result !== 'string') {
        throw new Error(`claude returned no answer: ${String(reply?.result).slice(0, 200)}`);
      }
      return { text: reply.result, model };
    },
  };
}

const PROVIDERS = { none: () => null, 'claude-cli': claudeCli };

/**
 * The provider of the `ai` section of qa-config, or null when there is none. `context` is
 * `{ environment, env }`, the active environment and the variables; `start` replaces `spawn` in tests.
 */
export function createProvider(ai = {}, context) {
  const name = ai.provider ?? 'none';
  if (!Object.hasOwn(PROVIDERS, name)) throw new Error(`ai.provider "${name}" is not known.`);
  return PROVIDERS[name](ai, context);
}
