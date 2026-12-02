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

test('чистка 512 x 512 типичной маски укладывается в 60 мс', function () {
  const w = 512, h = 512, m = new Uint8Array(w * h);
  for (let y = 40; y < 470; y++) for (let x = 40; x < 470; x++) m[y * w + x] = (x % 90 < 3 || y % 70 < 3) ? 1 : 3;
  // двери, пятна и шум вокруг здания
  for (let y = 40; y < 470; y += 70) for (let x = 60; x < 470; x += 90) for (let k = 0; k < 10; k++) m[(y + 1) * w + x + k] = 2;
  for (let k = 0; k < 400; k++) m[((k * 37) % 30 + 5) * w + (k * 53) % 500] = 3;
  V.cleanSeg(m, w, h, 12);
  let best = 1e9;
  for (let r = 0; r < 5; r++) {
    const t0 = process.hrtime.bigint();
    V.cleanSeg(m, w, h, 12);
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  assert.ok(best < 60, 'время ' + best + ' мс');
});

test('помещение у стены не режется, если сеть пропустила торцевую стену', function () {
  const rows = box();
  put(rows, 0, 8, 1, 5, 'r');
  put(rows, 23, 8, 1, 5, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 3, 10), 3);
});

// Здание из строк на поле: box() со сдвигом (x0, y0) внутри поля w x h из точек.
function onField(w, h, rows, x0, y0) {
  const out = [];
  for (let y = 0; y < h; y++) out.push('.'.repeat(w));
  for (let j = 0; j < rows.length; j++) out[y0 + j] = out[y0 + j].slice(0, x0) + rows[j] + out[y0 + j].slice(x0 + rows[j].length);
  return out;
}

test('протечка, связанная с помещением узкой шейкой, обрезается, помещение остаётся', function () {
  const rows = onField(60, 26, box(), 2, 3);
  put(rows, 25, 11, 6, 3, 'r');
  put(rows, 31, 5, 20, 15, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 45, 12), 0);
  assert.strictEqual(at(res, k.w, 13, 12), 3);
});

test('рамка листа с пятном помещения в поле не превращает поле в помещение', function () {
  const rows = onField(70, 50, box(), 25, 15);
  for (let y = 0; y < 50; y++) {
    if (y < 2 || y >= 48) rows[y] = '#'.repeat(70);
    else rows[y] = '##' + rows[y].slice(2, 68) + '##';
  }
  put(rows, 8, 8, 3, 3, 'r');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 10, 40), 0);
  assert.strictEqual(at(res, k.w, 40, 20), 3);
});

test('два соседних проёма и короткий простенок между ними остаются, помещения раздельны', function () {
  const rows = box();
  put(rows, 12, 1, 2, 2, '#');
  put(rows, 12, 3, 2, 5, 'o');
  put(rows, 12, 8, 2, 2, '#');
  put(rows, 12, 10, 2, 5, 'o');
  put(rows, 12, 15, 2, 4, '#');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 12, 5), 2);
  assert.strictEqual(at(res, k.w, 12, 12), 2);
  assert.strictEqual(at(res, k.w, 12, 8), 1);
  assert.strictEqual(at(res, k.w, 12, 9), 1);
  assert.strictEqual(at(res, k.w, 5, 8), 3);
  assert.strictEqual(at(res, k.w, 18, 8), 3);
});

test('помещение 40 x 30 с разрывами в противоположных стенах: центр остаётся помещением', function () {
  const b = [];
  for (let y = 0; y < 32; y++) {
    let s = '';
    for (let x = 0; x < 42; x++) s += (x === 0 || y === 0 || x === 41 || y === 31) ? '#' : 'r';
    b.push(s);
  }
  const rows = onField(50, 40, b, 4, 4);
  put(rows, 4, 9, 1, 18, '.');
  put(rows, 45, 9, 1, 18, '.');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 25, 20), 3);
  assert.strictEqual(at(res, k.w, 15, 20), 3);
});

test('помещение, обрезанное краем снимка с двух сторон, остаётся помещением', function () {
  const rows = [];
  for (let y = 0; y < 40; y++) {
    let s = '';
    for (let x = 0; x < 50; x++) s += (x >= 46 || y >= 36) ? ((x === 46 || y === 36) ? '#' : '.') : 'r';
    rows.push(s);
  }
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 20, 15), 3);
  assert.strictEqual(at(res, k.w, 3, 3), 3);
});

test('метка 255 (ignore) сохраняется и не создаётся', function () {
  const rows = box();
  put(rows, 12, 1, 2, 7, '#');
  put(rows, 12, 8, 2, 6, 'o');
  put(rows, 12, 14, 2, 5, '#');
  put(rows, 4, 4, 3, 3, 'o');
  const k = mask(rows);
  k.m[10 * k.w + 5] = 255;
  k.m[3 * k.w + 18] = 255;
  const res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(res[10 * k.w + 5], 255);
  assert.strictEqual(res[3 * k.w + 18], 255);
  let cnt = 0;
  for (let i = 0; i < res.length; i++) if (res[i] === 255) cnt += 1;
  assert.strictEqual(cnt, 2);
});

test('лишний проём среди "вне" становится "вне"', function () {
  const rows = onField(60, 30, box(), 2, 5);
  put(rows, 40, 10, 4, 4, 'o');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 41, 11), 0);
});

test('два помещения, разделённые только широким пятном проёма без стены с двух сторон, остаются двумя', function () {
  // пятно как нарисованная дуга двери: касается обоих помещений, стены сверху и снизу нет
  const rows = box();
  put(rows, 11, 0, 2, 1, '.');
  put(rows, 11, 19, 2, 1, '.');
  put(rows, 11, 1, 2, 18, 'o');
  const k = mask(rows), res = V.cleanSeg(k.m, k.w, k.h, DOOR);
  assert.strictEqual(at(res, k.w, 12, 10), 1);
  assert.strictEqual(at(res, k.w, 5, 10), 3);
  assert.strictEqual(at(res, k.w, 18, 10), 3);
});
