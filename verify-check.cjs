'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { build } = require('./build-check.cjs');
const { kernel, layouts } = require('./audit.cjs');
const { compileStep } = require('./seed.cjs');
const { link } = require('./native.cjs');
const { packIR, unpackIR, unpackNative } = require('./ir.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };
const options = { env, windowsHide: true, timeout: 8000, killSignal: 'SIGKILL' };

function inspect(file) {
  const image = fs.readFileSync(file);
  const pe = image.readUInt32LE(0x3c);
  const opt = pe + 24;
  assert.equal(image.readUInt16LE(pe + 4), 0x8664);
  assert.equal(image.readUInt16LE(opt), 0x20b);
  assert.equal(image.readUInt16LE(opt + 68), 3);
  assert.equal(image.readUInt16LE(opt + 70) & 0x160, 0x160);
  for (let i = 0; i < image.readUInt16LE(pe + 6); ++i) {
    const section = opt + image.readUInt16LE(pe + 20) + i * 40;
    const flags = image.readUInt32LE(section + 36);
    assert.ok(!(flags & 0x20000000) || !(flags & 0x80000000), 'writable executable section');
  }
  const headers = execFileSync('objdump', ['-p', file], { encoding: 'utf8', timeout: 5000 });
  assert.deepEqual(Array.from(headers.matchAll(/DLL Name: (\S+)/g), m => m[1].toLowerCase()), ['kernel32.dll']);
  const imports = Array.from(headers.matchAll(/<none>\s+[0-9a-f]+\s+(\w+)/gi), m => m[1]);
  assert.deepEqual(imports.sort(), ['ExitProcess', 'GetFileType', 'GetLastError', 'GetStdHandle', 'GetTickCount64',
    'PeekNamedPipe', 'ReadFile', 'Sleep', 'WriteFile']);
  for (const tool of ['node', 'gcc']) {
    assert.equal(spawnSync(tool, ['--version'], { ...options, cwd: path.dirname(file) }).error?.code, 'ENOENT');
  }
  console.log(`PASS ${image.length} bytes, x64, 9 KERNEL32 imports, isolated PATH`);
}

function check(file, input, status = 0, stdin = 'pipe') {
  const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), input,
    stdio: [stdin, 'pipe', 'pipe'], maxBuffer: 8192 });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stdout.toString());
  assert.equal(child.stderr.length, 0);
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.ok, status === 0);
  if (status) assert.deepEqual(Object.keys(reply).sort(), reply.row ? ['error', 'ok', 'row'] : ['error', 'ok']);
  return reply;
}

async function pipe(file, data, expected) {
  const child = spawn(file, [], { ...options, cwd: path.dirname(file) });
  const closed = once(child, 'close');
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  if (data) {
    child.stdin.write(data.subarray(0, 4));
    await new Promise(resolve => setTimeout(resolve, 50));
    child.stdin.end(data.subarray(4));
  }
  const [status, signal] = await closed;
  assert.equal(signal, null);
  assert.equal(status, data ? 0 : 1);
  const reply = JSON.parse(Buffer.concat(chunks));
  if (data) assert.deepEqual(reply, expected);
  else assert.deepEqual(reply, { ok: false, error: 'stdin timeout' });
}

function edit(frame, index, value) {
  const copy = Buffer.from(frame);
  copy[index] = value;
  copy.writeUInt32LE(crc32(copy.subarray(0, -4)), copy.length - 4);
  return copy;
}

function checkLengths(file, mode) {
  const ops = ['load 7', 'shr 24', 'mul 3', 'add 7', 'gt 0'];
  const widths = [3, 3, 6, 5, 11];
  for (let count = 1; count <= 64; ++count) {
    const lines = ['set 1'], expected = [5];
    if (count > 2) {
      lines.push(`${count % 2 ? 'skipz' : 'skipnz'} ${count - 2}`);
      expected.push(8);
    }
    while (lines.length < count) {
      const slot = (lines.length + count) % ops.length;
      lines.push(ops[slot]);
      expected.push(widths[slot]);
    }
    const source = lines.join('\r\n');
    const result = check(file, packIR(source));
    const offsets = [0];
    for (const n of expected) offsets.push(offsets.at(-1) + n);
    assert.equal(result.instructions, count);
    assert.deepEqual(result.widths, [...expected, 1]);
    assert.deepEqual(result.offsets, offsets);
    const code = compileStep(source);
    assert.equal(result.stepBytes, code.length);
    if (mode === 'encode') assert.equal(result.codeHex, code.toString('hex'));
    assert.equal(code[offsets[count]], 0xc3);
    assert.deepEqual(result.branches, count > 2 ? [
      { instruction: 2, target: count + 1, bytes: code.readInt32LE(9) },
    ] : []);
  }
  console.log('PASS 1..64 instructions, independent widths and seed displacements');
}

