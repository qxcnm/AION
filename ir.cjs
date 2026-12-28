'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const { parse, MAX_BYTES, MAX_OPS } = require('./parse.cjs');
const { batch } = require('./batch.cjs');
const { toRecords, inspectRecords, inspectGroups } = require('./records.cjs');
const { MAX_PROGRAMS } = require('./layout.cjs');

const MAGIC = Buffer.from('AION');
const VERSION = 1;
const HEADER = 6, WIDTH = 5, CHECKSUM = 4;
const MAX_IR_BYTES = HEADER + WIDTH * MAX_OPS + CHECKSUM;
const MAX_BATCH_BYTES = 1 + MAX_PROGRAMS * MAX_IR_BYTES;

function frame(payload) {
  const bytes = Buffer.alloc(HEADER + payload.length + CHECKSUM);
  MAGIC.copy(bytes);
  bytes[4] = VERSION;
  bytes[5] = payload.length / WIDTH;
  payload.copy(bytes, HEADER);
  const end = HEADER + payload.length;
  bytes.writeUInt32LE(crc32(bytes.subarray(0, end)), end);
  return bytes;
}

function packIR(source) {
  const records = toRecords(parse(source));
  const payload = Buffer.alloc(WIDTH * records.length);
  let pos = 0;
  for (const [id, value] of records) {
    payload[pos++] = id;
    pos = payload.writeUInt32LE(value, pos);
  }
  return frame(payload);
}

function frameSize(bytes) {
  if (bytes.length < HEADER + CHECKSUM) throw new SyntaxError('invalid IR size');
  if (!MAGIC.equals(bytes.subarray(0, 4))) throw new SyntaxError('invalid IR magic');
  if (bytes[4] !== VERSION) throw new SyntaxError('unsupported IR version');
  const count = bytes[5];
  if (!count || count > MAX_OPS) throw new SyntaxError('expected 1..64 IR records');
  return HEADER + count * WIDTH + CHECKSUM;
}

// Structural decoding only. Every consumer must still validate the instruction semantics.
function decodeIR(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_IR_BYTES) throw new SyntaxError('invalid IR size');
  if (bytes.length !== frameSize(bytes)) throw new SyntaxError('IR length mismatch');
  const end = bytes.length - CHECKSUM;
  if (crc32(bytes.subarray(0, end)) !== bytes.readUInt32LE(end)) throw new SyntaxError('IR checksum mismatch');
  const records = [];
  for (let pos = HEADER; pos < end; pos += WIDTH) {
    records.push([bytes[pos], bytes.readUInt32LE(pos + 1)]);
  }
  return records;
}

function report(bytes, records) {
  return { ...inspectRecords(records), version: VERSION, bytes: bytes.length, records };
}

function unpackIR(bytes) {
  return report(bytes, decodeIR(bytes));
}

function codecSource() {
  const file = path.join(__dirname, 'ir-codec.aion');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('invalid IR codec');
  return fs.readFileSync(file, 'latin1');
}

function mapPrograms(items, fn) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_PROGRAMS) {
    throw new SyntaxError('expected 1..3 IR programs');
  }
  return Array.from(items, (item, index) => {
    try {
      return fn(item, index);
    } catch (error) {
      error.program = index + 1;
      throw error;
    }
  });
}

function seedCodec(input) {
  return batch(codecSource(), input).rows;
}

function convert(groups, size, runCodec) {
  const expected = size === 2 ? WIDTH : 2;
  const padding = Array(WIDTH - size).fill(0);
  const requests = groups.flatMap((group, p) => group.map((record, i) =>
    [...record, ...padding, size, p * MAX_OPS + i]));
  const rows = runCodec(JSON.stringify(requests));
  if (rows.length !== requests.length) throw new Error('IR codec: wrong row count');
  let cursor = 0;
  return mapPrograms(groups, (group, p) => group.map(([id], i) => {
    const { state, result } = rows[cursor++];
    const row = i + 1;
    if (state[0] !== id || state[5] !== size || state[6] !== p * MAX_OPS + i || state[7] !== result) {
      throw Object.assign(new Error(`row ${row}: IR codec response mismatch`), { row });
    }
    if (id < 1 || id > 12) {
      if (result !== 0) throw new Error(`row ${row}: IR codec accepted invalid operation`);
      throw Object.assign(new SyntaxError(`row ${row}: invalid instruction`), { row });
    }
    const output = state.slice(0, expected);
    if (result !== expected || (expected === WIDTH && output.some(value => value > 255))) {
      throw Object.assign(new Error(`row ${row}: invalid IR codec output`), { row });
    }
    return output;
  }));
}

function encodeMany(sources, runCodec) {
  const groups = mapPrograms(sources, source => toRecords(parse(source)));
  return mapPrograms(convert(groups, 2, runCodec), (group, p) => {
    const bytes = frame(Buffer.from(group.flat()));
    if (!bytes.equals(packIR(sources[p]))) throw new Error('native IR differs from host');
    return bytes;
  });
}

function decodeMany(frames, runCodec) {
  const reference = mapPrograms(frames, decodeIR);
  const inputs = reference.map((group, p) => group.map((_, i) => {
    const start = HEADER + i * WIDTH;
    return [...frames[p].subarray(start, start + WIDTH)];
  }));
  return mapPrograms(convert(inputs, WIDTH, runCodec), (records, p) => {
    for (const [i, [id, value]] of records.entries()) {
      if (id !== reference[p][i][0] || value !== reference[p][i][1]) {
        throw Object.assign(new Error(`row ${i + 1}: decoded IR differs from host`), { row: i + 1 });
      }
    }
    return records;
  });
}

function roundTripRecords(sources, runCodec) {
  return decodeMany(encodeMany(sources, runCodec), runCodec);
}

function packMany(sources) {
  return encodeMany(sources, seedCodec);
}

function unpackMany(frames) {
  const groups = decodeMany(frames, seedCodec);
  return inspectGroups(groups).map((result, p) => ({
    ...result, version: VERSION, bytes: frames[p].length, records: groups[p],
  }));
}

function packNative(source) {
  return packMany([source])[0];
}

function unpackNative(bytes) {
  return unpackMany([bytes])[0];
}

function packStream(sources) {
  const frames = packMany(sources);
  return Buffer.concat([Buffer.from([frames.length]), ...frames]);
}

function unpackStream(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BATCH_BYTES) throw new SyntaxError('invalid IR batch size');
  if (bytes[0] < 1 || bytes[0] > MAX_PROGRAMS) throw new SyntaxError('expected 1..3 IR programs');
  const frames = [];
  let pos = 1;
  for (let program = 1; program <= bytes[0]; ++program) {
    try {
      const end = pos + frameSize(bytes.subarray(pos));
      if (end > bytes.length) throw new SyntaxError('truncated IR frame');
      frames.push(bytes.subarray(pos, end));
      pos = end;
    } catch (error) {
      error.program = program;
      throw error;
    }
  }
  if (pos !== bytes.length) throw new SyntaxError('trailing IR data');
  return unpackMany(frames);
}

module.exports = {
  packIR, decodeIR, unpackIR, packNative, unpackNative, packMany, unpackMany,
  packStream, unpackStream, codecSource, roundTripRecords, MAX_IR_BYTES, MAX_BATCH_BYTES,
};
