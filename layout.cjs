'use strict';

const { MAX_OPS } = require('./parse.cjs');

const MAX_PROGRAMS = 3; // 3 * (64 instructions + ret) fits the 256-row native batch

function fixups(targets, widths, local, totals) {
  // Boundary i belongs to the block containing instruction i-1, including boundary 64.
  function boundary(i) {
    if (i === 0) return [0, 0];
    const block = (i - 1) >>> 3;
    return [block === 0 ? 0 : totals.state[block - 1], local[block].state[(i - 1) & 7]];
  }
  return targets.map((target, i) => [
    ...boundary(i), widths[i], ...boundary(target ?? 0), Number(target !== null),
  ]);
}

function measureMany(programs, run) {
  if (!programs.length || programs.length > MAX_PROGRAMS) throw new RangeError('expected 1..3 programs');
  for (const { ids, targets } of programs) {
    const count = ids.length - 1;
    if (count < 1 || count > MAX_OPS || count > 64 || targets.length !== ids.length) {
      throw new RangeError('invalid layout size');
    }
    for (const [i, target] of targets.entries()) {
      if (target !== null && (!Number.isInteger(target) || target <= i + 1 || target > count)) {
        throw new RangeError('invalid layout target');
      }
    }
  }

  function execute(name, groups) {
    const inputs = groups.flat();
    const rows = run(name, inputs);
    if (rows.length !== inputs.length) throw new Error(`layout ${name}: wrong row count`);
    let start = 0;
    return groups.map(group => {
      const result = rows.slice(start, start + group.length);
      start += group.length;
      return result;
    });
  }

  const widths = execute('width', programs.map(p => p.ids.map(id => [id]))).map(rows => {
    const values = rows.map(row => row.result);
    if (values.some(n => !Number.isInteger(n) || n < 1 || n > 11)) throw new Error('invalid native widths');
    return values;
  });
  const blocks = widths.map(values => {
    const count = values.length - 1;
    const chunks = [];
    for (let i = 0; i < count; i += 8) chunks.push(values.slice(i, Math.min(i + 8, count)));
    return chunks;
  });
  const local = execute('scan', blocks);
  const totals = execute('scan', local.map(rows => [rows.map(row => row.result)]));
  const inputs = programs.map(({ targets }, i) => fixups(targets, widths[i], local[i], totals[i][0]));
  return execute('fixup', inputs).map((rows, p) => {
    if (rows.at(-1).state[6] !== totals[p][0].result) throw new Error(`program ${p + 1}: inconsistent native layout`);
    return rows.map(({ state, result }, i) => ({
      offset: state[6], end: state[7], width: widths[p][i], delta: result,
    }));
  });
}

function measure(ids, targets, run) {
  return measureMany([{ ids, targets }], run)[0];
}

module.exports = { measure, measureMany, MAX_PROGRAMS };
