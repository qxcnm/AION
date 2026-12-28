'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildBatch } = require('./seed.cjs');
const { reference, remove } = require('./verify-tools.cjs');

const tools = ['pack', 'input', 'encode', 'batch', 'output', 'effects'].map(mode => `aion-${mode}.exe`);

function prepare() {
  const expected = reference();
  const pins = tools.map(name => `${createHash('sha256').update(expected.get(name)).digest('hex')} *${name}`);
  const templates = [0, 8, 63].map((n, i) => {
    const { image, stepBytes } = buildBatch('set 0\n' + 'gt 0\n'.repeat(n));
    assert.equal(image.length, (i + 3) * 512);
    assert.equal(image.readUInt32LE(400), 428 + stepBytes);
    assert.equal(image.readUInt32LE(452), image.length - 512);
    const prefix = image.toString('hex', 0, 400);
    const entry = image.toString('hex', 404, 940);
    const metadata = image.toString('hex', image.length - 512);
    return `    ${i + 1}) prefix=${prefix}; entry=${entry}; metadata=${metadata} ;;`;
  });
  const script = fs.readFileSync(path.join(__dirname, 'run-template.sh'), 'utf8')
    .replace('@PINS@', pins.join('\n')).replace('# @TEMPLATES@', templates.join('\n'));
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  try {
    for (const name of tools) fs.writeFileSync(path.join(dir, name), expected.get(name), { flag: 'wx' });
    fs.writeFileSync(path.join(dir, 'run.sh'), script, { flag: 'wx', mode: 0o755 });
    return dir;
  } catch (error) {
    remove(dir, [...tools, 'run.sh']);
    throw error;
  }
}

if (require.main === module) console.log(path.basename(prepare()));
module.exports = { prepare, tools };
