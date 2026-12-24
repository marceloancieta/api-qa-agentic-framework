// What a registry claims its cases show (CON-10): the operations each case calls and the statuses it
// asserts, read from the **Request** and **Expected** bullets of its details. The bullets are prose
// that people review, so only code spans count, and the rules below decide which of them are claims.
// A sentence no rule reads gives no claim; it never gives a guess.
//
// Request, each code span in turn:
//   `GET /pet/<PET_ID>?x=1`   the operation with that method and path, the query left out. A template
//                             segment takes any value. The registry's endpoints come first, by their
//                             whole path or by its end (`GET /users/<USER_ID>`), then the rest of the
//                             contract. The most literal segments win.
//   `findByTags?tags=<TAG>`   without a method: the one endpoint whose path ends in those literals
//   `?tags=<TAG>`             only a query: the one endpoint that declares those parameters
//   `DELETE`                  only a method: the one endpoint of the registry with it
//   "as TC-USER-63, ..."      a bullet that starts so calls what that case calls
// When nothing is named, the case is read as calling every endpoint of its registry (`named: false`).
//
// Expected, sentence by sentence (a `;` ends one too), each `NNN` or `Nxx` span:
//   - in parentheses it counts only when it opens them, alone or after "or": "a refusal (`400`)",
//     "`400` (or `422`)". Any other parenthesis is a remark: "(spec declares `403`)".
//   - it is no claim when it is denied ("no `401`", "never a `5xx`", "a `5xx` never does"), supposed
//     ("would answer `401`", "a `200` falls under"), what the contract declares or allows rather than
//     what the case expects, or the value measured for a class ("a `4xx` refusal, `415` in practice").
//   - statuses joined by "or" are one claim, `400|422`: any of them satisfies it.
// The bullet does not say which of the case's requests a status belongs to, and neither does the
// claim: "`400`; the order reads `404`" claims both for the case.

const SPAN = /`([^`]+)`/g;
const METHOD = 'GET|PUT|POST|DELETE|PATCH|HEAD|OPTIONS|TRACE';
const REQUEST = new RegExp(`^(${METHOD})\\s+(/\\S*)`);
const BARE_METHOD = new RegExp(`^(?:${METHOD})$`);
const SAME_AS = /^as (TC-[A-Z0-9]+-\d+)\b/;

const segmentsOf = (path) => path.replace(/^\//, '').split('/');
const isLiteral = (segment) => !segment.includes('{');
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * How well a concrete path fits a path template: the number of literal segments that match, or -1
 * when it does not fit. `{x}` takes one non-empty segment; a segment that mixes text and a
 * parameter (`{id}.json`) counts as half, so it wins over a bare parameter.
 */
export function matchTemplate(template, path) {
  const expected = segmentsOf(template);
  const actual = segmentsOf(path);
  if (expected.length !== actual.length) return -1;
  let literals = 0;
  for (const [index, segment] of expected.entries()) {
    const value = actual[index];
    if (isLiteral(segment)) {
      if (segment !== value) return -1;
      literals += 1;
      continue;
    }
    const parts = segment.split(/\{[^}]*\}/);
    if (!new RegExp(`^${parts.map(escaped).join('.+')}$`).test(value)) return -1;
    if (parts.some((part) => part !== '')) literals += 0.5;
  }
  return literals;
}

/** The end of a template with as many segments as `path`, when it starts with a literal; or null. */
function endOf(template, path) {
  const tail = segmentsOf(template).slice(-segmentsOf(path).length);
  return isLiteral(tail[0]) ? `/${tail.join('/')}` : null;
}

/** The operation with the highest score of 0 or more, or null. */
function best(operations, score) {
  let winner = null;
  let top = -1;
  for (const operation of operations) {
    const value = score(operation);
    if (value > top) [winner, top] = [operation, value];
  }
  return winner;
}

const only = (operations) => (operations.length === 1 ? operations[0] : null);

/** The operation one code span of a Request names, or null (see the header). */
function operationOf(span, endpoints, model) {
  const request = REQUEST.exec(span);
  if (request) {
    const [, method] = request;
    const path = request[2].split('?')[0];
    const same = (operations) => operations.filter((operation) => operation.method === method);
    const whole = (operation) => matchTemplate(operation.path, path);
    const byEnd = ({ path: template }) => {
      const end = endOf(template, path);
      return end === null ? -1 : matchTemplate(end, path);
    };
    return best(same(endpoints), whole) ?? best(same(endpoints), byEnd) ?? best(same(model), whole);
  }
  if (BARE_METHOD.test(span)) return only(endpoints.filter(({ method }) => method === span));
  const [path, query] = span.split('?');
  if (path === '' && query) {
    const names = query.split('&').map((pair) => pair.split('=')[0]);
    const declares = ({ parameters }) =>
      names.every((name) => parameters.some((p) => p.in === 'query' && p.name === name));
    return only(endpoints.filter(declares));
  }
  if (!/^[\w/-]+$/.test(path)) return null;
  const literalEnd = ({ path: template }) =>
    segmentsOf(template).slice(-segmentsOf(path).length).join('/') === path.replace(/^\//, '');
  return only(endpoints.filter(literalEnd));
}

// A status span is kept as `#404#` and every other span becomes one word, so that neither the
// punctuation nor the words inside a span are read as prose.
const STATUS = /#([1-5](?:\d\d|xx))#/g;
const masked = (text) =>
  text.replace(SPAN, (_span, code) => (/^[1-5](?:\d\d|xx)$/.test(code) ? `#${code}#` : 'span'));
