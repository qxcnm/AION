'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { build } = require('./build-check.cjs');
const { kernel, layouts } = require('./audit.cjs');
const { compile, compileStep, buildBatch } = require('./seed.cjs');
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

function response(stdout, stderr, status, binary) {
  if (binary && status) assert.equal(stdout.length, 0, 'unexpected binary output on failure');
  else assert.equal(stderr.length, 0);
  if (binary && !status) return stdout;
  const reply = JSON.parse(binary ? stderr : stdout);
  assert.equal(reply.ok, status === 0);
  if (status) assert.deepEqual(Object.keys(reply).sort(), reply.row ? ['error', 'ok', 'row'] : ['error', 'ok']);
  return reply;
}

function check(file, input, status = 0, stdin = 'pipe', binary = /^aion-(compile|object|batch)\.exe$/.test(path.basename(file))) {
  const child = spawnSync(file, [], { ...options, cwd: path.dirname(file), input,
    stdio: [stdin, 'pipe', 'pipe'], maxBuffer: 8192 });
  if (child.error) throw child.error;
  assert.equal(child.status, status, (binary ? child.stderr : child.stdout).toString());
  return response(child.stdout, child.stderr, status, binary);
}

async function pipe(file, data, expected, binary) {
  const child = spawn(file, [], { ...options, cwd: path.dirname(file) });
  const closed = once(child, 'close');
  const chunks = [], errors = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.on('data', chunk => errors.push(chunk));
  if (data) {
    child.stdin.write(data.subarray(0, 4));
    await new Promise(resolve => setTimeout(resolve, 50));
    child.stdin.end(data.subarray(4));
  }
  const [status, signal] = await closed;
  assert.equal(signal, null);
  assert.equal(status, data ? 0 : 1);
  const reply = response(Buffer.concat(chunks), Buffer.concat(errors), status, binary);
  if (data) assert.deepEqual(reply, expected);
  else assert.deepEqual(reply, { ok: false, error: 'stdin timeout' });
}

function edit(frame, index, value) {
  const copy = Buffer.from(frame);
  copy[index] = value;
  copy.writeUInt32LE(crc32(copy.subarray(0, -4)), copy.length - 4);
  return copy;
}

function checkImage(source, image) {
  assert.deepEqual(image, compile(source));
  const pe = image.readUInt32LE(0x3c);
  const opt = pe + 24;
  const section = opt + 240;
  const size = image.readUInt32LE(section + 8);
  assert.equal(image.toString('ascii', 0, 2), 'MZ');
  assert.equal(image.readUInt32LE(pe), 0x4550);
  assert.equal(image.readUInt16LE(pe + 4), 0x8664);
  assert.equal(image.readUInt16LE(pe + 6), 1);
  assert.equal(image.readUInt16LE(opt), 0x20b);
  assert.equal(image.readUInt32LE(opt + 16), 4096);
  assert.equal(image.readUInt32LE(opt + 56), 8192);
  assert.equal(image.readUInt16LE(opt + 70), 0x160);
  assert.equal(image.readUInt32LE(opt + 108), 16);
  assert.deepEqual(image.subarray(opt + 112, section), Buffer.alloc(128));
  assert.equal(image.readUInt32LE(section + 12), 4096);
  assert.equal(image.readUInt32LE(section + 16), image.length - 512);
  assert.equal(image.readUInt32LE(section + 20), 512);
  assert.equal(image.readUInt32LE(section + 36), 0x60000020);
  assert.ok(size > 0 && size <= 1024);
  assert.equal(image.length, size <= 512 ? 1024 : 1536);
  assert.equal(image[512 + size - 1], 0xc3);
  assert.ok(image.subarray(512 + size).every(byte => byte === 0));
  return size;
}

