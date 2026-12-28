'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { parse } = require('./parse.cjs');
const { buildBatch } = require('./seed.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const names = ['imm', 'slot', 'flow', 'width', 'scan', 'fixup', 'validate', 'codec'];
const sources = ['encode-imm', 'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup',
  'validate-record', 'ir-codec'].map(fixture);
const ball = fixture('ball');
const inputs = '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]';
const images = [...sources, ball].map(s => buildBatch(s).image);
const order = [7, 7, 6, 3, 4, 4, 5, 0, 1, 2];
const sizes = [2048, 2048, 2048, 2048, 1536, 1536, 2048, 2048];
const ops = 'set add sub and mul load store plus shr gt skipz skipnz'.split(' ');

function packets(group) {
  return group.flatMap((source, p) => {
    const program = parse(source);
    return program.map(({ op, value }, i) => {
      const id = ops.indexOf(op) + 1;
      const tag = p * 64 + i;
      const bytes = [1, 256, 65536, 16777216].map(div => Math.floor(value / div) % 256);
      return [
        [id, value, 0, 0, 0, 2, tag, 0],
        [id, ...bytes, 5, tag, 0],
        [id, value, i, program.length, 0, 0, 0, p + 1],
      ];
    });
  });
}
const groups = [sources.slice(0, 3), sources.slice(3, 6), sources.slice(6), [ball]].map(packets);
const calls = [];
const files = new Map();
const spawn = processes.spawnSync;
let fault;

mock.method(processes, 'spawnSync', (file, args, opts) => {
  const i = calls.length;
  const component = i === 70 ? 8 : order[i % 10];
  const key = `${Math.floor(i / 30)}:${component}`;
  if (files.has(key)) assert.equal(file, files.get(key));
  else files.set(key, file);
  const image = fs.readFileSync(file);
  assert.deepEqual(image, images[component]);
  assert.equal(opts.timeout, 2000);
  const rows = opts.input.length / 32;
  if (component === 7 || component === 6) {
    const group = groups[i >= 60 ? 3 : Math.floor((i % 30) / 10)];
    assert.equal(rows, group.length);
    for (const [j, triplet] of group.entries()) {
      for (const [slot, word] of triplet[i % 10].entries()) {
        assert.equal(opts.input.readUInt32LE(j * 32 + slot * 4), word, `call ${i} row ${j} slot ${slot}`);
      }
    }
  }
  calls.push({ name: names[component], rows });
  const child = spawn(file, args, opts);
  assert.equal(child.status, 0);
  if (fault?.index === i) fault.change(child.stdout);
  return child;
});
mock.method(require('./batch.cjs'), 'batch', () => assert.fail('unexpected seed runner'));
const { rebuildIR } = require('./rebuild.cjs');

function cleanup(expected) {
  assert.equal(calls.length, expected);
  assert.equal(new Set(files.values()).size, files.size);
  for (const file of files.values()) assert.equal(fs.existsSync(path.dirname(file)), false);
  files.clear();
  calls.length = 0;
}

try {
  const result = rebuildIR(ball, inputs);
  assert.deepEqual(result.components, names);
  assert.deepEqual(result.stages.map(s => s.imageBytes), [sizes, sizes, [2048]]);
  assert.deepEqual(result.stages.flatMap(s => s.launches), calls.slice(0, -1));
  assert.deepEqual(calls.filter(c => c.name === 'validate').map(c => c.rows), [153, 68, 125, 153, 68, 125, 62]);
  assert.deepEqual(result.rows, [
    { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
    { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
    { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  ]);
  assert.equal(files.size, 25);
  cleanup(71);
  console.log('PASS 24 component images, 754 records through write/read/validate, 71 native launches');

  const faults = [
    { index: 0, change: b => { b[9] ^= 1; }, error: /invalid IR codec output/ },
    { index: 1, change: b => { b[8] ^= 1; }, error: /decoded IR differs/ },
    { index: 20, change: b => b.copy(b, 63 * 36, 0, 36), error: /response mismatch/ },
    { index: 30, change: b => { b[8] ^= 1; }, error: /native IR differs/ },
    { index: 51, change: b => { b[63 * 36 + 11] ^= 128; }, error: /decoded IR differs/ },
    { index: 60, change: b => { b[28] ^= 1; }, error: /response mismatch/ },
    { index: 62, change: b => { b[3 * 36 + 20] ^= 1; }, error: /branch target disagreement/ },
  ];
  for (fault of faults) {
    assert.throws(() => rebuildIR(ball, inputs), fault.error);
    cleanup(fault.index + 1);
  }
  assert.throws(() => rebuildIR('set 1\nload 8', inputs), SyntaxError);
  assert.throws(() => rebuildIR(ball, '[[4294967296]]'), SyntaxError);
  cleanup(0);
  console.log('PASS 7 injected faults stopped before next launch, invalid input rejected before first launch');
} finally {
  mock.restoreAll();
}

const codec = JSON.parse(processes.execFileSync(process.execPath, ['aion.cjs', 'rebuild-ir',
  '[[1,305419896,0,0,0,2,11],[1,120,86,52,18,5,12],[13,0,0,0,0,5,13]]'], {
  cwd: __dirname, input: sources[7], encoding: 'utf8', timeout: 160000, windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
}));
assert.equal(codec.ok, true);
assert.deepEqual(codec.stages.map(s => s.launches.length), [30, 30, 10]);
assert.deepEqual(codec.rows.map(row => row.result), [5, 2, 0]);
assert.deepEqual(codec.rows[0].state.slice(0, 5), [1, 120, 86, 52, 18]);
assert.equal(codec.rows[1].state[1], 305419896);
console.log('PASS codec rebuilding itself as final target on restricted PATH');
