'use strict';

const { crc32 } = require('node:zlib');
const { parse, MAX_OPS } = require('./parse.cjs');
const { toRecords, inspectRecords } = require('./records.cjs');

const MAGIC = Buffer.from('AION');
const VERSION = 1;
const HEADER = 6, WIDTH = 5, CHECKSUM = 4;
const MAX_IR_BYTES = HEADER + WIDTH * MAX_OPS + CHECKSUM;

function packIR(source) {
  const records = toRecords(parse(source));
  const bytes = Buffer.alloc(HEADER + WIDTH * records.length + CHECKSUM);
  MAGIC.copy(bytes);
  bytes[4] = VERSION;
  bytes[5] = records.length;
  let pos = HEADER;
  for (const [id, value] of records) {
    bytes[pos++] = id;
    pos = bytes.writeUInt32LE(value, pos);
  }
  bytes.writeUInt32LE(crc32(bytes.subarray(0, pos)), pos);
  return bytes;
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

function unpackIR(bytes) {
  const records = decodeIR(bytes);
  return { ...inspectRecords(records), version: VERSION, bytes: bytes.length, records };
}

module.exports = { packIR, decodeIR, unpackIR, MAX_IR_BYTES };
