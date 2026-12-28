'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { audit, candidate } = require('./audit.cjs');
const { batch } = require('./batch.cjs');
const { compileStep, compile } = require('./seed.cjs');
const { build } = require('./build-check.cjs');
const { packIR } = require('./ir.cjs');
const vectors = [];

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
}

function check(source, expected) {
  const { code } = candidate(source);
  assert.deepEqual(code, expected);
  assert.deepEqual(compileStep(source), expected);
  vectors.push({ source, expected });
}

check(fixture('baseline'), Buffer.from('b807000000050500000069c0030000002d04000000c3', 'hex'));
check('set 4294967295\nstore 0\nshr 31\nplus 7\nload 0', Buffer.from('b8ffffffff894100c1e81f03411c8b4100c3', 'hex'));
check('set 0\nskipz 1\nload 7', Buffer.from('b80000000085c00f84030000008b411cc3', 'hex'));
const longest = 'set 1\nskipnz 62\n' + 'gt 1\n'.repeat(62);
check(longest, Buffer.from('b80100000085c00f85aa020000' + '3d010000000f97c00fb6c0'.repeat(62) + 'c3', 'hex'));
console.log('PASS 4 hand-coded vectors, including 3 and 682 byte skips');

const mixed = `set 305419896
add 305419896
sub 305419896
and 305419896
mul 305419896
shr 24
store 7
load 6
plus 5
shr 16
add 305419896
gt 305419896
skipz 31
skipnz 30
` + 'add 305419896\n'.repeat(30);
const assembly = `.text
movl $0x12345678, %eax
addl $0x12345678, %eax
subl $0x12345678, %eax
andl $0x12345678, %eax
imull $0x12345678, %eax, %eax
shrl $24, %eax
movl %eax, 28(%rcx)
movl 24(%rcx), %eax
addl 20(%rcx), %eax
shrl $16, %eax
addl $0x12345678, %eax
cmpl $0x12345678, %eax
seta %al
movzbl %al, %eax
testl %eax, %eax
jz done
testl %eax, %eax
jnz done
.rept 30
addl $0x12345678, %eax
.endr
done:
ret
`;
const cwd = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
try {
  const options = { cwd, timeout: 10000, env: { ...process.env, TMP: cwd, TEMP: cwd, TMPDIR: cwd } };
  execFileSync('as', ['--64', '-o', 'expected.o', '-'], { ...options, input: assembly });
  execFileSync('objcopy', ['-O', 'binary', '-j', '.text', 'expected.o', 'expected.bin'], options);
  const expected = fs.readFileSync(path.join(cwd, 'expected.bin'));
  assert.equal(expected.length, 224);
  check(mixed, expected);
  console.log('PASS 12 operations and return match GNU as, 224 bytes');
} finally {
  for (const file of ['expected.o', 'expected.bin']) fs.rmSync(path.join(cwd, file), { force: true });
  fs.rmdirSync(cwd);
}

const encoder = build('encode');
try {
  for (const { source, expected } of vectors) {
    const reply = JSON.parse(execFileSync(encoder, [], {
      cwd: path.dirname(encoder), input: packIR(source), encoding: 'utf8', timeout: 8000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') },
    }));
    assert.equal(reply.ok, true);
    assert.equal(reply.stepBytes, expected.length);
    assert.equal(reply.codeHex, expected.toString('hex'));
  }
  console.log('PASS standalone encoder vs four hand-coded vectors and GNU as');
} finally {
  fs.unlinkSync(encoder);
  fs.rmdirSync(path.dirname(encoder));
}

const shifts = 'set 0\n' + [0, 1, 16, 24, 31].map((n, i) => `load 0\nshr ${n}\nstore ${i + 1}`).join('\n');
const values = [0, 1, 255, 256, 65535, 65536, 0x7fffffff, 0x80000000, 0xffffffff];
const shifted = batch(shifts, JSON.stringify(values.map(x => [x])));
for (const [i, x] of values.entries()) {
  const state = [x, x, x >>> 1, x >>> 16, x >>> 24, x >>> 31, 0, 0];
  assert.deepEqual(shifted.rows[i], { result: state[5], state });
}
for (const source of ['set 1\nshr 32', 'set 0\nifnz\nshr 4294967295\nend', 'set 0\neach 1,32\nshr $0\nend']) {
  for (const fn of [compile, compileStep, audit]) assert.throws(() => fn(source), /expected shift/);
}
console.log('PASS 45 logical shifts and invalid shift rejection including skipped code');

for (const [name, invalid] of [
  ['imm', [[0, 1], [6, 1], [4294967295, 0]]],
  ['slot', [[5, 1], [6, 8], [7, 8], [8, 4294967295], [9, 32], [10, 0]]],
  ['flow', [[9, 0], [11, 0], [11, 2], [12, 683], [12, 4294967295], [13, 1], [14, 0]]],
]) {
  const rows = invalid.map(pair => [...pair, 1, 2, 3, 4, 5, 6]);
  const reply = batch(fixture(`encode-${name}`), JSON.stringify(rows));
  for (const [i, pair] of invalid.entries()) {
    assert.deepEqual(reply.rows[i], { result: 0, state: [...pair, 0, 0, 0, 0, 5, 6] });
  }
}
console.log('PASS 16 invalid encoding requests produce zero length and zero data');

for (const [name, bytes] of [['encode-imm', 216], ['encode-slot', 273], ['encode-flow', 229], ['ball', 272], ['eligible', 159]]) {
  const reply = JSON.parse(execFileSync(process.execPath, ['aion.cjs', 'audit'], {
    cwd: __dirname, input: fixture(name), encoding: 'utf8', timeout: 15000, windowsHide: true,
  }));
  assert.equal(reply.ok, true);
  assert.equal(reply.matched, true);
  assert.equal(reply.stepBytes, bytes);
  console.log(`PASS ${name}: ${reply.instructions} instructions, ${bytes} bytes match seed`);
}
