'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { parse } = require('./parse.cjs');
const { packIR } = require('./ir.cjs');
const { buildBatch, buildPair, compileStep } = require('./seed.cjs');
const { pack } = require('./batch.cjs');
const { checkCoverage } = require('./verify-constants.cjs');
const { kernel } = require('./audit.cjs');
const { link } = require('./native.cjs');

const frame = sources => sources.length === 1 ? packIR(sources[0]) : Buffer.concat([Buffer.from([2]), ...sources.map(packIR)]);
const build = sources => sources.length === 1 ? buildBatch(sources[0]) : buildPair(...sources);
const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');

// Repeatedly filter original indices, independently of the compiler's reverse suffix counts.
function compactReference(sources, report) {
  assert.equal(report.paths, 'constants');
  assert.equal(report.programs.length, sources.length);
  return sources.map((source, index) => {
    const program = parse(source), facts = report.programs[index];
    assert.equal(facts.instructions, program.length);
    let live = program.map(({ op, value }, i) => ({ op, value, i,
      target: op === 'skipz' || op === 'skipnz' ? i + 1 + value : null,
    })).filter(({ i }) => !facts.unreachable.includes(i + 1));
    for (;;) {
      const kept = live.filter(({ target }, j) => target === null || live[j + 1]?.i < target);
      if (kept.length === live.length) break;
      live = kept;
    }
    return live.map(({ op, value, target }, j) => {
      if (target !== null) value = live.slice(j + 1).filter(item => item.i < target).length;
      return `${op} ${value}`;
    }).join('\n');
  });
}

