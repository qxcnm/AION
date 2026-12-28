'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { buildPair, buildBatch } = require('./seed.cjs');
const { packIR, packStream } = require('./ir.cjs');
const { prepare, tools } = require('./prepare-run.cjs');
const { remove } = require('./verify-tools.cjs');
const { runRows } = require('./verify-rows.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const pair = (a, b) => Buffer.concat([Buffer.from([2]), a, b]);
const first = 'set 1\nload 0\nskipnz 2\nadd 7\nstore 1';
const second = 'set 3\nplus 1\nstore 2';
const limit = ['set 1\n' + 'gt 0\n'.repeat(35), 'set 7\n' + 'add 0\n'.repeat(57) + 'shr 0\n'.repeat(6)];
const over = ['set 1\n' + 'gt 0\n'.repeat(34), 'set 7\n' + 'add 0\n'.repeat(63)];

function ball(row) {
  const [x, y, vx, vy, keys, flash, hits] = row;
  const sx = keys & 16 ? 7 : 5, sy = keys & 16 ? 11 : 4;
  const dx = keys & 2 ? sx : (keys & 1) || (vx | 0) < 0 ? -sx : sx;
  const dy = keys & 8 ? sy : (keys & 4) || (vy | 0) < 0 ? -sy : sy;
  const mid = [x, y, dx >>> 0, dy >>> 0, 0, flash, hits, 0];
  const state = mid.slice();
  state[5] = Math.max(0, flash - 1);
  for (const axis of [0, 1]) {
    let v = mid[axis + 2] | 0;
    const edge = axis ? 360 : 720;
    for (let n = 0; n < Math.abs(v); ++n) {
      if ((state[axis] === edge && v > 0) || (!state[axis] && v < 0)) {
        v = -v;
        state[5] = 12;
        state[6] = (state[6] + 1) >>> 0;
      }
      state[axis] += Math.sign(v);
    }
    state[axis + 2] = v >>> 0;
  }
  return [{ result: 0, state: mid }, { result: state[1], state }];
}

function verify() {
  const dir = prepare();
  const file = path.join(dir, 'states.exe');
  const sourceNames = ['left.aion', 'right.aion'];
  const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };
  function compile(input, status = 0) {
    const p = spawnSync(path.join(dir, 'aion-batch.exe'), [], { cwd: dir, input, env, timeout: 8000, maxBuffer: 8192 });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stderr.toString());
    if (status) {
      assert.equal(p.stdout.length, 0);
      const error = JSON.parse(p.stderr);
      assert.equal(error.ok, false);
      return error;
    }
    assert.equal(p.stderr.length, 0);
    return p.stdout;
  }
  function run(sources, inputs) {
    const expected = sources.length === 1 ? buildBatch(sources[0]) : buildPair(...sources);
    const frames = sources.map(packIR);
    const image = compile(sources.length === 1 ? frames[0] : pair(...frames));
    assert.deepEqual(image, expected.image);
    fs.writeFileSync(file, image, { flag: 'wx' });
    try { return runRows(dir, inputs, expected.image).rows; }
    finally { fs.unlinkSync(file); }
  }
  function cli(sources, input, status = 0, many = false) {
    sources.forEach((source, i) => fs.writeFileSync(path.join(dir, sourceNames[i]), source));
    const args = ['run.sh', ...(many ? ['--many'] : []), '--pair', ...sourceNames];
    const p = spawnSync('bash', args, { cwd: dir, input, timeout: 30000, killSignal: 'SIGKILL' });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stdout.toString() + p.stderr.toString());
    assert.equal(p.stderr.length, 0);
    const result = JSON.parse(p.stdout);
    assert.equal(result.ok, !status);
    if (status) assert.equal(result.rows, undefined);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...tools, 'run.sh', ...sourceNames].sort());
    return result;
  }
  try {
    const motion = [fixture('ball-steer'), fixture('ball-reflect')];
    const inputs = Array.from({ length: 256 }, (_, i) => [
      [0, 1, 718, 720][i % 4], [359, 360, 0, 1][(i >>> 2) % 4], i & 32 ? -5 >>> 0 : 5,
      i & 64 ? -4 >>> 0 : 4, i % 32, i % 13, i & 128 ? 0xffffffff : i, 99,
    ]);
    const expected = inputs.map(ball);
    const mid = run([motion[0]], inputs);
    assert.deepEqual(mid, expected.map(r => r[0]));
    const final = run([motion[1]], mid.map(r => r.state));
    assert.deepEqual(final, expected.map(r => r[1]));
    assert.deepEqual(compile(packStream(motion)), buildPair(...motion).image);
    assert.deepEqual(cli(motion, JSON.stringify(inputs)), { ok: true, instructions: 110, stepBytes: 484, rows: final });
    console.log('PASS 256 steer + reflect states, 32 masks, both intermediate and final rows, v16 pair stream');

    const cases = [[0, 9], [1, 9]];
    const joined = run([first, second], cases);
    assert.deepEqual(joined.map(row => row.result), [10, 12]);
    assert.deepEqual(run([second, first], cases).map(row => row.result), [7, 1]);
    assert.deepEqual(cli([first, second], '[[0,9]]\n[[1,9]]', 0, true).batches, [[joined[0]], [joined[1]]]);
    const increment = 'set 0\nload 7\nadd 1\nstore 7';
    assert.deepEqual(run([increment, increment], [[0, 0, 0, 0, 0, 0, 0, 0xffffffff]])[0],
      { result: 1, state: [0, 0, 0, 0, 0, 0, 0, 1] });
    const dense = 'set 1\n' + 'shr 0\n'.repeat(63);
    assert.equal(pair(packIR(dense), packIR(dense)).length, 661);
    assert.equal(cli([dense, dense], '[[]]').instructions, 128);
    assert.equal(cli(limit, '[[]]').stepBytes, 699);
    assert.throws(() => buildPair(...over), /699/);
    assert.match(compile(pair(...over.map(packIR)), 2).error, /699/);
    assert.equal(cli(over, '[[]]', 2).stage, 'encode');
    console.log('PASS branch to boundary, reversed order, repeated component, wrap, multi-batch, 128 instructions, 699/700 bytes');

    const a = packIR(first), b = packIR(second);
    const stream = pair(a, b);
    for (const bytes of [stream.subarray(0, 1), stream.subarray(0, a.length + 1), stream.subarray(0, -1),
      Buffer.concat([stream, b]), Buffer.concat([a, b]), Buffer.concat([Buffer.from([3]), a, b]), Buffer.alloc(662, 2)]) {
      compile(bytes, 2);
    }
    for (const n of [1, 2]) {
      const broken = Buffer.from(a);
      broken[12] ^= 1;
      const raw = () => n === 1 ? pair(broken, b) : pair(b, broken);
      const checksum = compile(raw(), 2);
      assert.equal(checksum.program, n);
      assert.match(checksum.error, /checksum/);
      broken[12] ^= 1;
      broken.writeUInt32LE(3, 17);
      broken.writeUInt32LE(crc32(broken.subarray(0, -4)), broken.length - 4);
      const jump = compile(raw(), 2);
      assert.deepEqual([jump.program, jump.row], [n, 3]);
      assert.match(jump.error, /forward skip/);
      const invalid = 'set 0\nstore 8';
      const problem = cli(n === 1 ? [invalid, second] : [first, invalid], '[[]]', 2);
      assert.deepEqual([problem.stage, problem.program, problem.line], ['source', n, 2]);
    }
    console.log('PASS truncated, trailing, unframed and oversized data, per-component CRC, cross-boundary skip and source errors');
  } finally {
    remove(dir, [...tools, 'run.sh', ...sourceNames]);
  }
}

verify();
