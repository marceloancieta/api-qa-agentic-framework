// Each title ends with the class the triage must give the case, `=> <class>`; a case without one
// must not be in the report. The server answers the status its path names, with the body {"a":1}.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { APIRequestContext } from '@playwright/test';
import * as allure from 'allure-js-commons';
import { expect, test } from '../../../../../../../fixtures/index';
import { BaseClient } from '../../../../../../../helpers/base-client';
import { requireData } from '../../../../../../../helpers/data-gate';
import { expectErrorEnvelope } from '../../../../../../../helpers/error-envelope';
import { expectStatus } from '../../../../../../../helpers/flow';
import { createSchemaValidator } from '../../../../../../../helpers/schema';
import { missingVariableMessage } from '../../../../../../../scripts/lib/env-names.mjs';

class ShopClient extends BaseClient {
  answer(status: number | string, timeout?: number) {
    return this.get(`${base}/${status}`, { timeout });
  }
}

const contract = createSchemaValidator({
  openapi: '3.0.3',
  info: { title: 'shop', version: '1' },
  paths: {},
  components: { schemas: { Item: { type: 'object', required: ['id'] } } },
});
const envelopes = {
  envelopes: {
    invalid: {
      description: 'a refused request',
      status: [400],
      content_type: 'application/json',
      schema: { type: 'object', required: ['code'] },
      field_paths: [],
    },
  },
};

let server: Server;
let base = '';
const listen = async (listener: Server): Promise<string> => {
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
};

test.beforeAll(async () => {
  server = createServer((request, response) => {
    const status = Number(request.url?.slice(1));
    if (Number.isNaN(status)) return; // never answers
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end('{"a":1}');
  });
  base = await listen(server);
});
test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const shop = (request: APIRequestContext) => new ShopClient(request);
const arm = async (key: string) => {
  // What knownGap does, without the repository's tracker configuration.
  await allure.issue(`https://tracker.invalid/${key}`, key);
  test.fail(true, `${key}: a filed defect`);
};

test('TC-SHOP-01 a known gap that passes => resolved', async ({ request }) => {
  await arm('SHOP-1');
  expect((await shop(request).answer(200)).status()).toBe(200);
});

test('TC-SHOP-02 a known gap that still fails', async ({ request }) => {
  await arm('SHOP-2');
  expect((await shop(request).answer(500)).status()).toBe(400);
});

test('TC-SHOP-03 an expected failure without an issue passes => unknown', () => {
  test.fail(true, 'no issue');
});

test('TC-SHOP-04 a credential is missing => configuration', () => {
  throw new Error(missingVariableMessage('Auth "bearer"', 'SHOP_TOKEN'));
});

test('TC-SHOP-05 nothing listens => environment', async ({ request }) => {
  const closed = createServer();
  const url = await listen(closed);
  await new Promise((done) => closed.close(done));
  await request.get(url);
});

test('TC-SHOP-06 no answer within the request timeout => environment', async ({ request }) => {
  await shop(request).answer('never', 300);
});

test('TC-SHOP-07 no answer within the test timeout => environment', async ({ request }) => {
  test.setTimeout(1_000);
  await shop(request).answer('never');
});

test('TC-SHOP-08 the gateway answers 503 => environment', async ({ request }) => {
  expect((await shop(request).answer(503)).status()).toBe(200);
});

test('TC-SHOP-09 a body outside its schema => contract-drift', async ({ request }) => {
  const response = await shop(request).answer(200);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchSchema(contract, 'Item');
});

test('TC-SHOP-10 another error envelope => contract-drift', async ({ request }) => {
  await expectErrorEnvelope(await shop(request).answer(400), envelopes, 'invalid');
});

test('TC-SHOP-11 no error at all where one was due => defect-candidate', async ({ request }) => {
  await expectErrorEnvelope(await shop(request).answer(200), envelopes, 'invalid');
});

test('TC-SHOP-12 a status, with a label => defect-candidate', async ({ request }) => {
  const response = await shop(request).answer(500);
  await test.step('Assert', () => {
    expect(response.status(), 'the refusal').toBe(400);
  });
});

test('TC-SHOP-13 a status outside a list => defect-candidate', async ({ request }) => {
  expect([200, 201]).toContain((await shop(request).answer(404)).status());
});

test('TC-SHOP-14 a status that must not come => defect-candidate', async ({ request }) => {
  expect((await shop(request).answer(500)).status()).not.toBe(500);
});

test('TC-SHOP-15 a status range => defect-candidate', async ({ request }) => {
  expect((await shop(request).answer(500)).status()).toBeLessThan(500);
});

test('TC-SHOP-16 a flow stops on a status => defect-candidate', async ({ request }) => {
  await expectStatus(await shop(request).answer(409), [200, 201], 'create the item');
});

test('TC-SHOP-17 a wrong status explains the wrong body => defect-candidate', async ({
  request,
}) => {
  const response = await shop(request).answer(202);
  expect.soft(response.status()).toBe(200);
  expect.soft(await response.json()).toMatchSchema(contract, 'Item');
});

test('TC-SHOP-18 a wrong value => unknown', async ({ request }) => {
  const body = (await (await shop(request).answer(200)).json()) as { a: number };
  expect(body.a).toBe(2);
});

test('TC-SHOP-19 a number that is no status => unknown', async ({ request }) => {
  await shop(request).answer(200);
  expect(300).toBe(400);
});

test('TC-SHOP-20 a hang without a request => unknown', async () => {
  test.setTimeout(500);
  await new Promise(() => {});
});

test('TC-SHOP-21 data in the wrong state => test-error', async () => {
  await requireData(
    'item',
    () => Promise.resolve({ sold: true }),
    () => ['it is sold'],
  );
});

test('TC-SHOP-22 skipped with a reason', () => {
  test.skip(true, 'no item in this environment');
});

test.describe('a hook before', () => {
  test.beforeEach(async ({ request }) => {
    expect((await shop(request).answer(500)).status()).toBe(201);
  });
  test('TC-SHOP-23 the setup fails => test-error', () => {});
});

test.describe('a hook after', () => {
  test.afterEach(async ({ request }) => {
    expect((await shop(request).answer(500)).status()).toBe(204);
  });
  test('TC-SHOP-24 the cleanup fails => test-error', () => {});
  test('TC-SHOP-25 the body fails before the cleanup does => defect-candidate', async ({
    request,
  }) => {
    expect((await shop(request).answer(404)).status()).toBe(200);
  });
});

const withFixture = test.extend<{ stock: number }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  stock: async ({}, use) => {
    await use(1);
    throw new Error('the stock was not released');
  },
});
withFixture('TC-SHOP-26 a fixture fails to clean up => test-error', ({ stock }) => {
  expect(stock).toBe(1);
});

test('TC-SHOP-27 a labelled body mismatch, then a cleanup => contract-drift', async ({
  request,
}) => {
  const client = shop(request);
  try {
    await client.answer(201);
    const body: unknown = await (await client.answer(200)).json();
    expect(body, 'before the update').toMatchSchema(contract, 'Item');
  } finally {
    await client.answer(404);
  }
});

test('TC-SHOP-28 the gateway fails only the cleanup => unknown', async ({ request }) => {
  const client = shop(request);
  try {
    const body = (await (await client.answer(200)).json()) as { a: number };
    expect(body.a).toBe(2);
  } finally {
    await client.answer(503);
  }
});
