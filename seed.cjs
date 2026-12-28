'use strict';

// AION v0：一条 set 初始化累加器，之后按行运算，结果取低 32 位。
const MAX_BYTES = 1024;
const MAX_OPS = 64;
const opcodes = {
  set: [0xb8],       // mov eax, imm32
  add: [0x05],       // add eax, imm32
  sub: [0x2d],       // sub eax, imm32
  mul: [0x69, 0xc0], // imul eax, eax, imm32
};

function parse(source) {
  if (typeof source !== 'string' || source.length > MAX_BYTES) {
    throw new SyntaxError('expected at most 1024 ASCII bytes');
  }
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length < 1 || lines.length > MAX_OPS) {
    throw new SyntaxError('expected 1..64 instructions');
  }
  return lines.map((line, index) => {
    const match = /^(set|add|sub|mul) (0|[1-9][0-9]{0,9})$/.exec(line);
    if (!match) throw new SyntaxError(`line ${index + 1}: invalid instruction`);
    const op = match[1];
    const value = Number(match[2]);
    if ((index === 0) !== (op === 'set')) {
      throw new SyntaxError(`line ${index + 1}: set required only at start`);
    }
    if (value > 0xffffffff) throw new SyntaxError(`line ${index + 1}: outside u32`);
    return { op, value };
  });
}

// Windows x64 PE32+，单个只读可执行节。代码无绝对地址、无外部调用。
const FILE_ALIGN = 0x200;
const PAGE = 0x1000;
function executable(code) {
  if (code.length > FILE_ALIGN) throw new RangeError('code exceeds one file block');
  const image = Buffer.alloc(2 * FILE_ALIGN);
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
  image.writeUInt32LE(FILE_ALIGN, opt + 4); // SizeOfCode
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
  image.writeUInt32LE(FILE_ALIGN, section + 16);
  image.writeUInt32LE(FILE_ALIGN, section + 20);
  image.writeUInt32LE(0x60000020, section + 36); // code, read, execute
  code.copy(image, FILE_ALIGN);
  return image;
}

function compile(source) {
  const program = parse(source);
  const code = Buffer.alloc(MAX_OPS * 6 + 1);
  let pos = 0;
  for (const { op, value } of program) {
    for (const byte of opcodes[op]) code[pos++] = byte;
    pos = code.writeUInt32LE(value, pos);
  }
  code[pos++] = 0xc3; // ret：入口为叶函数，EAX 交回 Windows 启动代码
  return executable(code.subarray(0, pos));
}

module.exports = { compile, MAX_BYTES };
