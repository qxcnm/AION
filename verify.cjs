'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compile, MAX_BYTES } = require('./seed.cjs');

assert.equal(process.platform, 'win32', 'requires Windows');
assert.equal(process.arch, 'x64', 'requires x64 Node.js');

// 每轮使用新目录，拒绝时不会误运行上轮同名产物。
const out = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
console.log(`Output: ${out}`);

function example(name) {
  const file = path.join(__dirname, name + '.aion');
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size <= MAX_BYTES, `invalid fixture: ${name}`);
  // 一字节映射一个字符，非 ASCII 字节不会被截断成合法指令。
  return fs.readFileSync(file, 'latin1');
}

function build(name, source) {
  const image = compile(source);
  const file = path.join(out, name + '.exe');
  fs.writeFileSync(file, image, { flag: 'wx' });
  return file;
}

function checkImage(image) {
  const pe = image.readUInt32LE(0x3c);
  assert.equal(image.toString('latin1', pe, pe + 4), 'PE\0\0');
  assert.equal(image.readUInt16LE(pe + 4), 0x8664);
  const opt = pe + 24;
  assert.equal(image.readUInt16LE(opt), 0x20b);
  assert.equal(image.readBigUInt64LE(opt + 72), 1048576n); // StackReserve
  assert.equal(image.readBigUInt64LE(opt + 80), 4096n);    // StackCommit
  assert.equal(image.readBigUInt64LE(opt + 88), 1048576n); // HeapReserve
  assert.equal(image.readBigUInt64LE(opt + 96), 4096n);    // HeapCommit
  assert.equal(image.readUInt32LE(opt + 104), 0);          // LoaderFlags
  assert.equal(image.readBigUInt64LE(opt + 120), 0n);      // Import Directory
  const section = opt + 0xf0;
  const raw = image.length - 512;
  assert.ok(raw === 512 || raw === 1024);
  assert.equal(image.readUInt32LE(opt + 4), raw);
  assert.equal(image.readUInt32LE(section + 16), raw);
  assert.equal(image.readUInt32LE(section + 36), 0x60000020);
  const size = image.readUInt32LE(section + 8);
  assert.ok(size > 0 && size <= raw);
  assert.equal(image[512 + size - 1], 0xc3);
}

function check(name, source, expected) {
  const file = build(name, source);
  checkImage(fs.readFileSync(file));
  const child = spawnSync(file, [], {
    cwd: out, windowsHide: true, stdio: 'ignore', timeout: 2000, killSignal: 'SIGKILL',
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null);
  assert.ok(Number.isInteger(child.status), `${name}: missing exit code`);
  const actual = child.status >>> 0; // Windows DWORD
  assert.equal(actual, expected, name);
  console.log(`PASS ${name}: exit=${actual} expected=${expected} bytes=${fs.statSync(file).size}`);
}

// 预期值独立给定，不使用编译器求值。
check('baseline', example('baseline'), 32);    // (7 + 5) * 3 - 4
check('candidate', example('candidate'), 22); // 7 * 3 + 5 - 4
check('wrap', 'set 0\nsub 1\nmul 2\nadd 3', 1);
check('high', 'set 2147483649\nmul 3', 2147483651);
check('limit', 'set 4294967295\r\n' + 'mul 4294967295\r\n'.repeat(63), 1);

const branch = example('branch');
check('fallthrough', branch, 28);
check('taken', branch.replace('gt 11', 'gt 12'), 7);
check('zero', 'set 0\nskipnz 1\nadd 9', 9);
check('unsigned', 'set 2147483648\ngt 2147483647\nskipnz 1\nadd 9', 1);
check('mask', 'set 4294967295\nand 2147483648\nskipnz 1\nsub 1', 2147483648);
check('nested', 'set 1\nskipz 4\nsub 1\nskipz 2\nadd 1\nmul 2\nadd 5', 5);
check('far', 'set 123\nskipnz 62\n' + 'gt 1\n'.repeat(62), 123);
check('wide', 'set 1\n' + 'gt 0\n'.repeat(63), 1);
check('slots', 'set 4294967295\nstore 0\nadd 2\nstore 7\nplus 0\nstore 0\nload 7\nplus 0', 1);
check('initial', 'set 7\nload 0\n' + Array.from({ length: 7 }, (_, i) => `plus ${i + 1}`).join('\n'), 0);

const rejected = [
  ['invalid', example('invalid'), /line 2: invalid instruction/],
  ['back', 'set 0\nskipz -1', /invalid instruction/],
  ['noop', 'set 0\nskipnz 0', /invalid forward skip/],
  ['past-end', 'set 0\nskipnz 2\nadd 1', /invalid forward skip/],
  ['last', 'set 1\nskipz 1', /invalid forward skip/],
  ['huge', 'set 1\nskipnz 4294967295', /invalid forward skip/],
  ['bad-load', 'set 0\nload 8', /expected slot/],
  ['bad-store', 'set 0\nskipz 1\nstore 8', /line 3: expected slot/],
  ['bad-plus', 'set 1\nplus 4294967295', /expected slot/],
  ['hidden', 'set 1\nskipnz 1\nset 2', /set required/],
  ['empty', '', /1\.\.64/],
  ['uninitialized', 'add 1', /set required/],
  ['reset', 'set 0\nset 1', /set required/],
  ['negative', 'set -1', /invalid instruction/],
  ['overflow', 'set 4294967296', /outside u32/],
  ['trailing', 'set 1\nadd 2\0', /invalid instruction/],
  ['too-many', 'set 0\n' + 'add 1\n'.repeat(64), /1\.\.64/],
  ['too-long', 'set 0' + ' '.repeat(1020), /1024 ASCII/],
];
for (const [name, source, message] of rejected) {
  assert.throws(() => build(name, source), { name: 'SyntaxError', message });
  assert.equal(fs.existsSync(path.join(out, name + '.exe')), false);
}
console.log(`PASS ${rejected.length} rejected before writing or running (including invalid.aion: line 2)`);
