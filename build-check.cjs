'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { link } = require('./native.cjs');
const { compileStep } = require('./seed.cjs');
const { batch } = require('./batch.cjs');
const { kernel, irCandidates, layoutKernels } = require('./audit.cjs');

function build(mode = 'check') {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.ok(mode === 'check' || mode === 'layout', 'unknown native tool');
  const groups = [['codec', 'validate']];
  const options = ['-nostdlib', '-Wl,--entry=start', '-s'];
  if (mode === 'layout') {
    groups.push(layoutKernels);
    options.push('-DAION_LAYOUT');
  }
  const names = groups.flat();
  const sources = names.map(kernel);
  const outputs = [];
  for (const group of groups) {
    const input = sources.slice(outputs.length, outputs.length + group.length);
    outputs.push(...irCandidates(input, (name, text) => batch(kernel(name), text).rows));
  }
  let assembly = '.text\n';
  for (const [i, name] of names.entries()) {
    const { code } = outputs[i];
    assert.deepEqual(code, compileStep(sources[i]), `${name} differs from seed`);
    assembly += `.globl aion_${name}\naion_${name}:\n.byte ${code.join(',')}\n`;
  }
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const target = `aion-${mode}.exe`;
  const file = path.join(dir, target);
  link(dir, 'check-ir.c', target, assembly, options);
  const image = fs.readFileSync(file);
  for (const { code } of outputs) assert.ok(image.includes(code), 'linked component missing');
  return file;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--layout'), 'usage: node build-check.cjs [--layout]');
  console.log(build(args.length ? 'layout' : 'check'));
}
module.exports = { build };
