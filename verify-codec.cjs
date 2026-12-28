'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { crc32 } = require('node:zlib');
const { buildBatch } = require('./seed.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const codec = fixture('ir-codec');
const images = [codec, fixture('validate-record')].map(source => buildBatch(source).image);
const calls = [];
let fault;
const spawn = processes.spawnSync;
mock.method(processes, 'spawnSync', (file, args, opts) => {
  const image = fs.readFileSync(file);
  const index = images.findIndex(expected => expected.equals(image));
  assert.ok(index >= 0, 'unexpected executable');
  calls.push(index === 0 ? 'codec' : 'validator');
  const child = spawn(file, args, opts);
  assert.equal(child.status, 0);
  if (index === 0 && fault) fault(child.stdout);
  return child;
});
const { packIR, unpackIR, packNative, unpackNative } = require('./ir.cjs');
const { batch } = require('./batch.cjs');

const requests = [], expected = [];
for (let op = 1; op <= 12; ++op) {
  for (const n of [0, 1, 255, 256, 65535, 65536, 16777215, 16777216, 0x12345678, 0x7fffffff, 0x80000000, 0xffffffff]) {
    const bytes = [op, ...[1, 256, 65536, 16777216].map(div => Math.floor(n / div) % 256)];
    requests.push([op, n, 0, 0, 0, 2, requests.length]);
    expected.push(bytes);
    requests.push([...bytes, 5, requests.length]);
    expected.push([op, n]);
  }
}
for (const op of [0, 13, 255, 256, 4294967295]) {
  for (const mode of [2, 5]) requests.push([op, 0, 0, 0, 0, mode, requests.length]);
}
for (const size of [0, 1, 3, 4, 6, 4294967295]) requests.push([1, 0, 0, 0, 0, size, requests.length]);
for (let mask = 1; mask < 16; ++mask) {
  requests.push([1, ...[1, 2, 4, 8].map(bit => mask & bit ? 256 : 0), 5, requests.length]);
}

try {
  for (let start = 0; start < requests.length; start += 256) {
    const { rows } = batch(codec, JSON.stringify(requests.slice(start, start + 256)));
    for (const [j, { state, result }] of rows.entries()) {
      const i = start + j;
      assert.equal(state[6], i);
      assert.equal(state[7], result);
      assert.equal(result, expected[i]?.length ?? 0);
      if (result) assert.deepEqual(state.slice(0, result), expected[i]);
    }
  }
  console.log(`PASS ${expected.length} byte conversions and ${requests.length - expected.length} invalid records`);

  const files = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible', 'encode-imm',
    'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record', 'ir-codec'];
  for (const source of [...files.map(fixture), 'set 1\nskipnz 62\n' + 'gt 0\n'.repeat(62)]) {
    const reference = packIR(source);
    assert.deepEqual(packNative(source), reference);
    assert.deepEqual(unpackNative(reference), unpackIR(reference));
  }
  console.log('PASS 15 programs including codec itself and 64-instruction case vs host');

  const sample = packIR('set 1\nadd 1');
  calls.length = 0;
  for (let n = 0; n < sample.length; ++n) assert.throws(() => unpackNative(sample.subarray(0, n)), SyntaxError);
  const damaged = Buffer.from(sample);
  damaged[7] ^= 1;
  assert.throws(() => unpackNative(damaged), /checksum/);
  assert.throws(() => packNative('set 1\nstore 8'), SyntaxError);
  assert.deepEqual(calls, []);
  for (const [id, value, reason, sequence] of [[13, 0, /invalid instruction/, ['codec']],
    [7, 8, /expected slot/, ['codec', 'validator']], [12, 1, /forward skip/, ['codec', 'validator']]]) {
    const changed = Buffer.from(sample);
    changed[11] = id;
    changed.writeUInt32LE(value, 12);
    changed.writeUInt32LE(crc32(changed.subarray(0, -4)), changed.length - 4);
    assert.throws(() => unpackNative(changed), reason);
    assert.deepEqual(calls.splice(0), sequence);
  }
  fault = bytes => { bytes[8] ^= 1; };
  assert.throws(() => packNative('set 1'), /differs from host/);
  assert.throws(() => unpackNative(sample), /differs from host/);
  fault = bytes => { bytes[9] ^= 1; };
  assert.throws(() => packNative('set 1'), /invalid IR codec output/);
  fault = bytes => { bytes[28] ^= 1; };
  assert.throws(() => unpackNative(sample), /response mismatch/);
  assert.deepEqual(calls, Array(4).fill('codec'));
  console.log('PASS malformed frames, invalid semantics and four native response faults blocked');
} finally {
  mock.restoreAll();
}

const sampleRows = [requests[16], requests[17], requests[20], requests[21], requests.at(-1)];
const reply = JSON.parse(processes.execFileSync(process.execPath, ['aion.cjs', 'rebuild-checked', JSON.stringify(sampleRows)], {
  cwd: __dirname, input: codec, encoding: 'utf8', timeout: 125000, windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
}));
assert.equal(reply.ok, true);
assert.deepEqual(reply.rows.map(r => r.result), [5, 2, 5, 2, 0]);
assert.deepEqual(reply.rows[0].state.slice(0, 5), [1, 120, 86, 52, 18]);
assert.equal(reply.rows[1].state[1], 0x12345678);
assert.equal(reply.rows[3].state[1], 0x80000000);
console.log('PASS codec as three-generation rebuild target on restricted PATH');
