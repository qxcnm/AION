'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mock } = require('node:test');
const { crc32 } = require('node:zlib');
const { parse } = require('./parse.cjs');
const { compileStep } = require('./seed.cjs');
const { toRecords } = require('./records.cjs');
const ir = require('./ir.cjs');
const { packIR, decodeIR, unpackIR } = ir;
const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');

const example = packIR('set 305419896\nadd 4294967295');
const body = Buffer.from('41494f4e0102017856341202ffffffff', 'hex');
assert.deepEqual(example.subarray(0, -4), body);
assert.equal(example.readUInt32LE(16), crc32(body));
assert.equal(packIR('set 0').length, 15);
const max = packIR('set 1\nskipnz 62\n' + 'gt 0\n'.repeat(62));
assert.equal(max.length, 330);
assert.deepEqual(unpackIR(max).branches, [{ instruction: 2, target: 65 }]);
for (let n = 0; n < max.length; ++n) assert.throws(() => unpackIR(max.subarray(0, n)), SyntaxError);
for (let i = 0; i < max.length; ++i) {
  const damaged = Buffer.from(max);
  damaged[i] ^= 1;
  assert.throws(() => unpackIR(damaged), SyntaxError);
}
assert.throws(() => unpackIR(Buffer.concat([example, Buffer.alloc(1)])), /length/);
assert.throws(() => packIR('set 0\n' + 'add 1\n'.repeat(64)), SyntaxError);
console.log('PASS fixed byte order, 15..330 bytes, 330 truncations and 330 one-bit faults');

function change(bytes, offset, value) {
  const copy = Buffer.from(bytes);
  copy[offset] = value;
  copy.writeUInt32LE(crc32(copy.subarray(0, -4)), copy.length - 4);
  return copy;
}
for (const [offset, value, reason] of [[0, 0, /magic/], [4, 2, /version/], [5, 0, /1\.\.64/],
  [5, 65, /1\.\.64/], [5, 1, /length/], [6, 2, /set required/], [11, 13, /invalid instruction/],
  [11, 7, /slot/], [11, 9, /shift/], [11, 11, /forward skip/]]) {
  assert.throws(() => unpackIR(change(example, offset, value)), reason);
}
console.log('PASS 10 malformed inputs rejected even with matching checksums');

const files = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible', 'encode-imm',
  'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record'];
const totals = { source: 0, expanded: 0, json: 0, binary: 0 };
for (const name of files) {
  const source = fixture(name).replaceAll('\r\n', '\n').trimEnd();
  const bytes = packIR(source);
  const result = unpackIR(bytes);
  const expanded = result.expanded.join('\n');
  assert.equal(result.version, 1);
  assert.deepEqual(result.records, toRecords(parse(source)));
  assert.deepEqual(packIR(expanded), bytes);
  assert.deepEqual(packIR(source.replaceAll('\n', '\r\n') + '\r\n'), bytes);
  assert.deepEqual(compileStep(expanded), compileStep(source));
  totals.source += source.length;
  totals.expanded += expanded.length;
  totals.json += JSON.stringify(result.records).length;
  totals.binary += bytes.length;
}
console.log(`PASS ${files.length} canonical round trips and identical machine code`, totals);

function cli(action, input, status = 0) {
  const p = spawnSync(process.execPath, ['aion.cjs', action], { cwd: __dirname, input, windowsHide: true,
    killSignal: 'SIGKILL', timeout: 10000, env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') } });
  if (p.error) throw p.error;
  assert.equal(p.status, status, p.stderr.toString());
  return p;
}
const packed = cli('pack-ir', fixture('ball')).stdout;
assert.deepEqual(packed, packIR(fixture('ball')));
assert.deepEqual(JSON.parse(cli('unpack-ir', packed).stdout), unpackIR(packed));
const failure = cli('pack-ir', fixture('invalid'), 2);
assert.equal(failure.stdout.length, 0);
assert.equal(JSON.parse(failure.stderr).line, 2);
for (const bytes of [Buffer.alloc(331), max.subarray(0, 329), change(example, 11, 13)]) {
  const reply = JSON.parse(cli('unpack-ir', bytes, 2).stdout);
  assert.equal(reply.ok, false);
  assert.equal(reply.records, undefined);
}
console.log('PASS binary CLI, no JSON in binary stream on errors, bounded unpack');

const { rebuildChecked } = require('./rebuild.cjs');
const saved = new Set();
let reads = 0, corrupt = false;
mock.method(ir, 'packIR', source => {
  const bytes = packIR(source);
  saved.add(bytes);
  return bytes;
});
mock.method(ir, 'decodeIR', bytes => {
  assert.ok(saved.has(bytes));
  ++reads;
  if (corrupt && reads === 8) return decodeIR(change(bytes, 7, 1));
  return decodeIR(bytes);
});
try {
  const reply = rebuildChecked(fixture('ball'), '[[360,180,5,4]]');
  assert.deepEqual(reply.rows[0].state, [365, 184, 5, 4, 0, 0, 0, 0]);
  assert.equal(saved.size, 8);
  assert.equal(reads, 15);
  corrupt = true;
  reads = 0;
  saved.clear();
  assert.throws(() => rebuildChecked(fixture('ball'), '[[]]'), /step differs from seed/);
  assert.equal(saved.size, 7);
  assert.equal(reads, 10);
  console.log('PASS 8 snapshots for 15 uses; valid but changed second-pass record blocked by seed');
} finally {
  mock.restoreAll();
}
