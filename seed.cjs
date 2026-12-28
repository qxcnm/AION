'use strict';

const { parse, MAX_BYTES, MAX_OPS } = require('./parse.cjs');
const slots = { load: 0x8b, store: 0x89, plus: 0x03 };
const opcodes = {
  set: [0xb8],       // mov eax, imm32
  add: [0x05],       // add eax, imm32
  sub: [0x2d],       // sub eax, imm32
  mul: [0x69, 0xc0], // imul eax, eax, imm32
  and: [0x25],
  gt: [0x3d], // cmp eax, imm32
};

// Windows x64 PE32+，单个只读可执行节。代码无绝对地址、无外部调用。
const FILE_ALIGN = 0x200;
const PAGE = 0x1000;
function executable(code) {
  if (code.length > 2 * FILE_ALIGN) throw new RangeError('code exceeds two file blocks');
  const rawSize = Math.ceil(code.length / FILE_ALIGN) * FILE_ALIGN;
  const image = Buffer.alloc(FILE_ALIGN + rawSize);
  const pe = 0x80;
  image.write('MZ');
  image.writeUInt32LE(pe, 0x3c);
  image.write('PE\0\0', pe);
  image.writeUInt16LE(0x8664, pe + 4); // AMD64
  image.writeUInt16LE(1, pe + 6);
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
  image.writeUInt32LE(2 * PAGE, opt + 56);
  image.writeUInt32LE(FILE_ALIGN, opt + 60);
  image.writeUInt16LE(3, opt + 68);      // Windows console
  image.writeUInt16LE(0x160, opt + 70);  // high entropy VA, dynamic base, NX
  for (const offset of [72, 88]) {       // stack, heap
    image.writeBigUInt64LE(0x100000n, opt + offset);
    image.writeBigUInt64LE(0x1000n, opt + offset + 8);
  }
  image.writeUInt32LE(16, opt + 108); // 16 个空数据目录，包括导入表

  const section = opt + 0xf0;
  image.write('.text', section);
  image.writeUInt32LE(code.length, section + 8);
  image.writeUInt32LE(PAGE, section + 12);
  image.writeUInt32LE(rawSize, section + 16);
  image.writeUInt32LE(FILE_ALIGN, section + 20);
  image.writeUInt32LE(0x60000020, section + 36); // code, read, execute
  code.copy(image, FILE_ALIGN);
  return image;
}

function encode(program) {
  const code = Buffer.alloc(MAX_OPS * 11 + 1);
  const offsets = [];
  const branches = [];
  let pos = 0;
  for (const [index, { op, value }] of program.entries()) {
    offsets.push(pos);
    if (Object.hasOwn(slots, op)) {
      code.set([slots[op], 0x41, value * 4], pos); // eax, [rcx + disp8]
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

module.exports = { compile, compileStep, prepareStep, build, MAX_BYTES };
