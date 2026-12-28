'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { buildBatch } = require('./seed.cjs');
const fixture = name => fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
const names = ['validate-record', 'layout-width', 'layout-scan', 'layout-fixup', 'encode-imm', 'encode-slot', 'encode-flow'];
const images = names.map(name => buildBatch(fixture(name)).image);
const spawn = processes.spawnSync;
const calls = [];
let fault;

mock.method(processes, 'spawnSync', (file, args, opts) => {
  const image = fs.readFileSync(file);
  const name = names[images.findIndex(candidate => candidate.equals(image))];
  assert.ok(name, 'unexpected executable');
  assert.equal(opts.timeout, 2000);
  calls.push({ file, name, input: opts.input });
  const child = spawn(file, args, opts);
  assert.equal(child.status, 0);
  if (fault && name === 'validate-record') fault(child.stdout);
  return child;
});
const { recordLayouts } = require('./audit.cjs');

function checkCalls(counts) {
  assert.deepEqual(calls.map(c => c.input.length / 32), counts);
  for (const { file } of calls) assert.equal(fs.existsSync(path.dirname(file)), false);
  calls.length = 0;
}

const first = [[1, 1], [11, 1], [7, 0], [2, 9]];
const third = [[1, 3], [12, 2], [10, 5], [9, 6]];
const input = JSON.stringify([first, first, third]);
try {
  const result = recordLayouts(input);
  assert.deepEqual(result[0], result[1]);
  assert.deepEqual(result[0].branches, [{ instruction: 2, target: 4, bytes: 3 }]);
  assert.deepEqual(result[2].branches, [{ instruction: 2, target: 5, bytes: 14 }]);
  assert.deepEqual(calls.map(c => c.name), ['validate-record', 'layout-width', 'layout-scan', 'layout-scan',
    'layout-fixup', 'encode-imm', 'encode-flow', 'encode-slot']);
  for (let i = 0; i < 3; ++i) {
    const at = (4 * i + 1) * 32;
    assert.equal(calls[0].input.readUInt32LE(at + 8), 1);
    assert.equal(calls[0].input.readUInt32LE(at + 12), 4);
    assert.equal(calls[0].input.readUInt32LE(at + 28), i + 1);
    assert.equal(calls[4].input.readUInt32LE((5 * i + 1) * 32 + 16), i === 2 ? 27 : 16);
  }
  checkCalls([12, 15, 3, 3, 15, 5, 7, 3]);
  console.log('PASS local PCs, tags, target offsets, only validator/layout/encoder files launched');

  fault = bytes => bytes.copy(bytes, 5 * 36, 36, 72);
  assert.throws(() => recordLayouts(input), { program: 2, row: 2, message: /validator disagreement/ });
  checkCalls([12]);
  fault = bytes => bytes.writeUInt32LE(4, 5 * 36 + 20);
  assert.throws(() => recordLayouts(input), { program: 2, row: 2, message: /branch target disagreement/ });
  checkCalls([12]);
  fault = undefined;
  for (const text of ['[]', '{}', '[[]]', '[[[1,0]]', '[[[1,1.1]]]', '[[[1,1e2]]]', '[[[1,0]],[[2,4294967296]]]',
    JSON.stringify(Array(4).fill(first)), JSON.stringify([first, Array(65).fill([1, 0])]), ' '.repeat(4097)]) {
    assert.throws(() => recordLayouts(text), SyntaxError);
  }
  checkCalls([]);
  console.log('PASS identical-record swap and wrong in-range target blocked before layout; malformed batches launch nothing');
} finally {
  mock.restoreAll();
}

function cli(action, programs, status = 0) {
  const child = spawn(process.execPath, ['aion.cjs', action], {
    cwd: __dirname, input: JSON.stringify(programs), encoding: 'utf8', timeout: 25000, windowsHide: true,
    killSignal: 'SIGKILL', env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (status) assert.equal(reply.programs, undefined);
  return reply;
}

const far = [[1, 1], [12, 62], ...Array(62).fill([10, 0])];
const dense = [[1, 0], ...Array.from({ length: 62 }, (_, i) => [11, 62 - i]), [6, 7]];
const straight = [[1, 0], ...Array(63).fill([2, 4294967295])];
const full = cli('record-layouts', [far, dense, straight]);
assert.deepEqual(full.programs.map(p => p.stepBytes), [696, 505, 321]);
assert.equal(full.programs[0].branches[0].bytes, 682);
assert.equal(full.programs[1].branches.length, 62);
const originals = ['ball', 'eligible', 'validate-record'].map(fixture);
const { parse } = require('./parse.cjs');
const { toRecords } = require('./records.cjs');
assert.deepEqual(cli('record-layouts', originals.map(s => toRecords(parse(s)))), cli('layouts', originals));
for (const position of [1, 2, 3]) {
  const broken = [first, first, first];
  broken[position - 1] = [[1, 0], [11, 1]];
  const reply = cli('record-layouts', broken, 2);
  assert.deepEqual([reply.program, reply.row], [position, 2]);
}
console.log('PASS 192 instruction batch, parity with textual layouts, atomic rejection in every position');
