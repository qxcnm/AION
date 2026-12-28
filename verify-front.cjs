'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build } = require('./build-check.cjs');
const { inspect, checkImage, pipe } = require('./verify-check.cjs');
const { compileStep, compile } = require('./seed.cjs');
const { kernel } = require('./audit.cjs');
const { parse } = require('./parse.cjs');
const { batch } = require('./batch.cjs');
const { link } = require('./native.cjs');
const { packIR } = require('./ir.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };
const options = { env, timeout: 8000, windowsHide: true, killSignal: 'SIGKILL' };

function invoke(file, input, status = 0) {
  const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), input, maxBuffer: 8192 });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr.toString());
  if (!status) {
    assert.equal(child.stderr.length, 0);
    return child.stdout;
  }
  assert.equal(child.stdout.length, 0);
  const error = JSON.parse(child.stderr);
  assert.equal(error.ok, false);
  return error;
}

function checkDigits() {
  const digit = fixture('parse-digit');
  const prefixes = [0, 1, 123, 429496728, 429496729, 429496730, 4294967295];
  for (const n of prefixes) {
    const inputs = Array.from({ length: 256 }, (_, byte) => [n, byte]);
    const { rows } = batch(digit, JSON.stringify(inputs));
    for (const [byte, { state, result }] of rows.entries()) {
      const value = n * 10 + byte - 48;
      const status = byte < 48 || byte > 57 ? 1 : value > 0xffffffff ? 2 : 0;
      assert.equal(result, status);
      assert.deepEqual(state.slice(0, 4), [n, byte, status ? 0 : value, status]);
    }
  }
  console.log(`PASS ${prefixes.length * 256} decimal transitions`);
}

function checkBlockKernel() {
  const block = fixture('parse-block');
  const vectors = [];
  for (let begin = 0; begin < 64; ++begin) {
    for (let end = 0; end <= 64; ++end) {
      for (const mode of [0, 1]) vectors.push([begin, end, mode]);
    }
  }
  vectors.push([1, 3, 2], [1, 65, 0], [1, 4294967295, 1], [4294967295, 3, 0]);
  for (let i = 0; i < vectors.length; i += 256) {
    const input = vectors.slice(i, i + 256);
    const { rows } = batch(block, JSON.stringify(input));
    for (const [j, [begin, end, mode]] of input.entries()) {
      const ok = begin >= 1 && end > begin + 1 && end <= 64 && mode <= 1;
      const skip = ok ? end - begin - 1 : 0;
      assert.equal(rows[j].result, skip);
      assert.deepEqual(rows[j].state.slice(0, 5), [begin, end, mode, ok ? 12 - mode : 0, skip]);
    }
  }
  console.log(`PASS ${vectors.length} block indices and directions`);
}