function runPrograms(file, pack = packIR) {
  const dir = path.dirname(file);
  const exe = path.join(dir, 'program.exe');
  const branch = fixture('branch');
  const examples = [
    ['set 0', 0, 6], ['set 42\nplus 7', 42, 24], ['set 1\nskipnz 1\nload 7', 1, 32],
    ['set 1\nstore 0\n' + 'gt 0\n'.repeat(62), 1, 706],
    [fixture('baseline'), 32], [fixture('candidate'), 22], [branch, 28], [branch.replace('gt 11', 'gt 12'), 7],
    ['set 0\nsub 1\nmul 2\nadd 3', 1], ['set 4294967295\nshr 1', 2147483647],
    ['set 2147483649\nmul 3', 2147483651], ['set 42\nload 0\nplus 7', 0],
    ['set 123\nskipnz 62\n' + 'gt 1\n'.repeat(62), 123], ['set 1\n' + 'gt 0\n'.repeat(63), 1, 699],
  ];
  for (const [gt, add, size] of [[45, 2, 511], [46, 0, 512], [42, 9, 513]]) {
    examples.push(['set 1\n' + 'gt 0\n'.repeat(gt) + 'add 0\n'.repeat(add), 1, size]);
  }
  for (const [gt, add, size] of [[44, 0, 511], [40, 9, 512], [41, 7, 513]]) {
    examples.push(['set 1\nstore 7\n' + 'gt 0\n'.repeat(gt) + 'add 0\n'.repeat(add) + 'load 7', 1, size]);
  }
  for (const [source, expected, length] of examples) {
    const image = check(file, pack(source));
    const size = checkImage(source, image);
    if (length !== undefined) assert.equal(size, length);
    fs.writeFileSync(exe, image, { flag: 'wx' });
    try {
      assert.deepEqual(fs.readFileSync(exe), compile(source));
      const result = spawnSync(exe, [], { ...options, cwd: dir, timeout: 2000, stdio: 'ignore' });
      if (result.error) throw result.error;
      assert.equal(result.signal, null);
      assert.ok(Number.isInteger(result.status));
      assert.equal(result.status >>> 0, expected);
    } finally {
      fs.unlinkSync(exe);
    }
  }
  console.log(`PASS ${examples.length} verified native executions, 511/512/513-byte boundaries with and without slots`);
}

function runBatches(file, pack = packIR) {
  const cwd = path.dirname(file);
  const exe = path.join(cwd, 'rows.exe');
  function verifyRows(source, inputs, expected, size, reject = false) {
    const image = check(file, pack(source));
    const reference = buildBatch(source).image;
    assert.deepEqual(image, reference);
    if (size) {
      assert.equal(image.readUInt32LE(392 + 8), size);
      assert.equal(image.length, 1024 + Math.ceil(size / 512) * 512);
    }
    fs.writeFileSync(exe, image, { flag: 'wx' });
    try {
      function run(input, status) {
        assert.deepEqual(fs.readFileSync(exe), reference);
        const p = spawnSync(exe, [], { ...options, cwd, input, stdio: input ? 'pipe' : 'ignore', timeout: 2000, maxBuffer: 9216 });
        if (p.error) throw p.error;
        assert.equal(p.status, status);
        assert.equal(p.stderr?.length ?? 0, 0);
        if (status) assert.equal(p.stdout?.length ?? 0, 0);
        return p.stdout;
      }
      if (reject) {
        run(undefined, 1);
        for (const length of [0, 1, 31, 33, 8191, 8193]) run(Buffer.alloc(length), 2);
      }
      const input = Buffer.alloc(inputs.length * 32);
      inputs.forEach((row, i) => row.forEach((n, j) => input.writeUInt32LE(n, i * 32 + j * 4)));
      const output = run(input, 0);
      assert.equal(output.length, inputs.length * 36);
      assert.deepEqual(Array.from({ length: output.length / 4 }, (_, i) => output.readUInt32LE(i * 4)), expected.flat());
    } finally {
      fs.unlinkSync(exe);
    }
  }
  for (const [gt, add, shift, size] of [[0, 1, 24, 511], [0, 0, 26, 512], [0, 2, 23, 513],
    [46, 16, 1, 1023], [47, 14, 1, 1024], [46, 17, 0, 1025]]) {
    const source = 'set 1\n' + 'gt 0\n'.repeat(gt) + 'add 0\n'.repeat(add) + 'shr 0\n'.repeat(shift);
    verifyRows(source, [[7]], [[1, 7, 0, 0, 0, 0, 0, 0, 0]], size);
  }
  verifyRows(fixture('ball'), [[360, 180, 5, 4], [585, 360, 5, 4], [720, 0, 5, 4, 6, 0, 0xffffffff]], [
    [184, 365, 184, 5, 4, 0, 0, 0, 0], [356, 590, 356, 5, 0xfffffffc, 0, 12, 1, 0],
    [4, 715, 4, 0xfffffffb, 4, 6, 12, 1, 0],
  ], 700);
  const rows = Array.from({ length: 256 }, (_, i) => [i, 0, 64, i % 2, 65, 0, 255 - i, 0xffffffff - i]);
  verifyRows(fixture('eligible'), rows, rows.map(row => {
    const result = Number(row[0] >= 1 && row[0] <= 64) + (row[3] ? 0 : 2);
    return [result, ...row.slice(0, 6), result, row[7]];
  }), undefined, true);
  console.log('PASS native batch: 6 section boundaries, 3 ball states, 256 full rows and 7 input failures');
}