const remarksOut = (text) =>
  text.replace(/\(([^()]*)\)/g, (_whole, inner) =>
    /^or\b/.test(inner) || (/^#/.test(inner) && !/\bdeclare/.test(inner)) ? `, ${inner},` : '',
  );

const DENIED_BEFORE = /\b(?:no|not|never|nor)\s+(?:an?\s+|the\s+)?$/i;
const DENIED_AFTER = /^\s+never\b/;
const MEASURED = /^\s+in practice\b/;
const SUPPOSED = /\b(?:would|could|might|falls under)\b/;
const DECLARED = /\b(?:contract|spec)\b.*\b(?:declares?|allows?)\b/i;
const ALTERNATIVE = /(?:^|,)\s*or\b/;

/** The claims of one sentence: each a status, or the alternatives it offers joined by `|`. */
function sentenceClaims(sentence) {
  const claims = [];
  let end = 0;
  for (const match of sentence.matchAll(STATUS)) {
    const before = sentence.slice(0, match.index);
    const after = sentence.slice(match.index + match[0].length);
    const between = sentence.slice(end, match.index);
    end = match.index + match[0].length;
    if (DENIED_BEFORE.test(before) || DENIED_AFTER.test(after) || MEASURED.test(after)) continue;
    if (DECLARED.test(before)) continue;
    if (claims.length > 0 && ALTERNATIVE.test(between)) claims.at(-1).push(match[1]);
    else claims.push([match[1]]);
  }
  return claims.map((statuses) => [...new Set(statuses)].sort().join('|'));
}

/** The statuses an Expected bullet asserts, unique and sorted (see the header). */
export function assertedStatuses(expected) {
  const sentences = remarksOut(masked(expected ?? ''))
    // A subordinate clause of its own mood: "`404` ..., where a `400` would be expected".
    .split(/;|\.(?=\s|$)|,\s+(?=where\b)/)
    .filter((sentence) => !SUPPOSED.test(sentence));
  return [...new Set(sentences.flatMap(sentenceClaims))].sort();
}

/**
 * One entry per case of a registry (`loadRegistries`), in its order: `{ id, status, line,
 * operations, named, statuses }`, with the operations as keys of `model` (`loadModel`), in the
 * contract's order. An endpoint the contract does not have is left out; `coverage:status` reports it.
 */
export function claimsOf(registry, model) {
  const listed = new Set(
    (registry.meta.endpoints ?? []).map((endpoint) => String(endpoint).trim().replace(/\s+/, ' ')),
  );
  const endpoints = model.operations.filter((operation) => listed.has(operation.key));
  const fields = new Map(registry.details.map((detail) => [detail.id, detail.fields]));
  const namedBy = (id, seen = []) => {
    const request = fields.get(id)?.Request ?? '';
    const reference = SAME_AS.exec(request)?.[1];
    const spans = [...request.matchAll(SPAN)].map((match) => match[1]);
    return new Set([
      ...spans.map((span) => operationOf(span, endpoints, model.operations)).filter(Boolean),
      ...(reference && !seen.includes(reference) ? namedBy(reference, [...seen, id]) : []),
    ]);
  };
  return registry.cases.map(({ id, status, line }) => {
    const named = namedBy(id);
    const operations =
      named.size > 0 ? model.operations.filter((operation) => named.has(operation)) : endpoints;
    return {
      id,
      status,
      line,
      operations: operations.map((operation) => operation.key),
      named: named.size > 0,
      statuses: assertedStatuses(fields.get(id)?.Expected),
    };
  });
}
