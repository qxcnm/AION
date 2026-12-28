'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');

function link(out, source, target, assembly, options) {
  execFileSync('gcc', [
    '-std=c11', '-m64', '-Os', '-Wall', '-Wextra', '-Werror', '-Wl,--no-insert-timestamp',
    '-o', target, path.join(__dirname, source), '-x', 'assembler', '-', ...options, '-lkernel32',
  ], { input: assembly, cwd: out, timeout: 30000, env: { ...process.env, TMP: out, TEMP: out, TMPDIR: out } });
}

module.exports = { link };
