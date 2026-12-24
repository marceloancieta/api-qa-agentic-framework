import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertedStatuses, claimsOf, matchTemplate } from '../lib/claims.mjs';
import { readService, REPO_ROOT, servicePacks } from '../lib/cli.mjs';
import { loadModel, normalize } from '../lib/openapi.mjs';
import { loadRegistries, parseRegistry } from '../lib/registry.mjs';

const query = (name) => ({ name, in: 'query', schema: { type: 'string' } });
const operation = (...parameters) => ({ parameters, responses: { 200: { description: 'ok' } } });
const MODEL = normalize({
  openapi: '3.0.3',
  info: { title: 'Demo', version: '1' },
  paths: {
    '/realms/{realm}/users': { get: operation(query('max')), post: operation() },
    '/realms/{realm}/users/count': { get: operation() },
    '/realms/{realm}/users/{id}': { get: operation(), delete: operation() },
    '/pets/findByTag': { get: operation(query('tag')) },
    '/pets/{petId}': { get: operation() },
    '/pets': { post: operation() },
  },
});
const ENDPOINTS = [
  'GET /realms/{realm}/users',
  'POST /realms/{realm}/users',
  'GET /realms/{realm}/users/count',
  'GET /realms/{realm}/users/{id}',
  'DELETE /realms/{realm}/users/{id}',
  'GET /pets/findByTag',
];

/** The claims of a registry whose cases have the given `[Request, Expected]` bullets. */
function claims(...bullets) {
  const id = (index) => `TC-DEMO-0${index + 1}`;
  const text = [
    '---',
    'feature: DEMO',
    'title: Demo',
    'endpoints:',
    ...ENDPOINTS.map((endpoint) => `  - ${endpoint}`),
    '---',
    '## Cases',
    '| ID | Title | Requirement | Technique | Priority | Status | Spec | Defect |',
    '|---|---|---|---|---|---|---|---|',
    ...bullets.map((_, i) => `| ${id(i)} | a case | | use-case | high | approved | | |`),
    '## Case details',
    ...bullets.flatMap(([request, expected = '`200`.'], i) => [
      `### ${id(i)}`,
      `- **Request**: ${request}`,
      `- **Expected**: ${expected}`,
    ]),
  ].join('\n');
  const registry = parseRegistry(text);
  assert.deepEqual(registry.problems, []);
  return claimsOf(registry, MODEL);
}
const operationsOf = (request) => {
  const [{ operations, named }] = claims([request]);
  return named ? operations : null;
};

test('a path fits a template segment by segment, and the literals it matches are counted', () => {
  assert.equal(matchTemplate('/pets/{petId}', '/pets/12'), 1);
  assert.equal(matchTemplate('/pets/findByTag', '/pets/findByTag'), 2);
  assert.equal(matchTemplate('/pets/{petId}', '/pets/a%2Fb'), 1);
  assert.equal(matchTemplate('/files/{id}.json', '/files/7.json'), 1.5);
  assert.equal(matchTemplate('/files/{id}.json', '/files/7xjson'), -1);
  assert.equal(matchTemplate('/files/{id}.json', '/files/.json'), -1);
  assert.equal(matchTemplate('/pets/{petId}', '/pets/'), -1);
  assert.equal(matchTemplate('/pets/{petId}', '/pets/1/photos'), -1);
  assert.equal(matchTemplate('/pets/{petId}', '/users/1'), -1);
});

test('a Request names its operations by method and path, in the order of the contract', () => {
  assert.deepEqual(operationsOf('`GET /realms/<REALM>/users?max=1` as `admin`.'), [
    'GET /realms/{realm}/users',
  ]);
  assert.deepEqual(operationsOf('`DELETE /realms/r/users/{id}`, then `POST /realms/r/users`.'), [
    'POST /realms/{realm}/users',
    'DELETE /realms/{realm}/users/{id}',
  ]);
});

test('a path can be the end of an endpoint, and the most literal endpoint wins', () => {
  assert.deepEqual(operationsOf('`GET /users/<ID>`'), ['GET /realms/{realm}/users/{id}']);
  assert.deepEqual(operationsOf('`GET /users/count`'), ['GET /realms/{realm}/users/count']);
  assert.deepEqual(operationsOf('`GET /users`'), ['GET /realms/{realm}/users']);
});

test('an operation outside the registry is found by its whole path only', () => {
  assert.deepEqual(operationsOf('`GET /pets/<PET_ID>`'), ['GET /pets/{petId}']);
  assert.equal(operationsOf('`GET /photos/<ID>`'), null);
  assert.equal(operationsOf('`OPTIONS /users`'), null, 'a method the contract does not have');
});