function expectedObject(source, symbol = 'aion_step') {
  const code = compileStep(source);
  const sym = 60 + Math.ceil(code.length / 4) * 4;
  const strings = symbol.length <= 8 ? 4 : 5 + symbol.length;
  const object = Buffer.alloc(sym + 18 + strings);
  object.writeUInt16LE(0x8664, 0);
  object.writeUInt16LE(1, 2);
  object.writeUInt32LE(sym, 8);
  object.writeUInt32LE(1, 12);
  object.write('.text', 20);
  object.writeUInt32LE(code.length, 36);
  object.writeUInt32LE(60, 40);
  object.writeUInt32LE(0x60500020, 56);
  code.copy(object, 60);
  if (strings === 4) object.write(symbol, sym, 'ascii');
  else {
    object.writeUInt32LE(4, sym + 4);
    object.write(symbol, sym + 22, 'ascii');
  }
  object.writeUInt16LE(1, sym + 12);
  object.writeUInt16LE(0x20, sym + 14);
  object[sym + 16] = 2;
  object.writeUInt32LE(strings, sym + 18);
  return object;
}

async function checkNamedObjects(file) {
  const roles = {
    start: 'init', ball: 'tick', 'ir-codec': 'codec', 'validate-record': 'validate',
    'parse-digit': 'digit', 'parse-block': 'block', 'parse-cell': 'cell', 'layout-width': 'width',
    'layout-scan': 'scan', 'layout-fixup': 'fixup', 'encode-imm': 'imm', 'encode-slot': 'slot', 'encode-flow': 'flow',
    'layout-coff': 'coff', 'layout-image': 'image', 'layout-batch': 'batch', 'effect-slot': 'effect', 'effect-edge': 'edge',
  };
  const request = (name, bytes) => Buffer.concat([Buffer.from(name + '\n'), bytes]);
  for (const [name, role] of Object.entries(roles)) {
    const source = fixture(name), symbol = 'aion_' + role;
    assert.deepEqual(check(file, request(symbol, packIR(source))), expectedObject(source, symbol));
  }
  const wide = 'set 1\n' + 'gt 0\n'.repeat(63);
  const largest = request('aion_validate', packIR(wide));
  assert.equal(largest.length, 344);
  const expected = expectedObject(wide, 'aion_validate');
  assert.equal(expected.length, 796);
  await pipe(file, largest, expected, true);
  const ir = packIR('set 0\nload 0');
  for (const name of ['aion_step', 'aion_', 'aion_im', 'aion_immx', 'aion_init\r', 'aion_tick\0',
    'aion_INIT', 'aion_validateX', 'aion_digit\naion_tick', 'aion_../x', 'a'.repeat(350)]) {
    check(file, request(name, ir), 2);
  }
  for (const bytes of [Buffer.from('aion_tick'), Buffer.from('aion_tick\n'), largest.subarray(0, -1),
    Buffer.concat([largest, Buffer.alloc(1)]), request('aion_imm', Buffer.concat([ir, ir]))]) check(file, bytes, 2);
  assert.match(check(file, request('aion_tick', edit(ir, 12, 8)), 2).error, /expected slot/);
  largest[100] ^= 1;
  assert.match(check(file, largest, 2).error, /checksum/);
  console.log(`PASS ${Object.keys(roles).length} named components, fragmented 344-byte request, 796-byte COFF and 18 invalid requests`);
}

