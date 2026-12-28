'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse, MAX_BYTES } = require('./parse.cjs');
const { compileStep } = require('./seed.cjs');
const { batch } = require('./batch.cjs');
const { measureMany, MAX_PROGRAMS } = require('./layout.cjs');
const { forms, recordPrograms, toRecords, validateGroups, validatorSource } = require('./records.cjs');

const kernels = Object.freeze(['imm', 'slot', 'flow']);
const layoutKernels = Object.freeze(['width', 'scan', 'fixup']);

function kernel(name) {
  if (name === 'codec') return require('./ir.cjs').codecSource();
  if (name === 'validate') return validatorSource();
  const layout = layoutKernels.includes(name) || ['coff', 'image', 'batch'].includes(name);
  const parser = name === 'digit' || name === 'block' || name === 'cell';
  const analysis = name === 'effect' || name === 'edge';
  if (!layout && !kernels.includes(name) && !parser && !analysis) throw new Error('unknown component');
  const prefix = analysis ? 'effect' : parser ? 'parse' : layout ? 'layout' : 'encode';
  const file = path.join(__dirname, `${prefix}-${name === 'effect' ? 'slot' : name}.aion`);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`invalid encoder: ${name}`);
  return fs.readFileSync(file, 'latin1');
}

function seedRows(name, text) {
  return batch(kernel(name), text).rows;
}

function withReturn({ program, targets, ids }) {
  return {
    program: [...program, { op: 'ret', value: 0 }],
    targets: [...targets, null],
    ids: [...ids, forms.ret[1]],
  };
}

function parseSources(sources) {
  if (!Array.isArray(sources) || !sources.length || sources.length > MAX_PROGRAMS) {
    throw new SyntaxError('expected 1..3 programs');
  }
  return sources.map((source, index) => {
    try {
      if (typeof source !== 'string') throw new SyntaxError('expected AION source string');
      return parse(source);
    } catch (error) {
      error.program = index + 1;
      throw error;
    }
  });
}

function prepare(sources) {
  return parseSources(sources).map(program => {
    const targets = program.map(({ op, value }, i) =>
      op === 'skipz' || op === 'skipnz' ? i + 1 + value : null);
    return withReturn({ program, targets, ids: program.map(({ op }) => forms[op][1]) });
  });
}

function plan({ program, targets }, groups, native) {
  const offsets = [0];
  for (const { op } of program) offsets.push(offsets.at(-1) + forms[op][2]);
  const parts = Array(program.length);
  for (const [index, { op, value }] of program.entries()) {
    const [name, id, width] = forms[op];
    const target = targets[index];
    const delta = target === null ? 0 : offsets[target] - offsets[index + 1];
    const row = native ? native[index] : { width, delta };
    if (native && (row.offset !== offsets[index] || row.end !== offsets[index + 1] ||
        row.width !== width || row.delta !== delta)) {
      throw new Error(`layout mismatch at instruction ${index + 1}`);
    }
    const operand = target === null ? value : row.delta;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ parts, index, width: row.width, input: [id, operand] });
  }
  return parts;
}

function encode(prepared, encodeRows, measured) {
  const groups = new Map();
  const programs = prepared.map((item, index) => {
    if (measured && measured[index]?.length !== item.program.length) throw new Error('missing layout rows');
    return plan(item, groups, measured?.[index]);
  });
  for (const [name, jobs] of groups) {
    const rows = encodeRows(name, JSON.stringify(jobs.map(job => job.input)));
    if (rows.length !== jobs.length) throw new Error(`encoder ${name}: wrong row count`);
    for (const [i, { parts, index, width, input }] of jobs.entries()) {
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
  return programs.map(parts => ({ instructions: parts.length - 1, code: Buffer.concat(parts) }));
}

function candidates(sources, encodeRows, place) {
  const prepared = prepare(sources);
  const measured = place && prepared.map(({ ids, targets }) => place(ids, targets));
  return encode(prepared, encodeRows, measured);
}

function candidate(source) {
  return candidates([source], seedRows)[0];
}

function compare(source, { instructions, code }) {
  if (!code.equals(compileStep(source))) throw new Error('candidate differs from seed');
  return { ok: true, instructions, stepBytes: code.length, matched: true };
}

function audit(source, place) {
  return compare(source, candidates([source], seedRows, place)[0]);
}

function placeAndEncode(prepared, runRows) {
  const measured = measureMany(prepared, (name, inputs) => runRows(name, JSON.stringify(inputs)));
  const outputs = encode(prepared, runRows, measured);
  return { prepared, measured, outputs };
}

function placedCandidates(sources, runRows) {
  return placeAndEncode(prepare(sources), runRows);
}

function encodeRecords(records, runRows) {
  const programs = validateGroups(records, input => runRows('validate', input));
  return placeAndEncode(programs.map(withReturn), runRows).outputs;
}

function checkedCandidates(sources, runRows, readRecords) {
  const records = readRecords ? sources.map(readRecords) : parseSources(sources).map(toRecords);
  return encodeRecords(records, runRows);
}

function irCandidates(sources, runRows) {
  const { roundTripRecords } = require('./ir.cjs');
  const records = roundTripRecords(sources, input => runRows('codec', input));
  return encodeRecords(records, runRows);
}

function recordLayouts(text) {
  const programs = recordPrograms(text);
  const sources = programs.map(({ program }) => program.map(({ op, value }) => `${op} ${value}`).join('\n'));
  return reports(sources, placeAndEncode(programs.map(withReturn), seedRows));
}

function layouts(sources) {
  return reports(sources, placedCandidates(sources, seedRows));
}

function reports(sources, { prepared, measured, outputs }) {
  return outputs.map((output, index) => {
    const result = compare(sources[index], output);
    const { targets } = prepared[index];
    const offsets = [], widths = [], branches = [];
    for (const [i, row] of measured[index].entries()) {
      offsets.push(row.offset);
      widths.push(row.width);
      if (targets[i] !== null) branches.push({ instruction: i + 1, target: targets[i] + 1, bytes: row.delta });
    }
    return { ...result, offsets, widths, branches };
  });
}

function layout(source) {
  return layouts([source])[0];
}

module.exports = {
  audit, layout, layouts, recordLayouts, candidate, candidates, placedCandidates, checkedCandidates, irCandidates,
  kernel, kernels, layoutKernels,
};
