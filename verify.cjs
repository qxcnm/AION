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

const rejected = [
  ['invalid', example('invalid'), /line 2: invalid instruction/],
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
