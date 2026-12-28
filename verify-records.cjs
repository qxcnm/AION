'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { buildBatch, compileStep } = require('./seed.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const validator = fixture('validate-record');
const reference = buildBatch(validator).image;
const spawn = processes.spawnSync;
let calls = 0, fault;
mock.method(processes, 'spawnSync', (file, args, options) => {
  assert.deepEqual(fs.readFileSync(file), reference);
  assert.equal(options.timeout, 2000);
  ++calls;
  const child = spawn(file, args, options);
  if (fault === 'target') child.stdout[36 + 20] ^= 1;
  if (fault === 'decision') {
    child.stdout[36] ^= 1;
    child.stdout[36 + 24] ^= 1;
  }
  return child;
});
const { batch } = require('./batch.cjs');
const { validateRecords } = require('./records.cjs');

function valid([op, arg, pc, count]) {
  if (count < 1 || count > 64 || pc >= count) return false;
  if (!pc) return op === 1;
  if (op >= 2 && op <= 5 || op === 10) return true;
  if (op >= 6 && op <= 8) return arg < 8;
  if (op === 9) return arg < 32;
  return (op === 11 || op === 12) && arg > 0 && pc + arg < count;
}

const vectors = [];
for (const op of [11, 12]) {
  for (let pc = 0; pc < 64; ++pc) {
    for (let k = 0; k <= 64; ++k) vectors.push([op, k, pc, 64]);
  }
  for (let count = 1; count <= 64; ++count) {
    for (const arg of [count - 1, Math.max(0, count - 2), 4294967295]) vectors.push([op, arg, 1, count]);
  }
}
for (const op of [...Array.from({ length: 14 }, (_, i) => i), 4294967295]) {
  for (const arg of [0, 1, 7, 8, 31, 32, 2147483648, 4294967295]) {
    for (const pc of [0, 1, 63]) vectors.push([op, arg, pc, 64]);
  }
}
for (const count of [0, 1, 63, 64, 65, 4294967295]) {
  for (const pc of [0, 1, 63, 64, 4294967295]) vectors.push([pc ? 2 : 1, 0, pc, count]);
}
for (let i = 0; i < vectors.length; i += 256) {
  const chunk = vectors.slice(i, i + 256);
  const { rows } = batch(validator, JSON.stringify(chunk));
  for (const [j, input] of chunk.entries()) {
    const { result, state } = rows[j];
    assert.equal(result === 0, valid(input), `op,arg,pc,count=${input}`);
    assert.equal(result, state[5]);
    if (valid(input)) assert.equal(state[4], input[0] >= 11 ? input[2] + 1 + input[1] : 0);
  }
}
console.log(`PASS ${vectors.length} independent checks including 8320 branch cases at length 64`);

calls = 0;
for (const input of ['[]', '{}', '[[]]', '[[1]]', '[[1,0,0]]', '[[1,1.5]]', '[[1,1e2]]', '[[1,-1]]',
  '[[1,4294967296]]', '[["1",0]]', '[[1,0],null]', ' '.repeat(2049), JSON.stringify(Array(65).fill([1, 0]))]) {
  assert.throws(() => validateRecords(input), SyntaxError);
}
assert.equal(calls, 0);
for (const invalid of [[[0, 1]], [[13, 0]], [[2, 0]], [[1, 0], [1, 0]], [[1, 0], [9, 32]],
  [[1, 0], [11, 1], [7, 8]], [[1, 0], [11, 0]], [[1, 0], [12, 4294967295]]]) {
  assert.throws(() => validateRecords(JSON.stringify(invalid)), SyntaxError);
}
assert.equal(calls, 8);
fault = 'target';
assert.throws(() => validateRecords('[[1,0],[11,1],[2,5]]'), /branch target disagreement/);
fault = 'decision';
assert.throws(() => validateRecords('[[1,0],[7,8]]'), /validator disagreement/);
mock.restoreAll();
console.log('PASS malformed inputs launch nothing, semantic checks run only the validator, two injected faults rejected');

function cli(action, input, status = 0, args = []) {
  const child = spawn(process.execPath, ['aion.cjs', action, ...args], {
    cwd: __dirname, input, encoding: 'utf8', timeout: 80000, windowsHide: true, killSignal: 'SIGKILL',
    env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  return reply;
}

const files = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible',
  'encode-imm', 'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record'];
let textBytes = 0, recordBytes = 0;
for (const name of files) {
  const source = fixture(name);
  const { records, expanded } = cli('check', source);
  const payload = JSON.stringify(records);
  const reply = cli('records', payload);
  assert.deepEqual(reply.expanded, expanded);
  assert.deepEqual(compileStep(reply.expanded.join('\n')), compileStep(source));
  const branches = [];
  for (const [i, [id, k]] of records.entries()) {
    if (id === 11 || id === 12) branches.push({ instruction: i + 1, target: i + k + 2 });
  }
  assert.deepEqual(reply.branches, branches);
  textBytes += expanded.join('\n').length;
  recordBytes += payload.length;
}
console.log(`PASS ${files.length} source round trips; expanded ASCII=${textBytes} bytes, JSON pairs=${recordBytes} bytes`);
const bad = cli('records', '[[1,0],[11,1],[7,8]]', 2);
assert.equal(bad.row, 3);
assert.equal(bad.branches, undefined);
assert.equal(bad.expanded, undefined);
const rebuilt = cli('rebuild-layout', validator, 0, ['[[11,62,1,64],[11,63,1,64],[13,0,2,3]]']);
assert.deepEqual(rebuilt.rows.map(row => row.result), [0, 1, 1]);
assert.equal(rebuilt.rows[0].state[4], 64);
console.log('PASS atomic CLI rejection and three-generation rebuild of the validator');
