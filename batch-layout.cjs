'use strict';

const TEXT = 0x1000, RDATA = 0x2000, INPUT = 0x3000;
const LIMIT = 256;
const OUTPUT = INPUT + LIMIT * 32 + 16;
const APIS = ['GetStdHandle', 'GetFileType', 'ReadFile', 'GetLastError', 'WriteFile'];
const ILT = 40, TABLE_SIZE = 8 * (APIS.length + 1), IAT = ILT + TABLE_SIZE;
const UNWIND = 0x180;

function metadata(entrySize) {
  const data = Buffer.alloc(UNWIND + 20);
  const dll = IAT + TABLE_SIZE;
  data.writeUInt32LE(RDATA + ILT, 0);
  data.writeUInt32LE(RDATA + dll, 12);
  data.writeUInt32LE(RDATA + IAT, 16);
  data.write('KERNEL32.dll', dll);
  let offset = dll + 14;
  for (const [i, name] of APIS.entries()) {
    data.writeUInt32LE(RDATA + offset, ILT + 8 * i);
    data.writeUInt32LE(RDATA + offset, IAT + 8 * i);
    data.write(name, offset + 2);
    offset += (name.length + 4) & ~1;
  }
  if (offset > UNWIND) throw new RangeError('import names exceed table');
  data.writeUInt32LE(TEXT, UNWIND);
  data.writeUInt32LE(TEXT + entrySize, UNWIND + 4);
  data.writeUInt32LE(RDATA + UNWIND + 12, UNWIND + 8);
  data.set([1, 4, 1, 0, 4, 0xa2, 0, 0], UNWIND + 12); // UWOP_ALLOC_SMALL: 88 bytes
  return {
    data, bss: OUTPUT - INPUT + LIMIT * 36,
    directories: [[1, 0, 40], [3, UNWIND, 12], [12, IAT, TABLE_SIZE]],
  };
}

function batchLayout(step) {
  const code = Buffer.alloc(1024);
  const targets = new Map([['input', INPUT], ['output', OUTPUT]]);
  for (const [i, name] of APIS.entries()) targets.set(name, RDATA + IAT + i * 8);
  const patches = [];
  let pos = 0;
  function emit(hex) {
    const bytes = Buffer.from(hex, 'hex');
    if (bytes.length * 2 !== hex.length) throw new Error('invalid instruction bytes');
    code.set(bytes, pos);
    pos += bytes.length;
  }
  function immediate(hex, value) {
    emit(hex);
    pos = code.writeUInt32LE(value, pos);
  }
  function mark(name) {
    if (targets.has(name)) throw new Error(`duplicate label: ${name}`);
    targets.set(name, TEXT + pos);
  }
  function relative(hex, name) {
    emit(hex);
    patches.push([pos, name]);
    pos += 4;
  }
  function call(name) { relative('ff15', name); }
  function io(name) {
    emit('4c8d4c2428');       // r9 = &transferred
    emit('48c744242000000000'); // fifth argument = NULL
    call(name);
    emit('85c0');
  }

  // Win64: shadow + fifth argument, transferred, handles, input/output sizes, cursor.
  emit('4883ec58');
  for (const [id, save] of [['b9f6ffffff', '4889442430'], ['b9f5ffffff', '4889442438']]) {
    emit(id);
    call('GetStdHandle');
    emit(save);
    emit('4889c1');
    call('GetFileType');
    emit('83f803'); // FILE_TYPE_PIPE
    relative('0f85', 'ioError');
  }

  emit('c744244000000000');
  mark('read');
  emit('488b4c2430');
  relative('488d15', 'input');
  emit('8b442440');
  emit('4801c2');
  immediate('41b8', LIMIT * 32 + 1); // one extra byte detects oversized streams
  emit('4129c0');
  io('ReadFile');
  relative('0f85', 'received');
  call('GetLastError');
  emit('83f86d'); // ERROR_BROKEN_PIPE
  relative('0f85', 'ioError');
  relative('e9', 'eof');
  mark('received');
  emit('8b442428');
  emit('85c0');
  relative('0f84', 'eof');
  emit('01442440');
  immediate('817c2440', LIMIT * 32);
  relative('0f87', 'badInput');
  relative('e9', 'read');

  mark('eof');
  emit('8b442440');
  emit('85c0');
  relative('0f84', 'badInput');
  emit('a81f'); // complete 32-byte rows only
  relative('0f85', 'badInput');
  emit('31c0');
  emit('89442444');
  emit('89442448');
  mark('row');
  relative('488d0d', 'input');
  emit('4801c1'); // rcx = input + cursor
  relative('e8', 'step');
  relative('488d15', 'output');
  emit('448b442444');
  emit('4c01c2'); // rdx = output + outputSize
  emit('8902'); // result
  relative('488d0d', 'input');
  emit('8b442448');
  emit('4801c1');
  emit('0f1001');
  emit('0f104910');
  emit('0f114204'); // 8 updated slots after result
  emit('0f114a14');
  emit('8344244424'); // outputSize += 36
  emit('83c020');
  emit('89442448');
  emit('3b442440');
  relative('0f82', 'row');

  emit('31c0');
  emit('89442448');
  mark('write');
  emit('488b4c2438');
  relative('488d15', 'output');
  emit('4801c2');
  emit('448b442444');
  emit('4129c0'); // r8d = outputSize - cursor
  io('WriteFile');
  relative('0f84', 'writeError');
  emit('8b442428');
  emit('85c0');
  relative('0f84', 'writeError');
  emit('03442448');
  emit('89442448');
  emit('3b442444');
  relative('0f82', 'write');
  emit('31c0');
  relative('e9', 'return');
  mark('ioError');
  emit('b801000000');
  relative('e9', 'return');
  mark('badInput');
  emit('b802000000');
  relative('e9', 'return');
  mark('writeError');
  emit('b803000000');
  mark('return');
  emit('4883c458c3');
  mark('step');
  for (const [at, name] of patches) {
    if (!targets.has(name)) throw new Error(`undefined label: ${name}`);
    code.writeInt32LE(targets.get(name) - (TEXT + at + 4), at);
  }
  return { code: Buffer.concat([code.subarray(0, pos), step]), extra: metadata(pos) };
}

module.exports = { batchLayout, LIMIT };
