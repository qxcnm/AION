'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MAX_BYTES, MAX_OPS, instructionError } = require('./parse.cjs');
const { batch } = require('./batch.cjs');
const { MAX_PROGRAMS } = require('./layout.cjs');

// [kernel, operation ID, encoded length]
const forms = {
  set: ['imm', 1, 5], add: ['imm', 2, 5], sub: ['imm', 3, 5], and: ['imm', 4, 5], mul: ['imm', 5, 6],
  load: ['slot', 6, 3], store: ['slot', 7, 3], plus: ['slot', 8, 3], shr: ['slot', 9, 3],
  gt: ['flow', 10, 11], skipz: ['flow', 11, 8], skipnz: ['flow', 12, 8], ret: ['flow', 13, 1],
};
const names = new Map(Object.entries(forms).filter(([op]) => op !== 'ret').map(([op, form]) => [form[1], op]));
const MAX_RECORD_BYTES = 2048;
const MAX_GROUP_BYTES = 4096;

function toRecords(program) {
  return program.map(({ op, value }) => [forms[op][1], value]);
}

function readJSON(text, limit) {
  if (typeof text !== 'string' || text.length > limit || /[^\[\]0-9, \r\n\t]/.test(text)) {
    throw new SyntaxError('expected JSON pairs of unsigned decimal integers');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new SyntaxError('invalid JSON records');
  }
}

function inputsFor(records, program) {
  if (!Array.isArray(records) || records.length < 1 || records.length > MAX_OPS) {
    throw Object.assign(new SyntaxError('expected 1..64 records'), { program });
  }
  return records.map((record, i) => {
    if (!Array.isArray(record) || record.length !== 2 ||
        !record.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) {
      throw Object.assign(new SyntaxError(`row ${i + 1}: expected [u32, u32]`), { program, row: i + 1 });
    }
    // Slot 7 identifies the program even when two records have identical data and positions.
    return [...record, i, records.length, 0, 0, 0, program];
  });
}

function validatorSource() {
  const file = path.join(__dirname, 'validate-record.aion');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('invalid record validator');
  return fs.readFileSync(file, 'latin1');
}

function seedValidator(input) {
  return batch(validatorSource(), input).rows;
}

function validateGroups(groups, runValidator) {
  if (!Array.isArray(groups) || !groups.length || groups.length > MAX_PROGRAMS) {
    throw new SyntaxError('expected 1..3 record programs');
  }
  const inputs = groups.flatMap((records, i) => inputsFor(records, i + 1));
  const rows = runValidator(JSON.stringify(inputs));
  if (rows.length !== inputs.length) throw new Error('record validator: wrong row count');
  const programs = groups.map(() => ({ program: [], targets: [], ids: [] }));
  let firstError;
  for (const [i, input] of inputs.entries()) {
    const [id, value, pc, count] = input;
    const program = input[7];
    const op = names.get(id);
    const reason = instructionError(op, value, pc, count);
    const { result, state } = rows[i];
    const where = { program, row: pc + 1 };
    if (state[7] !== program || input.slice(0, 4).some((n, j) => state[j] !== n) ||
        state[5] !== result || (result === 0) !== (reason === null)) {
      throw Object.assign(new Error(`row ${pc + 1}: record validator disagreement`), where);
    }
    if (reason) {
      firstError ??= Object.assign(new SyntaxError(`row ${pc + 1}: ${reason}`), where);
      continue;
    }
    const target = op === 'skipz' || op === 'skipnz' ? pc + 1 + value : 0;
    if (state[4] !== target) throw Object.assign(new Error(`row ${pc + 1}: branch target disagreement`), where);
    const item = programs[program - 1];
    item.program.push({ op, value });
    item.ids.push(id);
    item.targets.push(state[4] || null);
  }
  if (firstError) throw firstError;
  return programs;
}

function validateRecords(text) {
  return inspectRecords(readJSON(text, MAX_RECORD_BYTES));
}

function inspectGroups(groups) {
  return validateGroups(groups, seedValidator).map(({ program, targets }) => {
    const expanded = program.map(({ op, value }) => `${op} ${value}`);
    const branches = [];
    for (const [i, target] of targets.entries()) {
      if (target !== null) branches.push({ instruction: i + 1, target: target + 1 });
    }
    return { ok: true, instructions: program.length, expanded, branches };
  });
}

function inspectRecords(records) {
  return inspectGroups([records])[0];
}

function recordPrograms(text) {
  return validateGroups(readJSON(text, MAX_GROUP_BYTES), seedValidator);
}

module.exports = {
  forms, toRecords, validateRecords, inspectRecords, inspectGroups, recordPrograms, validateGroups, validatorSource,
  MAX_RECORD_BYTES, MAX_GROUP_BYTES,
};
