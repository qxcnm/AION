'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');

const spawn = processes.spawnSync;
const launches = [];
let corrupt = false;
mock.method(processes, 'spawnSync', (file, args, options) => {
  assert.equal(options.timeout, 2000);
  const child = spawn(file, args, options);
  launches.push({ file, rows: options.input.length / 32 });
  if (corrupt && launches.length === 4) {
    // First instruction of program 2: flip one bit in its reported offset.
    child.stdout[51 * 36 + 28] ^= 1;
  }
  return child;
});
const { kernel, layout, layouts } = require('./audit.cjs');
const sources = ['imm', 'slot', 'flow'].map(kernel);

function counts() {
  for (const { file } of launches) assert.equal(fs.existsSync(path.dirname(file)), false);
  return launches.splice(0).map(item => item.rows);
}

let expected;
try {
  expected = sources.map(source => layout(source));
  assert.equal(counts().length, 21);
  assert.deepEqual(layouts(sources), expected);
  assert.deepEqual(counts(), [156, 21, 3, 156, 51, 77, 28]);
  assert.deepEqual(layouts(sources.toReversed()), expected.toReversed());
  assert.equal(counts().length, 7);
  assert.deepEqual(layouts([sources[1], sources[1]]), [expected[1], expected[1]]);
  assert.equal(counts().length, 7);
  console.log('PASS 3 encoder layouts: 21 -> 7 native launches, identical results, reverse order and duplicates');

  const far = 'set 1\nskipnz 62\n' + 'gt 0\n'.repeat(62);
  const dense = ['set 0'];
  for (let i = 62; i >= 1; --i) dense.push(`skipz ${i}`);
  dense.push('load 7');
  const straight = 'set 0\n' + 'add 1\n'.repeat(63);
  const full = layouts([far, dense.join('\r\n'), straight]);
  assert.deepEqual(counts(), [195, 24, 3, 195, 66, 128, 1]);
  assert.deepEqual(full.map(p => p.offsets[0]), [0, 0, 0]);
  assert.deepEqual(full.map(p => p.stepBytes), [696, 505, 321]);
  assert.deepEqual(full.map(p => p.branches.length), [1, 62, 0]);
  assert.equal(full[0].branches[0].bytes, 682);
  assert.equal(full[1].branches.at(-1).bytes, 3);
  assert.deepEqual(full[2].offsets, Array.from({ length: 65 }, (_, i) => i * 5));
  console.log('PASS 3 x 64 instructions: independent ret, 24 scan blocks and 195 layout records');

  for (const bad of [[], Array(4).fill('set 1'), ['set 0', null], ['set 0', 'set 1\nskipz 1', 'set 2'],
    ['set 0', 'set 1', 'set 1\n' + 'add 1\n'.repeat(64)], ['set 0', 'set 1' + ' '.repeat(1020)]]) {
    assert.throws(() => layouts(bad), SyntaxError);
  }
  assert.deepEqual(counts(), []);
  corrupt = true;
  assert.throws(() => layouts(sources), /layout mismatch/);
  assert.deepEqual(counts(), [156, 21, 3, 156]);
  console.log('PASS invalid program prevents every launch; damaged second layout stops before encoding');
} finally {
  mock.restoreAll();
}

function cli(input, status) {
  const child = spawn(process.execPath, ['aion.cjs', 'layouts'], {
    cwd: __dirname, input, encoding: 'utf8', timeout: 22000, windowsHide: true, killSignal: 'SIGKILL',
    env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stdout + child.stderr);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (status) assert.equal(reply.programs, undefined);
  return reply;
}

assert.deepEqual(cli(JSON.stringify(sources), 0).programs, expected);
const bad = cli(JSON.stringify(['set 1', 'set 0\neach 0 1,2 8\nload $1\nend', 'set 2']), 2);
assert.deepEqual([bad.program, bad.line, bad.row], [2, 3, 2]);
for (const text of ['[', '[]', '{}', '[1]', ' '.repeat(4097)]) cli(text, 2);
console.log('PASS layouts CLI: restricted PATH, indexed diagnostics, input cap and no partial results');
