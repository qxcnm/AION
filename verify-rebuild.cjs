'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const processes = require('node:child_process');
const { mock } = require('node:test');
const { buildBatch, compileStep, rebuildBatch } = require('./seed.cjs');

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
}

const ball = fixture('ball');
const images = ['encode-imm', 'encode-slot', 'encode-flow'].map(name => buildBatch(fixture(name)).image);
const target = buildBatch(ball).image;
const chain = [...images, ...images, ...images, target];
const cases = '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]';
const launches = [];
const spawn = processes.spawnSync;
let corruptAt = -1;

// Observe actual process launches; corrupt only a completed encoder's returned data.
mock.method(processes, 'spawnSync', (file, args, options) => {
  const index = launches.length;
  assert.deepEqual(fs.readFileSync(file), chain[index]);
  assert.equal(options.timeout, 2000);
  launches.push({ file, count: options.input.length / 32 });
  const child = spawn(file, args, options);
  if (index === corruptAt) {
    assert.equal(child.status, 0);
    child.stdout[12] ^= 1;
  }
  return child;
});
const { withVerified } = require('./batch.cjs');
const { rebuild } = require('./rebuild.cjs');

function checkFiles(count) {
  assert.equal(launches.length, count);
  assert.equal(new Set(launches.map(x => x.file)).size, count);
  for (const { file } of launches) assert.equal(fs.existsSync(path.dirname(file)), false);
  launches.length = 0;
}

try {
  const result = rebuild(ball, cases);
  assert.deepEqual(result.rows, [
    { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
    { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
    { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  ]);
  assert.deepEqual(launches.map(x => x.count), [51, 77, 28, 51, 77, 28, 16, 37, 10, 3]);
  checkFiles(10);
  console.log('PASS 9 native encoder invocations and 1 target, images, rows and cleanup');

  for (corruptAt of [0, 3, 6]) {
    assert.throws(() => rebuild(ball, cases), /step differs from seed/);
    checkFiles(corruptAt + 3);
  }
  corruptAt = -1;
  console.log('PASS one-bit output faults in generations 1, 2 and 3 blocked before next stage');

  const step = compileStep(ball);
  assert.throws(() => rebuildBatch(ball, step.subarray(1)), /invalid step length/);
  const wrong = Buffer.from(step);
  wrong[0] ^= 1;
  assert.throws(() => rebuildBatch(ball, wrong), /step differs/);
  assert.throws(() => withVerified(ball, target.subarray(1), assert.fail), /invalid image length/);
  assert.throws(() => withVerified(ball, images[0], assert.fail), /image differs/);
  for (const offset of [0, 512, target.length - 1]) {
    const copy = Buffer.from(target);
    copy[offset] ^= 1;
    assert.throws(() => withVerified(ball, copy, assert.fail), /image differs/);
  }
  let diskFile;
  assert.throws(() => withVerified(ball, target, (run, file) => {
    diskFile = file;
    const changed = Buffer.from(target);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(file, changed);
    run(cases);
  }), /image changed on disk/);
  assert.equal(fs.existsSync(path.dirname(diskFile)), false);
  assert.throws(() => rebuild('set 0\nload 8', cases), SyntaxError);
  assert.throws(() => rebuild(ball, '[[1],[4294967296]]'), SyntaxError);
  checkFiles(0);
  console.log('PASS invalid inputs, step, PE header, code, padding, swapped and changed files: no launches');
} finally {
  mock.restoreAll();
}

const cli = JSON.parse(processes.execFileSync(process.execPath, ['aion.cjs', 'rebuild',
  '[[0,0,64,0,65,0],[1,0,64,0,1,0],[]]'], {
  cwd: __dirname, input: fixture('eligible'), encoding: 'utf8', timeout: 30000, windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
}));
assert.equal(cli.ok, true);
assert.deepEqual(cli.stages.map(s => s.generation), [1, 2, 3]);
assert.deepEqual(cli.stages.map(s => s.imageBytes), [[2048, 2048, 2048], [2048, 2048, 2048], [2048]]);
assert.deepEqual(cli.rows, [
  { result: 2, state: [0, 0, 64, 0, 65, 0, 2, 0] },
  { result: 7, state: [1, 0, 64, 0, 1, 0, 7, 0] },
  { result: 0, state: Array(8).fill(0) },
]);
console.log('PASS rebuild CLI on restricted PATH: selection masks 2, 7, 0');