function checkDisagreements(dir, mode) {
  const file = path.join(dir, 'fault.exe');
  const components = ['codec', 'validate', 'width', 'scan', 'fixup'];
  const flags = ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_LAYOUT'];
  const faults = [
    ['width', /width disagreement/], ['scan', /block size disagreement/], ['fixup', /layout disagreement/],
  ];
  if (mode === 'encode') {
    components.push('imm', 'slot', 'flow');
    flags.push('-DAION_ENCODE');
    faults.push(
      ['imm', /encoder record disagreement/],
      ['imm', /encoder byte disagreement/, 'set 5\nstore 5'],
      ['slot', /encoder byte disagreement/, 'set 3\nstore 5'],
      ['flow', /encoder byte disagreement/, 'set 8\nstore 5'],
      ['flow', /nonzero encoder padding/, 'set 451\nstore 2\nsub 450\nstore 5', 'set 0'],
    );
  }
  for (const [fault, reason, replacement = 'set 0', program = 'set 0\nskipz 1\nload 7'] of faults) {
    let assembly = '.text\n';
    for (const name of components) {
      const code = compileStep(fault === name ? replacement : kernel(name));
      assembly += `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }
    try {
      link(dir, 'check-ir.c', 'fault.exe', assembly, flags);
      assert.match(check(file, packIR(program), 1).error, reason);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
  console.log(`PASS ${mode}: ${faults.length} faulty components rejected without partial output`);
}

async function verify(mode) {
  const file = build(mode);
  const dir = path.dirname(file);
  const sample = path.join(dir, 'ball.aionir');
  try {
    assert.deepEqual(fs.readdirSync(dir), [`aion-${mode}.exe`]);
    inspect(file);
    const files = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible', 'encode-imm',
      'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record', 'ir-codec'];
    const dense = ['set 0'];
    for (let i = 62; i; --i) dense.push(`skipz ${i}`);
    dense.push('load 7');
    const sources = [...files.map(fixture), 'set 0', 'set 4294967295\n' + 'add 4294967295\n'.repeat(63),
      'set 0\nskipnz 62\n' + 'gt 0\n'.repeat(62), dense.join('\n')];
    const expected = [];
    if (mode !== 'check') {
      for (let i = 0; i < sources.length; i += 3) {
        for (const { matched, ...report } of layouts(sources.slice(i, i + 3))) {
          assert.equal(matched, true);
          if (mode === 'encode') report.codeHex = compileStep(sources[expected.length]).toString('hex');
          expected.push(report);
        }
      }
      checkLengths(file, mode);
      checkDisagreements(dir, mode);
      if (mode === 'encode') {
        const wide = 'set 4294967295\n' + 'gt 4294967295\n'.repeat(63);
        const longest = check(file, packIR(wide));
        assert.equal(longest.stepBytes, 699);
        assert.equal(longest.codeHex, compileStep(wide).toString('hex'));
      }
    } else {
      for (const source of sources) {
        const bytes = packIR(source);
        const report = unpackIR(bytes);
        assert.deepEqual(report, unpackNative(bytes));
        expected.push(report);
      }
    }
    for (const [i, source] of sources.entries()) assert.deepEqual(check(file, packIR(source)), expected[i]);
    const ball = expected[files.indexOf('ball')];
    console.log(`PASS ${mode}: 15 fixtures and 4 boundary cases`);

    const bytes = packIR(fixture('ball'));
    fs.writeFileSync(sample, bytes, { flag: 'wx' });
    const fd = fs.openSync(sample, 'r');
    try {
      assert.deepEqual(check(file, undefined, 0, fd), ball);
    } finally {
      fs.closeSync(fd);
    }
    const small = packIR('set 0\nadd 1');
    for (const n of [0, 1, 5, 6, 9, 10, 14, 15, 19, 20, 319]) check(file, bytes.subarray(0, n), 2);
    check(file, Buffer.alloc(331), 2);
    check(file, Buffer.concat([small, Buffer.alloc(1)]), 2);
    const damaged = Buffer.from(bytes);
    damaged[8] ^= 1;
    assert.match(check(file, damaged, 2).error, /checksum/);
    for (const [i, n, reason] of [[0, 0, /magic/], [4, 0, /version/], [5, 0, /1\.\.64/], [5, 65, /1\.\.64/],
      [5, 1, /length/], [6, 2, /set required/], [11, 1, /set required/], [11, 0, /invalid instruction/],
      [11, 13, /invalid instruction/], [11, 255, /invalid instruction/], [11, 11, /forward skip/], [11, 12, /forward skip/]]) {
      assert.match(check(file, edit(small, i, n), 2).error, reason);
    }
    const high = packIR('set 0\nadd 4294967295');
    for (const op of [6, 7, 8, 9, 11, 12]) {
      const reply = check(file, edit(high, 11, op), 2);
      assert.equal(reply.row, 2);
      assert.match(reply.error, op === 9 ? /shift/ : op < 9 ? /slot/ : /forward skip/);
    }
    assert.match(check(file, undefined, 1, 'ignore').error, /stdin/);
    await pipe(file, bytes, ball);
    await pipe(file);
    console.log('PASS disk, fragmented pipe, timeout, 32 invalid frames and no partial success');
  } finally {
    for (const item of [file, sample]) fs.rmSync(item, { force: true });
    fs.rmdirSync(dir);
  }
}

async function main() {
  for (const mode of ['check', 'layout', 'encode']) await verify(mode);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
