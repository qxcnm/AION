'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const { parse, MAX_BYTES, MAX_OPS } = require('./parse.cjs');
const { batch } = require('./batch.cjs');
const { toRecords, inspectRecords } = require('./records.cjs');

const MAGIC = Buffer.from('AION');
const VERSION = 1;
const HEADER = 6, WIDTH = 5, CHECKSUM = 4;
const MAX_IR_BYTES = HEADER + WIDTH * MAX_OPS + CHECKSUM;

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

// Structural decoding only. Every consumer must still validate the instruction semantics.
function decodeIR(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < HEADER + CHECKSUM || bytes.length > MAX_IR_BYTES) {
    throw new SyntaxError('invalid IR size');
  }
  if (!MAGIC.equals(bytes.subarray(0, 4))) throw new SyntaxError('invalid IR magic');
  if (bytes[4] !== VERSION) throw new SyntaxError('unsupported IR version');
  const count = bytes[5];
  if (!count || count > MAX_OPS) throw new SyntaxError('expected 1..64 IR records');
  const end = HEADER + count * WIDTH;
  if (bytes.length !== end + CHECKSUM) throw new SyntaxError('IR length mismatch');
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

function convert(input) {
  const size = input[0].length;
  const expected = size === 2 ? WIDTH : 2;
  const requests = input.map((record, i) => [...record, ...Array(WIDTH - size).fill(0), size, i]);
  const { rows } = batch(codecSource(), JSON.stringify(requests));
  if (rows.length !== input.length) throw new Error('IR codec: wrong row count');
  return rows.map(({ state, result }, i) => {
    const id = input[i][0];
    if (state[0] !== id || state[5] !== size || state[6] !== i || state[7] !== result) {
      throw new Error(`row ${i + 1}: IR codec response mismatch`);
    }
    if (id < 1 || id > 12) {
      if (result !== 0) throw new Error(`row ${i + 1}: IR codec accepted invalid operation`);
      throw Object.assign(new SyntaxError(`row ${i + 1}: invalid instruction`), { row: i + 1 });
    }
    const output = state.slice(0, expected);
    if (result !== expected || (expected === WIDTH && output.some(value => value > 255))) {
      throw new Error(`row ${i + 1}: invalid IR codec output`);
    }
    return output;
  });
}

function packNative(source) {
  const records = toRecords(parse(source));
  const bytes = frame(Buffer.from(convert(records).flat()));
  if (!bytes.equals(packIR(source))) throw new Error('native IR differs from host');
  return bytes;
}

function unpackNative(bytes) {
  const reference = decodeIR(bytes);
  const input = reference.map((_, i) => {
    const start = HEADER + i * WIDTH;
    return [...bytes.subarray(start, start + WIDTH)];
  });
  const records = convert(input);
  for (const [i, [id, value]] of records.entries()) {
    if (id !== reference[i][0] || value !== reference[i][1]) throw new Error(`row ${i + 1}: decoded IR differs from host`);
  }
  return report(bytes, records);
}

module.exports = { packIR, decodeIR, unpackIR, packNative, unpackNative, MAX_IR_BYTES };
