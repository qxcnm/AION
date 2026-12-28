'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildBatch, compileStep } = require('./seed.cjs');
const { packIR } = require('./ir.cjs');
const { reference, remove } = require('./verify-tools.cjs');
const { runRows } = require('./verify-rows.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, `${name}.aion`), 'latin1').replaceAll('\r\n', '\n');
const u32 = n => n >>> 0;

function step(row, [speedX, speedY], legacy = false) {
  const [x, y, dx, dy, keys, flash, hits] = row;
  const position = [x, y];
  const velocity = [keys & 2 ? speedX : keys & 1 ? -speedX : dx | 0,
    keys & 8 ? speedY : keys & 4 ? -speedY : dy | 0];
  let collisions = 0;
  for (const axis of [0, 1]) {
    const limit = axis ? 360 : 720;
    const distance = Math.abs(velocity[axis]);
    assert.ok(position[axis] >= 0 && position[axis] <= limit && distance <= limit);
    if (legacy) {
      const next = position[axis] + velocity[axis];
      if (next < 0 || next > limit) {
        velocity[axis] *= -1;
        ++collisions;
      }
      position[axis] += velocity[axis];
    } else {
      for (let pixel = 0; pixel < distance; ++pixel) {
        if ((position[axis] === 0 && velocity[axis] < 0) || (position[axis] === limit && velocity[axis] > 0)) {
          velocity[axis] *= -1;
          ++collisions;
        }
        position[axis] += Math.sign(velocity[axis]);
      }
    }
  }
  const state = [...position, ...velocity, keys, collisions ? 12 : Math.max(0, flash - 1), hits + collisions, 0].map(u32);
  return { result: state[1], state };
}

function vectors() {
  const rows = [
    [718, 359, 5, 4, 0, 0, 0, 0], [2, 1, -5, -4, 0, 1, -1, 7],
    [715, 356, 5, 4, 0, 12, 0, 0], [5, 4, -5, -4, 0, 0, 9, 0],
    [1, 1, -720, -360, 0, 0, 0, 0], [719, 359, 720, 360, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 5, 1, -1], [720, 360, 0, 0, 0, 0, 1, 0],
  ];
  for (let keys = 0; keys < 16; ++keys) {
    for (const x of [0, 1, 719, 720]) for (const y of [0, 1, 359, 360]) {
      rows.push([x, y, x < 360 ? -5 : 5, y < 180 ? -4 : 4, keys, keys % 13, -1, 17]);
    }
  }
  for (let i = 0; i <= 720; ++i) {
    for (const sign of [-1, 1]) {
      rows.push([(37 * i + 123) % 721, (41 * i + 77) % 361, i * sign, -(i % 361) * sign, 0, i % 13, i, 123]);
    }
  }
  return rows.map(row => row.map(u32));
}

function trajectory() {
  const rows = [];
  let state = [360, 180, 5, 4, 0, 0, 0, 0];
  for (let i = 0; i < 4096; ++i) {
    const row = [...state];
    row[4] = i >= 1024 && i % 53 === 0 ? (i / 53) % 16 : 0;
    rows.push(row);
    state = step(row, [5, 4]).state;
  }
  assert.equal(state[6], 82);
  return rows;
}

function verify(baselineOnly) {
  const suite = vectors(), aligned = trajectory();
  assert.deepEqual(step(suite[0], [5, 4]), { result: 357, state: [717, 357, -5, -4, 0, 12, 2, 0].map(u32) });
  assert.deepEqual(step(suite[1], [5, 4]).state, [3, 3, 5, 4, 0, 12, 1, 0]);
  assert.deepEqual(step(suite[2], [5, 4]).state, [720, 360, 5, 4, 0, 11, 0, 0]);
  const tools = reference();
  const names = ['aion-pack.exe', 'aion-batch.exe', 'aion-input.exe', 'aion-output.exe'];
  const dir = fs.mkdtempSync(path.join(__dirname, 'aion-run-'));
  const file = path.join(dir, 'states.exe');
  function compile(mode, input) {
    return execFileSync(path.join(dir, `aion-${mode}.exe`), [], { cwd: dir, input, timeout: 8000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32') } });
  }
  function evaluate(label, source, speeds, legacy = false, replay = false) {
    const ir = compile('pack', source);
    assert.deepEqual(ir, packIR(source));
    const image = compile('batch', ir);
    const seed = buildBatch(source);
    assert.deepEqual(image, seed.image);
    fs.writeFileSync(file, image, { flag: 'wx' });
    const rows = replay ? suite.concat(aligned) : suite;
    let mismatches = 0, escaped = 0;
    try {
      for (let start = 0; start < rows.length; start += 256) {
        const group = rows.slice(start, start + 256);
        const actual = runRows(dir, group, seed.image).rows;
        for (const [i, row] of group.entries()) {
          const target = step(row, speeds);
          const expected = legacy ? step(row, speeds, true) : target;
          assert.deepEqual(actual[i], expected, `${label} input: ${row}`);
          if (start + i >= suite.length) assert.deepEqual(actual[i], target);
          if (actual[i].state.some((v, j) => v !== target.state[j])) ++mismatches;
          if (actual[i].state[0] > 720 || actual[i].state[1] > 360) ++escaped;
          if (start + i === 0) console.log(label, 'first row:', actual[i]);
        }
      }
    } finally {
      fs.unlinkSync(file);
    }
    console.log(label, { rows: rows.length, stress: suite.length, mismatches, escaped,
      instructions: seed.instructions, code: seed.stepBytes, exe: image.length });
    if (!legacy) assert.deepEqual([mismatches, escaped], [0, 0]);
    else if (replay) assert.deepEqual([mismatches, escaped], [1160, 566]);
  }
  function editCost(source, edited) {
    const lines = source.trimEnd().split('\n'), after = edited.trimEnd().split('\n');
    const code = compileStep(source), changed = compileStep(edited);
    assert.equal(after.length, lines.length);
    assert.equal(changed.length, code.length);
    return [lines.filter((line, i) => line !== after[i]).length, code.filter((byte, i) => byte !== changed[i]).length];
  }
  try {
    for (const name of names) fs.writeFileSync(path.join(dir, name), tools.get(name), { flag: 'wx' });
    const baseline = fixture('ball');
    evaluate('baseline', baseline, [5, 4], true, true);
    if (baselineOnly) return;
    const source = fixture('ball-reflect');
    evaluate('reflect', source, [5, 4], false, true);
    const edited = source.replace('each 2 3 1 5,3 12 3 4', 'each 2 3 1 7,3 12 3 11');
    const oldEdit = baseline.replace(/(add|sub) ([45])\n/g, (_, op, n) => `${op} ${n === '5' ? 7 : 11}\n`);
    assert.deepEqual(editCost(baseline, oldEdit), [4, 4]);
    assert.deepEqual(editCost(source, edited), [1, 2]);
    evaluate('baseline speed edit', oldEdit, [7, 11], true);
    evaluate('reflect speed edit', edited, [7, 11]);
    console.log('PASS speed edit: changed lines 4 -> 1, changed instruction bytes 4 -> 2');
  } finally {
    remove(dir, names);
  }
}

verify(process.argv[2] === '--baseline');
