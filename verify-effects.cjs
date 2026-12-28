'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse } = require('./parse.cjs');
const { packIR } = require('./ir.cjs');
const { batch } = require('./batch.cjs');
const { compileStep } = require('./seed.cjs');
const { kernel } = require('./audit.cjs');
const { link } = require('./native.cjs');

const slots = Array.from({ length: 8 }, (_, i) => i);

// Enumerate first-access histories forward, merging only identical histories at the same instruction.
function histories(program, slot) {
  const at = Array.from({ length: program.length + 1 }, () => new Set());
  at[0].add('');
  for (const [i, { op, value }] of program.entries()) {
    for (let seen of at[i]) {
      if (slot === value) {
        if (!seen && (op === 'load' || op === 'plus')) seen = 'R';
        if (op === 'store' && !seen.includes('W')) seen += 'W';
      }
      at[i + 1].add(seen);
      if (op === 'skipz' || op === 'skipnz') at[i + 1 + value].add(seen);
    }
  }
  return [...at.at(-1)];
}

function expectedEffects(...sources) {
  const programs = sources.map(parse);
  const paths = programs.map(program => slots.map(slot => histories(program, slot)));
  const reads = history => history.startsWith('R');
  const writes = history => history.includes('W');
  const discards = history => history.startsWith('W');
  const report = { ok: true, paths: 'structural', programs: paths.map((p, i) => ({
    instructions: programs[i].length,
    readsInput: slots.filter(s => p[s].some(reads)),
    writeFirst: slots.filter(s => p[s].some(discards)),
    mayWrite: slots.filter(s => p[s].some(writes)),
    mustWrite: slots.filter(s => p[s].every(writes)),
    preserves: slots.filter(s => !p[s].some(writes)),
  })) };
  if (programs.length === 2) {
    const [a, b] = paths;
    const pairs = slots.map(s => a[s].flatMap(left => b[s].map(right => [left, right])));
    const passed = ([l, r]) => writes(l) && reads(r);
    const lost = ([l, r]) => writes(l) && discards(r);
    report.pair = {
      external: slots.filter(s => pairs[s].some(([l, r]) => reads(l + r))),
      provided: slots.filter(s => pairs[s].some(passed) && a[s].every(writes)),
      conditional: slots.filter(s => pairs[s].some(passed) && !a[s].every(writes)),
      mayDiscard: slots.filter(s => pairs[s].some(lost)),
      mustDiscard: slots.filter(s => pairs[s].every(lost)),
    };
  }
  return report;
}

function checkKernel() {
  const source = kernel('effect');
  const inputs = [];
  for (let id = 1; id <= 12; ++id) for (const slot of slots) {
    for (const operand of [slot, (slot + 1) % 8]) for (let flags = 0; flags < 16; ++flags) {
      inputs.push([id, operand, slot, flags]);
    }
  }
  for (let start = 0; start < inputs.length; start += 256) {
    const rows = inputs.slice(start, start + 256);
    const actual = batch(source, JSON.stringify(rows)).rows;
    for (const [i, [id, operand, slot, flags]] of rows.entries()) {
      let value = flags;
      if (slot === operand && id === 7) value = 6;
      if (slot === operand && (id === 6 || id === 8)) value = 1 + 4 * Math.floor(flags / 4);
      assert.deepEqual(actual[i], { result: value, state: [...rows[i], value, 0, 0, 0] });
    }
  }
  console.log(`PASS ${inputs.length} slot transfers covering every opcode, slot and 4-bit successor mask`);
}

