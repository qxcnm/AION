'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { audit, layout, kernel } = require('./audit.cjs');
const { batch } = require('./batch.cjs');
const { measure } = require('./layout.cjs');

function native(name, inputs) {
  return batch(kernel(name), JSON.stringify(inputs)).rows;
}

const ids = Array.from({ length: 15 }, (_, id) => [id]);
assert.deepEqual(native('width', ids).map(row => row.result), [0, 5, 5, 5, 5, 6, 3, 3, 3, 3, 11, 8, 8, 1, 0]);
const single = layout('set 1');
assert.deepEqual(single.offsets, [0, 5]);
assert.deepEqual(single.widths, [5, 1]);
assert.deepEqual(single.branches, []);
const nested = 'set 1\nifnz\nadd 1\nifz\nshr 4\nend\nmul 3\nend\nload 7';
const resolved = layout(nested);
assert.deepEqual(resolved.offsets, [0, 5, 13, 18, 26, 29, 35, 38]);
assert.deepEqual(resolved.widths, [5, 8, 5, 8, 3, 6, 3, 1]);
assert.deepEqual(resolved.branches, [
  { instruction: 2, target: 7, bytes: 22 }, { instruction: 4, target: 6, bytes: 3 },
]);
console.log('PASS all operation widths, single instruction, nested branches and 3-byte skip');

const far = layout('set 1\nskipnz 62\n' + 'gt 0\n'.repeat(62));
assert.equal(far.stepBytes, 696);
assert.equal(far.offsets[64], 695);
assert.deepEqual(far.branches, [{ instruction: 2, target: 65, bytes: 682 }]);
const edges = ['set 1'];
for (let i = 1; i < 64; ++i) edges.push(i % 8 === 1 ? 'skipz 6' : 'mul 2');
const across = layout(edges.join('\n'));
assert.deepEqual(across.branches, Array.from({ length: 8 }, (_, i) => ({
  instruction: 8 * i + 2, target: 8 * i + 9, bytes: 36,
})));
for (let i = 1; i <= 8; ++i) assert.equal(across.offsets[i * 8], 50 * i - 1);
const dense = ['set 0'];
for (let i = 62; i >= 1; --i) dense.push(`skipz ${i}`);
dense.push('load 7');
const many = layout(dense.join('\r\n'));
assert.equal(many.stepBytes, 505);
assert.deepEqual(many.branches, Array.from({ length: 62 }, (_, i) => ({
  instruction: i + 2, target: 65, bytes: 8 * (61 - i) + 3,
})));
console.log('PASS 682-byte skip, all 8 block boundaries, 62 branches to ret');

const rows = measure([1, 11, 6, 13], [null, 3, null, null], native);
const small = 'set 0\nskipz 1\nload 7';
for (const field of ['offset', 'end', 'width', 'delta']) {
  const bad = rows.map(row => ({ ...row }));
  bad[1][field] ^= 1;
  assert.throws(() => audit(small, () => bad), /layout mismatch at instruction 2/);
}
assert.throws(() => audit(small, () => []), /missing layout rows/);
assert.throws(() => measure([1, 13], [null, null], () => []), /wrong row count/);
assert.throws(() => measure([0, 13], [null, null], native), /invalid native widths/);
assert.throws(() => layout('set 0\nskipz 2\nload 7'), /invalid forward skip/);
assert.throws(() => layout('set 1\nskipnz -1'), /invalid instruction/);
assert.throws(() => layout('set 0\n' + 'add 0\n'.repeat(64)), /1\.\.64/);
console.log('PASS corrupted layout, missing rows, unknown operation and invalid control flow rejected');

for (const name of ['width', 'scan', 'fixup']) assert.equal(layout(kernel(name)).matched, true);
const result = JSON.parse(execFileSync(process.execPath, ['aion.cjs', 'layout'], {
  cwd: __dirname, input: fs.readFileSync(path.join(__dirname, 'ball.aion')), encoding: 'utf8',
  windowsHide: true, timeout: 22000, env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
}));
assert.equal(result.matched, true);
assert.equal(result.stepBytes, 272);
assert.deepEqual(result.branches.map(b => b.bytes), [8, 11, 11, 11, 11, 34, 34]);
console.log('PASS layout of all three layout programs and ball CLI on restricted PATH');
