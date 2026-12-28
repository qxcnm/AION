'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
  function link(source, target, options) {
    execFileSync('gcc', [
      '-std=c11', '-m64', '-Os', '-Wall', '-Wextra', '-Werror', '-Wl,--no-insert-timestamp',
      '-o', target, path.join(__dirname, source), '-x', 'assembler', '-', ...options,
      '-lgdi32', '-luser32', '-lkernel32',
    ], { input: assembly, cwd: out, timeout: 30000, env: { ...process.env, TMP: out, TEMP: out, TMPDIR: out } });
  }
  link('window.c', 'AION.exe', ['-mwindows', '-nostdlib', '-Wl,--entry=start', '-s']);
  const file = path.join(out, 'AION.exe');
  console.log(`Built ${file} (${fs.statSync(file).size} bytes; init=${init.length} tick=${tick.length})`);
  if (verify) link('verify-ball.c', 'probe.exe', []);
  return out;
}

if (require.main === module) build();
module.exports = { build };
