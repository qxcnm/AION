'use strict';

const { parse, MAX_BYTES } = require('./parse.cjs');
const slots = { load: 0x8b, store: 0x89, plus: 0x03 };
const opcodes = {
  set: [0xb8],       // mov eax, imm32
  add: [0x05],       // add eax, imm32
  sub: [0x2d],       // sub eax, imm32
  mul: [0x69, 0xc0], // imul eax, eax, imm32
  and: [0x25],
  gt: [0x3d], // cmp eax, imm32
};

const FILE_ALIGN = 0x200;
const PAGE = 0x1000;
function executable(code, extra) {
  if (code.length > (extra ? PAGE : 2 * FILE_ALIGN)) throw new RangeError('code exceeds section limit');
  const rawSize = Math.ceil(code.length / FILE_ALIGN) * FILE_ALIGN;
  const dataSize = extra ? FILE_ALIGN : 0;
  const image = Buffer.alloc(FILE_ALIGN + rawSize + dataSize);
  const pe = 0x80;
  image.write('MZ');
  image.writeUInt32LE(pe, 0x3c);
  image.write('PE\0\0', pe);
  image.writeUInt16LE(0x8664, pe + 4); // AMD64
  image.writeUInt16LE(extra ? 3 : 1, pe + 6);
  image.writeUInt16LE(0xf0, pe + 20);
  image.writeUInt16LE(0x22, pe + 22); // executable, large address aware

  const opt = pe + 24;
  image.writeUInt16LE(0x20b, opt);
  image.writeUInt32LE(rawSize, opt + 4); // SizeOfCode
  image.writeUInt32LE(PAGE, opt + 16);     // entry RVA
  image.writeUInt32LE(PAGE, opt + 20);     // BaseOfCode
  image.writeBigUInt64LE(0x140000000n, opt + 24);
  image.writeUInt32LE(PAGE, opt + 32);
  image.writeUInt32LE(FILE_ALIGN, opt + 36);
  image.writeUInt16LE(6, opt + 40); // OS version
  image.writeUInt16LE(6, opt + 48); // subsystem version
  const pages = extra ? 3 + Math.ceil(extra.bss / PAGE) : 2;
  image.writeUInt32LE(pages * PAGE, opt + 56);
  image.writeUInt32LE(FILE_ALIGN, opt + 60);
  image.writeUInt16LE(3, opt + 68);      // Windows console
  image.writeUInt16LE(0x160, opt + 70);  // high entropy VA, dynamic base, NX
  for (const offset of [72, 88]) {       // stack, heap
    image.writeBigUInt64LE(0x100000n, opt + offset);
    image.writeBigUInt64LE(0x1000n, opt + offset + 8);
  }
  image.writeUInt32LE(16, opt + 108);

  function section(index, name, length, size, offset, flags) {
    const at = opt + 0xf0 + index * 40;
    image.write(name, at);
    image.writeUInt32LE(length, at + 8);
    image.writeUInt32LE((index + 1) * PAGE, at + 12);
    image.writeUInt32LE(size, at + 16);
    image.writeUInt32LE(offset, at + 20);
    image.writeUInt32LE(flags, at + 36);
  }
  section(0, '.text', code.length, rawSize, FILE_ALIGN, 0x60000020);
  code.copy(image, FILE_ALIGN);
  if (extra) {
    if (extra.data.length > dataSize) throw new RangeError('metadata exceeds one file block');
    image.writeUInt32LE(dataSize, opt + 8);
    image.writeUInt32LE(Math.ceil(extra.bss / FILE_ALIGN) * FILE_ALIGN, opt + 12);
    for (const [index, offset, length] of extra.directories) {
      image.writeUInt32LE(2 * PAGE + offset, opt + 112 + index * 8);
      image.writeUInt32LE(length, opt + 116 + index * 8);
    }
    section(1, '.rdata', extra.data.length, dataSize, FILE_ALIGN + rawSize, 0x40000040);
    section(2, '.bss', extra.bss, 0, 0, 0xc0000080);
    extra.data.copy(image, FILE_ALIGN + rawSize);
  }
  return image;
}

