'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compare, reference, checkSuite, sources, remove } = require('./verify-tools.cjs');
const { expectedObject } = require('./verify-check.cjs');

// MinGW installs ld and gcc side by side. Expose only the two binutils used by the reuse path.
const isolated = `set -euo pipefail
export REAL_LD=$(command -v ld) REAL_NM=$(command -v nm)
export PATH="$PWD/bin:/usr/bin:$(cygpath -u "$WINROOT")/System32"
for tool in node gcc cc clang as; do
    if command -v "$tool" >/dev/null; then exit 90; fi
done
exec bash build-tools.sh "$@"`;

function run(cwd, args, rejection) {
  const before = fs.readdirSync(cwd);
  const command = args.includes('--reuse') ? ['-c', isolated, 'relink'] : ['build-tools.sh'];
  const p = spawnSync('bash', ['--noprofile', '--norc', ...command, ...args], {
    cwd, encoding: 'utf8', timeout: 180000, windowsHide: true, killSignal: 'SIGKILL',
    env: { ...process.env, WINROOT: process.env.SystemRoot },
  });
  if (p.error) throw p.error;
  if (rejection) {
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stderr, rejection);
    assert.equal(p.stdout, '');
    assert.deepEqual(fs.readdirSync(cwd), before);
    return;
  }
  assert.equal(p.status, 0, p.stderr);
  const [name, pin] = p.stdout.trim().split(' ');
  assert.match(name, /^aion-run-[a-zA-Z0-9]{6}$/);
  return { name, dir: path.join(cwd, name), pin };
}

function verify() {
  const expected = reference();
  const root = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const seeds = ['aion-pack.exe', 'aion-object.exe'];
  const bin = path.join(root, 'bin');
  const built = [];
  let platform;
  try {
    fs.mkdirSync(bin);
    for (const tool of ['ld', 'nm']) {
      const script = `#!/usr/bin/bash\nexec "$REAL_${tool.toUpperCase()}" "$@"\n`;
      fs.writeFileSync(path.join(bin, tool), script, { flag: 'wx', mode: 0o755 });
    }
    for (const file of sources) fs.copyFileSync(path.join(__dirname, file), path.join(root, file));
    for (const seed of seeds) fs.writeFileSync(path.join(root, seed), expected.get(seed), { flag: 'wx' });
    platform = run(root, ['--prepare-platform']);
    assert.match(platform.pin, /^[a-f0-9]{64}$/);
    const objects = ['batch', 'check', 'compile', 'effects', 'encode', 'input', 'layout', 'object', 'output', 'pack']
      .map(mode => `${mode}.platform.obj`);
    assert.deepEqual(fs.readdirSync(platform.dir).sort(), objects);
    const reuse = ['--reuse', platform.name, platform.pin];
    const wrong = (platform.pin[0] === '0' ? '1' : '0') + platform.pin.slice(1);
    run(root, ['.', '--reuse', platform.name, wrong], /platform pin mismatch/);
    run(root, ['.', '--reuse', platform.name, 'x'], /invalid|trusted platform pin/);
    run(root, ['.', '--reuse', '..', platform.pin], /invalid platform directory/);
    for (const file of [path.join(platform.dir, objects[0]), path.join(root, 'flat-source.h')]) {
      const saved = fs.readFileSync(file);
      const damaged = Buffer.from(saved);
      damaged[damaged.length - 1] ^= 1;
      fs.writeFileSync(file, damaged);
      run(root, ['.', ...reuse], /platform pin mismatch/);
      fs.writeFileSync(file, saved);
    }
    console.log('PASS rejected wrong pin, malformed pin, invalid directory, modified object and stale source');

    const first = run(root, ['.', ...reuse]);
    built.push(first.dir);
    compare(first.dir, expected);
    const second = run(root, [first.name, ...reuse]);
    built.push(second.dir);
    compare(second.dir, expected);
    for (const dir of built) assert.deepEqual(fs.readdirSync(dir).sort(), [...expected.keys()].sort());
    console.log('PASS 2 relink generations, all 25 files match full source build without Node, compiler or assembler on PATH');
    checkSuite(second.dir);

    const direct = run(root, ['--named', second.name, ...reuse]);
    built.push(direct.dir);
    compare(direct.dir, expected);
    assert.deepEqual(fs.readdirSync(direct.dir).sort(), [...expected.keys()].sort());
    console.log('PASS direct component symbols reproduce all 25 files in the isolated build');

    const file = path.join(root, 'parse-digit.aion');
    const source = fs.readFileSync(file, 'latin1').trimEnd() + '\nadd 0\n';
    fs.writeFileSync(file, source);
    const updated = run(root, ['--named', direct.name, ...reuse]);
    built.push(updated.dir);
    const changed = [...expected].filter(([name, bytes]) => !fs.readFileSync(path.join(updated.dir, name)).equals(bytes));
    assert.deepEqual(changed.map(([name]) => name).sort(), ['aion-input.exe', 'aion-pack.exe', 'parse-digit.obj']);
    assert.deepEqual(fs.readFileSync(path.join(updated.dir, 'parse-digit.obj')), expectedObject(source, 'aion_digit'));
    console.log('PASS changing only parse-digit.aion updates its object, input adapter and front end');
  } finally {
    for (const dir of built) remove(dir, [...expected.keys()]);
    if (platform) remove(platform.dir, fs.readdirSync(platform.dir).filter(f => f.endsWith('.platform.obj')));
    remove(bin, ['ld', 'nm']);
    remove(root, [...sources, ...seeds]);
  }
}

verify();
