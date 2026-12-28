'use strict';

const { MAX_OPS } = require('./parse.cjs');

function measure(ids, targets, run) {
  const count = ids.length - 1; // the final ret has an offset but needs no scan slot
  if (count < 1 || count > MAX_OPS || count > 64 || targets.length !== ids.length) {
    throw new RangeError('invalid layout size');
  }
  function execute(name, inputs) {
    const rows = run(name, inputs);
    if (rows.length !== inputs.length) throw new Error(`layout ${name}: wrong row count`);
    return rows;
  }
  const widths = execute('width', ids.map(id => [id])).map(row => row.result);
  if (widths.some(n => !Number.isInteger(n) || n < 1 || n > 11)) {
    throw new Error('invalid native widths');
  }
  const blocks = [];
  for (let i = 0; i < count; i += 8) blocks.push(widths.slice(i, Math.min(i + 8, count)));
  const local = execute('scan', blocks);
  const [totals] = execute('scan', [local.map(row => row.result)]);

  // Boundary i belongs to the block containing instruction i-1, including boundary 64.
  function boundary(i) {
    if (i === 0) return [0, 0];
    const block = (i - 1) >>> 3;
    return [block === 0 ? 0 : totals.state[block - 1], local[block].state[(i - 1) & 7]];
  }
  const inputs = targets.map((target, i) => {
    if (target !== null && (!Number.isInteger(target) || target <= i + 1 || target > count)) {
      throw new RangeError('invalid layout target');
    }
    return [...boundary(i), widths[i], ...boundary(target ?? 0), Number(target !== null)];
  });
  const fixed = execute('fixup', inputs);
  if (fixed[count].state[6] !== totals.result) {
    throw new Error('inconsistent native layout');
  }
  return fixed.map(({ state, result }, i) => ({
    offset: state[6], end: state[7], width: widths[i], delta: result,
  }));
}

module.exports = { measure };
