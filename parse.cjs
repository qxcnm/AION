'use strict';

const MAX_BYTES = 1024;
const MAX_OPS = 64;
const decimal = /^(0|[1-9][0-9]{0,9})$/;

function fail(line, message, row) {
  const where = row ? `line ${line}, row ${row}` : `line ${line}`;
  throw Object.assign(new SyntaxError(`${where}: ${message}`), { line, row });
}

function number(text, line, row) {
  if (!decimal.test(text)) fail(line, 'invalid instruction', row);
  const n = Number(text);
  if (n > 0xffffffff) fail(line, 'outside u32', row);
  return n;
}

function table(text, line) {
  const rows = text.split(',');
  if (rows.length < 2 || rows.length > 8) fail(line, 'expected 2..8 rows');
  const width = rows[0].split(' ').length;
  return rows.map((row, index) => {
    const fields = row.split(' ');
    if (width > 8 || fields.length !== width) fail(line, 'expected equal widths 1..8', index + 1);
    return fields.map(field => number(field, line, index + 1));
  });
}

function instructionError(op, value, index, count) {
  if (!op) return 'invalid instruction';
  if ((index === 0) !== (op === 'set')) return 'set required only at start';
  if ((op === 'load' || op === 'store' || op === 'plus') && value > 7) return 'expected slot 0..7';
  if (op === 'shr' && value > 31) return 'expected shift 0..31';
  if (count !== null && (op === 'skipz' || op === 'skipnz') && (!value || index + 1 + value > count)) {
    return 'invalid forward skip';
  }
  return null;
}

function parse(source) {
  if (typeof source !== 'string' || source.length > MAX_BYTES) {
    throw new SyntaxError('expected at most 1024 ASCII bytes');
  }
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length < 1 || lines.length > MAX_OPS) throw new SyntaxError('expected 1..64 instructions');
  const structured = lines.some(s => /^ *(ifz$|ifnz$|each )/.test(s));
  const program = [];

  function emit(op, value, line, row) {
    if (program.length === MAX_OPS) fail(line, 'expanded program exceeds 64 instructions', row);
    const error = instructionError(op, value, program.length, structured ? null : lines.length);
    if (error) fail(line, error, row);
    program.push({ op, value });
  }

  function block(start, args, row) {
    const before = program.length;
    for (let i = start; i < lines.length; ++i) {
      const line = i + 1;
      const text = structured ? lines[i].replace(/^ +/, '') : lines[i];
      if (text === 'end') {
        if (!start) fail(line, 'unexpected end');
        if (program.length === before) fail(line, 'empty block', row);
        return i;
      }
      if (text === 'ifz' || text === 'ifnz') {
        const branch = program.length;
        emit(text === 'ifz' ? 'skipnz' : 'skipz', 0, line, row);
        i = block(line, args, row);
        program[branch].value = program.length - branch - 1;
        continue;
      }
      if (text.startsWith('each ')) {
        if (!program.length) fail(line, 'set required only at start');
        if (args) fail(line, 'nested each', row);
        const rows = table(text.slice(5), line);
        for (const [index, fields] of rows.entries()) i = block(line, fields, index + 1);
        continue;
      }
      const match = /^(set|add|sub|mul|and|shr|gt|load|store|plus|skipz|skipnz) (\$[0-7]|[0-9]+)$/.exec(text);
      if (!match) fail(line, 'invalid instruction', row);
      const [, op, field] = match;
      const value = field[0] === '$' ? args?.[Number(field[1])] : number(field, line, row);
      if (value === undefined) fail(line, 'unknown column', row);
      if (structured && (op === 'skipz' || op === 'skipnz')) fail(line, 'explicit skip in structured program');
      emit(op, value, line, row);
    }
    if (start) fail(start, 'missing end', row);
  }

  block(0);
  return program;
}

module.exports = { parse, instructionError, MAX_BYTES, MAX_OPS };
