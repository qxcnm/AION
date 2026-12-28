'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { parse } = require('./parse.cjs');
const { packIR } = require('./ir.cjs');
const { compileStep } = require('./seed.cjs');
const { kernel } = require('./audit.cjs');
const { batch } = require('./batch.cjs');
const { link } = require('./native.cjs');

const prefix = Buffer.from('C\n');
const indices = Array.from({ length: 8 }, (_, i) => i);
const inputs = Array.from({ length: 256 }, (_, i) => indices.map(j => {
  const value = [1, 2, 31, 255, 65536, 0x80000000, 0xfffffffe, 0xffffffff][(i + j) % 8];
  return i & (1 << j) ? value : 0;
}));

function trace(program, state, report) {
  const read = new Set(), written = new Set();
  let a = 0n;
  for (let pc = 0; pc < program.length; ++pc) {
    assert.ok(!report.unreachable.includes(pc + 1), `executed excluded instruction ${pc + 1}`);
    const { op, value } = program[pc];
    const n = BigInt(value);
    if ((op === 'load' || op === 'plus') && !written.has(value)) {
      assert.ok(report.readsInput.includes(value));
      read.add(value);
    }
    switch (op) {
      case 'set': a = n; break;
      case 'add': a += n; break;
      case 'sub': a -= n; break;
      case 'mul': a *= n; break;
      case 'and': a &= n; break;
      case 'shr': a >>= n; break;
      case 'gt': a = a > n ? 1n : 0n; break;
      case 'load': a = state[value]; break;
      case 'plus': a += state[value]; break;
      case 'store':
        assert.ok(report.mayWrite.includes(value));
        if (!read.has(value)) assert.ok(report.writeFirst.includes(value));
        written.add(value);
        state[value] = a;
        break;
      case 'skipz': if (!a) pc += value; break;
      case 'skipnz': if (a) pc += value; break;
      default: assert.fail(op);
    }
    a = BigInt.asUintN(32, a);
  }
  for (const slot of report.mustWrite) assert.ok(written.has(slot));
  for (const slot of report.preserves) assert.ok(!written.has(slot));
  for (const slot of indices) {
    const known = report.exitSlots[slot];
    if (known !== null) assert.equal(Number(state[slot]), known);
  }
  return { result: Number(a), state: state.map(Number) };
}

function checkCoverage(sources, report, rows = inputs) {
  assert.equal(report.paths, 'constants');
  const programs = sources.map(parse);
  assert.equal(report.programs.length, programs.length);
  return rows.map(row => {
    const state = row.map(BigInt);
    let result;
    for (const [i, program] of programs.entries()) result = trace(program, state, report.programs[i]);
    return result;
  });
}

