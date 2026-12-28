'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { buildBatch } = require('./seed.cjs');

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
}

const ball = fixture('ball');
const names = ['imm', 'slot', 'flow', 'width', 'scan', 'fixup'];
const images = names.map((name, i) => buildBatch(fixture(`${i < 3 ? 'encode' : 'layout'}-${name}`)).image);
const sizes = [2048, 2048, 2048, 2048, 1536, 1536];
assert.deepEqual(images.map(image => image.length), sizes);
const group = [3, 4, 4, 5, 0, 1, 2];
const stage = [...group, ...group];
const order = [...stage, ...stage, ...group];
const counts = [156, 21, 3, 156, 51, 77, 28, 71, 10, 3, 71, 16, 39, 16];
const expectedCounts = [...counts, ...counts, 63, 8, 1, 63, 16, 37, 10, 3];
const target = buildBatch(ball).image;
const inputs = '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]';
const spawn = processes.spawnSync;
const paths = new Map();
let launched = 0;
let fault;

mock.method(processes, 'spawnSync', (file, args, opts) => {
  const i = launched++;
  assert.equal(opts.timeout, 2000);
  assert.equal(opts.input.length, expectedCounts[i] * 32);
  const image = fs.readFileSync(file);
  assert.deepEqual(image, i === order.length ? target : images[order[i]]);
  const id = `${Math.floor(i / 14)}:${order[i] ?? 'target'}`;
  if (paths.has(id)) assert.equal(file, paths.get(id));
  else paths.set(id, file);
  const child = spawn(file, args, opts);
  assert.equal(child.status, 0);
  if (i === fault?.index) {
    if (fault.disk) {
      image[image.length - 1] ^= 1;
      fs.writeFileSync(file, image);
    } else {
      assert.ok(fault.byte < child.stdout.length);
      child.stdout[fault.byte] ^= 1;
    }
  }
  return child;
});
const { rebuildLayout } = require('./rebuild.cjs');

function checkCleanup(expected) {
  assert.equal(launched, expected);
  assert.equal(new Set(paths.values()).size, paths.size);
  for (const file of paths.values()) assert.equal(fs.existsSync(path.dirname(file)), false);
  paths.clear();
  launched = 0;
}

try {
  const reply = rebuildLayout(ball, inputs);
  assert.deepEqual(reply.components, names);
  assert.deepEqual(reply.stages.map(s => s.imageBytes), [sizes, sizes, [2048]]);
  assert.deepEqual(reply.stages.flatMap(s => s.launches.map(l => l.name)), order.map(i => names[i]));
  assert.deepEqual(reply.stages.flatMap(s => s.launches.map(l => l.rows)), expectedCounts.slice(0, -1));
  assert.deepEqual(reply.rows, [
    { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
    { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
    { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  ]);
  assert.equal(paths.size, 19);
  checkCleanup(36);
  console.log('PASS 3 generations: 18 verified component files, 35 calls and 1 target');

  const faults = [
    { index: 0, byte: 0, error: /layout mismatch/, calls: 4 },
    { index: 1, disk: true, error: /changed on disk/, calls: 2 },
    { index: 9, byte: 0, error: /inconsistent native layout/, calls: 11 },
    { index: 24, byte: 5 * 36, error: /layout mismatch/, calls: 25 },
    { index: 27, byte: 12, error: /step differs/, calls: 28 },
    { index: 29, byte: 4, error: /layout mismatch/, calls: 32 },
    { index: 31, byte: 3 * 36, error: /layout mismatch/, calls: 32 },
    { index: 33, byte: 12, error: /step differs/, calls: 35 },
  ];
  for (fault of faults) {
    assert.throws(() => rebuildLayout(ball, inputs), fault.error);
    checkCleanup(fault.calls);
  }
  assert.throws(() => rebuildLayout('set 0\nskipz 1', inputs), SyntaxError);
  assert.throws(() => rebuildLayout(ball, '[[1],[4294967296]]'), SyntaxError);
  checkCleanup(0);
  console.log('PASS 8 faults blocked, including changed scan file on reuse; invalid input launches nothing');
} finally {
  mock.restoreAll();
}

const cli = JSON.parse(processes.execFileSync(process.execPath, ['aion.cjs', 'rebuild-layout', '[[]]'], {
  cwd: __dirname, input: 'set 123\nskipnz 62\n' + 'gt 1\n'.repeat(62),
  env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
  timeout: 80000, windowsHide: true, encoding: 'utf8',
}));
assert.equal(cli.ok, true);
assert.equal(cli.stepBytes, 696);
assert.deepEqual(cli.stages.map(s => s.launches.length), [14, 14, 6]);
assert.deepEqual(cli.rows, [{ result: 123, state: Array(8).fill(0) }]);
console.log('PASS restricted PATH CLI: 682-byte skip to ret, no slot encoder needed for target');
