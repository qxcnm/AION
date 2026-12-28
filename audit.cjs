'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse, MAX_BYTES } = require('./parse.cjs');
const { compileStep } = require('./seed.cjs');
const { batch } = require('./batch.cjs');

// [kernel, operation ID, encoded length]
const forms = {
  set: ['imm', 1, 5], add: ['imm', 2, 5], sub: ['imm', 3, 5], and: ['imm', 4, 5], mul: ['imm', 5, 6],
  load: ['slot', 6, 3], store: ['slot', 7, 3], plus: ['slot', 8, 3], shr: ['slot', 9, 3],
  gt: ['flow', 10, 11], skipz: ['flow', 11, 8], skipnz: ['flow', 12, 8], ret: ['flow', 13, 1],
};

function kernel(name) {
  const file = path.join(__dirname, `encode-${name}.aion`);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`invalid encoder: ${name}`);
  return fs.readFileSync(file, 'latin1');
}

function candidate(source) {
  const program = parse(source);
  program.push({ op: 'ret', value: 0 });
  const offsets = [0];
  for (const { op } of program) offsets.push(offsets.at(-1) + forms[op][2]);
  const groups = new Map();
  for (const [index, { op, value }] of program.entries()) {
    const [name, id, width] = forms[op];
    const operand = op === 'skipz' || op === 'skipnz'
      ? offsets[index + 1 + value] - offsets[index + 1] : value;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ index, width, input: [id, operand] });
  }
  const parts = Array(program.length);
  for (const [name, jobs] of groups) {
    const { rows } = batch(kernel(name), JSON.stringify(jobs.map(job => job.input)));
    for (const [i, { index, width, input }] of jobs.entries()) {
      const { result, state } = rows[i];
      if (state[0] !== input[0] || state[1] !== input[1] || state[5] !== width || result !== width) {
        throw new Error(`encoder ${name}: invalid row for instruction ${index + 1}`);
      }
      const words = Buffer.alloc(12);
      for (let j = 0; j < 3; ++j) words.writeUInt32LE(state[2 + j], j * 4);
      if (words.subarray(width).some(n => n !== 0)) throw new Error(`encoder ${name}: nonzero padding`);
      parts[index] = words.subarray(0, width);
    }
  }
  return { instructions: program.length - 1, code: Buffer.concat(parts) };
}

function audit(source) {
  const { instructions, code } = candidate(source);
  const reference = compileStep(source);
  if (!code.equals(reference)) throw new Error('candidate differs from seed');
  return { ok: true, instructions, stepBytes: code.length, matched: true };
}

module.exports = { audit, candidate };
