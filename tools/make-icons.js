// Значки приложения flan из картинки icons/source/flan.jpg (красный скруглённый квадрат, белая надпись
// «flan», буква «l» — огнетушитель). Из картинки берутся надпись (белая, с прозрачностью по сглаживанию)
// и цвета красного градиента; фон, скругления и поля рисуются заново под каждую систему. Картинки рисует
// Edge без окна (tools/cdp.js).
//
//   node tools/make-icons.js   (npm run icons)
//     icons/icon-192.png, icon-512.png, icon-maskable-192.png, icon-maskable-512.png, icon-180.png, favicon.svg
//     native/android/app/src/main/res: значки всех плотностей, адаптивный значок, монохромный, заставка,
//       цвет фона адаптивного значка (values/ic_launcher_background.xml)
//     native/desktop/build: icon.png и icon.ico для Windows
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./cdp.js');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'native', 'android', 'app', 'src', 'main', 'res');
const SOURCE = path.join(ROOT, 'icons', 'source', 'flan.jpg');

// Разбор картинки в странице: границы красного квадрата, цвета градиента, надпись белым с альфой.
const EXTRACT = function (src) {
  return new Promise(function (resolve, reject) {
    const img = new Image();
    img.onerror = function () { reject(new Error('картинка не загрузилась')); };
    img.onload = function () {
      const w = img.naturalWidth, h = img.naturalHeight;
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, w, h).data;
      function red(i) { return d[i] > 140 && d[i + 1] < 90 && d[i + 2] < 90 && d[i] - d[i + 1] > 90; }
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (red((y * w + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 < 0) { reject(new Error('красный квадрат не найден')); return; }
      const sw = x1 - x0, sh = y1 - y0;
      function avg(fx, fy) {
        const r = Math.round(Math.min(sw, sh) * 0.04), px = Math.round(x0 + sw * fx), py = Math.round(y0 + sh * fy);
        let s = [0, 0, 0], n = 0;
        for (let y = py - r; y <= py + r; y++) for (let x = px - r; x <= px + r; x++) {
          const i = (y * w + x) * 4;
          if (red(i)) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; n++; }
        }
        return n ? s.map(function (v) { return Math.round(v / n); }) : null;
      }
      const c1 = avg(0.2, 0.15), c2 = avg(0.8, 0.85), cm = avg(0.15, 0.5);
      // надпись: белые точки внутри квадрата (поля 8 %), прозрачность по каналам G и B
      const ix0 = Math.round(x0 + sw * 0.08), iy0 = Math.round(y0 + sh * 0.08), ix1 = Math.round(x1 - sw * 0.08), iy1 = Math.round(y1 - sh * 0.08);
      const base = Math.max(c1[1], c1[2], c2[1], c2[2]) + 12;
      let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
      const alpha = new Float32Array(w * h);
      for (let y = iy0; y <= iy1; y++) for (let x = ix0; x <= ix1; x++) {
        const i = (y * w + x) * 4, v = Math.min(d[i + 1], d[i + 2]);
        const a = Math.max(0, Math.min(1, (v - base) / (235 - base)));
        alpha[y * w + x] = a;
        if (a > 0.5) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
      }
      if (bx1 < 0) { reject(new Error('надпись не найдена')); return; }
      bx0 -= 3; by0 -= 3; bx1 += 3; by1 += 3;
      const ow = bx1 - bx0 + 1, oh = by1 - by0 + 1;
      const oc = document.createElement('canvas'); oc.width = ow; oc.height = oh;
      const ox = oc.getContext('2d'), od = ox.createImageData(ow, oh);
      for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
        const o = (y * ow + x) * 4;
        od.data[o] = 255; od.data[o + 1] = 255; od.data[o + 2] = 255;
        od.data[o + 3] = Math.round(255 * alpha[(by0 + y) * w + bx0 + x]);
      }
      ox.putImageData(od, 0, 0);
      resolve({ mark: oc.toDataURL('image/png'), w: ow, h: oh, c1: c1, c2: c2, cm: cm, square: [x0, y0, x1, y1] });
    };
    img.src = src;
  });
};

function hex(c) { return '#' + c.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('').toUpperCase(); }