function verify() {
  const vectors = [];
  for (let id = 1; id <= 12; ++id) for (const known of [0, 1]) {
    for (const n of [0, 1, 2, 0x80000000, 0xffffffff]) vectors.push([id, known, n]);
  }
  const edges = batch(kernel('edge'), JSON.stringify(vectors)).rows;
  for (const [i, [id, known, n]] of vectors.entries()) {
    const result = id < 11 ? 1 : !known ? 3 : (id === 11 ? !n : n) ? 2 : 1;
    assert.deepEqual(edges[i], { result, state: [...vectors[i], result, 0, 0, 0, 0] });
  }
  console.log(`PASS ${vectors.length} branch masks with known and unknown u32 values`);

  const { prepare, tools } = require('./prepare-run.cjs');
  const { remove } = require('./verify-tools.cjs');
  const dir = prepare();
  const names = ['left.aion', 'right.aion'];
  function analyze(bytes, status = 0, file = 'aion-effects.exe') {
    const p = spawnSync(path.join(dir, file), [], { cwd: dir, input: Buffer.concat([prefix, bytes]),
      timeout: 8000, windowsHide: true, maxBuffer: 8192 });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stdout.toString());
    assert.equal(p.stderr.length, 0);
    const reply = JSON.parse(p.stdout);
    assert.equal(reply.ok, !status);
    if (status) assert.equal(reply.programs, undefined);
    return reply;
  }
  function single(source) {
    const report = analyze(packIR(source));
    const actual = batch(source, JSON.stringify(inputs)).rows;
    assert.deepEqual(actual, checkCoverage([source], report));
    return report.programs[0];
  }
  function cli(sources, mode, input = '') {
    sources.forEach((source, i) => fs.writeFileSync(path.join(dir, names[i]), source));
    const args = ['run.sh', ...mode, ...(sources.length === 2 ? ['--pair'] : []), ...names.slice(0, sources.length)];
    const p = spawnSync('bash', args, { cwd: dir, input, timeout: 30000, killSignal: 'SIGKILL' });
    if (p.error) throw p.error;
    assert.equal(p.status, 0, p.stdout.toString() + p.stderr.toString());
    assert.equal(p.stderr.length, 0);
    return JSON.parse(p.stdout);
  }
  try {
    const arithmetic = single('set 4294967295\nstore 0\nadd 1\nstore 1\nsub 1\nshr 31\nstore 2\nplus 0\nstore 3\nsub 1\nmul 3\nstore 4\ngt 2147483648\nstore 5\nload 6\nand 0\nstore 7');
    assert.deepEqual(arithmetic.exitSlots, [0xffffffff, 0, 1, 0, 0xfffffffd, 1, null, 0]);
    assert.deepEqual(single('set 0\nload 0\nmul 0\nstore 1\nload 2\ngt 4294967295\nstore 3').exitSlots,
      [null, 0, null, 0, null, null, null, null]);
    const same = 'set 0\nstore 3\nload 1\nifnz\n  and 0\n  store 3\nend\nload 3\nifnz\n  store 4\nend';
    assert.deepEqual(single(same).unreachable, [9]);
    const different = single(same.replace('and 0', 'gt 0'));
    assert.deepEqual(different.unreachable, []);
    assert.equal(different.exitSlots[3], null);
    assert.deepEqual(different.mustWrite, [3]);
    assert.deepEqual(different.mayWrite, [3, 4]);
    assert.deepEqual(single('set 1\nifnz\nstore 6\nend\nifz\nload 7\nend').mustWrite, [6]);
    const dense = 'set 0\nskipz 62\n' + 'store 1\n'.repeat(62);
    const dead = Array.from({ length: 62 }, (_, i) => i + 3);
    assert.deepEqual(single(dense).unreachable, dead);
    const maximum = Buffer.concat([Buffer.from([2]), packIR(dense), packIR(dense)]);
    assert.equal(maximum.length, 661);
    for (const p of analyze(maximum).programs) assert.deepEqual(p.unreachable, dead);
    console.log('PASS u32 arithmetic, unknowns, equal and unequal joins, instruction 64 and largest pair');

    const motion = ['ball-steer', 'ball-reflect'].map(n => fs.readFileSync(path.join(__dirname, `${n}.aion`), 'latin1'));
    const structural = cli(motion, ['--effects']);
    const refined = cli(motion, ['--constants']);
    assert.deepEqual(structural.pair.mayDiscard, [2, 3, 7]);
    assert.deepEqual(refined.pair.mayDiscard, [7]);
    assert.deepEqual(refined.pair.mustDiscard, [7]);
    assert.deepEqual(refined.programs[0].exitSlots, [null, null, null, null, 0, null, null, 0]);
    assert.deepEqual(refined.programs[1].unreachable, [10, 11, 12, 13, 14, 18, 19, 20, 21, 22]);
    assert.deepEqual(cli([motion[1]], ['--constants']).programs[0].unreachable, []);
    const states = inputs.map((row, i) => [i % 2 ? 718 : 1, i % 4 ? 359 : 0, row[2], row[3], i % 32, i % 13, row[6], row[7]]);
    const rows = cli(motion, [], JSON.stringify(states)).rows;
    assert.deepEqual(rows, checkCoverage(motion, refined, states));
    console.log('PASS 10 unreachable instructions, mayDiscard [2,3,7] -> [7], 256 native rows match concrete traces');

    const bad = packIR('set 0\nskipz 1\nstore 1');
    bad.writeUInt32LE(8, 17);
    bad.writeUInt32LE(crc32(bad.subarray(0, -4)), bad.length - 4);
    const failure = analyze(Buffer.concat([Buffer.from([2]), packIR(dense), bad]), 2);
    assert.deepEqual([failure.program, failure.row], [2, 3]);
    assert.match(failure.error, /expected slot/);
    analyze(Buffer.concat([maximum, Buffer.alloc(1)]), 2);
    analyze(prefix, 2);
    const assembly = ['codec', 'validate', 'block', 'effect', 'edge'].map(name => {
      const code = compileStep(name === 'edge' ? 'set 1\nstore 3' : kernel(name));
      return `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }).join('');
    link(dir, 'check-ir.c', 'fault.exe', '.text\n' + assembly, ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_EFFECTS']);
    assert.match(analyze(packIR(dense), 1, 'fault.exe').error, /branch effect disagreement/);
    console.log('PASS invalid unreachable store, oversized pair, bad prefix and faulty branch component rejected');
  } finally {
    remove(dir, [...tools, 'run.sh', ...names, 'fault.exe']);
  }
}

if (require.main === module) verify();
module.exports = { checkCoverage };
