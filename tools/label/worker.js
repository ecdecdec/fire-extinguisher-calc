/*
 * Фоновый поток предзаполнения карты меток для инструмента разметки.
 * Режимы:
 *   - 'rules': запускает FireVision.findRooms (js/vision.js) и переводит полигоны в карту меток;
 *   - 'ai': если доступны js/nn.js и models/plan-seg.{json,bin}, запускает FireNN.run и
 *     растягивает метки до исходного размера (ближайший сосед).
 */
importScripts('/js/vision.js', '/label-map.js');

var cachedModel = null;
var nnLoaded = false;

function ensureModel(modelBase) {
  if (cachedModel) return Promise.resolve(cachedModel);
  if (!nnLoaded) {
    importScripts('/js/nn.js');
    nnLoaded = true;
  }
  var base = (modelBase || '/models').replace(/\/+$/, '');
  return Promise.all([
    fetch(base + '/plan-seg.json').then(function (r) {
      if (!r.ok) throw new Error('Не найдена модель plan-seg.json');
      return r.json();
    }),
    fetch(base + '/plan-seg.bin').then(function (r) {
      if (!r.ok) throw new Error('Не найдены веса plan-seg.bin');
      return r.arrayBuffer();
    })
  ]).then(function (pair) {
    cachedModel = self.FireNN.load(pair[0], pair[1]);
    return cachedModel;
  });
}

function upscaleNearest(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return new Uint8Array(src);
  var out = new Uint8Array(dw * dh);
  for (var y = 0; y < dh; y++) {
    var sy = Math.min(sh - 1, Math.floor((y + 0.5) * sh / dh));
    var sRow = sy * sw;
    var dRow = y * dw;
    for (var x = 0; x < dw; x++) {
      var sx = Math.min(sw - 1, Math.floor((x + 0.5) * sw / dw));
      out[dRow + x] = src[sRow + sx];
    }
  }
  return out;
}

self.onmessage = function (e) {
  var d = e.data || {};
  var id = d.id;
  var w = d.w, h = d.h;
  var rgba = new Uint8ClampedArray(d.buffer);
  var mode = d.mode || 'rules';

  if (mode === 'ai') {
    ensureModel(d.modelBase).then(function (model) {
      var t0 = Date.now();
      var res = self.FireNN.run(model, rgba, w, h, {});
      var labels = upscaleNearest(res.labels, res.w, res.h, w, h);
      self.postMessage({ id: id, ok: true, labels: labels.buffer, ms: res.ms || (Date.now() - t0), mode: 'ai' }, [labels.buffer]);
    }).catch(function (err) {
      self.postMessage({ id: id, ok: false, error: String(err && err.message ? err.message : err) });
    });
    return;
  }

  try {
    var opts = {};
    if (d.scale > 0) opts.scale = d.scale;
    var out = self.FireVision.findRooms(rgba, w, h, opts);
    var labels = self.FireLabelMap.labelsFromVisionRooms(out.rooms, w, h, {});
    self.postMessage({ id: id, ok: true, labels: labels.buffer, ms: out.ms, roomsFound: out.rooms.length, mode: 'rules' }, [labels.buffer]);
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
