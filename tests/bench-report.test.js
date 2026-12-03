'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const LM = require('../tools/label/label-map.js');
const PNG = require('../tools/label/png.js');
const BR = require('../tools/bench-report.js');
const Agree = require('../tools/label/agree.js');
const Serve = require('../tools/label/serve.js');
const PL = require('../js/plan.js');

function fillRect(labels, w, x0, y0, x1, y1, cls) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) labels[y * w + x] = cls;
  }
}

test('карта меток: прямоугольники, проём и стены дают точные помещения и площади', function () {
  const w = 100, h = 60;
  const labels = new Uint8Array(w * h); // 0 outside
  // Наружные стены и перегородка с проёмом между двумя помещениями
  fillRect(labels, w, 10, 10, 90, 50, LM.CLS.WALL);
  fillRect(labels, w, 14, 14, 48, 46, LM.CLS.ROOM); // 34 x 32 = 1088 px
  fillRect(labels, w, 52, 14, 86, 46, LM.CLS.ROOM); // 34 x 32 = 1088 px
  fillRect(labels, w, 48, 26, 52, 34, LM.CLS.OPENING); // проём разделяет помещения

  const scale = 4; // 4 точки на метр -> 16 px = 1 м²
  const res = LM.extractRooms(labels, w, h, { pxPerM: scale });
  assert.equal(res.rooms.length, 2);
  assert.equal(res.rooms[0].px, 1088);
  assert.equal(res.rooms[1].px, 1088);
  assert.equal(res.rooms[0].areaM2, 68);
  assert.equal(res.rooms[1].areaM2, 68);
  assert.equal(res.rooms[0].poly.length, 4);
  assert.equal(res.rooms[1].poly.length, 4);
});

test('карта меток: Г-образное помещение (L-shape), контур и внутренняя точка', function () {
  const w = 80, h = 80;
  const labels = new Uint8Array(w * h);
  fillRect(labels, w, 10, 10, 30, 60, LM.CLS.ROOM); // 20 x 50 = 1000 px
  fillRect(labels, w, 30, 40, 60, 60, LM.CLS.ROOM); // 30 x 20 = 600 px -> всего 1600 px

  const res = LM.extractRooms(labels, w, h, { pxPerM: 10, eps: 0 });
  assert.equal(res.rooms.length, 1);
  const r = res.rooms[0];
  assert.equal(r.px, 1600);
  assert.equal(r.areaM2, 16);
  assert.equal(r.poly.length, 6);
  // Точка подписи должна лежать строго внутри Г-образного многоугольника
  assert.equal(PL.inPoly(r.poly, r.lx, r.ly), true);
  // Растеризация контура даёт точную площадь в пикселях
  const rast = LM.rasterizePoly(r.poly, w, h);
  assert.equal(rast.px, 1600);
});

test('карта меток: помещение, касающееся края картинки, учитывается полностью', function () {
  const w = 60, h = 50;
  const labels = new Uint8Array(w * h);
  fillRect(labels, w, 0, 0, 20, 25, LM.CLS.ROOM); // 500 px вплотную к левому и верхнему краю
  fillRect(labels, w, 40, 30, 60, 50, LM.CLS.ROOM); // 400 px вплотную к правому и нижнему краю

  const res = LM.extractRooms(labels, w, h, { pxPerM: 10 });
  assert.equal(res.rooms.length, 2);
  assert.equal(res.rooms[0].px, 500);
  assert.equal(res.rooms[0].areaM2, 5);
  assert.deepEqual(res.rooms[0].bbox, [0, 0, 20, 25]);
  assert.equal(res.rooms[1].px, 400);
  assert.equal(res.rooms[1].areaM2, 4);
  assert.deepEqual(res.rooms[1].bbox, [40, 30, 60, 50]);
});

test('карта меток: класс 0 внутри контура здания (внутренний двор) не считается помещением', function () {
  const w = 100, h = 100;
  const labels = new Uint8Array(w * h);
  fillRect(labels, w, 10, 10, 90, 90, LM.CLS.WALL);
  fillRect(labels, w, 15, 15, 85, 85, LM.CLS.ROOM); // 70 x 70 = 4900 px
  // Внутренний двор класса 0 (окружён стенами внутри здания)
  fillRect(labels, w, 35, 35, 65, 65, LM.CLS.WALL); // 30 x 30 = 900 px вырезано из помещения
  fillRect(labels, w, 40, 40, 60, 60, LM.CLS.OUTSIDE); // класс 0 внутри здания

  const res = LM.extractRooms(labels, w, h, { pxPerM: 10 });
  assert.equal(res.rooms.length, 1);
  assert.equal(res.rooms[0].px, 4900 - 900);
  assert.equal(res.rooms[0].areaM2, 40);
});

