// Тесты удаления зелёных путей эвакуации перед сетью (FireVision.stripRouteInk).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const V = require('../js/vision.js');

function canvas(w, h) {
  const a = new Uint8ClampedArray(w * h * 4);
  a.fill(255);
  return a;
}
function rect(a, w, x0, y0, x1, y1, c) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * w + x) * 4;
    a[i] = c[0]; a[i + 1] = c[1]; a[i + 2] = c[2]; a[i + 3] = 255;
  }
}
function px(a, w, x, y) { const i = (y * w + x) * 4; return [a[i], a[i + 1], a[i + 2]]; }

test('пунктир и стрелка пути эвакуации исчезают, стены и подложка остаются', function () {
  const w = 400, h = 200, a = canvas(w, h);
  rect(a, w, 20, 60, 380, 64, [20, 20, 20]); // стена коридора
  rect(a, w, 20, 136, 380, 140, [20, 20, 20]);
  for (let x = 40; x < 360; x += 24) rect(a, w, x, 99, x + 14, 101, [30, 130, 50]); // пунктир пути
  for (let k = 0; k < 8; k++) rect(a, w, 360 + k, 96 + Math.floor(k / 2), 361 + k, 104 - Math.floor(k / 2), [30, 130, 50]); // стрелка
  const out = V.stripRouteInk(a, w, h);
  assert.notStrictEqual(out, a, 'нужен новый массив');
  for (let x = 40; x < 368; x++) {
    const c = px(out, w, x, 100);
    assert.ok(c[0] > 200 && c[1] > 200 && c[2] > 200, 'на месте пути белая бумага: x ' + x + ' ' + c);
  }
  assert.deepStrictEqual(px(out, w, 100, 62), [20, 20, 20]);
  assert.deepStrictEqual(px(out, w, 100, 138), [20, 20, 20]);
  assert.deepStrictEqual(px(a, w, 50, 100), [30, 130, 50], 'исходный массив не меняется');
});

test('зелёная заливка помещения и бледно-зелёный остаются', function () {
  const w = 300, h = 200, a = canvas(w, h);
  rect(a, w, 20, 20, 140, 180, [60, 170, 80]); // насыщенная заливка
  rect(a, w, 160, 20, 280, 180, [210, 235, 200]); // бледная заливка
  rect(a, w, 160, 98, 280, 100, [190, 220, 180]); // бледная линия по бледному: не путь
  const out = V.stripRouteInk(a, w, h);
  assert.deepStrictEqual(px(out, w, 80, 100), [60, 170, 80]);
  assert.deepStrictEqual(px(out, w, 22, 22), [60, 170, 80], 'угол заливки цел');
  assert.deepStrictEqual(px(out, w, 200, 99), [190, 220, 180]);
});

test('линия пути по зелёной заливке коридора заменяется цветом заливки', function () {
  const w = 300, h = 120, a = canvas(w, h);
  rect(a, w, 10, 40, 290, 80, [200, 230, 190]); // бледно-зелёный коридор
  rect(a, w, 30, 59, 270, 61, [20, 140, 60]); // сплошная линия пути
  const out = V.stripRouteInk(a, w, h);
  const c = px(out, w, 150, 60);
  assert.ok(Math.abs(c[0] - 200) < 8 && Math.abs(c[1] - 230) < 8 && Math.abs(c[2] - 190) < 8, String(c));
});

test('без зелёного возвращается тот же массив', function () {
  const w = 50, h = 50, a = canvas(w, h);
  rect(a, w, 10, 10, 40, 12, [0, 0, 0]);
  rect(a, w, 10, 20, 40, 22, [200, 30, 30]);
  assert.strictEqual(V.stripRouteInk(a, w, h), a);
});

test('скорость: 1600 x 1200 с путями не дольше 400 мс', function () {
  const w = 1600, h = 1200, a = canvas(w, h);
  for (let y = 100; y < h; y += 150) for (let x = 0; x < w; x += 40) rect(a, w, x, y, x + 25, y + 3, [30, 130, 50]);
  rect(a, w, 200, 200, 700, 700, [60, 170, 80]);
  const t0 = Date.now();
  V.stripRouteInk(a, w, h);
  assert.ok(Date.now() - t0 < 400, 'долго: ' + (Date.now() - t0) + ' мс');
});
