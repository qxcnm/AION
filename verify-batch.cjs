'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { batch, withBatch } = require('./batch.cjs');

function cli(source, rows, status = 0) {
  const child = spawnSync(process.execPath, ['aion.cjs', 'batch', JSON.stringify(rows)], {
    cwd: __dirname, input: source, encoding: 'utf8', windowsHide: true, timeout: 40000, killSignal: 'SIGKILL',
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (!reply.ok) assert.equal(reply.rows, undefined);
  return reply;
}

const ball = fs.readFileSync(path.join(__dirname, 'ball.aion'), 'latin1').replaceAll('\r\n', '\n');
const cases = [[360, 180, 5, 4], [585, 360, 5, 4], [720, 0, 5, 4, 6, 0, 4294967295], [0, 0, 5, 4, 5, 1, 254]];
const expected = [
  { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
  { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
  { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  { result: 4, state: [5, 4, 5, 4, 5, 12, 256, 0] },
];
assert.deepEqual(cli(ball, cases).rows, expected);
const edited = ball.replace('    add 1\n', '    add 1\n    and 255\n');
const changed = cli(edited, cases);
assert.equal(changed.instructions, 64);
expected[3].state[6] = 0;
assert.deepEqual(changed.rows, expected);
console.log('PASS ball: movement, wall, corners, u32 wrap, 8-bit counter 256 -> 0');

const eligible = fs.readFileSync(path.join(__dirname, 'eligible.aion'), 'latin1');
const inputs = Array.from({ length: 256 }, (_, i) =>
  [i, i % 3, 255 - i, i % 2, i % 66, i % 5, 4294967295, 4294967295 - i]);
const masks = inputs.map(state => {
  const ok = i => state[i] >= 1 && state[i] <= 64 && state[i + 1] === 0;
  const result = Number(ok(0)) + 2 * Number(ok(2)) + 4 * Number(ok(4));
  return { result, state: [...state.slice(0, 6), result, state[7]] };
});
assert.deepEqual(cli(eligible, inputs).rows, masks);
console.log('PASS 256 native results, all 2048 slots match independent expectations');

const last = 'set 0\nload 7\nstore 0';
const invalid = ['[]', '[0]', '[[1],null]', '[[1,]]', '[[-1]]', '[[1.5]]', '[[1e2]]', '[["1"]]',
  '[[[1]]]', '[[0,1,2,3,4,5,6,7,8]]', '[[4294967296]]', JSON.stringify(Array(257).fill([])), ' '.repeat(24577)];
for (const text of invalid) assert.throws(() => batch(last, text), SyntaxError);
assert.equal(cli(last, [[1], [4294967296]], 2).row, 2);
assert.equal(cli('set 0\nstore 8', [[1]], 2).line, 2);
console.log('PASS malformed rows, sizes, invalid source and atomic rejection');

let artifact;
withBatch(last, file => {
  artifact = file;
  const headers = execFileSync('objdump', ['-p', file], { encoding: 'utf8', timeout: 5000 });
  assert.deepEqual(Array.from(headers.matchAll(/DLL Name: (\S+)/g), m => m[1].toLowerCase()), ['kernel32.dll']);
  function native(input, status) {
    const p = spawnSync(file, [], { input, timeout: 2000, windowsHide: true, killSignal: 'SIGKILL' });
    if (p.error) throw p.error;
    assert.equal(p.status, status);
    if (status) assert.equal(p.stdout.length, 0);
    return p.stdout;
  }
  for (const size of [0, 31, 33, 8193]) native(Buffer.alloc(size), 2);
  assert.deepEqual(native(Buffer.alloc(8192, 255), 0), Buffer.alloc(9216, 255));
  const pair = Buffer.alloc(64);
  pair.writeUInt32LE(4294967295, 28);
  const wanted = Buffer.alloc(72);
  for (const offset of [0, 4, 32]) wanted.writeUInt32LE(4294967295, offset);
  assert.deepEqual(native(pair, 0), wanted);
});
assert.equal(fs.existsSync(artifact), false);
console.log('PASS same EXE: KERNEL32 only, 4 invalid streams, max payload, row isolation and cleanup');
