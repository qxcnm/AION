'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { link } = require('./native.cjs');
const { compileStep, MAX_BYTES } = require('./seed.cjs');

function step(name) {
  const file = path.join(__dirname, name + '.aion');
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size <= MAX_BYTES, `invalid source: ${name}`);
  return compileStep(fs.readFileSync(file, 'latin1'));
}

function build(verify = false) {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const init = step('start');
  const tick = step('ball');
  const out = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const assembly = `.text\n.globl aion_init, aion_tick\naion_init:\n.byte ${init.join(',')}\naion_tick:\n.byte ${tick.join(',')}\n`;
  const libs = ['-lgdi32', '-luser32'];
  link(out, 'window.c', 'AION.exe', assembly, ['-mwindows', '-nostdlib', '-Wl,--entry=start', '-s', ...libs]);
  const file = path.join(out, 'AION.exe');
  console.log(`Built ${file} (${fs.statSync(file).size} bytes; init=${init.length} tick=${tick.length})`);
  if (verify) link(out, 'verify-ball.c', 'probe.exe', assembly, libs);
  return out;
}

if (require.main === module) build();
module.exports = { build };
