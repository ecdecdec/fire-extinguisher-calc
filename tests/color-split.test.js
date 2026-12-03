// Деление помещений по границе заливки на цветных планах (нейросетевой путь).
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../js/vision.js');

// Цветной план 600 x 450: четыре бледно-голубых помещения в ряд, ниже бледно-жёлтый коридор
// без линии между ними, тонкие серые перегородки, вокруг белая бумага.
function plan(colored) {
  const w = 600, h = 450;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const px = (x, y, c) => { const o = (y * w + x) * 4; rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; };
  const room = colored ? [215, 232, 250] : [255, 255, 255];
  const hall = colored ? [255, 247, 200] : [255, 255, 255];
  const grey = [150, 150, 150];
  const X0 = 60, X1 = 540, Y0 = 60, Y1 = 390, YM = 220;
  const labels = new Uint8Array(w * h);
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
    px(x, y, y < YM ? room : hall);
    labels[y * w + x] = 3;
  }
  for (let k = 1; k < 4; k++) for (let y = Y0; y < YM; y++) px(X0 + k * 120, y, grey);
  // внешняя стена: чёрная, класс 1
  for (let y = Y0 - 3; y < Y1 + 3; y++) for (let x = X0 - 3; x < X1 + 3; x++) {
    if (y < Y0 || y >= Y1 || x < X0 || x >= X1) { px(x, y, [0, 0, 0]); labels[y * w + x] = 1; }
  }
  // небольшие тёмные значки не должны давать границ
  for (let y = 300; y < 308; y++) for (let x = 100; x < 108; x++) px(x, y, [40, 40, 40]);
  return { rgba, w, h, labels };
}

function run(p, extra) {
  return V.findRooms(p.rgba, p.w, p.h, Object.assign({ seg: { labels: p.labels, w: p.w, h: p.h } }, extra || {}));
}

test('цветной план: коридор отделяется от помещений по границе заливки', () => {
  const p = plan(true);
  const r = run(p);
  const hallRooms = r.rooms.filter(m => m.lx > 0 && m.ly > 250);
  const upper = r.rooms.filter(m => m.ly < 215);
  assert.ok(hallRooms.length >= 1, 'коридор найден');
  assert.ok(upper.length >= 1, 'помещения найдены');
  r.rooms.forEach(m => assert.ok(!(m.bbox[1] < 215 && m.bbox[3] > 260), 'помещение не заходит в коридор'));
});

test('без деления по заливке коридор слит с помещениями', () => {
  const r = run(plan(true), { colorSplit: false });
  assert.ok(r.rooms.some(m => m.bbox[1] < 215 && m.bbox[3] > 260));
});

test('чёрно-белый план: лишних делений нет', () => {
  const p = plan(false);
  const a = run(p), b = run(p, { colorSplit: false });
  assert.equal(a.rooms.length, b.rooms.length);
  assert.deepEqual(a.rooms.map(m => m.px), b.rooms.map(m => m.px));
});

test('серый водяной знак на белом не делит помещение', () => {
  const p = plan(false);
  for (let y = 100; y < 200; y++) for (let x = 100; x < 500; x++) {
    const o = (y * p.w + x) * 4; p.rgba[o] = p.rgba[o + 1] = p.rgba[o + 2] = 225;
  }
  const a = run(p), b = run(p, { colorSplit: false });
  assert.deepEqual(a.rooms.map(m => m.px), b.rooms.map(m => m.px));
});

test('деление по заливке быстрее 60 мс на 1600 x 1200', () => {
  const w = 1600, h = 1200;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const labels = new Uint8Array(w * h);
  for (let y = 100; y < 1100; y++) for (let x = 100; x < 1500; x++) {
    const o = (y * w + x) * 4, c = y < 600 ? [215, 232, 250] : [255, 247, 200];
    rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; labels[y * w + x] = 3;
  }
  const seg = { labels, w, h };
  V.findRooms(rgba, w, h, { seg });
  const t = [];
  for (let i = 0; i < 3; i++) {
    const t0 = process.hrtime.bigint(); V.findRooms(rgba, w, h, { seg, colorSplit: false });
    const t1 = process.hrtime.bigint(); V.findRooms(rgba, w, h, { seg });
    const t2 = process.hrtime.bigint();
    t.push(Number(t2 - t1 - (t1 - t0)) / 1e6);
  }
  console.log('extra ms', t.map(Math.round).join(' '));
  assert.ok(Math.min.apply(null, t) < 60, 'доп. время ' + t);
});
