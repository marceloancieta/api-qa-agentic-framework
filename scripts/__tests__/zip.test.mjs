import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeZip, readZip, writeZip } from '../lib/zip.mjs';

const files = [
  { path: 'trace.network', data: '{"type":"resource-snapshot"}\n' },
  { path: 'resources/body.json', data: '{"id":1}', store: true },
];
const text = (entries) => entries.map(({ path, data }) => [path, data.toString('utf8')]);

test('an archive round-trips, deflated and stored entries alike, in order', () => {
  const zip = writeZip(files);
  assert.equal(looksLikeZip(zip), true);
  assert.deepEqual(text(readZip(zip)), [
    ['trace.network', '{"type":"resource-snapshot"}\n'],
    ['resources/body.json', '{"id":1}'],
  ]);
});

test('an empty archive has no files, and directory entries are left out', () => {
  assert.deepEqual(readZip(writeZip([])), []);
  assert.deepEqual(text(readZip(writeZip([{ path: 'dir/', data: '' }, files[1]]))), [
    ['resources/body.json', '{"id":1}'],
  ]);
});

test('a text, a short buffer and a JSON file do not look like archives', () => {
  assert.equal(looksLikeZip(Buffer.from('PK')), false);
  assert.equal(looksLikeZip(Buffer.from('{"a":1}')), false);
});

test('what cannot be read is an error, never an empty result', () => {
  const zip = writeZip(files);
  const end = zip.length - 22;
  const at = (offset, patch) => {
    const copy = Buffer.from(zip);
    patch(copy, offset);
    return copy;
  };
  assert.throws(() => readZip(Buffer.from('not an archive at all, long enough')), /no end of/);
  assert.throws(() => readZip(Buffer.alloc(4)), /too short/);
  assert.throws(() => readZip(at(end + 10, (b, o) => b.writeUInt16LE(0xffff, o))), /zip64/);
  assert.throws(() => readZip(at(end + 16, (b, o) => b.writeUInt32LE(end, o))), /outside/);
  // The first central directory entry starts right after the local entries.
  const directory = zip.readUInt32LE(end + 16);
  assert.throws(
    () => readZip(at(directory + 10, (b, o) => b.writeUInt16LE(12, o))),
    /compression method 12/,
  );
  assert.throws(() => readZip(at(directory + 8, (b, o) => b.writeUInt16LE(1, o))), /encrypted/);
  assert.throws(
    () => readZip(at(directory + 24, (b, o) => b.writeUInt32LE(5, o))),
    /declared size/,
  );
  assert.throws(
    () => readZip(at(directory + 20, (b, o) => b.writeUInt32LE(1 << 24, o))),
    /cut short/,
  );
  assert.throws(() => readZip(at(0, (b, o) => b.writeUInt32LE(0, o))), /no local file header/);
  assert.throws(
    () => readZip(at(directory, (b, o) => b.writeUInt32LE(0, o))),
    /entry 1 is malformed/,
  );
});