function verify() {
  const { prepare, tools } = require('./prepare-run.cjs');
  const { remove } = require('./verify-tools.cjs');
  const dir = prepare();
  const names = ['left.aion', 'right.aion'];
  const options = { cwd: dir, timeout: 8000, windowsHide: true, killSignal: 'SIGKILL', maxBuffer: 9216,
    env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') } };
  const rows = Array.from({ length: 256 }, (_, i) => [i % 2 ? 718 : 0, i % 4 ? 359 : 0,
    i & 32 ? 5 : 0xfffffffb, i & 64 ? 4 : 0xfffffffc, i % 32, i % 13, i & 128 ? 0xffffffff : i, 99]);
  const input = pack(JSON.stringify(rows));
  function invoke(name, bytes, status = 0) {
    const p = spawnSync(path.join(dir, name), [], { ...options, input: bytes });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stderr.toString());
    if (status) {
      assert.equal(p.stdout.length, 0);
      const reply = JSON.parse(p.stderr);
      assert.equal(reply.ok, false);
      return reply;
    }
    assert.equal(p.stderr.length, 0);
    return p.stdout;
  }
  function prune(bytes, status, tool = 'aion-effects.exe') {
    return invoke(tool, Buffer.concat([Buffer.from('P\n'), bytes]), status);
  }
  function cli(sources, status = 0) {
    sources.forEach((source, i) => fs.writeFileSync(path.join(dir, names[i]), source));
    const args = ['run.sh', '--pruned-ir', ...(sources.length === 2 ? ['--pair'] : []), ...names.slice(0, sources.length)];
    const p = spawnSync('bash', args, { cwd: dir, timeout: 20000, killSignal: 'SIGKILL', windowsHide: true });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stderr.toString());
    if (status) {
      assert.equal(p.stdout.length, 0);
      return JSON.parse(p.stderr);
    }
    assert.equal(p.stderr.length, 0);
    return p.stdout;
  }
  function execute(bytes, sources) {
    const image = invoke('aion-batch.exe', bytes);
    const seed = build(sources);
    assert.deepEqual(image, seed.image);
    const file = path.join(dir, 'step.exe');
    fs.writeFileSync(file, image, { flag: 'wx' });
    try {
      assert.deepEqual(fs.readFileSync(file), seed.image);
      const p = spawnSync(file, [], { ...options, input, timeout: 2000 });
      if (p.error) throw p.error;
      assert.equal(p.status, 0);
      assert.equal(p.stderr.length, 0);
      assert.equal(p.stdout.length, rows.length * 36);
      return { output: p.stdout, sizes: [seed.instructions, seed.stepBytes, image.length] };
    } finally { fs.unlinkSync(file); }
  }
  function experiment(label, sources, expected) {
    const original = frame(sources);
    const report = JSON.parse(invoke('aion-effects.exe', Buffer.concat([Buffer.from('C\n'), original])));
    const candidate = compactReference(sources, report);
    if (expected) assert.deepEqual(candidate, expected);
    const compact = prune(original);
    assert.deepEqual(compact, frame(candidate));
    assert.deepEqual(prune(compact), compact);
    const before = execute(original, sources), after = execute(compact, candidate);
    const oracle = checkCoverage(sources, report, rows);
    assert.deepEqual(before.output, after.output);
    assert.deepEqual(Array.from({ length: rows.length * 9 }, (_, i) => after.output.readUInt32LE(i * 4)),
      oracle.flatMap(row => [row.result, ...row.state]));
    console.log(`PASS ${label}: ${before.sizes.join('/')} -> ${after.sizes.join('/')} (ops/code/EXE), ${rows.length} rows`);
    return compact;
  }
  try {
    const motion = [fixture('ball-steer'), fixture('ball-reflect')];
    const optimized = experiment('steer + reflect', motion);
    assert.deepEqual(cli(motion), optimized);
    assert.deepEqual(experiment('reflect alone', [motion[1]]), frame([motion[1]]));
    const dense = 'set 0\nskipz 62\n' + 'gt 1\n'.repeat(62);
    assert.deepEqual(experiment('skip to return', [dense], ['set 0']), cli([dense]));
    experiment('crossing jumps', ['set 0\nload 0\nskipz 4\nand 0\nskipz 4\nadd 8\nstore 1\nadd 5\nstore 2\nadd 1'],
      ['set 0\nload 0\nskipz 2\nand 0\nskipz 2\nadd 5\nstore 2\nadd 1']);
    experiment('nested empty skips', ['set 0\nload 0\nskipz 3\nand 0\nskipz 1\nstore 3\nadd 2'],
      ['set 0\nload 0\nskipz 1\nand 0\nadd 2']);
    experiment('branch cascade', ['set 0\nskipnz 1\nskipz 1\nstore 7'], ['set 0']);
    experiment('both components', ['set 4294967295\nadd 1\nifnz\nstore 0\nend\nstore 1', 'set 7\nplus 1\nskipnz 1\nstore 6'],
      ['set 4294967295\nadd 1\nstore 1', 'set 7\nplus 1']);
    const max = 'set 1\n' + 'shr 0\n'.repeat(63);
    experiment('full pair', [max, max], [max.trimEnd(), max.trimEnd()]);
    assert.equal(cli([dense, 'set 0\nstore 8'], 2).program, 2);
    assert.match(prune(frame([dense, dense]), 2).error, /699/);
    const bad = frame(['set 0\nskipz 1\nstore 1']);
    bad.writeUInt32LE(8, 17);
    bad.writeUInt32LE(crc32(bad.subarray(0, -4)), bad.length - 4);
    const error = prune(Buffer.concat([Buffer.from([2]), packIR('set 0'), bad]), 2);
    assert.deepEqual([error.program, error.row], [2, 3]);
    assert.match(error.error, /expected slot/);
    const damaged = frame(motion);
    damaged[damaged.length - 1] ^= 1;
    assert.match(prune(damaged, 2).error, /checksum/);
    prune(damaged.subarray(0, -1), 2);
    const assembly = ['codec', 'validate', 'block', 'effect', 'edge'].map(name => {
      const code = compileStep(name === 'block' ? 'set 0' : kernel(name));
      return `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }).join('');
    link(dir, 'check-ir.c', 'fault.exe', '.text\n' + assembly, ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_EFFECTS']);
    assert.match(prune(frame(motion), 1, 'fault.exe').error, /branch remap disagreement/);
    console.log('PASS invalid source, oversized original, invalid dead store, CRC, truncation and faulty remap all emit no IR');
  } finally {
    remove(dir, [...tools, 'run.sh', 'fault.exe', ...names]);
  }
}

if (require.main === module) verify();
module.exports = { compactReference, frame };
