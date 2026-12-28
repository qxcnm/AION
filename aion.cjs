'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build, MAX_BYTES } = require('./seed.cjs');

async function readSource(limit = MAX_BYTES) {
  if (process.stdin.isTTY) throw new SyntaxError('pipe AION source to stdin');
  const timeout = setTimeout(() => process.stdin.destroy(new Error('stdin timeout')), 5000);
  try {
    let source = '';
    for await (const chunk of process.stdin) {
      if (source.length + chunk.length > limit) throw new SyntaxError(`expected at most ${limit} ASCII bytes`);
      source += chunk.toString('latin1');
    }
    return source;
  } finally {
    clearTimeout(timeout);
  }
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

async function main() {
  const [action, ...args] = process.argv.slice(2);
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
    const input = await readSource(4096);
    let sources;
    try {
      sources = JSON.parse(input);
    } catch {
      throw new SyntaxError('expected a JSON array of AION source strings');
    }
    console.log(JSON.stringify({ ok: true, programs: layouts(sources) }));
    return;
  }
  if (['audit', 'layout'].includes(action) && args.length === 0) {
    const inspect = require('./audit.cjs')[action];
    console.log(JSON.stringify(inspect(await readSource())));
    return;
  }
  const rebuilders = { rebuild: 'rebuild', 'rebuild-layout': 'rebuildLayout', 'rebuild-checked': 'rebuildChecked' };
  if (args.length === 1 && (action === 'batch' || Object.hasOwn(rebuilders, action))) {
    const runRows = action === 'batch' ? require('./batch.cjs').batch : require('./rebuild.cjs')[rebuilders[action]];
    console.log(JSON.stringify(runRows(await readSource(), args[0])));
    return;
  }
  if (!['check', 'run'].includes(action) || (action === 'check' && args.length) || args.length > 8) {
    throw new SyntaxError('usage: node aion.cjs check | audit | layout | run [slot0 ... slot7] | batch JSON_ROWS | ' +
      'rebuild JSON_ROWS | rebuild-layout JSON_ROWS | rebuild-checked JSON_ROWS < source.aion; ' +
      'node aion.cjs layouts | records | record-layouts < input.json');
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
  console.log(JSON.stringify({ ok: false, error: error.message, program: error.program, line: error.line, row: error.row }));
  process.exitCode = error instanceof SyntaxError ? 2 : 1;
});
