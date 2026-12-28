'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { batch } = require('./batch.cjs');
const { prepare, tools } = require('./prepare-run.cjs');
const { remove } = require('./verify-tools.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1');
const names = [...tools, 'run.sh'].sort();

async function verify() {
  const dir = prepare();
  const script = path.join(dir, 'run.sh');
  const clean = fs.readFileSync(script, 'utf8');
  const cwd = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const source = path.join(cwd, 'sample.aion');
  const options = { cwd, windowsHide: true, timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 33000 };
  const args = ['--noprofile', '--norc', script.replaceAll('\\', '/')];
  const baseline = fixture('baseline');
  function reply(status, stdout, stderr, expected) {
    assert.equal(status, expected, `${stdout}\n${stderr}`);
    assert.equal(stderr.length, 0);
    assert.equal(stdout.toString().trimEnd().split('\n').length, 1);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, expected === 0);
    if (expected) {
      assert.equal(result.rows, undefined);
      assert.equal(result.batches, undefined);
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), names);
    return result;
  }
  function run(text, rows, status = 0, name = 'sample.aion') {
    fs.writeFileSync(source, text);
    const p = spawnSync('bash', [...args, name], { ...options, input: rows });
    if (p.error) throw p.error;
    return reply(p.status, p.stdout, p.stderr, status);
  }
  function many(text, input, status = 0) {
    fs.writeFileSync(source, text);
    const p = spawnSync('bash', [...args, '--many', 'sample.aion'], {
      ...options, input, timeout: 90000, maxBuffer: 8 * 33000,
    });
    if (p.error) throw p.error;
    return reply(p.status, p.stdout, p.stderr, status);
  }
  function compare(source, rows) {
    assert.deepEqual(run(source, rows), batch(source, rows));
  }
  function inject(anchor, change) {
    assert.ok(clean.includes(anchor));
    fs.writeFileSync(script, clean.replace(anchor, () => change + '\n' + anchor));
  }
  try {
    assert.deepEqual(run(baseline, '[[]]'), { ok: true, instructions: 4, stepBytes: 22,
      rows: [{ result: 32, state: Array(8).fill(0) }] });
    const ball = run(fixture('ball-reflect'), '[[718,359,5,4],[360,180,5,4]]');
    assert.deepEqual(ball.rows, [
      { result: 357, state: [717, 357, 4294967291, 4294967292, 0, 12, 2, 0] },
      { result: 184, state: [365, 184, 5, 4, 0, 0, 0, 0] },
    ]);
    for (const [gt, add, shift] of [[0, 1, 24], [0, 0, 26], [0, 2, 23], [46, 16, 1], [47, 14, 1], [46, 17, 0]]) {
      compare('set 1\n' + 'gt 0\n'.repeat(gt) + 'add 0\n'.repeat(add) + 'shr 0\n'.repeat(shift), '[[1,2],[]]');
    }
    const full = JSON.stringify(Array.from({ length: 256 }, () => Array(8).fill(0xffffffff))).padEnd(24576);
    compare('set 4294967295\r\n' + 'mul 4294967295\r\n'.repeat(63), full);
    compare('set 1\n' + 'gt 0\n'.repeat(63), '[[]]');
    console.log('PASS one command: reflection, six PE boundaries, 699-byte step, maximal source, rows and JSON');

    const bad = run('set 0\neach 1,8\n  load $0\nend', '[[]]', 2);
    assert.deepEqual([bad.stage, bad.line, bad.row], ['source', 3, 2]);
    assert.equal(run('set 0\n' + 'add 1\n'.repeat(64), '[[]]', 2).stage, 'source');
    assert.equal(run('set 0' + ' '.repeat(1020), '[[]]', 2).stage, 'source');
    const overflow = run(baseline, '[[0],[1,4294967296]]', 2);
    assert.deepEqual([overflow.stage, overflow.row, overflow.slot], ['input', 2, 1]);
    assert.equal(run(baseline, '[[1],[]]x', 2).stage, 'input');
    assert.equal(run(baseline, full + ' ', 2).stage, 'input');
    for (const name of ['../sample.aion', 'unknown.aion', 'bad.exe', 'x;y.aion']) {
      assert.equal(run(baseline, '[[]]', 2, name).stage, 'setup');
    }
    console.log('PASS single JSON errors with stage, source line, expansion row and input slot');

    for (const name of tools) {
      const file = path.join(dir, name);
      const saved = fs.readFileSync(file);
      fs.appendFileSync(file, Buffer.alloc(1));
      assert.equal(run(baseline, '[[]]', 1).error, 'tool integrity mismatch');
      fs.writeFileSync(file, saved);
    }
    for (const change of [0, 400, 512, 940, 1000, 1044, 'truncate', 'append']) {
      const edit = change === 'truncate' ? ': > program.exe' : change === 'append' ? 'printf x >> program.exe' :
        `printf '\\x01' | dd of=program.exe bs=1 seek=${change} conv=notrunc status=none`;
      inject('actual=$(od', edit);
      const guarded = fs.readFileSync(script, 'utf8').replace('stage=execute', 'exit 91');
      fs.writeFileSync(script, guarded);
      const failure = run(baseline, '[[]]', 1);
      assert.deepEqual([failure.stage, failure.error], ['verify', 'batch image mismatch']);
    }
    inject('[[ $(wc -c < result.bin)', ': > result.bin');
    assert.equal(run(baseline, '[[]]', 1).error, 'result count mismatch');
    console.log(`PASS ${tools.length} tool mutations, eight image changes before launch and lost result rejected`);

    fs.writeFileSync(script, clean);
    const maximum = many('set 4294967295', (full + '\r\n').repeat(8));
    const row = { result: 0xffffffff, state: Array(8).fill(0xffffffff) };
    assert.deepEqual(maximum, { ok: true, instructions: 1, stepBytes: 6, batches: Array(8).fill(Array(256).fill(row)) });
    const program = fixture('ball-reflect');
    const groups = ['[[718,359,5,4]]', '[[360,180,5,4],[715,356,5,4]]', '[[]]'];
    const expected = groups.map(data => batch(program, data).rows);
    const mixed = groups.join('\n');
    assert.deepEqual(many(program, mixed), { ok: true, instructions: 64, stepBytes: 290, batches: expected });
    assert.deepEqual(many(program, groups[0]).batches, [expected[0]]);
    console.log('PASS 8 x 256 rows, CRLF, final line without LF, varying sizes and independent states');

    inject('stage=compile', 'exit 92');
    const invalid = many(baseline, '[[1]]\n[[2],[3,4294967296]]', 2);
    assert.deepEqual([invalid.stage, invalid.batch, invalid.row, invalid.slot], ['input', 2, 2, 1]);
    assert.equal(many(baseline, '[[1]]\n\n[[2]]', 2).batch, 2);
    assert.equal(many(baseline, '[[1]]\n'.repeat(9), 2).batch, 9);
    assert.equal(many(baseline, full + ' ', 2).batch, 1);
    for (const data of ['', '[[1]]\0\n[[2]]', (full + '\r\n').repeat(8) + 'x']) {
      assert.equal(many(baseline, data, 2).stage, 'input');
    }
    console.log('PASS all inputs checked before compilation, batch/row/slot location and byte limits');

    inject('results+=(', `if ((i == 1)); then printf 'set 3' > "$source_path"; fi`);
    assert.deepEqual(many(program, mixed).batches, expected);
    assert.equal(fs.readFileSync(source, 'utf8'), 'set 3');
    fs.writeFileSync(script, clean);
    assert.equal(many('set 3', '[[]]').batches[0][0].result, 3);
    for (const [file, error] of [['program.exe', 'batch image mismatch'], ['aion-output.exe', 'tool integrity mismatch']]) {
      inject('results+=(', `if ((i == 1)); then printf x >> ${file}; fi`);
      const guarded = fs.readFileSync(script, 'utf8').replace('stage=execute', 'if ((i == 2)); then exit 91; fi; stage=execute');
      fs.writeFileSync(script, guarded);
      const failure = many(program, mixed, 1);
      assert.deepEqual([failure.stage, failure.batch, failure.error], ['verify', 2, error]);
    }
    inject('[[ $(wc -c < result.bin)', 'if ((i == 2)); then : > result.bin; fi');
    const missing = many(program, mixed, 1);
    assert.deepEqual([missing.stage, missing.batch, missing.error], ['execute', 2, 'result count mismatch']);
    console.log('PASS one source snapshot per call, second-batch mutations and missing result rejected atomically');

    fs.writeFileSync(script, clean);
    for (const flags of [[], ['--many']]) {
      const child = spawn('bash', [...args, ...flags, 'sample.aion'], options);
      const out = [], errors = [];
      child.stdout.on('data', chunk => out.push(chunk));
      child.stderr.on('data', chunk => errors.push(chunk));
      const [status] = await once(child, 'close');
      const timeout = reply(status, Buffer.concat(out), Buffer.concat(errors), 1);
      assert.equal(timeout.stage, 'input');
      assert.match(timeout.error, /timeout|timed out/);
    }
    console.log('PASS stalled input times out, no scratch files after success or failure');
  } finally {
    remove(cwd, ['sample.aion']);
    remove(dir, names);
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
