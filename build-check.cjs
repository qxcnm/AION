'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { link } = require('./native.cjs');
const { compileStep } = require('./seed.cjs');
const { batch } = require('./batch.cjs');
const { kernel, irCandidates } = require('./audit.cjs');

function build() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const names = ['codec', 'validate'];
  const sources = names.map(kernel);
  const outputs = irCandidates(sources, (name, text) => batch(kernel(name), text).rows);
  let assembly = '.text\n';
  for (const [i, name] of names.entries()) {
    const { code } = outputs[i];
    assert.deepEqual(code, compileStep(sources[i]), `${name} differs from seed`);
    assembly += `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
  }
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const file = path.join(dir, 'aion-check.exe');
  link(dir, 'check-ir.c', 'aion-check.exe', assembly, ['-nostdlib', '-Wl,--entry=start', '-s']);
  const image = fs.readFileSync(file);
  for (const { code } of outputs) assert.ok(image.includes(code), 'linked component missing');
  return file;
}

if (require.main === module) console.log(build());
module.exports = { build };
