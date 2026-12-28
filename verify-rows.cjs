'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build } = require('./build-check.cjs');
const { pack } = require('./batch.cjs');
const { buildBatch, compileStep } = require('./seed.cjs');
const { link } = require('./native.cjs');
const { inspect, pipe } = require('./verify-check.cjs');

const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };

function invoke(file, input, status = 0) {
  const p = spawnSync(file, [], { cwd: path.dirname(file), input, env, windowsHide: true,
    timeout: 8000, maxBuffer: 33000, killSignal: 'SIGKILL' });
  if (p.error) throw p.error;
  assert.equal(p.status, status, p.stderr.toString());
  if (!status) {
    assert.equal(p.stderr.length, 0);
    return p.stdout;
  }
  assert.equal(p.stdout.length, 0);
  const reply = JSON.parse(p.stderr);
  assert.equal(reply.ok, false);
  assert.equal(typeof reply.error, 'string');
  return reply;
}

function checkAdapters(input, output) {
  const full = Array.from({ length: 256 }, () => Array(8).fill(0xffffffff));
  const padded = JSON.stringify(full).padEnd(24576);
  for (const text of ['[[]]', ' \r\n[ [ 0,\t1, 4294967295 ], [],[7]]\r\n', padded]) {
    assert.deepEqual(invoke(input, text), pack(text));
  }
  const invalid = ['', '[]', '0', '[0]', '[null]', '[[1],null]', '[[1],]', '[[,]]', '[[1,]]', '[[1,,2]]',
    '[[1 2]]', '[[1][2]]', '[[1]]x', '[[1]]\0', '[[1]', '[[01]]', '[[-1]]', '[[+1]]', '[[1.2]]',
    '[[1e2]]', '[["1"]]', '[[[1]]]', '[[１]]', '[[4294967296]]', '[[12345678901]]', padded + ' ',
    JSON.stringify([...full, []]), '[[0,1,2,3,4,5,6,7,8]]'];
  for (const text of invalid) {
    assert.throws(() => pack(text), SyntaxError);
    invoke(input, text, 2);
  }
  for (const [text, row, slot] of [['[[1],[2,4294967296]]', 2, 1], ['[[1],[01]]', 2, 0],
    ['[[0,1,2,3,4,5,6,7,8]]', 1, 8], [JSON.stringify([...full.slice(1), [7, -1]]), 256, 1]]) {
    const reply = invoke(input, text, 2);
    assert.deepEqual([reply.row, reply.slot], [row, slot]);
  }
  const result = JSON.parse(invoke(output, Buffer.alloc(9216, 255)));
  assert.deepEqual(result, { ok: true, rows: full.map(state => ({ result: 0xffffffff, state })) });
  for (const n of [0, 1, 32, 35, 37, 9215, 9217]) invoke(output, Buffer.alloc(n), 2);
  console.log(`PASS 24576-byte JSON, 256 maximal rows, ${invalid.length} invalid arrays, 4 locations, 7 invalid result streams`);
}

function runRows(dir, inputs, expectedImage) {
  assert.deepEqual(fs.readFileSync(path.join(dir, 'states.exe')), expectedImage);
  const shell = `set -euo pipefail
export PATH="/usr/bin:$(cygpath -u "$WINROOT")/System32"
for tool in node gcc; do if command -v "$tool" >/dev/null; then exit 90; fi; done
timeout 7s ./aion-input.exe | timeout 2s ./states.exe | timeout 7s ./aion-output.exe`;
  const p = spawnSync('bash', ['--noprofile', '--norc', '-c', shell], { cwd: dir, input: JSON.stringify(inputs),
    env: { ...process.env, WINROOT: process.env.SystemRoot }, timeout: 12000, windowsHide: true, killSignal: 'SIGKILL' });
  if (p.error) throw p.error;
  assert.equal(p.status, 0, p.stderr.toString());
  assert.equal(p.stderr.length, 0);
  const reply = JSON.parse(p.stdout);
  assert.equal(reply.ok, true);
  assert.equal(reply.rows.length, inputs.length);
  return reply;
}

function checkPipeline(dir, compile) {
  const file = path.join(dir, 'states.exe');
  const cases = [[360, 180, 5, 4], [585, 360, 5, 4], [720, 0, 5, 4, 6, 0, 0xffffffff]];
  const rows = Array.from({ length: 256 }, (_, i) => [i, 0, 64, i % 2, 65, 0, 255 - i, 0xffffffff - i]);
  for (const [name, inputs, expected] of [
    ['ball', cases, [
      { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
      { result: 356, state: [590, 356, 5, 0xfffffffc, 0, 12, 1, 0] },
      { result: 4, state: [715, 4, 0xfffffffb, 4, 6, 12, 1, 0] },
    ]],
    ['eligible', rows, rows.map(row => {
      const result = Number(row[0] > 0 && row[0] <= 64) + (row[3] ? 0 : 2);
      return { result, state: [...row.slice(0, 6), result, row[7]] };
    })],
  ]) {
    const source = fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
    const image = compile(source), expectedImage = buildBatch(source).image;
    assert.deepEqual(image, expectedImage);
    fs.writeFileSync(file, image, { flag: 'wx' });
    try {
      assert.deepEqual(runRows(dir, inputs, expectedImage), { ok: true, rows: expected });
    } finally {
      fs.unlinkSync(file);
    }
  }
  console.log('PASS native JSON pipeline without Node or GCC: ball, 256 eligible results and 2048 slots');
}

function checkFaults(dir) {
  const file = path.join(dir, 'fault.exe');
  const results = Buffer.alloc(72);
  results.writeUInt32LE(256, 68);
  for (const [mode, name, replacement, data] of [
    ['INPUT', 'digit', 'set 0', '[[0],[1]]'], ['OUTPUT', 'codec', 'set 2\nstore 7', results],
  ]) {
    const code = compileStep(replacement);
    const assembly = `.text\n.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    try {
      link(dir, 'check-ir.c', 'fault.exe', assembly, ['-nostdlib', '-Wl,--entry=start', '-s', `-DAION_${mode}`]);
      const error = invoke(file, data, 1);
      assert.equal(error.row, 2);
      assert.match(error.error, /disagreement/);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
  console.log('PASS faulty digit and codec rejected in row 2 with empty stdout');
}

async function verify() {
  const files = [];
  try {
    for (const mode of ['input', 'output']) files.push(build(mode));
    for (const file of files) inspect(file);
    const [input, output] = files;
    checkAdapters(input, output);
    checkFaults(path.dirname(input));
    const data = Buffer.from('[[4294967295,0],[]]');
    await pipe(input, data, pack(data.toString()), true);
    await pipe(output, Buffer.alloc(36), { ok: true, rows: [{ result: 0, state: Array(8).fill(0) }] }, false);
    for (const file of files) await pipe(file, null, null, true);
    console.log('PASS both fragmented streams and stdin timeouts');
  } finally {
    for (const file of files) {
      fs.unlinkSync(file);
      fs.rmdirSync(path.dirname(file));
    }
  }
}

if (require.main === module) verify().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { checkAdapters, checkPipeline, runRows };