(async function () {
  const browser = await C.launch({ port: 9450 + Math.floor(Math.random() * 40), width: 1200, height: 1200 });
  try {
    const t = await C.tab(browser, 'about:blank');
    const src = 'data:image/jpeg;base64,' + fs.readFileSync(SOURCE).toString('base64');
    const L = await t.eval('(' + EXTRACT.toString() + ')(' + JSON.stringify(src) + ')', 30000);
    console.log('квадрат ' + L.square.join(',') + ', надпись ' + L.w + ' x ' + L.h + ', красный ' + hex(L.c1) + ' → ' + hex(L.c2));
    const GRAD = '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + hex(L.c1) + '"/>' +
      '<stop offset="1" stop-color="' + hex(L.c2) + '"/></linearGradient></defs>';
    // надпись по центру поля 100 × 100, ширина — share от стороны поля
    function mark(share) {
      const mw = share * 100, mh = mw * L.h / L.w;
      return '<image href="' + L.mark + '" x="' + (50 - mw / 2).toFixed(3) + '" y="' + (50 - mh / 2).toFixed(3) + '" width="' + mw.toFixed(3) + '" height="' + mh.toFixed(3) + '" preserveAspectRatio="none"/>';
    }
    // в мелких размерах надпись крупнее: иначе буквы сливаются
    function share(size, big) { return size <= 32 ? Math.min(0.9, big + 0.2) : big; }
    const DESIGNS = {
      any: function (s) { return GRAD + '<rect width="100" height="100" rx="18" fill="url(#g)"/>' + mark(share(s, 0.66)); },       // сайт, Windows
      maskable: function (s) { return GRAD + '<rect width="100" height="100" fill="url(#g)"/>' + mark(0.56); },                      // край обрезает система
      apple: function (s) { return GRAD + '<rect width="100" height="100" fill="url(#g)"/>' + mark(0.66); },                         // iPhone скругляет сам
      launcher: function (s) { return GRAD + '<rect x="4" y="4" width="92" height="92" rx="16" fill="url(#g)"/>' + mark(0.62); },
      round: function (s) { return GRAD + '<circle cx="50" cy="50" r="46" fill="url(#g)"/>' + mark(0.58); },
      foreground: function (s) { return mark(0.52); },                                                                                // адаптивный значок: фон задан цветом
      splash: function (s) { return GRAD + '<rect x="27" y="27" width="46" height="46" rx="9" fill="url(#g)"/>' + mark(0.31); }
    };
    function svg(size, inner) {
      return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 100 100">' + inner + '</svg>';
    }
    async function render(design, size) {
      await t.send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
      await t.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
      const html = '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>' +
        svg(size, DESIGNS[design](size)) + '</body></html>';
      await t.send('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') });
      await t.until("document.readyState === 'complete' && !!document.querySelector('svg') && Array.prototype.every.call(document.images, function (i) { return i.complete; })", 10000);
      const out = await t.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 }, captureBeyondViewport: true });
      return Buffer.from(out.data, 'base64');
    }
    // сайт (PWA)
    for (const x of [['icon-192.png', 'any', 192], ['icon-512.png', 'any', 512], ['icon-maskable-192.png', 'maskable', 192], ['icon-maskable-512.png', 'maskable', 512], ['icon-180.png', 'apple', 180]]) {
      write(path.join(ROOT, 'icons', x[0]), await render(x[1], x[2]));
    }
    // значок вкладки: SVG с картинкой 64 × 64 внутри (надпись растровая)
    const fav = (await render('any', 64)).toString('base64');
    write(path.join(ROOT, 'icons', 'favicon.svg'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><image href="data:image/png;base64,' + fav + '" width="64" height="64"/></svg>\n'));
    // Android: обычный значок 48 dp, передний план адаптивного 108 dp (безопасная зона 66 dp), заставка 288 dp
    const D = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
    for (const d of Object.keys(D)) {
      const k = D[d];
      write(path.join(RES, 'mipmap-' + d, 'ic_launcher.png'), await render('launcher', Math.round(48 * k)));
      write(path.join(RES, 'mipmap-' + d, 'ic_launcher_round.png'), await render('round', Math.round(48 * k)));
      const fg = await render('foreground', Math.round(108 * k));
      write(path.join(RES, 'mipmap-' + d, 'ic_launcher_foreground.png'), fg);
      write(path.join(RES, 'mipmap-' + d, 'ic_launcher_monochrome.png'), fg);
      write(path.join(RES, 'drawable-' + d, 'splash_icon.png'), await render('splash', Math.round(288 * k)));
    }
    write(path.join(RES, 'values', 'ic_launcher_background.xml'), Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">' + hex(L.cm) + '</color>\n</resources>'));
    // Windows
    write(path.join(ROOT, 'native', 'desktop', 'build', 'icon.png'), await render('any', 512));
    const images = [];
    for (const s of [16, 24, 32, 48, 64, 128, 256]) images.push({ size: s, png: await render('any', s) });
    write(path.join(ROOT, 'native', 'desktop', 'build', 'icon.ico'), ico(images));
    t.close();
  } finally {
    await browser.close();
  }
}()).catch(function (e) { console.error(e); process.exit(1); });

// ICO с картинками PNG внутри (Windows Vista и новее)
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(function (img, i) {
    const o = 6 + i * 16, s = img.size;
    head[o] = s >= 256 ? 0 : s; head[o + 1] = s >= 256 ? 0 : s; head[o + 2] = 0; head[o + 3] = 0;
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(img.png.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += img.png.length;
  });
  return Buffer.concat([head].concat(images.map(function (img) { return img.png; })));
}

function write(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(path.relative(ROOT, file) + '  ' + buf.length + ' байт');
}
