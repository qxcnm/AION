'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { link } = require('./native.cjs');
const { compileStep } = require('./seed.cjs');
const { batch } = require('./batch.cjs');
const { kernel, irCandidates, layoutKernels, kernels } = require('./audit.cjs');

function build(mode = 'check') {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.ok(['check', 'layout', 'encode', 'compile', 'pack', 'object', 'batch', 'input', 'output', 'effects'].includes(mode), 'unknown native tool');
  const groups = [['codec', 'validate']];
  const options = ['-nostdlib', '-Wl,--entry=start', '-s'];
  if (mode === 'input' || mode === 'output') {
    groups[0] = [mode === 'input' ? 'digit' : 'codec'];
    options.push(`-DAION_${mode.toUpperCase()}`);
  } else if (mode === 'effects') {
    groups.push(['block', 'effect', 'edge']);
    options.push('-DAION_EFFECTS');
  } else if (mode === 'pack') {
    groups.push(['digit', 'block', 'cell']);
    options.push('-DAION_PACK');
  } else if (mode !== 'check') {
    groups.push(layoutKernels);
    options.push('-DAION_LAYOUT');
  }
  const layout = { compile: 'image', object: 'coff', batch: 'batch' }[mode];
  if (mode === 'encode' || layout) {
    groups.push(kernels);
    options.push('-DAION_ENCODE');
  }
  if (layout) {
    groups.push([layout]);
    options.push('-DAION_COMPILE');
    if (mode !== 'compile') options.push(`-DAION_${mode.toUpperCase()}`);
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
  const modes = ['--layout', '--encode', '--compile', '--pack', '--object', '--batch', '--input', '--output', '--effects'];
  assert.ok(!args.length || (args.length === 1 && modes.includes(args[0])),
    `usage: node build-check.cjs [${modes.join(' | ')}]`);
  console.log(build(args.length ? args[0].slice(2) : 'check'));
}
module.exports = { build };