test('PNG карты меток: 8-бит оттенки серого сохраняют все классы без искажений', function () {
  const w = 32, h = 16;
  const src = new Uint8Array(w * h);
  const vals = [0, 1, 2, 3, 255];
  for (let i = 0; i < src.length; i++) src[i] = vals[i % vals.length];
  const bytes = PNG.writeGrayPng(src, w, h);
  const dec = PNG.readPngBuffer(bytes);
  assert.equal(dec.w, w);
  assert.equal(dec.h, h);
  assert.equal(dec.colorType, 0);
  assert.deepEqual(dec.gray, src);
});

test('сравнение требуемого количества: занижение выявляется, в том числе по отдельному типу', function () {
  // Ручная пара наборов помещений: в эталоне 500 м² кабинетов (3 ОП-5) и серверная 25 м² (1 ОУ-3).
  const scale = 10;
  const gtRooms = [
    { id: 1, poly: [[0, 0], [250, 0], [250, 200], [0, 200]], areaM2: 500, purpose: 'office' },
    { id: 2, poly: [[260, 0], [310, 0], [310, 50], [260, 50]], areaM2: 25, purpose: 'server' }
  ];
  // Прогноз потерял половину офиса (200 м² -> 2 ОП-5) и серверную -> явное занижение.
  const predUnder = [
    { id: 1, poly: [[0, 0], [200, 0], [200, 100], [0, 100]], areaM2: 200, purpose: 'office' }
  ];
  // Прогноз завысил площадь офисов (800 м² -> 4 ОП-5), но потерял серверную (0 ОУ-3):
  // общее число то же (4 против 4), но по типу ОУ-3 есть занижение.
  const predWrongType = [
    { id: 1, poly: [[0, 0], [400, 0], [400, 200], [0, 200]], areaM2: 800, purpose: 'office' }
  ];
  // Прогноз завысил оба типа или сохранил ОУ-3 и увеличил ОП-5 -> завышение.
  const predOver = [
    { id: 1, poly: [[0, 0], [400, 0], [400, 200], [0, 200]], areaM2: 800, purpose: 'office' },
    { id: 2, poly: [[410, 0], [460, 0], [460, 50], [410, 50]], areaM2: 25, purpose: 'server' }
  ];

  const gtCalc = BR.evalRoomSet(gtRooms, scale, 500, 300);
  const uCalc = BR.evalRoomSet(predUnder, scale, 500, 300);
  const wCalc = BR.evalRoomSet(predWrongType, scale, 500, 300);
  const oCalc = BR.evalRoomSet(predOver, scale, 500, 300);

  assert.equal(gtCalc.byType['ОП-5'], 3);
  assert.equal(gtCalc.byType['ОУ-3'], 1);
  assert.ok(gtCalc.placementCount >= 4);

  const cmpExact = BR.compareCounts(gtCalc.byType, gtCalc.byType);
  assert.equal(cmpExact.verdict, 'exact');
  assert.equal(cmpExact.undercount, false);
  assert.equal(cmpExact.absError, 0);

  const cmpUnder = BR.compareCounts(gtCalc.byType, uCalc.byType);
  assert.equal(cmpUnder.verdict, 'undercount');
  assert.equal(cmpUnder.undercount, true);

  const cmpWrongType = BR.compareCounts(gtCalc.byType, wCalc.byType);
  assert.equal(cmpWrongType.verdict, 'undercount');
  assert.equal(cmpWrongType.undercount, true);
  assert.equal(cmpWrongType.byType['ОУ-3'].diff, -1);

  const cmpOver = BR.compareCounts(gtCalc.byType, oCalc.byType);
  assert.equal(cmpOver.verdict, 'overcount');
  assert.equal(cmpOver.undercount, false);
  assert.equal(cmpOver.overcount, true);
});

