// Canary for the artifact scan (GATE-35): a known credential goes through a client, attachExchange
// records the exchange, and the scan of what it recorded finds nothing. The control proves the same
// scan finds the canary where redaction did not run, so a clean result means redaction worked, not
// that the scan looked away.

import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { createAuth } from '../auth';
import { BaseClient } from '../base-client';
import type { AuthConfig } from '../config';
import { redactionFor } from '../evidence';
import { redact } from '../redact';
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

class Accounts extends BaseClient {
  register(data: Record<string, string>) {
    return this.post('accounts', { data });
  }
}

/** Replies 500 with a page that repeats what the request sent, as VAmPI does (VN-10). */
const echoing = {
  fetch: async (path: string, options: { data: Record<string, string>; headers: object }) => {
    const sent = Object.values(options.data).join("', '");
    const page =
      `<title>IntegrityError [parameters: ('${sent}')]</title>` +
      `<pre>${sent.replaceAll('"', '&#34;')} ${JSON.stringify(options.headers)}</pre>`;
    return {
      url: () => new URL(path, BASE).toString(),
      status: () => 500,
      headers: () => ({ 'content-type': 'text/html' }),
      text: async () => page,
    } as unknown as APIResponse;
  },
} as unknown as APIRequestContext;

// eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
test('an error page that repeats the password and the key it was sent leaves neither in the evidence', async ({}, testInfo) => {
  const value = `${env.CANARY_PASSWORD}"q`;
  const accounts = new Accounts(echoing, createAuth(apiKey, env));
  const response = await accounts.register({ username: 'ana', password: value });
  expect(await response.text(), 'the answer does repeat it').toContain(value);
  const evidence = String(testInfo.attachments.at(-1)?.body);
  expect(evidence).toContain("IntegrityError [parameters: ('ana', '***')]");
  expect(evidence).not.toContain(env.CANARY_PASSWORD);
  expect(scanText(evidence, 'evidence', { needles })).toEqual([]);
  // A flow error quotes the answer with the policy the evidence was recorded with.
  expect(JSON.stringify(redact(await response.text(), redactionFor(response)))).not.toContain(
    env.CANARY_PASSWORD,
  );
});

test('the same scan finds the canary where nothing redacted it', () => {
  const header = JSON.stringify({ headers: { 'X-Api-Key': env.CANARY_KEY } });
  const pair = Buffer.from(`${env.CANARY_USER}:${env.CANARY_PASSWORD}`).toString('base64');
  expect(scanText(header, 'raw', { needles }).map((f) => f.rule)).toContain('credential-value');
  expect(
    scanText(`Authorization: Basic ${pair}`, 'raw', { needles }).map((f) => f.message),
  ).toContain('the Basic credential of CANARY_USER and CANARY_PASSWORD (canary actor reader)');
});
