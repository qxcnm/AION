'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build, MAX_BYTES } = require('./seed.cjs');

async function readBytes(limit, unit) {
  if (process.stdin.isTTY) throw new SyntaxError('pipe input to stdin');
  const timeout = setTimeout(() => process.stdin.destroy(new Error('stdin timeout')), 5000);
  try {
    const input = Buffer.alloc(limit);
    let size = 0;
    for await (const chunk of process.stdin) {
      if (size + chunk.length > limit) throw new SyntaxError(`expected at most ${limit} ${unit}`);
      size += chunk.copy(input, size);
    }
    return input.subarray(0, size);
  } finally {
    clearTimeout(timeout);
  }
}

async function readSource(limit = MAX_BYTES) {
  return (await readBytes(limit, 'ASCII bytes')).toString('latin1');
}

function run(image) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('requires Windows x64');
  const cwd = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const file = path.join(cwd, 'step.exe');
  try {
    fs.writeFileSync(file, image, { flag: 'wx' });
    try {
      const child = spawnSync(file, [], {
        cwd, windowsHide: true, stdio: 'ignore', timeout: 2000, killSignal: 'SIGKILL',
      });
      if (child.error) throw child.error;
      if (child.signal || !Number.isInteger(child.status)) throw new Error('missing native result');
      return child.status >>> 0;
    } finally {
      fs.unlinkSync(file);
    }
  } finally {
    fs.rmdirSync(cwd);
  }
}

async function readSources() {
  const input = await readSource(4096);
  try {
    return JSON.parse(input);
  } catch {
    throw new SyntaxError('expected a JSON array of AION source strings');
  }
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const grouped = args.length === 1 && args[0] === '--batch';
  if (action === 'pack-ir' && (!args.length || grouped)) {
    if (process.stdout.isTTY) throw new SyntaxError('redirect binary output to a file or pipe');
    const { packNative, packStream } = require('./ir.cjs');
    process.stdout.write(grouped ? packStream(await readSources()) : packNative(await readSource()));
    return;
  }
  if (action === 'unpack-ir' && (!args.length || grouped)) {
    const { unpackNative, unpackStream, MAX_IR_BYTES, MAX_BATCH_BYTES } = require('./ir.cjs');
    const bytes = await readBytes(grouped ? MAX_BATCH_BYTES : MAX_IR_BYTES, 'bytes');
    console.log(JSON.stringify(grouped ? { ok: true, programs: unpackStream(bytes) } : unpackNative(bytes)));
    return;
  }
  if (action === 'records' && args.length === 0) {
    const { validateRecords, MAX_RECORD_BYTES } = require('./records.cjs');
    console.log(JSON.stringify(validateRecords(await readSource(MAX_RECORD_BYTES))));
    return;
  }
  if (action === 'record-layouts' && args.length === 0) {
    const { MAX_GROUP_BYTES } = require('./records.cjs');
    const { recordLayouts } = require('./audit.cjs');
    const programs = recordLayouts(await readSource(MAX_GROUP_BYTES));
    console.log(JSON.stringify({ ok: true, programs }));
    return;
  }
  if (action === 'layouts' && args.length === 0) {
    const { layouts } = require('./audit.cjs');
    console.log(JSON.stringify({ ok: true, programs: layouts(await readSources()) }));
    return;
  }
  if (['audit', 'layout'].includes(action) && args.length === 0) {
    const inspect = require('./audit.cjs')[action];
    console.log(JSON.stringify(inspect(await readSource())));
    return;
  }
  const rebuilders = {
    rebuild: 'rebuild', 'rebuild-layout': 'rebuildLayout', 'rebuild-checked': 'rebuildChecked', 'rebuild-ir': 'rebuildIR',
  };
  if (args.length === 1 && (action === 'batch' || Object.hasOwn(rebuilders, action))) {
    const runRows = action === 'batch' ? require('./batch.cjs').batch : require('./rebuild.cjs')[rebuilders[action]];
    console.log(JSON.stringify(runRows(await readSource(), args[0])));
    return;
  }
  if (!['check', 'run'].includes(action) || (action === 'check' && args.length) || args.length > 8) {
    throw new SyntaxError('usage: node aion.cjs check | audit | layout | run [slot0 ... slot7] | batch JSON_ROWS | ' +
      'rebuild JSON_ROWS | rebuild-layout JSON_ROWS | rebuild-checked JSON_ROWS | rebuild-ir JSON_ROWS < source.aion; ' +
      'node aion.cjs layouts | records | record-layouts < input.json; ' +
      'node aion.cjs pack-ir < source.aion > program.aionir; node aion.cjs unpack-ir < program.aionir; ' +
      'node aion.cjs pack-ir --batch < sources.json | node aion.cjs unpack-ir --batch');
  }
  const state = args.map((arg, index) => {
    if (!/^(0|[1-9][0-9]{0,9})$/.test(arg) || Number(arg) > 0xffffffff) {
      throw new SyntaxError(`slot ${index}: expected decimal u32`);
    }
    return Number(arg);
  });
  const { program, stepBytes, image } = build(await readSource(), state);
  const result = { ok: true, instructions: program.length, stepBytes };
  if (action === 'check') {
    result.expanded = program.map(({ op, value }) => `${op} ${value}`);
    result.records = require('./records.cjs').toRecords(program);
  } else result.result = run(image);
  console.log(JSON.stringify(result));
}

main().catch(error => {
  const report = process.argv[2] === 'pack-ir' ? console.error : console.log;
  report(JSON.stringify({ ok: false, error: error.message, program: error.program, line: error.line, row: error.row }));
  process.exitCode = error instanceof SyntaxError ? 2 : 1;
});