test('a path without a method, a query or a method alone names an endpoint only when one fits', () => {
  assert.deepEqual(operationsOf('`findByTag?tag=<TAG>`'), ['GET /pets/findByTag']);
  assert.deepEqual(operationsOf('`?tag=<TAG>&tag=<OTHER>`'), ['GET /pets/findByTag']);
  assert.deepEqual(operationsOf('`DELETE` each'), ['DELETE /realms/{realm}/users/{id}']);
  assert.equal(operationsOf('`GET` each'), null, 'several endpoints have the method');
  assert.equal(operationsOf('`users` and `?other=1`'), null);
  assert.equal(operationsOf('a body with `id` and `<TAG>`'), null, 'a parameter takes no word');
});

test('a Request that names nothing stands for every endpoint, and "as TC-..." for that case', () => {
  const [first, same, all] = claims(
    ['`GET /users`'],
    ['as TC-DEMO-01, with another header.'],
    ['each of the operations as `anonymous`.'],
  );
  assert.deepEqual([same.operations, same.named], [first.operations, true]);
  assert.deepEqual([...all.operations].sort(), [...ENDPOINTS].sort());
  assert.equal(all.named, false);
  assert.deepEqual(Object.keys(first), ['id', 'status', 'line', 'operations', 'named', 'statuses']);
});

test('two cases that refer to each other do not loop', () => {
  const [first] = claims(['as TC-DEMO-02'], ['as TC-DEMO-01']);
  assert.equal(first.named, false);
});

test('an Expected claims the statuses it asserts', () => {
  const cases = [
    ['`200` with `0`, then `12345`.', ['200']],
    ['the delete answers `200`; the read answers `404` `not-found`.', ['200', '404']],
    [
      '`400` for `0`; `200` for a known tag or an unknown one, `404` for the rest.',
      ['200', '400', '404'],
    ],
    ['a `4xx` refusal.', ['4xx']],
    ['the same statuses (`200`, `404`) for both.', ['200', '404']],
    ['a refusal (`400`, the class the contract leaves open).', ['400']],
    ['status 200 without a code span.', []],
  ];
  for (const [text, expected] of cases) assert.deepEqual(assertedStatuses(text), expected, text);
  assert.deepEqual(assertedStatuses(undefined), []);
});

test('alternatives are one claim', () => {
  const cases = [
    ['`400` (or `422`) for each.', ['400|422']],
    ['`400` `input-error` (or the declared `422`) and nothing stored.', ['400|422']],
    ['the declared `400` or `404` with the envelope.', ['400|404']],
    ['`200` with the field ignored, or a `4xx` refusal.', ['200|4xx']],
    ['either a refusal (`400`) and nothing stored, or `200` with a pet.', ['200|400']],
    ['`404`, or `400`; `415` for text.', ['400|404', '415']],
  ];
  for (const [text, expected] of cases) assert.deepEqual(assertedStatuses(text), expected, text);
});

test('what is denied, supposed, declared or only measured is no claim', () => {
  const cases = [
    ['`400`; never a `5xx`.', ['400']],
    ['`200` for both. Tolerated: no `401`, not `403`.', ['200']],
    ['`200`. A `400` would also do; a `5xx` never does.', ['200']],
    ['`404` with the envelope, where a `400` would be expected.', ['404']],
    ['`404`. A `200` falls under a note.', ['404']],
    ['`403` (spec declares `409`; the answer was `410`).', ['403']],
    ['a `4xx` refusal (`400` declared for invalid input).', ['4xx']],
    ['`200` (no `500`, no wrap).', ['200']],
    ['`404`. The contract allows only `401` and `403` here.', ['404']],
    ['a `4xx` refusal, `415` in practice.', ['4xx']],
  ];
  for (const [text, expected] of cases) assert.deepEqual(assertedStatuses(text), expected, text);
});

// Running cases whose Expected states no status: they assert a listing (64), parity between actors
// (53, 66) or what a body must not hold (52).
// Only the example packs are read: a copy may have removed them, and its own registries are its own.
const EXAMPLES = ['keycloak', 'petstore', 'vampi'];
const WITHOUT_STATUS = ['TC-PET-52', 'TC-PET-53', 'TC-PET-64', 'TC-PET-66'];

test('every running case of the example packs claims a status and an operation', async () => {
  const silent = [];
  for (const pack of servicePacks().filter((name) => EXAMPLES.includes(name))) {
    const service = readService(pack);
    const model = await loadModel(join(service.dir, service.spec));
    for (const registry of loadRegistries(REPO_ROOT, pack)) {
      for (const claim of claimsOf(registry, model)) {
        if (!['automated', 'published'].includes(claim.status)) continue;
        assert.ok(claim.operations.length > 0, claim.id);
        if (claim.statuses.length === 0) silent.push(claim.id);
      }
    }
  }
  assert.deepEqual(
    silent.filter((id) => !WITHOUT_STATUS.includes(id)),
    [],
  );
});