function coffVectors() {
  const inputs = [], expected = [];
  const lengths = [...Array.from({ length: 694 }, (_, i) => i + 6), 0, 1, 5, 700, 701, 0x80000000, 0xffffffff];
  for (const length of lengths) {
    for (const n of [0, 1, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0x80000000, 0xffffffff]) {
      inputs.push([length, n, 9, 12, 99, 1, 77, 88]);
      const valid = length >= 6 && length <= 699 && n >= 8 && n <= 13;
      const symbol = 60 + Math.ceil(length / 4) * 4;
      const table = symbol + 18, size = n === 8 ? 4 : n + 5;
      const fields = valid ? [symbol, table, size, table + size] : [0, 0, 0, 0];
      expected.push([fields[3], length, n, ...fields, 77, 88]);
    }
  }
  return ['layout-coff', inputs, expected];
}

function imageVectors() {
  const inputs = [], expected = [];
  const lengths = [...Array.from({ length: 702 }, (_, i) => i), 0x80000000, 0xffffffff];
  for (const length of lengths) {
    for (const slots of [0, 1, 2, 0x80000000, 0xffffffff]) {
      inputs.push([length, slots, 1, 2, 3, 4, 5, 6]);
      const valid = length >= 6 && length <= 699 && slots <= 1;
      const prefix = slots ? 15 : 0, size = length + prefix;
      const blocks = Math.ceil(size / 512);
      const fields = valid ? [prefix, size, blocks, 512 * blocks, 512 * (1 + blocks)] : [0, 0, 0, 0, 0];
      expected.push([fields[4], length, slots, ...fields, 6]);
    }
  }
  return ['layout-image', inputs, expected];
}

function batchVectors() {
  const inputs = [], expected = [];
  for (const length of [...Array.from({ length: 702 }, (_, i) => i), 0x80000000, 0xffffffff]) {
    inputs.push([length, 1, 2, 3, 4, 5, 6, 7]);
    const size = 428 + length, blocks = Math.ceil(size / 512);
    const fields = length >= 6 && length <= 699 ?
      [428, size, blocks, 512 * blocks, 512 * (1 + blocks), 512 * (2 + blocks)] : [0, 0, 0, 0, 0, 0];
    expected.push([fields[5], length, ...fields, 7]);
  }
  return ['layout-batch', inputs, expected];
}

function checkObjects(file) {
  const cwd = path.dirname(file);
  const obj = path.join(cwd, 'step.obj');
  const exe = path.join(cwd, 'linked.exe');
  const tools = { cwd, timeout: 30000, env: { ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd } };
  const fixtures = ['parse-digit', 'parse-block', 'parse-cell', 'nested', 'select-sum'];
  for (const name of fixtures) {
    const source = fixture(name);
    assert.deepEqual(check(file, packIR(source)), expectedObject(source));
  }
  const states = Array.from({ length: 256 }, (_, i) => [i, i % 3, 255 - i, i % 2, i % 66, i % 5, 0xffffffff, 0xffffffff - i]);
  const cases = [
    ['ball', [[360, 180, 5, 4], [585, 360, 5, 4], [720, 0, 5, 4, 6, 0, 0xffffffff]], [
      [184, 365, 184, 5, 4, 0, 0, 0, 0], [356, 590, 356, 5, 0xfffffffc, 0, 12, 1, 0],
      [4, 715, 4, 0xfffffffb, 4, 6, 12, 1, 0],
    ]],
    coffVectors(),
    imageVectors(),
    batchVectors(),
    ['eligible', states, states.map(s => {
      const ok = i => s[i] >= 1 && s[i] <= 64 && s[i + 1] === 0;
      const mask = Number(ok(0)) + 2 * Number(ok(2)) + 4 * Number(ok(4));
      return [mask, ...s.slice(0, 6), mask, s[7]];
    })],
  ];
  for (const [name, inputs, expected] of cases) {
    const source = fixture(name);
    const bytes = check(file, packIR(source));
    assert.deepEqual(bytes, expectedObject(source));
    fs.writeFileSync(obj, bytes, { flag: 'wx' });
    try {
      assert.deepEqual(fs.readFileSync(obj), bytes);
      const symbols = execFileSync('nm', ['-g', obj], tools).toString().trim();
      assert.match(symbols, /^0+ T aion_step$/);
      assert.doesNotMatch(execFileSync('objdump', ['-r', obj], tools).toString(), /RELOCATION RECORDS/);
      execFileSync('gcc', ['-std=c11', '-m64', '-Os', '-Wall', '-Wextra', '-Werror', '-nostdlib', '-s',
        '-Wl,--no-insert-timestamp', '-Wl,--entry=start', '-o', exe, path.join(__dirname, 'batch.c'), obj, '-lkernel32'], tools);
      assert.ok(fs.readFileSync(exe).includes(compileStep(source)));
      assert.equal(expected.length, inputs.length);
      for (let start = 0; start < inputs.length; start += 256) {
        const rows = inputs.slice(start, start + 256);
        const input = Buffer.alloc(rows.length * 32);
        rows.forEach((state, i) => state.forEach((n, j) => input.writeUInt32LE(n, 32 * i + 4 * j)));
        const output = execFileSync(exe, [], { ...options, cwd, input, timeout: 2000, maxBuffer: 9216 });
        assert.equal(output.length, rows.length * 36);
        const actual = Array.from({ length: output.length / 4 }, (_, i) => output.readUInt32LE(i * 4));
        assert.deepEqual(actual, expected.slice(start, start + 256).flat());
      }
      console.log(`PASS ${name}: ${inputs.length} linked Win64 calls, all slots and return values`);
    } finally {
      fs.rmSync(exe, { force: true });
      fs.unlinkSync(obj);
    }
  }
  console.log('PASS COFF: 25 fixtures, one defined symbol, no relocations');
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
    if (['compile', 'object', 'batch'].includes(mode)) {
      if (mode === 'compile') checkImage(source, result);
      else if (mode === 'batch') assert.deepEqual(result, buildBatch(source).image);
      else assert.deepEqual(result, expectedObject(source));
      continue;
    }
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
  console.log(`PASS ${mode} for 1..64 instructions`);
}

