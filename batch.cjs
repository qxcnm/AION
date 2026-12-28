'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildBatch } = require('./seed.cjs');
const { LIMIT } = require('./batch-layout.cjs');

function pack(text) {
  if (text.length > 24576 || /[^\[\]0-9, \r\n\t]/.test(text)) {
    throw new SyntaxError('expected JSON rows of decimal u32 values within 24576 characters');
  }
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    throw new SyntaxError('invalid JSON rows');
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > LIMIT) {
    throw new SyntaxError('expected 1..256 rows');
  }
  const input = Buffer.alloc(rows.length * 32);
  rows.forEach((values, i) => {
    const row = i + 1;
    if (!Array.isArray(values) || values.length > 8) {
      throw Object.assign(new SyntaxError(`row ${row}: expected 0..8 slots`), { row });
    }
    values.forEach((value, j) => {
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
        throw Object.assign(new SyntaxError(`row ${row}, slot ${j}: expected u32`), { row });
      }
      input.writeUInt32LE(value, i * 32 + j * 4);
    });
  });
  return input;
}

function withFile(image, use) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('requires Windows x64');
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const file = path.join(dir, 'batch.exe');
  try {
    fs.writeFileSync(file, image, { flag: 'wx' });
    try {
      return use(file);
    } finally {
      fs.unlinkSync(file);
    }
  } finally {
    fs.rmdirSync(dir);
  }
}

function withBatch(source, use) {
  const { image, instructions, stepBytes } = buildBatch(source);
  return withFile(image, file => use(file, { instructions, stepBytes }));
}

function execute(file, input) {
  const child = spawnSync(file, [], {
    input, cwd: path.dirname(file), timeout: 2000, maxBuffer: LIMIT * 36,
    windowsHide: true, killSignal: 'SIGKILL',
  });
  if (child.error) throw child.error;
  const count = input.length / 32;
  if (child.status !== 0 || child.signal || child.stdout.length !== count * 36) {
    throw new Error(`native batch failed: status=${child.status}, bytes=${child.stdout.length}`);
  }
  return Array.from({ length: count }, (_, i) => ({
    result: child.stdout.readUInt32LE(i * 36),
    state: Array.from({ length: 8 }, (_, j) => child.stdout.readUInt32LE(i * 36 + 4 * (j + 1))),
  }));
}

function withVerified(source, candidate, use) {
  const { image } = buildBatch(source);
  if (!Buffer.isBuffer(candidate) || candidate.length !== image.length) throw new Error('invalid image length');
  const copy = Buffer.from(candidate);
  if (!image.equals(copy)) throw new Error('image differs from seed');
  return withFile(copy, file => {
    function run(text) {
      const input = pack(text);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size !== image.length || !image.equals(fs.readFileSync(file))) {
        throw new Error('image changed on disk');
      }
      return execute(file, input);
    }
    return use(run, file);
  });
}

function batch(source, text) {
  const input = pack(text);
  return withBatch(source, (file, info) => ({ ok: true, ...info, rows: execute(file, input) }));
}

module.exports = { batch, withBatch, withVerified, pack };
