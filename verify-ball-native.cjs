'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build: buildTool } = require('./build-check.cjs');
const { build: buildBaseline } = require('./ball.cjs');
const { expectedObject } = require('./verify-check.cjs');
const { verifyWindow } = require('./verify-ball.cjs');

const files = ['build-ball.sh', 'window.c', 'start.aion', 'ball.aion', 'verify-ball.c'];
const outputs = ['start.obj', 'ball.obj', 'AION.exe', 'frame.bmp', 'probe.exe'];
const shell = `set -euo pipefail
compiler=$(command -v gcc)
export PATH="$(dirname "$compiler"):/usr/bin:$(cygpath -u "$WINROOT")/System32"
if command -v node >/dev/null; then exit 90; fi
exec bash build-ball.sh . --verify`;

function run(cwd) {
  const p = spawnSync('bash', ['--noprofile', '--norc', '-c', shell], {
    cwd, encoding: 'utf8', env: { ...process.env, WINROOT: process.env.SystemRoot },
    timeout: 110000, killSignal: 'SIGKILL', windowsHide: true,
  });
  if (p.error) throw p.error;
  return p;
}

function remove(dir, names) {
  for (const name of names) fs.rmSync(path.join(dir, name), { force: true });
  fs.rmdirSync(dir);
}

async function verify() {
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const tools = [];
  let native, baseline;
  try {
    for (const name of files) fs.copyFileSync(path.join(__dirname, name), path.join(dir, name));
    for (const mode of ['pack', 'object']) {
      const tool = buildTool(mode);
      tools.push(tool);
      fs.copyFileSync(tool, path.join(dir, path.basename(tool)));
    }
    const source = path.join(dir, 'ball.aion');
    const original = fs.readFileSync(source);
    fs.writeFileSync(source, 'set 0\nstore 8');
    const rejected = run(dir);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /expected slot/);
    assert.equal(rejected.stdout, '');
    assert.equal(fs.readdirSync(dir).some(name => name.startsWith('aion-run-')), false);
    fs.writeFileSync(source, original);

    const built = run(dir);
    assert.equal(built.status, 0, built.stderr);
    assert.match(built.stdout.trim(), /^aion-run-[a-zA-Z0-9]{6}$/);
    native = path.join(dir, built.stdout.trim());
    for (const [file, symbol] of [['start', 'aion_init'], ['ball', 'aion_tick']]) {
      const expected = expectedObject(fs.readFileSync(path.join(dir, file + '.aion'), 'latin1'));
      expected.write(symbol, expected.length - 10, 'ascii');
      const actual = fs.readFileSync(path.join(native, file + '.obj'));
      assert.deepEqual(actual, expected);
    }
    console.log('PASS isolated build without Node, invalid source cleanup, both complete COFF objects');

    baseline = buildBaseline(true);
    await verifyWindow(baseline, true);
    await verifyWindow(native, true);
    const before = fs.readFileSync(path.join(baseline, 'frame.bmp'));
    const after = fs.readFileSync(path.join(native, 'frame.bmp'));
    assert.equal(before.length, 54 + 816 * 568 * 4);
    assert.ok(before.equals(after), 'captured collision frames differ');
    console.log('PASS both windows: frame 53 identical across 816 x 568 pixels');
  } finally {
    if (baseline) remove(baseline, ['AION.exe', 'frame.bmp', 'probe.exe']);
    if (native) remove(native, outputs);
    for (const tool of tools) remove(path.dirname(tool), [path.basename(tool)]);
    remove(dir, [...files, ...tools.map(tool => path.basename(tool))]);
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