function encode(program) {
  const code = Buffer.alloc(program.length * 11 + 1);
  const offsets = [];
  const branches = [];
  let pos = 0;
  for (const [index, { op, value }] of program.entries()) {
    offsets.push(pos);
    if (Object.hasOwn(slots, op)) {
      code.set([slots[op], 0x41, value * 4], pos); // eax, [rcx + disp8]
      pos += 3;
    } else if (op === 'shr') {
      code.set([0xc1, 0xe8, value], pos);
      pos += 3;
    } else if (op === 'skipz' || op === 'skipnz') {
      code.set([0x85, 0xc0, 0x0f, op === 'skipz' ? 0x84 : 0x85], pos);
      pos += 8;
      branches.push({ next: pos, target: index + 1 + value });
    } else {
      for (const byte of opcodes[op]) code[pos++] = byte;
      pos = code.writeUInt32LE(value, pos);
      if (op === 'gt') {
        code.set([0x0f, 0x97, 0xc0, 0x0f, 0xb6, 0xc0], pos); // seta al; movzx eax, al
        pos += 6;
      }
    }
  }
  offsets.push(pos);
  for (const { next, target } of branches) {
    code.writeInt32LE(offsets[target] - next, next - 4);
  }
  code[pos++] = 0xc3;
  return code.subarray(0, pos);
}

function standalone(program, code, state) {
  if (!Array.isArray(state) || state.length > 8) throw new RangeError('expected at most 8 slots');
  const inputs = Buffer.alloc(state.length * 7);
  for (let i = 0; i < state.length; ++i) {
    const value = state[i];
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError(`slot ${i}: expected u32`);
    }
    inputs.set([0xc7, 0x41, 4 * i], 7 * i); // mov dword ptr [rcx + disp8], imm32
    inputs.writeUInt32LE(value, 7 * i + 3);
  }
  if (!program.some(({ op }) => Object.hasOwn(slots, op))) return executable(code);
  // Win64 调用者预留的 32 字节 home space；叶函数不改变 RSP。
  const init = Buffer.from([
    0x48, 0x8d, 0x4c, 0x24, 0x08, // lea rcx, [rsp+8]
    0x0f, 0x57, 0xc0,             // xorps xmm0, xmm0
    0x0f, 0x11, 0x01,             // movups [rcx], xmm0
    0x0f, 0x11, 0x41, 0x10,       // movups [rcx+16], xmm0
  ]);
  return executable(Buffer.concat([init, inputs, code]));
}

function prepareStep(source) {
  const program = parse(source);
  return { program, code: encode(program) };
}

// Win64 ABI: uint32_t step(uint32_t state[8])
function compileStep(source) {
  return prepareStep(source).code;
}

function build(source, state = []) {
  const { program, code } = prepareStep(source);
  return { program, stepBytes: code.length, image: standalone(program, code, state) };
}

function compile(source, state) {
  return build(source, state).image;
}

function batchImage(code) {
  const { batchLayout } = require('./batch-layout.cjs');
  const layout = batchLayout(code);
  return executable(layout.code, layout.extra);
}

function buildBatch(source) {
  const { program, code } = prepareStep(source);
  return { instructions: program.length, stepBytes: code.length, image: batchImage(code) };
}

function buildPair(left, right) {
  const program = [...parse(left), ...parse(right)];
  const code = encode(program);
  if (code.length > 699) throw new RangeError('combined step exceeds 699 bytes');
  return { instructions: program.length, stepBytes: code.length, image: batchImage(code) };
}

function rebuildBatch(source, candidate) {
  const expected = compileStep(source);
  if (!Buffer.isBuffer(candidate) || candidate.length !== expected.length) throw new Error('invalid step length');
  const step = Buffer.from(candidate);
  if (!expected.equals(step)) throw new Error('step differs from seed');
  return batchImage(step);
}

module.exports = { compile, compileStep, prepareStep, build, buildBatch, buildPair, rebuildBatch, MAX_BYTES };
