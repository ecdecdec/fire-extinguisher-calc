/*
 * Метки js/nn.js для набора снимков (проверка выгрузки модели, tools/ai/export.py).
 *   node tools/ai/js-labels.js <папка> <model.json> <model.bin>
 * В папке manifest.json: [{ "name", "w", "h" }], рядом name.rgba (RGBA, w * h * 4 байт).
 * Пишет name.labels (метки w' * h') и timing.json: лучшее время FireNN.run на 512 x 512 из 5.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const NN = require('../../js/nn.js');

function main() {
  const dir = process.argv[2];
  const model = NN.load(JSON.parse(fs.readFileSync(process.argv[3], 'utf8')), fs.readFileSync(process.argv[4]));
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  let best = Infinity, bestBig = Infinity;
  list.forEach(function (it) {
    const buf = fs.readFileSync(path.join(dir, it.name + '.rgba'));
    const rgba = new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.length);
    const r = NN.run(model, rgba, it.w, it.h);
    fs.writeFileSync(path.join(dir, it.name + '.labels'), Buffer.from(r.labels));
    if (bestBig === Infinity) {
      const big = new Uint8ClampedArray(512 * 512 * 4);
      for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
        const s = ((y % it.h) * it.w + (x % it.w)) * 4, d = (y * 512 + x) * 4;
        big[d] = rgba[s]; big[d + 1] = rgba[s + 1]; big[d + 2] = rgba[s + 2]; big[d + 3] = 255;
      }
      for (let k = 0; k < 5; k++) bestBig = Math.min(bestBig, NN.run(model, big, 512, 512).ms);
    }
    best = Math.min(best, r.ms);
  });
  fs.writeFileSync(path.join(dir, 'timing.json'), JSON.stringify({ best512ms: bestBig === Infinity ? null : bestBig, bestMs: best }));
}

main();
