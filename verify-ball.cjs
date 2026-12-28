'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { build } = require('./ball.cjs');
const { compileStep } = require('./seed.cjs');

async function verifyWindow(cwd, capture) {
  const file = path.join(cwd, 'AION.exe');
  const probe = path.join(cwd, 'probe.exe');
  const image = fs.readFileSync(file);
  const pe = image.readUInt32LE(0x3c);
  assert.equal(image.readUInt16LE(pe + 4), 0x8664);
  assert.equal(image.readUInt16LE(pe + 24 + 68), 2);
  const headers = execFileSync('objdump', ['-p', file], { encoding: 'utf8', timeout: 5000 });
  const imports = Array.from(headers.matchAll(/DLL Name: (\S+)/g), m => m[1].toLowerCase());
  assert.deepEqual(imports.sort(), ['gdi32.dll', 'kernel32.dll', 'user32.dll']);
  const probeImage = fs.readFileSync(probe);
  for (const name of ['start', 'ball']) {
    const bytes = compileStep(fs.readFileSync(path.join(__dirname, name + '.aion'), 'latin1'));
    assert.ok(image.includes(bytes), name);
    assert.ok(probeImage.includes(bytes), `probe ${name}`);
  }
  console.log(`PASS native GUI with both AION functions; imports: ${imports.join(', ')}`);
  const app = spawn(file, [], { cwd, timeout: 15000, killSignal: 'SIGKILL', stdio: 'ignore' });
  try {
    const closed = once(app, 'close');
    const args = [String(app.pid)];
    if (capture) args.push('--capture');
    const test = spawn(probe, args, {
      cwd, timeout: 10000, killSignal: 'SIGKILL', windowsHide: true, stdio: 'inherit',
    });
    assert.deepEqual(await once(test, 'close'), [0, null], 'probe failed');
    assert.deepEqual(await closed, [0, null], 'window failed to exit cleanly');
    console.log('PASS AION.exe exited with code 0');
  } finally {
    if (app.exitCode === null) app.kill('SIGKILL');
    fs.unlinkSync(probe);
  }
}

if (require.main === module) {
  assert.throws(() => compileStep('set 0\nskipz 1\nstore 8'), SyntaxError);
  assert.throws(() => compileStep('set 0\nskipz 2\nadd 1'), SyntaxError);
  verifyWindow(build(true), process.argv.includes('--capture')).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
module.exports = { verifyWindow };
