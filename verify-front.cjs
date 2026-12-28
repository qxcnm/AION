'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build } = require('./build-check.cjs');
const { inspect, checkImage, pipe } = require('./verify-check.cjs');
const { compileStep, compile } = require('./seed.cjs');
const { kernel } = require('./audit.cjs');
const { parse } = require('./parse.cjs');
const { batch } = require('./batch.cjs');
const { link } = require('./native.cjs');
const { packIR } = require('./ir.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1');
const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') };
const options = { env, timeout: 8000, windowsHide: true, killSignal: 'SIGKILL' };

function invoke(file, input, status = 0) {
  const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), input, maxBuffer: 8192 });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr.toString());
  if (!status) {
    assert.equal(child.stderr.length, 0);
    return child.stdout;
  }
  assert.equal(child.stdout.length, 0);
  const error = JSON.parse(child.stderr);
  assert.equal(error.ok, false);
  return error;
}

function checkDigits() {
  const digit = fixture('parse-digit');
  const prefixes = [0, 1, 123, 429496728, 429496729, 429496730, 4294967295];
  for (const n of prefixes) {
    const inputs = Array.from({ length: 256 }, (_, byte) => [n, byte]);
    const { rows } = batch(digit, JSON.stringify(inputs));
    for (const [byte, { state, result }] of rows.entries()) {
      const value = n * 10 + byte - 48;
      const status = byte < 48 || byte > 57 ? 1 : value > 0xffffffff ? 2 : 0;
      assert.equal(result, status);
      assert.deepEqual(state.slice(0, 4), [n, byte, status ? 0 : value, status]);
    }
  }
  console.log(`PASS ${prefixes.length * 256} decimal transitions`);
}

function checkFaults(dir) {
  const file = path.join(dir, 'fault.exe');
  const names = ['digit', 'codec', 'validate'];
  for (const fault of names) {
    let assembly = '.text\n';
    for (const name of names) {
      const code = compileStep(name === fault ? 'set 1' : kernel(name));
      assembly += `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
    }
    try {
      link(dir, 'check-ir.c', 'fault.exe', assembly, ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_PACK']);
      assert.match(invoke(file, 'set 7', 1).error, /disagreement/);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
  console.log('PASS faulty digit, codec and validator produce no IR');
}

function runVerified(file, source, image, expected) {
  checkImage(source, image);
  fs.writeFileSync(file, image, { flag: 'wx' });
  try {
    assert.deepEqual(fs.readFileSync(file), compile(source));
    const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), stdio: 'ignore', timeout: 2000 });
    if (child.error) throw child.error;
    assert.equal(child.signal, null);
    assert.ok(Number.isInteger(child.status));
    assert.equal(child.status >>> 0, expected);
  } finally {
    fs.unlinkSync(file);
  }
}

async function verify() {
  checkDigits();
  const tools = [];
  try {
    tools.push(build('pack'));
    tools.push(build('compile'));
    const [front, compiler] = tools;
    for (const file of tools) inspect(file);
    const dir = path.dirname(front);
    const names = ['baseline', 'candidate', 'branch', 'start', 'ball-v2', 'ball', 'eligible', 'encode-imm',
      'encode-slot', 'encode-flow', 'layout-width', 'layout-scan', 'layout-fixup', 'validate-record', 'ir-codec', 'parse-digit'];
    for (const name of names) {
      const source = fixture(name);
      const flat = parse(source).map(({ op, value }) => `${op} ${value}`).join('\n');
      const bytes = invoke(front, flat);
      assert.deepEqual(bytes, packIR(source));
      assert.deepEqual(invoke(front, flat.replaceAll('\n', '\r\n') + '\r\n'), bytes);
      assert.deepEqual(invoke(compiler, bytes), compile(source));
    }
    console.log(`PASS ${names.length} flattened fixtures: LF/CRLF IR and complete PE match`);

    const full = 'set 4294967295\r\n' + 'mul 4294967295\r\n'.repeat(63);
    assert.equal(full.length, 1024);
    const examples = [
      [fixture('baseline'), 32], [fixture('candidate'), 22], [fixture('branch'), 28], [full, 1],
      ['set 4294967295', 4294967295], ['set 2147483648\nshr 31', 1],
      ['set 3\nstore 7\nadd 99\nload 7\nplus 7\nand 255', 6],
      ['set 123\nskipnz 62\n' + 'gt 1\n'.repeat(62), 123],
    ];
    for (const [source, expected] of examples) {
      const ir = invoke(front, source);
      assert.deepEqual(ir, packIR(source));
      runVerified(path.join(dir, 'result.exe'), source, invoke(compiler, ir), expected);
    }
    console.log(`PASS ${examples.length} verified native executions including 1024-byte input and u32 maximum`);

    const invalid = ['', '\n', 'set 1\n\n', 'set 1\r', 'set 1\r\r\n', 'set', 'set ', 'set  1', 'set\t1', ' set 1',
      'set 01', 'set -1', 'set +1', 'set 0x10', 'set 1\0', 'set 1 ', 'set 4294967296', 'set 99999999999',
      'add 1', 'set 1\nset 2', 'set 1\nload 8', 'set 1\nshr 32', 'set 1\nskipz 0', 'set 1\nskipnz 1',
      'set 1\nskipnz 4294967295', 'set 1\nskipz 1\nstore 8', 'set 1\nplus 8', 'set 1\nadd 0\nend',
      'set 1\n' + 'add 0\n'.repeat(64), full + ' ', fixture('invalid'), 'set １'];
    for (const input of invalid) {
      assert.throws(() => parse(input), SyntaxError);
      assert.equal(typeof invoke(front, input, 2).error, 'string');
    }
    assert.equal(invoke(front, 'set 0\nadd 4294967296', 2).line, 2);
    assert.equal(invoke(front, 'set 1\nskipnz 1\nload 8', 2).line, 3);
    assert.equal(invoke(front, 'set 1\nifz\nadd 2\nend', 2).line, 2);
    console.log(`PASS ${invalid.length} malformed sources, line diagnostics and structured syntax rejected`);
    checkFaults(dir);
    await pipe(front, Buffer.from(full), packIR(full), true);
    await pipe(front, null, null, true);
    console.log('PASS fragmented input and timeout');
  } finally {
    for (const file of tools) {
      fs.unlinkSync(file);
      fs.rmdirSync(path.dirname(file));
    }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
