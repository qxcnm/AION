'use strict';

const { buildBatch, rebuildBatch } = require('./seed.cjs');
const { candidates, placedCandidates, kernel, kernels, layoutKernels } = require('./audit.cjs');
const { MAX_PROGRAMS } = require('./layout.cjs');
const { pack, withVerified } = require('./batch.cjs');

function chain(source, text, useLayout) {
  pack(text);
  const target = buildBatch(source);
  const names = useLayout ? [...kernels, ...layoutKernels] : kernels;
  const sources = names.map(kernel);
  const first = sources.map(s => buildBatch(s).image);
  const stages = [];

  function encode(images, programs) {
    const launches = [];
    const runners = new Map();
    function runRows(name, input) {
      const rows = runners.get(name)(input);
      launches.push({ name, rows: rows.length });
      return rows;
    }

    // Keep only this generation's verified files alive while both groups are processed.
    function withGeneration(i) {
      if (i < names.length) {
        return withVerified(sources[i], images[i], run => {
          runners.set(names[i], run);
          return withGeneration(i + 1);
        });
      }
      const rebuilt = [];
      for (let start = 0; start < programs.length; start += MAX_PROGRAMS) {
        const group = programs.slice(start, start + MAX_PROGRAMS);
        const outputs = useLayout ? placedCandidates(group, runRows).outputs : candidates(group, runRows);
        for (const [index, { code }] of outputs.entries()) rebuilt.push(rebuildBatch(group[index], code));
      }
      return rebuilt;
    }
    const rebuilt = withGeneration(0);
    stages.push({ generation: stages.length + 1, launches, imageBytes: rebuilt.map(image => image.length) });
    return rebuilt;
  }

  let current = first;
  for (let generation = 2; generation <= 3; ++generation) {
    const next = encode(current, sources);
    for (const [i, image] of next.entries()) {
      if (!first[i].equals(image)) throw new Error(`generation ${generation}: ${names[i]} image mismatch`);
    }
    current = next;
  }
  const [image] = encode(current, [source]);
  if (!target.image.equals(image)) throw new Error('target image mismatch');
  const rows = withVerified(source, image, run => run(text));
  return { ok: true, instructions: target.instructions, stepBytes: target.stepBytes, stages, rows };
}

function rebuild(source, text) {
  return chain(source, text, false);
}

function rebuildLayout(source, text) {
  return { ...chain(source, text, true), components: [...kernels, ...layoutKernels] };
}

module.exports = { rebuild, rebuildLayout };