function checkDisagreements(dir, mode) {
  const file = path.join(dir, 'fault.exe');
  const components = ['codec', 'validate', 'width', 'scan', 'fixup'];
  const flags = ['-nostdlib', '-Wl,--entry=start', '-s', '-DAION_LAYOUT'];
  const faults = [
    ['width', /width disagreement/], ['scan', /block size disagreement/], ['fixup', /layout disagreement/],
  ];
  const binary = ['compile', 'object', 'batch'].includes(mode);
  if (binary) {
    flags.push('-DAION_COMPILE');
    if (mode !== 'compile') flags.push(`-DAION_${mode.toUpperCase()}`);
    const name = { object: 'coff', compile: 'image', batch: 'batch' }[mode];
    const reason = { object: /COFF layout disagreement/, compile: /PE layout disagreement/, batch: /batch layout disagreement/ }[mode];
    components.push(name);
    const source = kernel(name).trimEnd();
    faults.push([name, reason, source + '\nadd 1']);
    for (let slot = 0; slot < 8; ++slot) {
      faults.push([name, reason, `${source}\nadd 1\nstore ${slot}\nsub 1`]);
    }
    if (mode === 'compile') {
      faults.push([name, reason, source.replace('mul 15', 'mul 0')]);
      faults.push([name, reason, source.replace('add 511', 'add 512'), 'set 1\n' + 'gt 0\n'.repeat(46)]);
    }
    faults.push(['codec', /IR codec disagreement/], ['validate', /validator disagreement/, 'set 1']);
  }
  if (mode === 'encode' || binary) {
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
      assert.match(check(file, packIR(program), 1, 'pipe', binary).error, reason);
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
    const binary = ['compile', 'object', 'batch'].includes(mode);
    if (binary) {
      const reference = { compile, object: expectedObject, batch: source => buildBatch(source).image }[mode];
      for (const source of sources) expected.push(reference(source));
      checkLengths(file, mode);
      if (mode === 'compile') runPrograms(file);
      else if (mode === 'batch') runBatches(file);
      else {
        checkObjects(file);
        await checkNamedObjects(file);
      }
      checkDisagreements(dir, mode);
    } else if (mode !== 'check') {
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
    await pipe(file, bytes, ball, binary);
    await pipe(file, null, null, binary);
    console.log('PASS disk, fragmented pipe, timeout, 32 invalid frames and no partial success');
  } finally {
    for (const item of [file, sample]) fs.rmSync(item, { force: true });
    fs.rmdirSync(dir);
  }
}

async function main() {
  for (const mode of ['check', 'layout', 'encode', 'compile', 'object', 'batch']) await verify(mode);
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { inspect, checkImage, expectedObject, pipe, runPrograms, runBatches };
