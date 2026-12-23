// Canary for the artifact scan (GATE-35): a known credential goes through a client, attachExchange
// records the exchange, and the scan of what it recorded finds nothing. The control proves the same
// scan finds the canary where redaction did not run, so a clean result means redaction worked, not
// that the scan looked away.

import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { createAuth } from '../auth';
import { BaseClient } from '../base-client';
import type { AuthConfig } from '../config';
import { credentialVariables, needlesFor, scanText } from '../../scripts/lib/artifact-scan.mjs';

const BASE = 'http://api.test/v1/';
// Canary values, assembled here so no file holds a credential-shaped literal.
const canary = (what: string) => ['canary', what, '7d3f19'].join('-');
const env = {
  CANARY_KEY: canary('key'),
  CANARY_USER: canary('user'),
  CANARY_PASSWORD: canary('pass'),
};
const apiKey: AuthConfig = { type: 'api_key', in: 'header', name: 'X-Api-Key', env: 'CANARY_KEY' };
const basic: AuthConfig = {
  type: 'basic',
  username_env: 'CANARY_USER',
  password_env: 'CANARY_PASSWORD',
};
const { needles } = needlesFor(
  credentialVariables({ packs: { canary: { auth: apiKey, actors: { reader: basic } } } }),
  env,
);

// Stand-in request context: replies 200 with a body that holds no credential.
const context = {
  fetch: async (path: string) =>
    ({
      url: () => new URL(path, BASE).toString(),
      status: () => 200,
      headers: () => ({ 'content-type': 'application/json' }),
      text: async () => '{"id":1}',
    }) as unknown as APIResponse,
} as unknown as APIRequestContext;

class Things extends BaseClient {
  read() {
    return this.get('things/1');
  }
}

for (const [name, auth] of [
  ['an API key header', apiKey],
  ['a Basic header', basic],
] as const) {
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  test(`${name} sent by a client leaves no trace in the evidence the scan reads`, async ({}, testInfo) => {
    await new Things(context, createAuth(auth, env)).read();
    const evidence = String(testInfo.attachments.at(-1)?.body);
    expect(evidence).toContain('things/1');
    expect(scanText(evidence, 'evidence', { needles })).toEqual([]);
  });
}

test('the same scan finds the canary where nothing redacted it', () => {
  const header = JSON.stringify({ headers: { 'X-Api-Key': env.CANARY_KEY } });
  const pair = Buffer.from(`${env.CANARY_USER}:${env.CANARY_PASSWORD}`).toString('base64');
  expect(scanText(header, 'raw', { needles }).map((f) => f.rule)).toContain('credential-value');
  expect(
    scanText(`Authorization: Basic ${pair}`, 'raw', { needles }).map((f) => f.message),
  ).toContain('the Basic credential of CANARY_USER and CANARY_PASSWORD (canary actor reader)');
});
