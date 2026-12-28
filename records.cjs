'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MAX_BYTES, MAX_OPS, instructionError } = require('./parse.cjs');
const { batch } = require('./batch.cjs');

// [kernel, operation ID, encoded length]
const forms = {
  set: ['imm', 1, 5], add: ['imm', 2, 5], sub: ['imm', 3, 5], and: ['imm', 4, 5], mul: ['imm', 5, 6],
  load: ['slot', 6, 3], store: ['slot', 7, 3], plus: ['slot', 8, 3], shr: ['slot', 9, 3],
  gt: ['flow', 10, 11], skipz: ['flow', 11, 8], skipnz: ['flow', 12, 8], ret: ['flow', 13, 1],
};
const names = new Map(Object.entries(forms).filter(([op]) => op !== 'ret').map(([op, form]) => [form[1], op]));
const MAX_RECORD_BYTES = 2048;

function toRecords(program) {
  return program.map(({ op, value }) => [forms[op][1], value]);
}

function readRecords(text) {
  if (typeof text !== 'string' || text.length > MAX_RECORD_BYTES || /[^\[\]0-9, \r\n\t]/.test(text)) {
    throw new SyntaxError('expected JSON pairs of unsigned decimal integers');
  }
  let records;
  try {
    records = JSON.parse(text);
  } catch {
    throw new SyntaxError('invalid JSON records');
  }
  if (!Array.isArray(records) || records.length < 1 || records.length > MAX_OPS) {
    throw new SyntaxError('expected 1..64 records');
  }
  for (const [i, record] of records.entries()) {
    if (!Array.isArray(record) || record.length !== 2 ||
        !record.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) {
      throw Object.assign(new SyntaxError(`row ${i + 1}: expected [u32, u32]`), { row: i + 1 });
    }
  }
  return records;
}

function validateRecords(text) {
  const records = readRecords(text);
  const file = path.join(__dirname, 'validate-record.aion');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('invalid record validator');
  const inputs = records.map(([id, value], i) => [id, value, i, records.length]);
  const { rows } = batch(fs.readFileSync(file, 'latin1'), JSON.stringify(inputs));
  const expanded = [], branches = [];
  let firstError;
  for (const [i, [id, value]] of records.entries()) {
    const op = names.get(id);
    const reason = instructionError(op, value, i, records.length);
    const { result, state } = rows[i];
    if (inputs[i].some((n, j) => state[j] !== n) || state[5] !== result || (result === 0) !== (reason === null)) {
      throw new Error(`row ${i + 1}: record validator disagreement`);
    }
    if (reason) {
      firstError ??= Object.assign(new SyntaxError(`row ${i + 1}: ${reason}`), { row: i + 1 });
      continue;
    }
    const target = op === 'skipz' || op === 'skipnz' ? i + 1 + value : 0;
    if (state[4] !== target) throw new Error(`row ${i + 1}: branch target disagreement`);
    if (target) branches.push({ instruction: i + 1, target: state[4] + 1 });
    expanded.push(`${op} ${value}`);
  }
  if (firstError) throw firstError;
  return { ok: true, instructions: records.length, expanded, branches };
}

module.exports = { forms, toRecords, validateRecords, MAX_RECORD_BYTES };
