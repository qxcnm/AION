'use strict';

const { buildBatch, rebuildBatch } = require('./seed.cjs');
const { candidates, kernel, kernels } = require('./audit.cjs');
const { pack, withVerified } = require('./batch.cjs');

function rebuild(source, text) {
  pack(text);
  const target = buildBatch(source);
  const sources = kernels.map(kernel);
  const first = sources.map(s => buildBatch(s).image);
  const stages = [];

  function encode(images, programs) {
    const launches = [];
    const outputs = candidates(programs, (name, input) => {
      const i = kernels.indexOf(name);
      const rows = withVerified(sources[i], images[i], run => run(input));
      launches.push({ name, rows: rows.length });
      return rows;
    });
    const rebuilt = outputs.map(({ code }, i) => rebuildBatch(programs[i], code));
    stages.push({ generation: stages.length + 1, launches, imageBytes: rebuilt.map(image => image.length) });
    return rebuilt;
  }

  let current = first;
  for (let generation = 2; generation <= 3; ++generation) {
    const next = encode(current, sources);
    for (const [i, image] of next.entries()) {
      if (!first[i].equals(image)) throw new Error(`generation ${generation}: ${kernels[i]} image mismatch`);
    }
    current = next;
  }
  const [image] = encode(current, [source]);
  if (!target.image.equals(image)) throw new Error('target image mismatch');
  const rows = withVerified(source, image, run => run(text));
  return { ok: true, instructions: target.instructions, stepBytes: target.stepBytes, stages, rows };
}

module.exports = { rebuild };
