// Распознавание с нейросетью: маленький снимок увеличивается перед сетью (FireVision.findRoomsAi).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../js/vision.js');

// Белый лист с чёрной рамкой здания и перегородкой посередине.
function plan(w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  function ink(x, y) { const i = (y * w + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = 0; }
  const x0 = Math.round(w * 0.1), x1 = Math.round(w * 0.9), y0 = Math.round(h * 0.1), y1 = Math.round(h * 0.9), xm = Math.round(w / 2);
  for (let x = x0; x <= x1; x++) for (let t = 0; t < 3; t++) { ink(x, y0 + t); ink(x, y1 - t); }
  for (let y = y0; y <= y1; y++) for (let t = 0; t < 3; t++) { ink(x0 + t, y); ink(x1 - t, y); ink(xm + t, y); }
  return { rgba, box: [x0, y0, x1, y1, xm] };
}

// Поддельная сеть: размечает по чёрным точкам (стена) и рамке здания (помещение), запоминает вызов.
function fakeNN(calls, box, k) {
  return {
    run: function (model, img, W, H) {
      calls.push({ W: W, H: H, size: model.input.size });
      const labels = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const inside = x >= box[0] * k && x <= box[2] * k && y >= box[1] * k && y <= box[3] * k;
        labels[i] = img[i * 4] < 128 ? 1 : (inside ? 3 : 0);
      }
      return { labels: labels, w: W, h: H, ms: 1 };
    }
  };
}

test('маленький снимок: сеть получает увеличенный вдвое снимок и вход 768, результат в координатах исходного', () => {
  const w = 300, h = 200, p = plan(w, h), calls = [];
  const model = { input: { size: 512, multiple: 32 }, version: 'тест' };
  const out = V.findRoomsAi(fakeNN(calls, p.box, 2), model, p.rgba, w, h, { scale: 10 });
  assert.deepStrictEqual(calls, [{ W: 600, H: 400, size: 768 }]);
  assert.strictEqual(model.input.size, 512, 'размер входа модели возвращён');
  assert.strictEqual(out.upscaled, 2);
  assert.strictEqual(out.w, w);
  assert.strictEqual(out.h, h);
  assert.strictEqual(out.scale, 10);
  assert.strictEqual(out.rooms.length, 2, 'перегородка делит здание на два помещения');
  out.rooms.forEach(r => {
    r.poly.forEach(q => assert.ok(q[0] >= 0 && q[0] <= w && q[1] >= 0 && q[1] <= h, 'контур внутри снимка'));
    // помещение около 117 x 157 точек при 10 точках на метр: около 180 м²
    assert.ok(r.area > 150 && r.area < 200, 'площадь ' + r.area);
  });
});

test('снимок от 900 точек: без увеличения, вход сети прежний', () => {
  const w = 1000, h = 600, p = plan(w, h), calls = [];
  const model = { input: { size: 512, multiple: 32 } };
  const out = V.findRoomsAi(fakeNN(calls, p.box, 1), model, p.rgba, w, h, {});
  assert.deepStrictEqual(calls, [{ W: 1000, H: 600, size: 512 }]);
  assert.strictEqual(out.upscaled, undefined);
  assert.strictEqual(out.rooms.length, 2);
});

test('увеличение вдвое: размер и сохранение цвета', () => {
  const src = new Uint8ClampedArray([10, 20, 30, 255, 200, 100, 50, 255]);
  const up = V._upscale2(src, 2, 1);
  assert.strictEqual(up.length, 4 * 2 * 4);
  assert.deepStrictEqual(Array.from(up.slice(0, 4)), [10, 20, 30, 255], 'край без смешивания');
  assert.deepStrictEqual(Array.from(up.slice(12, 16)), [200, 100, 50, 255]);
});
