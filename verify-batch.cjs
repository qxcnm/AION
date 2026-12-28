'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { batch, withBatch } = require('./batch.cjs');
const { compileStep, buildBatch } = require('./seed.cjs');
const { link } = require('./native.cjs');

const isolated = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };
assert.equal(spawnSync('gcc', ['--version'], { env: isolated, timeout: 2000 }).error?.code, 'ENOENT');

function cli(source, rows, status = 0) {
  const child = spawnSync(process.execPath, ['aion.cjs', 'batch', JSON.stringify(rows)], {
    cwd: __dirname, env: isolated, input: source, encoding: 'utf8', windowsHide: true, timeout: 9000, killSignal: 'SIGKILL',
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (!reply.ok) assert.equal(reply.rows, undefined);
  return reply;
}

const ball = fs.readFileSync(path.join(__dirname, 'ball.aion'), 'latin1').replaceAll('\r\n', '\n');
const cases = [[360, 180, 5, 4], [585, 360, 5, 4], [720, 0, 5, 4, 6, 0, 4294967295], [0, 0, 5, 4, 5, 1, 254]];
const expected = [
  { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
  { result: 356, state: [590, 356, 5, 4294967292, 0, 12, 1, 0] },
  { result: 4, state: [715, 4, 4294967291, 4, 6, 12, 1, 0] },
  { result: 4, state: [5, 4, 5, 4, 5, 12, 256, 0] },
];
assert.deepEqual(cli(ball, cases).rows, expected);
const edited = ball.replace('    add 1\n', '    add 1\n    and 255\n');
const changed = cli(edited, cases);
assert.equal(changed.instructions, 64);
expected[3].state[6] = 0;
assert.deepEqual(changed.rows, expected);
console.log('PASS ball: movement, wall, corners, u32 wrap, 8-bit counter 256 -> 0');

const eligible = fs.readFileSync(path.join(__dirname, 'eligible.aion'), 'latin1');
const inputs = Array.from({ length: 256 }, (_, i) =>
  [i, i % 3, 255 - i, i % 2, i % 66, i % 5, 4294967295, 4294967295 - i]);
const masks = inputs.map(state => {
  const ok = i => state[i] >= 1 && state[i] <= 64 && state[i + 1] === 0;
  const result = Number(ok(0)) + 2 * Number(ok(2)) + 4 * Number(ok(4));
  return { result, state: [...state.slice(0, 6), result, state[7]] };
});
assert.deepEqual(cli(eligible, inputs).rows, masks);
console.log('PASS 256 native results, all 2048 slots match independent expectations');

const last = 'set 0\nload 7\nstore 0';
const invalid = ['[]', '[0]', '[[1],null]', '[[1,]]', '[[-1]]', '[[1.5]]', '[[1e2]]', '[["1"]]',
  '[[[1]]]', '[[0,1,2,3,4,5,6,7,8]]', '[[4294967296]]', JSON.stringify(Array(257).fill([])), ' '.repeat(24577)];
for (const text of invalid) assert.throws(() => batch(last, text), SyntaxError);
assert.equal(cli(last, [[1], [4294967296]], 2).row, 2);
assert.equal(cli('set 0\nstore 8', [[1]], 2).line, 2);
console.log('PASS malformed rows, sizes, invalid source and atomic rejection');

let artifact;
withBatch(last, file => {
  artifact = file;
  const headers = execFileSync('objdump', ['-p', file], { encoding: 'utf8', timeout: 5000 });
  assert.deepEqual(Array.from(headers.matchAll(/DLL Name: (\S+)/g), m => m[1].toLowerCase()), ['kernel32.dll']);
  function native(input, status) {
    const p = spawnSync(file, [], { input, timeout: 2000, windowsHide: true, killSignal: 'SIGKILL' });
    if (p.error) throw p.error;
    assert.equal(p.status, status);
    if (status) assert.equal(p.stdout.length, 0);
    return p.stdout;
  }
  for (const size of [0, 31, 33, 8193]) native(Buffer.alloc(size), 2);
  assert.deepEqual(native(Buffer.alloc(8192, 255), 0), Buffer.alloc(9216, 255));
  const pair = Buffer.alloc(64);
  pair.writeUInt32LE(4294967295, 28);
  const wanted = Buffer.alloc(72);
  for (const offset of [0, 4, 32]) wanted.writeUInt32LE(4294967295, offset);
  assert.deepEqual(native(pair, 0), wanted);
});
assert.equal(fs.existsSync(artifact), false);
console.log('PASS same EXE: KERNEL32 only, 4 invalid streams, max payload, row isolation and cleanup');

function checkLayout(file, source) {
  const image = fs.readFileSync(file);
  assert.deepEqual(image, buildBatch(source).image);
  const pe = image.readUInt32LE(0x3c);
  const opt = pe + 24;
  const text = opt + 240;
  const ro = text + 40;
  const rw = ro + 40;
  const u32 = at => image.readUInt32LE(at);
  assert.equal(image.readUInt16LE(pe + 6), 3);
  assert.deepEqual([text, ro, rw].map(at => u32(at + 36)), [0x60000020, 0x40000040, 0xc0000080]);
  assert.equal(u32(rw + 16), 0);
  assert.ok(u32(rw + 8) >= 256 * (32 + 36) + 1);
  assert.ok(u32(opt + 56) >= u32(rw + 12) + u32(rw + 8));
  assert.equal(u32(ro + 20) + u32(ro + 16), image.length);
  const data = rva => {
    const offset = rva - u32(ro + 12);
    assert.ok(offset >= 0 && offset < u32(ro + 8));
    return u32(ro + 20) + offset;
  };
  const imports = data(u32(opt + 120));
  const table = data(u32(imports + 16));
  const names = [];
  for (let at = table; u32(at); at += 8) {
    const name = data(u32(at)) + 2;
    names.push(image.toString('ascii', name, image.indexOf(0, name)));
  }
  assert.deepEqual(names, ['GetStdHandle', 'GetFileType', 'ReadFile', 'GetLastError', 'WriteFile']);
  const entry = data(u32(opt + 136));
  assert.equal(u32(entry), u32(opt + 16));
  assert.equal(u32(entry + 4) + compileStep(source).length, u32(text + 12) + u32(text + 8));
  const unwind = data(u32(entry + 8));
  assert.deepEqual([...image.subarray(unwind, unwind + 6)], [1, 4, 1, 0, 4, 0xa2]);
  return image.length;
}

function compare(source) {
  withBatch(source, file => {
    const bytes = checkLayout(file, source);
    const dir = path.dirname(file);
    const reference = path.join(dir, 'reference.exe');
    const code = compileStep(source);
    const assembly = `.text\n.globl aion_step\naion_step:\n.byte ${code.join(',')}\n`;
    function run(exe, input, status) {
      const p = spawnSync(exe, [], { input, stdio: input ? 'pipe' : 'ignore', windowsHide: true,
        cwd: dir, timeout: 2000, killSignal: 'SIGKILL' });
      if (p.error) throw p.error;
      assert.equal(p.status, status);
      assert.equal(p.stdout?.length ?? 0, status ? 0 : input.length / 32 * 36);
      return p.stdout;
    }
    try {
      link(dir, 'batch.c', 'reference.exe', assembly, ['-nostdlib', '-Wl,--entry=start', '-s']);
      for (const size of [null, 0, 1, 31, 32, 33, 64, 4064, 8191, 8192, 8193]) {
        const input = size === null ? undefined : Buffer.alloc(size);
        for (let i = 0; i < size; ++i) input[i] = (i * 131 + (i >>> 5)) & 255;
        const status = size === null ? 1 : !size || size % 32 || size > 8192 ? 2 : 0;
        assert.deepEqual(run(file, input, status), run(reference, input, status));
      }
      console.log(`PASS v4/v5: step=${code.length} bytes, EXE=${bytes} bytes, 11 matching statuses and payloads`);
    } finally {
      fs.rmSync(reference, { force: true });
    }
  });
}

for (const source of [last, ball, 'set 1\n' + 'gt 0\n'.repeat(63)]) compare(source);
