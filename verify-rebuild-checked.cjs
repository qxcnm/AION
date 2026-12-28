'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { parse } = require('./parse.cjs');
const { buildBatch } = require('./seed.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const names = ['imm', 'slot', 'flow', 'width', 'scan', 'fixup', 'validate'];
const sources = ['encode-imm', 'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record'].map(fixture);
const ball = fixture('ball');
const inputs = '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]';
const images = [...sources, ball].map(source => buildBatch(source).image);
const order = [6, 3, 4, 4, 5, 0, 1, 2];
const sizes = [2048, 2048, 2048, 2048, 1536, 1536, 2048];
const ops = 'set add sub and mul load store plus shr gt skipz skipnz'.split(' ');

function records(group) {
  const rows = group.flatMap((source, p) => {
    const program = parse(source);
    return program.map(({ op, value }, i) => [ops.indexOf(op) + 1, value, i, program.length, 0, 0, 0, p + 1]);
  });
  const bytes = Buffer.alloc(rows.length * 32);
  rows.flat().forEach((n, i) => bytes.writeUInt32LE(n, i * 4));
  return bytes;
}
const groups = [sources.slice(0, 3), sources.slice(3, 6), sources.slice(6), [ball]].map(records);
const calls = [];
const files = new Map();
const spawn = processes.spawnSync;
let fault;

mock.method(processes, 'spawnSync', (file, args, options) => {
  const i = calls.length;
  const component = i === 56 ? 7 : order[i % 8];
  const key = `${Math.floor(i / 24)}:${component}`;
  if (files.has(key)) assert.equal(file, files.get(key));
  else files.set(key, file);
  assert.deepEqual(fs.readFileSync(file), images[component]);
  assert.equal(options.timeout, 2000);
  if (component === 6) assert.deepEqual(options.input, groups[i === 48 ? 3 : (i % 24) / 8]);
  calls.push({ name: names[component], rows: options.input.length / 32 });
  const child = spawn(file, args, options);
  assert.equal(child.status, 0);
  if (fault?.index === i) fault.change(child.stdout);
  return child;
});
const batch = require('./batch.cjs');
mock.method(batch, 'batch', () => assert.fail('unexpected fallback to seed runner'));
const { rebuildChecked } = require('./rebuild.cjs');

function cleanup(count) {
  assert.equal(calls.length, count);
  assert.equal(new Set(files.values()).size, files.size);
  for (const file of files.values()) assert.equal(fs.existsSync(path.dirname(file)), false);
  calls.length = 0;
  files.clear();
}

try {
  const reply = rebuildChecked(ball, inputs);
  assert.deepEqual(reply.components, names);
  assert.deepEqual(reply.stages.map(s => s.imageBytes), [sizes, sizes, [2048]]);
  assert.deepEqual(reply.stages.flatMap(s => s.launches), calls.slice(0, -1));
  assert.deepEqual(calls.filter(c => c.name === 'validate').map(c => c.rows), [153, 68, 63, 153, 68, 63, 62]);
  assert.deepEqual(reply.rows, [
    { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
    { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
    { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  ]);
  assert.equal(files.size, 22);
  cleanup(57);
  console.log('PASS 21 component images and target, 630 validation rows, 57 native launches');

  const faults = [
    { index: 0, change: b => { b[0] ^= 1; b[24] ^= 1; }, error: /validator disagreement/ },
    { index: 16, change: b => { b[5 * 36 + 20] ^= 1; }, error: /branch target disagreement/ },
    { index: 23, change: b => { b[12] ^= 1; }, error: /step differs/ },
    { index: 32, change: b => { b[39 * 36 + 32] ^= 1; }, error: /validator disagreement/ },
    { index: 40, change: b => { b[8] ^= 1; }, error: /validator disagreement/ },
    { index: 48, change: b => { b[3 * 36 + 20] ^= 1; }, error: /branch target disagreement/ },
  ];
  for (fault of faults) {
    assert.throws(() => rebuildChecked(ball, inputs), fault.error);
    cleanup(fault.index + 1);
  }
  assert.throws(() => rebuildChecked('set 0\nskipz 1', inputs), SyntaxError);
  assert.throws(() => rebuildChecked(ball, '[[-1]]'), SyntaxError);
  cleanup(0);
  console.log('PASS 6 injected faults stop before next launch, malformed inputs start no component');
} finally {
  mock.restoreAll();
}

const reply = JSON.parse(processes.execFileSync(process.execPath, ['aion.cjs', 'rebuild-checked',
  '[[11,62,1,64],[11,63,1,64],[13,0,2,3],[1,0,0,1]]'], {
  cwd: __dirname, input: sources[6], encoding: 'utf8', timeout: 125000, windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
}));
assert.equal(reply.ok, true);
assert.deepEqual(reply.stages.map(s => s.launches.length), [24, 24, 8]);
assert.deepEqual(reply.rows.map(row => row.result), [0, 1, 1, 0]);
assert.equal(reply.rows[0].state[4], 64);
console.log('PASS validator as target on restricted PATH, rejecting past-end skip and internal ret');
