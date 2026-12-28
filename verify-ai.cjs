'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compile, compileStep } = require('./seed.cjs');

function cli(action, source, state = [], status = 0) {
  const child = spawnSync(process.execPath, ['aion.cjs', action, ...state.map(String)], {
    cwd: __dirname, input: source, encoding: 'utf8', windowsHide: true, timeout: 9000, killSignal: 'SIGKILL',
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (!reply.ok) assert.equal(reply.result, undefined);
  return reply;
}

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1').replaceAll('\r\n', '\n');
}

const previous = fixture('ball-v2');
const ball = fixture('ball');
const checked = cli('check', ball);
assert.deepEqual(checked.expanded, previous.trimEnd().split('\n'));
assert.equal(checked.instructions, 62);
assert.equal(checked.stepBytes, 272);
assert.deepEqual(compileStep(ball), compileStep(previous));
assert.equal(cli('run', ball, [360, 180, 5, 4]).result, 184);
assert.equal(cli('run', ball, [585, 360, 5, 4]).result, 356);
console.log('PASS ball v2/v3: identical expansion and 272 bytes, move and rebound');

function editCounter(source, old) {
  let edits = 0;
  const changed = source.replace(/^( *)add 1$/gm, (line, indent) => {
    ++edits;
    return `${line}\n${indent}and 255`;
  }).replace(/^skipz 9$/gm, () => {
    ++edits;
    return 'skipz 10';
  });
  assert.equal(edits, old ? 4 : 1);
  return changed;
}
const edited = editCounter(ball, false);
assert.equal(cli('check', edited).instructions, 64);
assert.deepEqual(compileStep(edited), compileStep(editCounter(previous, true)));
console.log('PASS 8-bit counter edit: 4 vs 1 line edits, identical 64-op code');

const eligible = fixture('eligible');
for (const [state, expected] of [
  [[0, 0, 64, 0, 65, 0], 2],
  [[1, 0, 64, 0, 1, 0], 7],
  [[1, 1, 64, 2, 4294967295, 0], 0],
  [[62, 0, 31, 1, 10, 0, 4294967295], 5],
]) {
  assert.equal(cli('run', eligible, state).result, expected);
}
const inputs = [];
for (const [name, expected] of [['baseline', 32], ['candidate', 22], ['invalid', null]]) {
  const answer = cli('run', fixture(name), [], expected === null ? 2 : 0);
  inputs.push(answer.instructions ?? 0, Number(answer.result !== expected));
}
assert.equal(cli('run', eligible, inputs).result, 3);
console.log('PASS AION selection: 4 boundary cases and live baseline/candidate/invalid -> mask 3');

const last = 'set 0\nload 7';
assert.equal(cli('run', last, [1, 2, 3, 4, 5, 6, 7, 4294967295]).result, 4294967295);
assert.equal(cli('run', last, [1]).result, 0);
for (const state of [[-1], [0.5], [4294967296], ['01'], Array(9).fill(0)]) {
  assert.throws(() => compile(last, state), RangeError);
  cli('run', last, state, 2);
}
const bad = cli('run', 'set 0\neach 0 1,2 3,4 8\n  load $1\nend', [], 2);
assert.equal(bad.line, 3);
assert.equal(bad.row, 3);
assert.equal(cli('run', 'set 0\neach 0 1,2 3,4 5\n  load $1\nend', [0, 1, 2, 3, 4, 5]).result, 5);
cli('check', 'set 0' + ' '.repeat(1020), [], 2);
console.log('PASS inputs: 8 slots, high bit, zero fill, 5 invalid vectors, row repair and byte cap');

const rejected = [
  ['ifz\nadd 1\nend', /set required/],
  ['set 0\nifnz\nstore 8\nend', /expected slot/],
  ['set 0\nifz\nend', /empty block/],
  ['set 0\nifz\nadd 1', /missing end/],
  ['set 0\nend', /unexpected end/],
  ['set 0\nifz\nskipz 1\nadd 1\nend', /explicit skip/],
  ['set 0\nload $0', /unknown column/],
  ['set 0\neach 1,2\nadd $1\nend', /unknown column/],
  ['set 0\neach 1,2\neach 1,2\nadd 1\nend\nend', /nested each/],
  ['set 0\neach 1,2\nset $0\nend', /set required/],
  ['set 0\neach 1 2,3\nadd $0\nend', /equal widths/],
  ['set 0\neach 1,4294967296\nadd $0\nend', /outside u32/],
  ['set 0\neach 0,1,2,3,4,5,6,7,8\nadd $0\nend', /2\.\.8 rows/],
  ['set 0\neach 1,2\nend', /empty block/],
  ['set 0\neach 1,2\nadd $0\0\nend', /invalid instruction/],
  ['set 0\neach 1,2\nadd $0\nend\n' + 'add 1\n'.repeat(61), /1\.\.64/],
  ['set 0\neach 0,1,2,3,4,5,6,7\n' + 'add $0\n'.repeat(8) + 'end', /expanded program/],
];
for (const [source, message] of rejected) {
  for (const fn of [compile, compileStep]) assert.throws(() => fn(source), { name: 'SyntaxError', message });
}
console.log(`PASS ${rejected.length} rejected by both compiler paths`);
