'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { build } = require('./build-check.cjs');
const { inspect, expectedObject, checkImage, runPrograms, runBatches } = require('./verify-check.cjs');
const { packIR, unpackIR } = require('./ir.cjs');
const { compileStep, buildBatch, buildPair } = require('./seed.cjs');
const { layouts } = require('./audit.cjs');
const { checkAdapters, checkPipeline } = require('./verify-rows.cjs');

const components = {
  'ir-codec': 'codec', 'validate-record': 'validate',
  'parse-digit': 'digit', 'parse-block': 'block', 'parse-cell': 'cell',
  'layout-width': 'width', 'layout-scan': 'scan', 'layout-fixup': 'fixup',
  'encode-imm': 'imm', 'encode-slot': 'slot', 'encode-flow': 'flow',
  'layout-coff': 'coff', 'layout-image': 'image', 'layout-batch': 'batch', 'effect-slot': 'effect', 'effect-edge': 'edge',
};
const names = Object.keys(components);
const recipes = {
  pack: ['PACK'], check: [], layout: ['LAYOUT'], encode: ['LAYOUT', 'ENCODE'],
  compile: ['LAYOUT', 'ENCODE', 'COMPILE'], batch: ['LAYOUT', 'ENCODE', 'COMPILE', 'BATCH'],
  input: ['INPUT'], output: ['OUTPUT'], effects: ['EFFECTS'], object: ['LAYOUT', 'ENCODE', 'COMPILE', 'OBJECT'],
};
const tools = Object.keys(recipes).map(mode => `aion-${mode}.exe`);
const sources = ['native-build.sh', 'build-tools.sh', 'check-ir.c', 'flat-source.h', 'decimal.h', 'rows.h',
  'pe-image.h', 'integer-pe.h', 'batch-pe.h', 'effects.h', 'step-coff.h',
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
    for (const [mode, features] of Object.entries(recipes)) {
      const tool = `aion-${mode}.exe`;
      const selected = names.filter(name => {
        if (mode === 'input') return name === 'parse-digit';
        if (mode === 'output') return name === 'ir-codec';
        if (name.startsWith('effect-')) return mode === 'effects';
        if (name === 'parse-block' && mode === 'effects') return true;
        if (name === 'layout-coff') return mode === 'object';
        if (name === 'layout-image') return mode === 'compile';
        if (name === 'layout-batch') return mode === 'batch';
        return name === 'ir-codec' || name === 'validate-record' ||
          (name.startsWith('parse-') && features.includes('PACK')) ||
          (name.startsWith('layout-') && features.includes('LAYOUT')) ||
          (name.startsWith('encode-') && features.includes('ENCODE'));
      });
      const defs = features.map(feature => `-DAION_${feature}`);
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

function rebuild(cwd, seed, status = 0, diagnostic) {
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
    assert.match(child.stderr, diagnostic);
    assert.equal(fs.readdirSync(cwd).some(name => name.startsWith('aion-run-')), false);
    return;
  }
  const name = child.stdout.trim();
  assert.match(name, /^aion-run-[a-zA-Z0-9]{6}$/);
  return path.join(cwd, name);
}

function checkSuite(dir) {
  const { expectedEffects } = require('./verify-effects.cjs');
  const { checkCoverage } = require('./verify-constants.cjs');
  const { compactReference, frame } = require('./verify-prune.cjs');
  const constants = frame => run('effects', Buffer.concat([Buffer.from('C\n'), frame]));
  function checkPruned(sources, original, report) {
    const candidate = compactReference(sources, report);
    const compact = run('effects', Buffer.concat([Buffer.from('P\n'), original]));
    assert.deepEqual(compact, frame(candidate));
    const expected = candidate.length === 1 ? buildBatch(candidate[0]) : buildPair(...candidate);
    assert.deepEqual(run('batch', compact), expected.image);
  }
  const options = { cwd: dir, windowsHide: true, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 8192,
    env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') } };
  function run(mode, input, status = 0) {
    const p = spawnSync(path.join(dir, `aion-${mode}.exe`), [], { ...options, input });
    if (p.error) throw p.error;
    const binary = ['pack', 'compile', 'object', 'batch'].includes(mode) ||
      (mode === 'effects' && input.toString('latin1', 0, 2) === 'P\n');
    assert.equal(p.status, status, `${mode}: ${p.stderr}`);
    assert.equal((binary && status ? p.stdout : p.stderr).length, 0);
    if (binary && !status) return p.stdout;
    const reply = JSON.parse(binary ? p.stderr : p.stdout);
    assert.equal(reply.ok, status === 0);
    if (status) assert.deepEqual(Object.keys(reply).sort(), ['error', 'ok']);
    return reply;
  }

  const examples = [...names, 'start', 'ball', 'ball-v2', 'eligible', 'baseline', 'candidate', 'branch', 'nested', 'select-sum'];
  const exits = new Map([['baseline', 32], ['candidate', 22], ['branch', 28], ['nested', 25], ['select-sum', 16]]);
  for (let start = 0; start < examples.length; start += 3) {
    const group = examples.slice(start, start + 3);
    const reports = layouts(group.map(fixture));
    for (const [index, name] of group.entries()) {
      const source = fixture(name);
      const ir = run('pack', source);
      assert.deepEqual(ir, packIR(source));
      assert.deepEqual(run('check', ir), unpackIR(ir));
      assert.deepEqual(run('effects', ir), expectedEffects(source));
      const report = constants(ir);
      checkCoverage([source], report);
      checkPruned([source], ir, report);
      const { matched, ...layout } = reports[index];
      assert.equal(matched, true);
      assert.deepEqual(run('layout', ir), layout);
      assert.deepEqual(run('encode', ir), { ...layout, codeHex: compileStep(source).toString('hex') });
      assert.deepEqual(run('object', ir), expectedObject(source));
      assert.deepEqual(run('batch', ir), buildBatch(source).image);
      const image = run('compile', ir);
      checkImage(source, image);
      if (!exits.has(name)) continue;
      const sample = path.join(dir, 'sample.exe');
      fs.writeFileSync(sample, image, { flag: 'wx' });
      try {
        checkImage(source, fs.readFileSync(sample));
        const p = spawnSync(sample, [], { ...options, stdio: 'ignore', timeout: 2000 });
        if (p.error) throw p.error;
        assert.equal(p.signal, null);
        assert.equal(p.status, exits.get(name), name);
      } finally {
        fs.unlinkSync(sample);
      }
    }
  }
  const pack = source => run('pack', source);
  const pair = [fixture('ball-steer'), fixture('ball-reflect')];
  const frames = Buffer.concat([Buffer.from([2]), ...pair.map(pack)]);
  assert.deepEqual(run('effects', frames), expectedEffects(...pair));
  const refined = constants(frames);
  checkCoverage(pair, refined);
  assert.deepEqual(refined.pair.mayDiscard, [7]);
  checkPruned(pair, frames, refined);
  console.log(`PASS ${examples.length + 1} constant reports x 256 concrete traces, pruned IR and PE bytes`);
  assert.deepEqual(run('batch', frames), buildPair(...pair).image);
  console.log('PASS native steer + reflect pair matches independently encoded PE');
  runPrograms(path.join(dir, 'aion-compile.exe'), pack);
  runBatches(path.join(dir, 'aion-batch.exe'), pack);
  const damaged = packIR(fixture('ball'));
  damaged[7] ^= 1;
  for (const mode of ['check', 'effects', 'layout', 'encode', 'object', 'compile', 'batch']) {
    assert.match(run(mode, damaged, 2).error, /checksum/);
  }
  assert.match(run('pack', '', 2).error, /1\.\.64/);
  console.log(`PASS 8 compiler tools x ${examples.length} sources, ${exits.size} verified runs and 8 clean failures`);
  checkAdapters(path.join(dir, 'aion-input.exe'), path.join(dir, 'aion-output.exe'));
  checkPipeline(dir, source => run('batch', pack(source)));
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
    rebuild(dir, '.', 2, /expected slot/);
    fs.copyFileSync(path.join(__dirname, 'ir-codec.aion'), first);
    const header = path.join(dir, 'step-coff.h');
    const clean = fs.readFileSync(header, 'utf8');
    const entry = 'static void emit_program(uint32_t count) {';
    assert.ok(clean.includes(entry));
    fs.writeFileSync(header, clean.replace(entry, entry + '\n    extern void missing_object_link(void); missing_object_link();'));
    rebuild(dir, '.', 1, /undefined reference[^\n]*missing_object_link/);
    fs.writeFileSync(header, clean);
    console.log('PASS early source error and final link failure both clean the entire build');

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
    console.log(`PASS generation 2 and 3 without Node: ${names.length} COFF objects and all ${tools.length} EXEs match independent reference`);
    checkSuite(third);
  } finally {
    for (const stage of stages) remove(stage, files);
    remove(dir, [...tools, ...sources]);
  }
}

if (require.main === module) verify();
module.exports = { compare, reference, checkSuite, sources, remove };