function verify() {
  checkKernel();
  const { prepare, tools } = require('./prepare-run.cjs');
  const { remove } = require('./verify-tools.cjs');
  const dir = prepare();
  const names = ['left.aion', 'right.aion'];
  const exe = path.join(dir, 'aion-effects.exe');
  const ir = (...sources) => Buffer.concat([Buffer.from([2]), ...sources.map(packIR)]);
  function analyze(bytes, status = 0, file = exe) {
    const p = spawnSync(file, [], { cwd: dir, input: bytes, timeout: 8000, windowsHide: true, maxBuffer: 8192,
      env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') } });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stdout.toString());
    assert.equal(p.stderr.length, 0);
    const report = JSON.parse(p.stdout);
    assert.equal(report.ok, !status);
    if (status) assert.equal(report.programs, undefined);
    return report;
  }
  function cli(sources, input) {
    sources.forEach((s, i) => fs.writeFileSync(path.join(dir, names[i]), s));
    const args = ['run.sh', ...(input ? [] : ['--effects']), ...(sources.length === 2 ? ['--pair'] : []), ...names.slice(0, sources.length)];
    const p = spawnSync('bash', args, { cwd: dir, input: input || '', timeout: 20000, killSignal: 'SIGKILL' });
    if (p.error) throw p.error;
    assert.equal(p.status, 0, p.stdout.toString());
    assert.equal(p.stderr.length, 0);
    return JSON.parse(p.stdout);
  }
  try {
    const paths = ['set 0', 'set 0\nifnz\nstore 1\nend', 'set 0\nload 1\nstore 1\nplus 1',
      'set 1\nstore 7\nload 7', 'set 1\n' + 'skipnz 1\n'.repeat(62) + 'plus 7',
      'set 0\nload 0\nifz\nstore 3\nifnz\nplus 2\nend\nend\nload 3',
      'set 0\neach 1 2,3 4,6 7\nload $0\nifnz\nstore $1\nend\nend',
      'set 0\nload 1\nskipz 2\nstore 0\nskipnz 1\nload 0\nstore 6'];
    for (const left of paths) {
      assert.deepEqual(analyze(packIR(left)), expectedEffects(left));
      for (const right of paths) assert.deepEqual(analyze(ir(left, right)), expectedEffects(left, right));
    }
    console.log('PASS 8 single and 64 paired reports vs forward enumeration including dense and nested branches');

    const a = 'set 0\nload 0\nifnz\nstore 2\nend\nstore 3\nstore 7';
    const b = 'set 9\nstore 7\nload 2\nplus 3\nstore 4';
    assert.deepEqual(cli([a]), expectedEffects(a));
    const report = cli([a, b]);
    assert.deepEqual(report.pair, { external: [0, 2], provided: [3], conditional: [2], mayDiscard: [7], mustDiscard: [7] });
    assert.deepEqual(cli([a, b], '[[0,8,11],[1,8,11]]').rows, [
      { result: 11, state: [0, 8, 11, 0, 11, 0, 0, 9] },
      { result: 2, state: [1, 8, 1, 1, 2, 0, 0, 9] },
    ]);
    const motion = ['ball-steer', 'ball-reflect'].map(n => fs.readFileSync(path.join(__dirname, `${n}.aion`), 'latin1'));
    assert.deepEqual(cli(motion), expectedEffects(...motion));
    assert.deepEqual(cli(motion.reverse()), expectedEffects(...motion));
    console.log('PASS external fallback, handoff, unconditional overwrite, real states and both ball orders');

    const stream = ir(a, b);
    for (const end of [1 + packIR(a).length, stream.length]) {
      const bad = Buffer.from(stream);
      bad[end - 1] ^= 1;
      const error = analyze(bad, 2);
      assert.equal(error.program, end === stream.length ? 2 : 1);
      assert.match(error.error, /checksum/);
    }
    analyze(stream.subarray(0, -1), 2);
    analyze(Buffer.concat([stream, Buffer.alloc(1)]), 2);
    const assembly = ['codec', 'validate', 'block', 'effect', 'edge'].map(name => {
      const code = compileStep(name === 'effect' ? 'set 0' : kernel(name));
      return `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }).join('');
    link(dir, 'check-ir.c', 'fault.exe', '.text\n' + assembly, ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_EFFECTS']);
    assert.match(analyze(stream, 1, path.join(dir, 'fault.exe')).error, /slot effect disagreement/);
    console.log('PASS both checksum faults, truncated and trailing bytes, faulty component rejected without partial report');
  } finally {
    remove(dir, [...tools, 'run.sh', ...names, 'fault.exe']);
  }
}

if (require.main === module) verify();
module.exports = { expectedEffects };
