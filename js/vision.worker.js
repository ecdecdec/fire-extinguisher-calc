/*
 * Фоновый поток распознавания плана этажа и чтения надписей: интерфейс не замирает,
 * пока ищутся помещения и строки текста. Работает без сети: js/vision.js, js/nn.js,
 * js/vision-ocr.js и vendor/tesseract лежат в памяти приложения.
 * Сообщения:
 *   { id, w, h, buffer (RGBA), opts } -> { id, ok, out | error }
 *   { id, op: 'ocr', w, h, buffer (RGBA), rooms, langs, timeoutMs } -> { id, ok, out | error }
 *   { op: 'ocr-cancel', id }
 */
importScripts('vision.js');

let aiModel = null;
let aiLoadErr = null;
let aiLoadPromise = null;
let ocrQueue = Promise.resolve();
const ocrCancelled = {};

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

function ensureOcrScripts(needTesseract) {
  if (!self.FirePresets) importScripts('presets.js');
  if (!self.FireVisionOcr) importScripts('vision-ocr.js');
  if (needTesseract && !self.Tesseract) importScripts('../vendor/tesseract/tesseract.min.js');
}

function runOcr(d, rgba) {
  const rooms = d.rooms || [];
  const timeoutMs = d.timeoutMs || 60000;
  const langs = d.langs || 'rus+kaz';
  const canNested = typeof Worker === 'function' && typeof WebAssembly === 'object';
  let boxes;
  try {
    ensureOcrScripts(canNested);
    boxes = self.FireVisionOcr.findTextBoxes(rgba, d.w, d.h, rooms);
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
    return;
  }
  if (ocrCancelled[d.id]) {
    delete ocrCancelled[d.id];
    self.postMessage({ id: d.id, ok: true, out: null });
    return;
  }
  const out = rooms.map(function (r) {
    return { roomId: r.id, texts: [], area: null, unit: null, name: '', purpose: null };
  });
  if (!boxes.length) {
    self.postMessage({ id: d.id, ok: true, out: { labels: out, scale: null } });
    return;
  }
  if (!canNested) {
    self.postMessage({ id: d.id, ok: true, out: { needMain: true, boxes: boxes } });
    return;
  }
  const byRoom = {};
  boxes.forEach(function (b) {
    if (!byRoom[b.roomId]) byRoom[b.roomId] = [];
    byRoom[b.roomId].push(b);
  });
  const base = resolveAsset('../vendor/tesseract/');
  const deadline = Date.now() + timeoutMs;
  let chain = Promise.resolve();
  rooms.forEach(function (r, idx) {
    const rBoxes = byRoom[r.id];
    if (!rBoxes || !rBoxes.length) return;
    chain = chain.then(function () {
      if (ocrCancelled[d.id]) return null;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('Время вышло: чтение надписей');
      const task = ocrQueue.then(function () {
        if (ocrCancelled[d.id]) return null;
        const rem = deadline - Date.now();
        if (rem <= 0) throw new Error('Время вышло: чтение надписей');
        return self.FireVisionOcr.readLabels(rgba, d.w, d.h, [r], {
          base: base,
          langs: langs,
          guessPurpose: self.FirePresets.guessPurpose,
          boxes: rBoxes,
          timeoutMs: rem
        });
      });
      ocrQueue = task.then(function () {}, function () {});
      return task.then(function (res) {
        if (res && res[0]) out[idx] = res[0];
      });
    });
  });
  chain.then(function () {
    const dropped = !!ocrCancelled[d.id];
    delete ocrCancelled[d.id];
    if (dropped) {
      self.postMessage({ id: d.id, ok: true, out: null });
      return;
    }
    const scale = self.FireVisionOcr.scaleFromLabels(rooms, out);
    self.postMessage({ id: d.id, ok: true, out: { labels: out, scale: scale } });
  }, function (err) {
    delete ocrCancelled[d.id];
    self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
  });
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
  if (d.op === 'ocr-cancel') {
    if (d.id) ocrCancelled[d.id] = true;
    return;
  }
  let rgba = null;
  const opts = Object.assign({}, d.opts || {});
  try {
    rgba = new Uint8ClampedArray(d.buffer);
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String(err && err.message ? err.message : err) });
    return;
  }
  if (d.op === 'ocr') {
    runOcr(d, rgba);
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
      // зелёные пути, увеличение маленького снимка и сеть: FireVision.findRoomsAi
      const out = self.FireVision.findRoomsAi(self.FireNN, model, rgba, d.w, d.h, opts);
      self.postMessage({ id: d.id, ok: true, out: out });
    } catch (err) {
      runFallback(d, rgba, opts, String(err && err.message ? err.message : err));
    }
  }, function (err) {
    runFallback(d, rgba, opts, String(err && err.message ? err.message : err));
  });
};
