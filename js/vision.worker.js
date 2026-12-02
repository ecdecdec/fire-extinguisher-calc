/*
 * Фоновый поток распознавания плана этажа: интерфейс не замирает, пока ищутся
 * помещения. Работает без сети: js/vision.js и js/nn.js лежат в памяти приложения.
 * Сообщение: { id, w, h, buffer (RGBA), opts } -> { id, ok, out | error }.
 */
importScripts('vision.js');

let aiModel = null;
let aiLoadErr = null;
let aiLoadPromise = null;

function resolveAsset(relPath) {
  try {
    if (self.location && self.location.href) {
      return new URL(relPath, self.location.href).href;
    }
  } catch (e) {
    // Относительный путь без self.location.href
  }
  return relPath;
}

function loadAiModelOnce() {
  if (aiModel) return Promise.resolve(aiModel);
  if (aiLoadErr) return Promise.reject(new Error(aiLoadErr));
  if (!aiLoadPromise) {
    aiLoadPromise = Promise.resolve().then(function () {
      if (!self.FireNN) importScripts('nn.js');
      if (!self.FireNN) throw new Error('Модуль FireNN не загрузился');
      if (typeof fetch !== 'function') throw new Error('fetch недоступен');
      return Promise.all([
        fetch(resolveAsset('../models/plan-seg.json')),
        fetch(resolveAsset('../models/plan-seg.bin'))
      ]);
    }).then(function (resps) {
      const jr = resps[0], br = resps[1];
      if (!jr || !jr.ok) throw new Error('Не найден models/plan-seg.json (' + (jr ? jr.status : 0) + ')');
      if (!br || !br.ok) throw new Error('Не найден models/plan-seg.bin (' + (br ? br.status : 0) + ')');
      return Promise.all([jr.json(), br.arrayBuffer()]);
    }).then(function (pair) {
      aiModel = self.FireNN.load(pair[0], pair[1]);
      return aiModel;
    }).catch(function (err) {
      aiLoadErr = String(err && err.message ? err.message : err);
      throw new Error(aiLoadErr);
    });
  }
  return aiLoadPromise;
}

function runFallback(d, rgba, opts, reason) {
  try {
    const cleanOpts = Object.assign({}, opts);
    delete cleanOpts.seg;
    const out = self.FireVision.findRooms(rgba, d.w, d.h, cleanOpts);
    if (reason) out.aiError = reason;
    self.postMessage({ id: d.id, ok: true, out: out });
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
  }
}

self.onmessage = function (e) {
  const d = e.data || {};
  let rgba = null;
  const opts = Object.assign({}, d.opts || {});
  try {
    rgba = new Uint8ClampedArray(d.buffer);
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
    return;
  }

  // Явный отказ от ИИ или уже готовая маска классов -> без загрузки сети.
  if (opts.ai === false || opts.seg) {
    try {
      const out = self.FireVision.findRooms(rgba, d.w, d.h, opts);
      self.postMessage({ id: d.id, ok: true, out: out });
    } catch (err) {
      self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
    }
    return;
  }

  loadAiModelOnce().then(function (model) {
    try {
      // зелёные пути эвакуации убираются перед сетью (см. stripRouteInk в vision.js)
      const nnIn = self.FireVision.stripRouteInk(rgba, d.w, d.h);
      const seg = self.FireNN.run(model, nnIn, d.w, d.h);
      const aiOpts = Object.assign({}, opts, {
        seg: {
          labels: seg.labels,
          w: seg.w,
          h: seg.h,
          model: { version: model.version || null, binSha256: model.binSha256 || null }
        }
      });
      const out = self.FireVision.findRooms(nnIn, d.w, d.h, aiOpts);
      self.postMessage({ id: d.id, ok: true, out: out });
    } catch (err) {
      runFallback(d, rgba, opts, String(err && err.message ? err.message : err));
    }
  }, function (err) {
    runFallback(d, rgba, opts, String(err && err.message ? err.message : err));
  });
};