function checkFaults(dir) {
  const file = path.join(dir, 'fault.exe');
  const names = ['digit', 'codec', 'validate', 'block', 'cell'];
  const faults = [['digit'], ['codec'], ['validate'], ['cell', 'set 1\nstore 4'], ['block', 'set 11\nstore 3\nsub 10\nstore 4'],
    ['block', 'set 12\nstore 3\nsub 10\nstore 4']];
  for (const [fault, replacement = 'set 1'] of faults) {
    let assembly = '.text\n';
    for (const name of names) {
      const code = compileStep(name === fault ? replacement : kernel(name));
      assembly += `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }
    try {
      link(dir, 'check-ir.c', 'fault.exe', assembly, ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_PACK']);
      const source = fault === 'block' ? 'set 7\nifz\nadd 1\nend'
        : fault === 'cell' ? 'set 1\neach 3,4\nadd $0\nend' : 'set 7';
      const reply = invoke(file, source, 1);
      assert.match(reply.error, /disagreement/);
      if (fault === 'cell') assert.deepEqual([reply.line, reply.row, reply.column], [3, 2, 1]);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
  console.log('PASS faulty digit, codec, validator, cell, block direction and length produce no IR');
}

function runVerified(file, source, image, expected) {
  checkImage(source, image);
  fs.writeFileSync(file, image, { flag: 'wx' });
  try {
    assert.deepEqual(fs.readFileSync(file), compile(source));
    const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), stdio: 'ignore', timeout: 2000 });
    if (child.error) throw child.error;
    assert.equal(child.signal, null);
    assert.ok(Number.isInteger(child.status));
    assert.equal(child.status >>> 0, expected);
  } finally {
    fs.unlinkSync(file);
  }
}

function checkBlocks(front, compiler) {
  const nested = fixture('nested');
  const deepest = 'set 1\n' + 'ifnz\n'.repeat(31) + 'add 6\n' + 'end\n'.repeat(31);
  const longest = 'set 7\nifz\n' + 'add 1\n'.repeat(61) + 'end';
  const examples = [
    [nested, 25], [nested.replace('set 8', 'set 7'), 8], [nested.replace('set 8', 'set 4'), 5],
    ['set 1\nifz\nadd 2\nend', 1], ['set 0\nifz\nadd 9\nend\nifnz\nsub 4\nend', 5],
    ['  set 0\r\n ifz\r\n  add 1\r\n end\r\n', 1], [deepest, 7], [longest, 7],
  ];
  assert.deepEqual(parse(nested).filter(op => op.op.startsWith('skip')), [
    { op: 'skipz', value: 6 }, { op: 'skipnz', value: 3 },
  ]);
  for (const [source, expected] of examples) {
    const ir = invoke(front, source);
    assert.deepEqual(ir, packIR(source));
    runVerified(path.join(path.dirname(front), 'nested.exe'), source, invoke(compiler, ir), expected);
  }
  for (let depth = 1; depth <= 31; ++depth) {
    const source = 'set 0\n' + 'ifz\n'.repeat(depth) + 'mul 2\n' + 'end\n'.repeat(depth);
    assert.deepEqual(invoke(front, source), packIR(source));
  }
  const errors = [
    ['ifz\nadd 1\nend', 1], ['set 0\nend', 2], ['set 0\nifz\nend', 3],
    ['set 0\nifnz\nadd 1', 2], ['set 1\nifnz\nifz\nadd 1', 3],
    ['set 0\nifz\nifnz\nend\nend', 4], ['set 0\nifz\nadd 1\nend\nend', 5],
    ['set 0\nifnz\nadd 1\nend\nload 8', 5], ['set 0\nifnz\nadd 1\nend\nifz\nstore 8\nend', 6],
    ['set 0\nskipz 1\nifnz\nadd 1\nend', 2], ['set 1\nifz\nskipnz 1\nadd 1\nend', 3],
    ['set 1\nifnz\nadd 1\nend\nset 2', 5], ['set 0\nifnz\n\tadd 2\nend', 3],
    ['set 0\nifz\nadd 1\nend\nshr 32', 5],
  ];
  for (const [source, line] of errors) {
    assert.throws(() => parse(source), { name: 'SyntaxError', line });
    assert.equal(invoke(front, source, 2).line, line);
  }
  assert.equal(invoke(front, deepest + 'end\n', 2).ok, false);
  console.log(`PASS ${examples.length} native branch executions, depths 1..31 and ${errors.length} line diagnostics`);
}

function checkCellKernel() {
  const cell = fixture('parse-cell');
  const vectors = [];
  for (let rows = 2; rows <= 8; ++rows) {
    for (let width = 1; width <= 8; ++width) {
      for (let r = 0; r <= 8; ++r) {
        for (let c = 0; c <= 8; ++c) vectors.push([r, c, rows, width]);
      }
    }
  }
  vectors.push([0, 0, 1, 1], [0, 0, 9, 8], [0, 0, 2, 0], [0, 0, 8, 9],
    [4294967295, 0, 8, 8], [0, 4294967295, 8, 8], [0, 0, 4294967295, 8], [0, 0, 8, 4294967295]);
  for (let i = 0; i < vectors.length; i += 256) {
    const inputs = vectors.slice(i, i + 256);
    const { rows } = batch(cell, JSON.stringify(inputs));
    for (const [j, [r, c, h, w]] of inputs.entries()) {
      const valid = h >= 2 && h <= 8 && w >= 1 && w <= 8 && r < h && c < w;
      const index = valid ? r * 8 + c + 1 : 0;
      assert.equal(rows[j].result, index);
      assert.deepEqual(rows[j].state.slice(0, 5), [r, c, h, w, index]);
    }
  }
  console.log(`PASS ${vectors.length} table cell selections and invalid dimensions`);
}

function checkTables(front, compiler) {
  const full = Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (_, c) => r * 8 + c + 1).join(' ')).join(',');
  const longest = 'set 0\nifz\n  each 1,2\n' + '    add $0\n'.repeat(31) + '  end\nend';
  const examples = [
    [fixture('select-sum'), 16], ['set 1\neach 1,2\nadd $0\nend', 4],
    [`set 0\neach ${full}\nadd $7\nend`, 288],
    ['set 0\neach 1,2,3,4,5,6,7\n' + 'add $0\n'.repeat(9) + 'end', 252],
    [longest, 93], [longest.replace('set 0', 'set 7'), 7],
    ['set 1\neach 2 3,4 5\nadd $0\nmul $1\nend\neach 1,2\nsub $0\nend', 62],
    ['set 0\neach 4294967295,2\nadd $0\nend', 1],
  ];
  assert.deepEqual(parse(longest)[1], { op: 'skipnz', value: 62 });
  for (const [source, expected] of examples) {
    const ir = invoke(front, source);
    assert.deepEqual(ir, packIR(source));
    runVerified(path.join(path.dirname(front), 'table.exe'), source, invoke(compiler, ir), expected);
  }
  const invalid = [
    ['each 1,2\nadd $0\nend', 1], ['set 0\neach 1\nadd $0\nend', 2],
    ['set 0\neach 1,2,3,4,5,6,7,8,9\nadd $0\nend', 2],
    ['set 0\neach 1 2,3\nadd $0\nend', 2, 2],
    ['set 0\neach 1 2 3 4 5 6 7 8 9,0\nadd 1\nend', 2, 1],
    ['set 0\neach 1 2,3 4294967296\nadd $0\nend', 2, 2, 2],
    ['set 0\neach 1,02\nadd $0\nend', 2, 2, 1],
    ['set 0\neach 1,2\nend', 3, 1], ['set 0\neach 1,2\nadd $0', 2, 1],
    ['set 0\neach 1,2\neach 3,4\nadd $0\nend\nend', 3, 1],
    ['set 0\neach 1,2\nadd $1\nend', 3, 1, 2], ['set 0\nload $0', 2, undefined, 1],
    ['set 1\nifz\neach 2 3,4 8\nstore $1\nend\nend', 4, 2, 2],
    ['set 1\neach 0,31,32\nshr $0\nend', 3, 3, 1],
    ['set 1\neach 0,1\nskipz 1\nadd 1\nend', 3, 1],
    ['set 1\neach 0,1\nadd $0\nend\nload 8', 5],
    ['set 1\neach 1,2,3,4,5,6,7,8\n' + 'add $0\n'.repeat(8) + 'end', 10, 8],
  ];
  for (const [source, line, row, column] of invalid) {
    assert.throws(() => parse(source), SyntaxError);
    const reply = invoke(front, source, 2);
    assert.deepEqual([reply.line, reply.row, reply.column], [line, row, column], source);
  }
  console.log(`PASS ${examples.length} verified table executions and ${invalid.length} indexed rejections`);
}

async function verify() {
  checkDigits();
  checkBlockKernel();
  checkCellKernel();
  const tools = [];
  try {
    tools.push(build('pack'));
    tools.push(build('compile'));
    const [front, compiler] = tools;
    for (const file of tools) inspect(file);
    const dir = path.dirname(front);
    const names = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible', 'encode-imm',
      'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record', 'ir-codec',
      'parse-digit', 'parse-block', 'nested', 'parse-cell', 'select-sum', 'layout-coff', 'layout-image', 'layout-batch', 'effect-slot', 'effect-edge'];
    for (const name of names) {
      const source = fixture(name);
      const flat = parse(source).map(({ op, value }) => `${op} ${value}`).join('\n');
      const bytes = invoke(front, flat);
      assert.deepEqual(bytes, packIR(source));
      const direct = invoke(front, source);
      assert.deepEqual(direct, bytes);
      assert.deepEqual(invoke(front, source.replace(/\r?\n/g, '\r\n')), direct);
      assert.deepEqual(invoke(front, flat.replaceAll('\n', '\r\n') + '\r\n'), bytes);
      assert.deepEqual(invoke(compiler, direct), compile(source));
    }
    console.log(`PASS ${names.length} original and flattened fixtures: LF/CRLF IR and complete PE match`);

    const full = 'set 4294967295\r\n' + 'mul 4294967295\r\n'.repeat(63);
    assert.equal(full.length, 1024);
    const examples = [
      [fixture('baseline'), 32], [fixture('candidate'), 22], [fixture('branch'), 28], [full, 1],
      ['set 4294967295', 4294967295], ['set 2147483648\nshr 31', 1],
      ['set 3\nstore 7\nadd 99\nload 7\nplus 7\nand 255', 6],
      ['set 123\nskipnz 62\n' + 'gt 1\n'.repeat(62), 123],
    ];
    for (const [source, expected] of examples) {
      const ir = invoke(front, source);
      assert.deepEqual(ir, packIR(source));
      runVerified(path.join(dir, 'result.exe'), source, invoke(compiler, ir), expected);
    }
    console.log(`PASS ${examples.length} verified native executions including 1024-byte input and u32 maximum`);

    const invalid = ['', '\n', 'set 1\n\n', 'set 1\r', 'set 1\r\r\n', 'set', 'set ', 'set  1', 'set\t1', ' set 1',
      'set 01', 'set -1', 'set +1', 'set 0x10', 'set 1\0', 'set 1 ', 'set 4294967296', 'set 99999999999',
      'add 1', 'set 1\nset 2', 'set 1\nload 8', 'set 1\nshr 32', 'set 1\nskipz 0', 'set 1\nskipnz 1',
      'set 1\nskipnz 4294967295', 'set 1\nskipz 1\nstore 8', 'set 1\nplus 8', 'set 1\nadd 0\nend',
      'set 1\n' + 'add 0\n'.repeat(64), full + ' ', fixture('invalid'), 'set １'];
    for (const input of invalid) {
      assert.throws(() => parse(input), SyntaxError);
      assert.equal(typeof invoke(front, input, 2).error, 'string');
    }
    assert.equal(invoke(front, 'set 0\nadd 4294967296', 2).line, 2);
    assert.equal(invoke(front, 'set 1\nskipnz 1\nload 8', 2).line, 3);
    console.log(`PASS ${invalid.length} malformed sources and line diagnostics`);
    checkBlocks(front, compiler);
    checkTables(front, compiler);
    checkFaults(dir);
    await pipe(front, Buffer.from(full), packIR(full), true);
    await pipe(front, null, null, true);
    console.log('PASS fragmented input and timeout');
  } finally {
    for (const file of tools) {
      fs.unlinkSync(file);
      fs.rmdirSync(path.dirname(file));
    }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
