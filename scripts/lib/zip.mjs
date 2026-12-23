// A small reader for zip archives, so a scan can look inside the Playwright traces (`trace.zip`) and
// the zip that Playwright's HTML report embeds, with no dependency. It reads the central directory
// and the stored (0) and deflated (8) entries the Playwright archives hold. Anything else (zip64, an
// encrypted entry, another method, a broken structure) is an error: a scan that cannot read an archive
// must say so, never pass it as clean.

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_SIZE = 22;
// The end record is followed by a comment of at most 65535 bytes.
const LONGEST_TAIL = END_RECORD_SIZE + 0xffff;

/** True when `buffer` starts like a zip archive (a local file header or an empty archive). */
export function looksLikeZip(buffer) {
  if (buffer.length < 4) return false;
  const signature = buffer.readUInt32LE(0);
  return signature === LOCAL_HEADER || signature === END_OF_DIRECTORY;
}

function endOfDirectory(buffer) {
  const lowest = Math.max(0, buffer.length - LONGEST_TAIL);
  for (let at = buffer.length - END_RECORD_SIZE; at >= lowest; at -= 1) {
    if (buffer.readUInt32LE(at) === END_OF_DIRECTORY) return at;
  }
  throw new Error('no end of central directory record');
}

/**
 * The files of a zip archive, in central directory order: `[{ path, data }]` with `data` a Buffer.
 * Directory entries (a path ending in `/`) are left out. Throws on what it cannot read.
 */
export function readZip(buffer) {
  if (buffer.length < END_RECORD_SIZE) throw new Error('too short to be a zip archive');
  const end = endOfDirectory(buffer);
  const count = buffer.readUInt16LE(end + 10);
  const size = buffer.readUInt32LE(end + 12);
  const offset = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new Error('zip64 archives are not supported');
  }
  if (offset + size > end) throw new Error('the central directory lies outside the archive');
  const files = [];
  let at = offset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== DIRECTORY_ENTRY) {
      throw new Error(`central directory entry ${index + 1} is malformed`);
    }
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const expected = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const path = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;
    if (path.endsWith('/')) continue;
    if (flags & 0x1) throw new Error(`${path} is encrypted`);
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL_HEADER) {
      throw new Error(`${path} has no local file header`);
    }
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const stored = buffer.subarray(start, start + compressed);
    if (stored.length !== compressed) throw new Error(`${path} is cut short`);
    let data;
    if (method === 0) data = stored;
    else if (method === 8) data = inflateRawSync(stored);
    else throw new Error(`${path} uses compression method ${method}`);
    if (data.length !== expected) throw new Error(`${path} does not have its declared size`);
    files.push({ path, data });
  }
  return files;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A zip archive of `files` (`[{ path, data, store? }]`, data a Buffer or a string): deflated, or
 * stored when `store` is set. For tests and fixtures; `readZip` reads it back.
 */
export function writeZip(files) {
  const locals = [];
  const entries = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.data);
    const name = Buffer.from(file.path, 'utf8');
    const method = file.store ? 0 : 8;
    const body = method === 0 ? data : deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(DIRECTORY_ENTRY, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    entries.push(entry, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(END_RECORD_SIZE);
  end.writeUInt32LE(END_OF_DIRECTORY, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
