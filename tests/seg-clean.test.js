// Тесты чистки маски классов нейросети (FireVision.cleanSeg). Запуск: node --test tests/seg-clean.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const V = require('../js/vision.js');

// Маска из строк: '.' вне (0), '#' стена (1), 'o' проём (2), 'r' помещение (3).
const CH = { '.': 0, '#': 1, 'o': 2, 'r': 3 };
function mask(rows) {
  const h = rows.length, w = rows[0].length, m = new Uint8Array(w * h);
  rows.forEach(function (row, y) { for (let x = 0; x < w; x++) m[y * w + x] = CH[row[x]]; });
  return { m: m, w: w, h: h };
}
function at(res, w, x, y) { return res[y * w + x]; }

// Коробка 24 x 20: стена по периметру, внутри помещение; дальше правим пиксели.
function box() {
  const rows = [];
  for (let y = 0; y < 20; y++) {
    let s = '';
    for (let x = 0; x < 24; x++) s += (x === 0 || y === 0 || x === 23 || y === 19) ? '#' : 'r';
    rows.push(s);
  }
  return rows;
}
function put(rows, x, y, w, h, c) {
  for (let j = y; j < y + h; j++) rows[j] = rows[j].slice(0, x) + c.repeat(w) + rows[j].slice(x + w);
}

const DOOR = 6;

test('дыра в помещении заполняется', function () {
  const rows = box();
  put(rows, 8, 6, 5, 4, '.');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 10, 7), 3);
});

test('двор у края снимка остаётся вне здания', function () {
  const rows = box();
  put(rows, 8, 0, 5, 6, '.');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 10, 2), 0);
});

test('помещение вне стен здания обрезается', function () {
  // справа от коробки пятно "помещения" без стен, как протечка в фактуру бумаги
  const rows = [];
  for (let y = 0; y < 30; y++) rows.push('.'.repeat(60));
  const b = box();
  for (let y = 0; y < 20; y++) rows[y + 5] = rows[y + 5].slice(0, 2) + b[y] + rows[y + 5].slice(26);
  put(rows, 40, 10, 14, 8, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 46, 14), 0);
  assert.strictEqual(at(res, k.w, 12, 14), 3);
});

test('мелкое пятно помещения за стеной убирается', function () {
  const rows = [];
  for (let y = 0; y < 30; y++) rows.push('.'.repeat(60));
  const b = box();
  for (let y = 0; y < 20; y++) rows[y + 5] = rows[y + 5].slice(0, 2) + b[y] + rows[y + 5].slice(26);
  put(rows, 40, 3, 2, 1, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 40, 3), 0);
});

test('узкий коридор внутри здания не режется', function () {
  // коридор шириной 2 точки между двумя комнатами, снаружи стена здания по периметру
  const rows = box();
  put(rows, 1, 9, 22, 1, '#');
  put(rows, 1, 12, 22, 1, '#');
  put(rows, 1, 10, 22, 2, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 12, 10), 3);
  assert.strictEqual(at(res, k.w, 12, 11), 3);
  assert.strictEqual(at(res, k.w, 12, 4), 3);
});

test('пятно стены внутри помещения (надпись) исчезает, длинная перегородка остаётся', function () {
  const rows = box();
  put(rows, 8, 6, 2, 2, '#');
  put(rows, 12, 2, 1, 14, '#');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 8, 6), 3);
  assert.strictEqual(at(res, k.w, 12, 8), 1);
});

test('проём, зажатый стенами с двух сторон, остаётся, одинокий уходит', function () {
  const rows = box();
  put(rows, 12, 1, 2, 7, '#');
  put(rows, 12, 8, 2, 6, 'o');
  put(rows, 12, 14, 2, 5, '#');
  put(rows, 4, 4, 3, 3, 'o');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 12, 10), 2);
  assert.strictEqual(at(res, k.w, 5, 5), 3);
});

test('чистка не меняет исходную маску и не трогает пустую', function () {
  const rows = box();
  put(rows, 8, 6, 5, 4, '.');
  const k = mask(rows), copy = new Uint8Array(k.m);
  V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.deepStrictEqual(k.m, copy);
  const empty = new Uint8Array(100);
  assert.ok(V.cleanSeg(empty, 10, 10, DOOR).every(function (v) { return v === 0; }));
});

test('чистка 512 x 384 укладывается во время', function () {
  const w = 512, h = 384, m = new Uint8Array(w * h);
  for (let y = 40; y < 340; y++) for (let x = 40; x < 470; x++) m[y * w + x] = (x % 90 < 3 || y % 70 < 3) ? 1 : 3;
  const t0 = Date.now();
  V.cleanSeg(m, w, h, 12);
  assert.ok(Date.now() - t0 < 300);
});

test('помещение у стены не режется, если сеть пропустила торцевую стену', function () {
  const rows = box();
  put(rows, 0, 8, 1, 5, 'r');
  put(rows, 23, 8, 1, 5, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 3, 10), 3);
});
