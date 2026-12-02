/*
 * Время js/nn.js на выгруженной модели, 512 x 512 (лучшее из 5), как tools/ai/bench-nn.js.
 *   node tools/ai/bench-model.js [models/plan-seg]
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const NN = require('../../js/nn.js');

const base = process.argv[2] || path.join(__dirname, '..', '..', 'models', 'plan-seg');
const model = NN.load(JSON.parse(fs.readFileSync(base + '.json', 'utf8')), fs.readFileSync(base + '.bin'));
const w = 512, h = 512;
const rgba = new Uint8ClampedArray(w * h * 4);
for (let i = 0; i < w * h; i++) {
  const v = ((i % w) % 32 < 3 || Math.floor(i / w) % 40 < 3) ? 0 : 255;
  rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
}
const t = [];
for (let r = 0; r < 5; r++) t.push(NN.run(model, rgba, w, h).ms);
console.log('Прогоны (мс): ' + t.join(', ') + '; лучшее ' + Math.min.apply(null, t) + ' мс (цель до 1000)');
console.log('Пик RSS: ' + Math.round(process.memoryUsage().rss / 1048576) + ' МБ');
