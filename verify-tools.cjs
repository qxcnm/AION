'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { build } = require('./build-check.cjs');
const { inspect, expectedObject } = require('./verify-check.cjs');
const { packIR } = require('./ir.cjs');

const components = {
  'ir-codec': 'codec', 'validate-record': 'validate',
  'parse-digit': 'digit', 'parse-block': 'block', 'parse-cell': 'cell',
  'layout-width': 'width', 'layout-scan': 'scan', 'layout-fixup': 'fixup',
  'encode-imm': 'imm', 'encode-slot': 'slot', 'encode-flow': 'flow',
};
const names = Object.keys(components);
const tools = ['aion-pack.exe', 'aion-object.exe'];
const sources = ['native-build.sh', 'build-tools.sh', 'check-ir.c', 'flat-source.h', 'step-coff.h',
  ...names.map(name => `${name}.aion`)];
const files = [...names.map(name => `${name}.obj`), ...tools];
const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');

function remove(dir, paths) {
  for (const name of paths) fs.rmSync(path.join(dir, name), { force: true });
  fs.rmdirSync(dir);
}

function reference() {
  const cwd = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  try {
    for (const name of names) {
      const object = expectedObject(fixture(name), 'aion_' + components[name]);
      fs.writeFileSync(path.join(cwd, name + '.obj'), object, { flag: 'wx' });
    }
    for (const tool of tools) {
      const front = tool === 'aion-pack.exe';
      const selected = names.filter(name => name === 'ir-codec' || name === 'validate-record' || name.startsWith('parse-') === front);
      const defs = front ? ['-DAION_PACK'] : ['-DAION_LAYOUT', '-DAION_ENCODE', '-DAION_COMPILE', '-DAION_OBJECT'];
      execFileSync('gcc', ['-std=c11', '-m64', '-Os', '-Wall', '-Wextra', '-Werror', '-Wl,--no-insert-timestamp',
        '-nostdlib', '-Wl,--entry=start', '-s', ...defs, '-o', tool, path.join(__dirname, 'check-ir.c'),
        ...selected.map(name => name + '.obj'), '-lkernel32'], {
        cwd, timeout: 30000, env: { ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd },
      });
    }
    return new Map(files.map(name => [name, fs.readFileSync(path.join(cwd, name))]));
  } finally {
    remove(cwd, files);
  }
}

function compare(dir, expected) {
  for (const [name, bytes] of expected) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.size === bytes.length && fs.readFileSync(file).equals(bytes), `mismatch: ${name}`);
  }
}

function rebuild(cwd, seed, status = 0) {
  const command = `set -euo pipefail
compiler=$(command -v gcc)
export PATH="$(dirname "$compiler"):/usr/bin:$(cygpath -u "$WINROOT")/System32"
if command -v node >/dev/null; then exit 90; fi
exec bash build-tools.sh "$1"`;
  const child = spawnSync('bash', ['--noprofile', '--norc', '-c', command, 'rebuild', seed], {
    cwd, timeout: 200000, killSignal: 'SIGKILL', windowsHide: true, encoding: 'utf8',
    env: { ...process.env, WINROOT: process.env.SystemRoot },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr);
  if (status) {
    assert.equal(child.stdout, '');
    assert.match(child.stderr, /expected slot/);
    return;
  }
  const name = child.stdout.trim();
  assert.match(name, /^aion-run-[a-zA-Z0-9]{6}$/);
  return path.join(cwd, name);
}

function verify() {
  const expected = reference();
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const stages = [];
  try {
    for (const file of sources) fs.copyFileSync(path.join(__dirname, file), path.join(dir, file));
    for (const mode of ['pack', 'object']) {
      const seed = build(mode);
      const name = path.basename(seed);
      try { fs.copyFileSync(seed, path.join(dir, name)); }
      finally { remove(path.dirname(seed), [name]); }
    }
    const first = path.join(dir, 'ir-codec.aion');
    fs.writeFileSync(first, 'set 1\nload 8');
    rebuild(dir, '.', 2);
    assert.equal(fs.readdirSync(dir).some(name => name.startsWith('aion-run-')), false);
    fs.copyFileSync(path.join(__dirname, 'ir-codec.aion'), first);
    console.log('PASS invalid source stops native build and cleans staging');

    const second = rebuild(dir, '.');
    stages.push(second);
    compare(second, expected);
    for (const file of tools) inspect(path.join(second, file));
    const object = path.join(second, 'encode-imm.obj');
    const original = fs.readFileSync(object);
    const changed = Buffer.from(original);
    changed[changed.length - 22] ^= 1;
    fs.writeFileSync(object, changed);
    assert.throws(() => compare(second, expected), /mismatch: encode-imm.obj/);
    fs.writeFileSync(object, original);
    compare(second, expected);
    const third = rebuild(dir, path.basename(second));
    stages.push(third);
    compare(third, expected);
    console.log('PASS generation 2 and 3 without Node: 11 COFF objects and both EXEs match independent reference');

    const run = (tool, input) => execFileSync(path.join(third, tool), [], {
      input, cwd: third, windowsHide: true, timeout: 8000, maxBuffer: 1024,
      env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
    });
    for (const name of [...names, 'start', 'ball']) {
      const source = fixture(name);
      const ir = run(tools[0], source);
      assert.deepEqual(ir, packIR(source));
      assert.deepEqual(run(tools[1], ir), expectedObject(source));
    }
    console.log('PASS generation 3: all 11 component sources and both ball functions');
  } finally {
    for (const stage of stages) remove(stage, files);
    remove(dir, [...tools, ...sources]);
  }
}

if (require.main === module) verify();
module.exports = { compare, reference };
