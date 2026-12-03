'use strict';
const test = require('node:test');
const assert = require('node:assert');
const refine = require('../tools/ai/teacher/refine.js');
const io = require('../tools/ai/teacher/img-io.js');

// Белая картинка w x h и рисование чёрных прямоугольников (стены).
function canvas(w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  return {
    w: w, h: h, rgba: rgba,
    rect: function (x0, y0, x1, y1) {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const o = (y * w + x) * 4;
        rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 0;
      }
    }
  };
}
function box(c, x0, y0, x1, y1) { return [y0 / c.h * 1000, x0 / c.w * 1000, y1 / c.h * 1000, x1 / c.w * 1000]; }
function pt(c, x, y) { return [y / c.h * 1000, x / c.w * 1000]; }
function room(c, x, y, kind) { return { seed: pt(c, x, y), label: '', kind: kind || 'room' }; }
function count(labels, v) { let n = 0; for (let i = 0; i < labels.length; i++) if (labels[i] === v) n++; return n; }

// Здание 240 x 140: наружные стены толщиной 4 с отступом 20, внутри перегородка с проёмом.
function twoRooms(gap) {
  const c = canvas(280, 180);
  c.rect(20, 20, 260, 24); c.rect(20, 156, 260, 160); c.rect(20, 20, 24, 160); c.rect(256, 20, 260, 160);
  if (gap) { c.rect(138, 24, 142, 70); c.rect(138, 70 + gap, 142, 156); } else c.rect(138, 24, 142, 156);
  return c;
}

test('рамка вне плана и поля вокруг здания получают класс 0', function () {
  const c = twoRooms(0);
  c.rect(30, 168, 250, 174); // заголовок под зданием
  const res = refine.refine(c.rgba, c.w, c.h, {
    building: [box(c, 10, 10, 270, 165)], outside: [{ what: 'title', box: box(c, 10, 165, 270, 180) }],
    rooms: [room(c, 80, 90), room(c, 200, 90)]
  });
  assert.strictEqual(res.labels[172 * c.w + 100], 0);
  assert.strictEqual(res.labels[5 * c.w + 5], 0);
  assert.strictEqual(res.labels[90 * c.w + 80], 3);
});

test('две точки в двух помещениях с дверью: два помещения и проём', function () {
  const c = twoRooms(16);
  const res = refine.refine(c.rgba, c.w, c.h, { building: [box(c, 10, 10, 270, 170)], rooms: [room(c, 80, 90), room(c, 200, 90)] });
  assert.strictEqual(res.rooms.length, 2);
  assert.ok(count(res.labels, 2) > 10, 'проём размечен');
  assert.strictEqual(res.labels[78 * c.w + 140], 2);
});

test('две точки в одном коридоре дают одно помещение', function () {
  const c = canvas(340, 100);
  c.rect(20, 20, 320, 24); c.rect(20, 76, 320, 80); c.rect(20, 20, 24, 80); c.rect(316, 20, 320, 80);
  const res = refine.refine(c.rgba, c.w, c.h, {
    building: [box(c, 10, 10, 330, 90)], rooms: [room(c, 80, 50, 'corridor'), room(c, 250, 50, 'corridor')]
  });
  assert.strictEqual(res.rooms.length, 1);
  assert.strictEqual(count(res.labels, 2), 0);
});

test('точка на стене сдвигается в свободное место', function () {
  const c = canvas(240, 160);
  c.rect(20, 20, 220, 24); c.rect(20, 136, 220, 140); c.rect(20, 20, 24, 140); c.rect(216, 20, 220, 140);
  c.rect(118, 24, 122, 90); // перегородка-обрубок
  const res = refine.refine(c.rgba, c.w, c.h, { building: [box(c, 10, 10, 230, 150)], rooms: [room(c, 120, 50)] });
  assert.strictEqual(res.seeds.length, 1);
  assert.strictEqual(res.dropped.length, 0);
  const s = res.seeds[0];
  assert.strictEqual(res.labels[s.y * c.w + s.x], 3);
  assert.strictEqual(res.rooms.length, 1);
});

test('улица внутри рамки здания у её края становится классом 0', function () {
  const c = twoRooms(0);
  // Рамка здания шире стен: слева и справа полоса улицы.
  const res = refine.refine(c.rgba, c.w, c.h, { building: [box(c, 2, 2, 278, 178)], rooms: [room(c, 80, 90), room(c, 200, 90)] });
  assert.strictEqual(res.labels[90 * c.w + 8], 0);
  assert.strictEqual(res.labels[90 * c.w + 272], 0);
  assert.strictEqual(res.labels[90 * c.w + 80], 3);
  assert.strictEqual(res.labels[22 * c.w + 100], 1);
});

test('PNG масок и снимков читается обратно без потерь', function () {
  const g = new Uint8Array(7 * 5);
  for (let i = 0; i < g.length; i++) g[i] = [0, 1, 2, 3, 255][i % 5];
  const buf = io.encodeGrayPng(g, 7, 5);
  const back = io.decodePngBuffer(buf, 'test');
  assert.strictEqual(back.w, 7);
  for (let i = 0; i < g.length; i++) assert.strictEqual(back.rgba[i * 4], g[i]);
});

test('планы стенда, эталона и страницы разметки не идут в обучение', function () {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { heldOut } = require('../tools/ai/teacher/holdout.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdout-'));
  fs.writeFileSync(path.join(dir, 'expect.json'), JSON.stringify({
    'bench-a': { kind: 'scan' }, 'bench-e': { kind: 'scan', inboxId: '11-inbox-e' }
  }));
  fs.writeFileSync(path.join(dir, 'holdout.json'), JSON.stringify({ ids: ['page-b'] }));
  fs.mkdirSync(path.join(dir, 'gt'));
  fs.writeFileSync(path.join(dir, 'gt', 'draft-c.json'), JSON.stringify({ status: 'draft' }));
  const held = heldOut(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(held.has('bench-a') && held.has('page-b') && held.has('draft-c'));
  assert.ok(held.has('bench-e') && held.has('11-inbox-e'));
  assert.ok(!held.has('inbox-d'));
});