test('сопоставление полигонов: совпадения, пропуски, лишние, слияние и разрез', function () {
  const w = 200, h = 100;
  const gt = [
    { poly: [[10, 10], [50, 10], [50, 50], [10, 50]], areaM2: 16 },   // совпадёт с pred[0]
    { poly: [[60, 10], [100, 10], [100, 50], [60, 50]], areaM2: 16 }, // сольётся с gt[2] в pred[1]
    { poly: [[105, 10], [145, 10], [145, 50], [105, 50]], areaM2: 16 },
    { poly: [[10, 60], [90, 60], [90, 90], [10, 90]], areaM2: 24 },   // разрежется на pred[2] и pred[3]
    { poly: [[155, 60], [190, 60], [190, 90], [155, 90]], areaM2: 10.5 } // пропущено
  ];
  const pred = [
    { poly: [[10, 10], [48, 10], [48, 50], [10, 50]], areaM2: 15.2 }, // IoU = 0.95 -> match gt[0]
    { poly: [[60, 10], [145, 10], [145, 50], [60, 50]], areaM2: 34 }, // покрывает gt[1] и gt[2] -> merge
    { poly: [[10, 60], [48, 60], [48, 90], [10, 90]], areaM2: 11.4 }, // левая половина gt[3] -> split
    { poly: [[52, 60], [90, 60], [90, 90], [52, 90]], areaM2: 11.4 }, // правая половина gt[3] -> split
    { poly: [[110, 60], [140, 60], [140, 90], [110, 90]], areaM2: 9 } // лишнее
  ];

  const m = LM.matchRooms(gt, pred, w, h, 10, 10, 0.5);
  assert.equal(m.gtCount, 5);
  assert.equal(m.predCount, 5);
  assert.equal(m.found, 1);
  assert.equal(m.missed, 4);
  assert.equal(m.extra, 4);
  assert.equal(m.merged, 2);
  assert.equal(m.mergeEvents, 1);
  assert.equal(m.splits, 1);
  assert.equal(m.medAreaErrPct, 5);
});

test('согласие двух разметок (agree.js): IoU по классам, помещения и области расхождений', function () {
  const w = 100, h = 60;
  const a = new Uint8Array(w * h);
  fillRect(a, w, 10, 10, 90, 50, LM.CLS.WALL);
  fillRect(a, w, 14, 14, 48, 46, LM.CLS.ROOM);
  fillRect(a, w, 52, 14, 86, 46, LM.CLS.ROOM);
  fillRect(a, w, 48, 26, 52, 34, LM.CLS.OPENING);

  const same = Agree.compareLabelings(
    { labels: a, w: w, h: h, json: { pxPerM: 4 } },
    { labels: new Uint8Array(a), w: w, h: h, json: { pxPerM: 4 } }
  );
  assert.equal(same.mIou, 1);
  assert.equal(same.pixelAcc, 1);
  assert.equal(same.rooms.matched, 2);
  assert.equal(same.diffRegions.length, 0);
  assert.equal(same.calcDiff.counts.verdict, 'exact');

  // Во второй разметке забыли проём: два помещения слились в одно
  const b = new Uint8Array(a);
  fillRect(b, w, 48, 26, 52, 34, LM.CLS.ROOM);
  const diff = Agree.compareLabelings(
    { labels: a, w: w, h: h, json: { pxPerM: 4 } },
    { labels: b, w: w, h: h, json: { pxPerM: 4 } }
  );
  assert.ok(diff.classIou[2] === 0);
  assert.equal(diff.rooms.countA, 2);
  assert.equal(diff.rooms.countB, 1);
  assert.ok(diff.diffRegions.length >= 1);
  assert.equal(diff.diffRegions[0].fromClass, 2);
  assert.equal(diff.diffRegions[0].toClass, 3);
});

test('безопасность идентификаторов в serve.js и искажения в bench-report.js', function () {
  assert.equal(Serve.isSafeId('evac-ru-kdc-1'), true);
  assert.equal(Serve.isSafeId('01-секции-схи-план'), true);
  assert.equal(Serve.isSafeId('../package.json'), false);
  assert.equal(Serve.isSafeId('a/b'), false);
  assert.equal(Serve.isSafeId('a\\b'), false);
  assert.equal(Serve.isSafeId('..'), false);

  const w = 32, h = 24;
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(220);
  for (let i = 0; i < BR.ROBUST_TRANSFORMS.length; i++) {
    const out = BR.ROBUST_TRANSFORMS[i].fn(rgba, w, h);
    assert.ok(out.w > 0 && out.h > 0);
    assert.equal(out.rgba.length, out.w * out.h * 4);
  }
});
