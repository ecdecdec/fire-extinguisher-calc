/*
 * Интерфейс: слева ввод помещений, справа сразу результат. На узком экране это
 * две вкладки. Vue 3 без сборки; расчёт — FireEngine, отчёт — FireReport.
 *
 * Под помещениями каждого этажа — схема (FirePlan): на ней отмечают, какие
 * огнетушители стоят на объекте; из отметок получается перечень нарушений.
 * Расчёт целиком помещается в ссылку (FireShare) — она же в QR-коде отчёта.
 *
 * Объектов может быть несколько, они хранятся в браузере (IndexedDB, при отказе localStorage).
 * Данные для отчёта (адрес, собственник, кто выполнил) спрашиваются при
 * скачивании PDF, чтобы не мешать началу работы.
 */
(function () {
  'use strict';

  const N = window.FireNorms, E = window.FireEngine, P = window.FirePresets, R = window.FireReport;
  const PL = window.FirePlan, SH = window.FireShare, V = window.FireVision;
  const S = window.FireSigns, LIB = window.FireLibrary || [], PF = window.FirePlatform, ST = window.FireStore, PT = window.FirePilot;
  const UI_FONT = "system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

  // ?ns=имя: отдельное хранилище (им пользуется страница проверки интерфейса,
  // чтобы не трогать рабочие данные).
  const NS = new URLSearchParams(window.location.search).get('ns');
  const SUFFIX = NS ? '.' + NS.replace(/[^A-Za-z0-9_-]/g, '') : '';

  const uid = ST.uid;
  const newRoom = ST.newRoom;
  const newFloor = ST.newFloor;
  const adoptPlan = ST.adoptPlan;
  const blankObject = ST.blankObject;
  const adoptObject = ST.adoptObject;
  function toNum(v) { const n = parseFloat(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) && n > 0 ? n : 0; }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function unit(x) { const n = Number(x); return isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000 : 0.5; }

  let vm = null;
  let pendingStoreError = '';
  const store = ST.createStore({
    suffix: SUFFIX,
    onError: function (msg) { pendingStoreError = msg; if (vm) vm.storeError = msg; }
  });

  // Копирование в буфер обмена: современный способ, затем прежний (он работает
  // и на страницах, открытых по http).
  function copyText(text) {
    function legacy() {
      return new Promise(function (resolve, reject) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('копирование недоступно'));
      });
    }
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).catch(legacy);
    return legacy();
  }

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      if (!file) { reject(new Error(ST.ERRORS.NOT_FLAN)); return; }
      if (typeof file.size === 'number' && file.size > ST.MAX_FILE_BYTES) {
        reject(new Error(ST.ERRORS.CORRUPT_OR_NEW));
        return;
      }
      const reader = new FileReader();
      reader.onload = function () { resolve(typeof reader.result === 'string' ? reader.result : ''); };
      reader.onerror = function () { reject(new Error(ST.ERRORS.CORRUPT_OR_NEW)); };
      reader.readAsText(file, 'utf-8');
    });
  }

  // ---------- план этажа по картинке ----------

  const MAX_PLAN_SIDE = 1600; // длинная сторона картинки плана, точек: больше уменьшается
  const EXAMPLE_PLAN = { src: 'examples/plan-school.png', ruler: [[50, 543], [250, 543]], meters: 10 }; // линейка 10 м на примере

  // Картинка (файл или адрес) -> уменьшенная копия для хранения и пиксели для распознавания.
  function loadPicture(src) {
    return new Promise(function (resolve, reject) {
      const isFile = typeof src !== 'string', url = isFile ? URL.createObjectURL(src) : src, img = new Image();
      img.onload = function () {
        const k = Math.min(1, MAX_PLAN_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        // сглаживание при уменьшении: тонкие линии чертежа не пропадают между точками
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        if (isFile) URL.revokeObjectURL(url);
        try {
          const rgba = ctx.getImageData(0, 0, w, h).data;
          const png = isFile ? /png|gif|svg/.test(src.type) : /\.(png|svg)(\?|$)/i.test(src);
          resolve({ img: canvas.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85), w: w, h: h, rgba: rgba });
        } catch (e) { reject(new Error('не удалось прочитать файл плана')); }
      };
      img.onerror = function () { if (isFile) URL.revokeObjectURL(url); reject(new Error('Не удалось открыть файл: нужен JPG или PNG')); };
      img.src = url;
    });
  }

  // Распознавание в фоновом потоке; если потоки недоступны (страница открыта из файла) — здесь же.
  let visionWorker = null, visionJobs = 0;
  const visionWaiting = {};
  function getVisionWorker() {
    if (!visionWorker) {
      visionWorker = new Worker('js/vision.worker.js?v=' + encodeURIComponent((window.FIRECALC_CONFIG && window.FIRECALC_CONFIG.build) || '1'));
      visionWorker.onmessage = function (e) {
        const job = visionWaiting[e.data.id];
        if (!job) return;
        delete visionWaiting[e.data.id];
        if (e.data.ok) job.resolve(e.data.out); else job.reject(new Error(e.data.error));
      };
      visionWorker.onerror = function () {
        // поток не запустился: считаем ожидающие задания здесь
        visionWorker = null;
        Object.keys(visionWaiting).forEach(function (id) {
          const job = visionWaiting[id];
          delete visionWaiting[id];
          try { job.resolve(job.here()); } catch (err) { job.reject(err); }
        });
      };
    }
    return visionWorker;
  }
  function runVision(rgba, w, h, opts) {
    function here() { return V.findRooms(rgba, w, h, opts); }
    return new Promise(function (resolve, reject) {
      try {
        const wk = getVisionWorker();
        const id = ++visionJobs, copy = new Uint8ClampedArray(rgba);
        visionWaiting[id] = { resolve: resolve, reject: reject, here: here };
        wk.postMessage({ id: id, w: w, h: h, buffer: copy.buffer, opts: opts }, [copy.buffer]);
      } catch (e) {
        try { resolve(here()); } catch (err) { reject(err); }
      }
    });
  }

  // pdfmake и шрифты (2 МБ) подгружаются только когда нужен PDF.
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('не удалось загрузить ' + src)); };
      document.head.appendChild(s);
    });
  }
  let pdfReady = null;
  function ensurePdf() {
    if (window.pdfMake && window.pdfMake.vfs) return Promise.resolve();
    if (!pdfReady) {
      pdfReady = loadScript('vendor/pdfmake.min.js')
        .then(function () { return loadScript('vendor/vfs_report.js'); })
        .catch(function (e) { pdfReady = null; throw e; });
    }
    return pdfReady;
  }

  // Чтение надписей на плане (tesseract.js и js/vision-ocr.js) подгружается при первом обращении.
  const OCR_LANGS = 'rus+kaz';
  const OCR_TIMEOUT_MS = 60000;
  const NO_LABEL_SCALE = 'Масштаб по надписям не найден. Отметьте отрезок известной длины или впишите площадь этажа.';
  let ocrReady = null;
  let ocrQueue = Promise.resolve();
  function ocrSupported() {
    return typeof WebAssembly === 'object' && typeof Worker === 'function';
  }
  function ensureOcr() {
    if (!ocrSupported()) return Promise.reject(new Error('Чтение надписей недоступно'));
    if (window.Tesseract && window.FireVisionOcr) return Promise.resolve(window.FireVisionOcr);
    if (!ocrReady) {
      const ver = encodeURIComponent((window.FIRECALC_CONFIG && window.FIRECALC_CONFIG.build) || '1');
      const loadT = window.Tesseract ? Promise.resolve() : loadScript('vendor/tesseract/tesseract.min.js');
      ocrReady = loadT
        .then(function () { return window.FireVisionOcr ? null : loadScript('js/vision-ocr.js?v=' + ver); })
        .then(function () {
          if (!window.Tesseract || !window.FireVisionOcr) throw new Error('Модуль чтения надписей не загрузился');
          return window.FireVisionOcr;
        })
        .catch(function (e) { ocrReady = null; throw e; });
    }
    return ocrReady;
  }
  function plainOcrRooms(rooms) {
    return rooms.map(function (r) {
      return {
        id: r.id,
        px: r.px || 0,
        poly: (r.poly || []).map(function (p) { return [p[0], p[1]]; })
      };
    });
  }
  // Переносит уже прочитанные в первом проходе надписи на помещения второго прохода,
  // если контур совпадает один к одному; новые или разбившиеся помещения попадут в missing.
  function remapLabels(rooms1, labels1, rooms2) {
    const labById = {};
    (labels1 || []).forEach(function (l) { if (l) labById[l.roomId] = l; });
    const candidates = {};
    const hitCount1 = {};
    rooms2.forEach(function (r2) {
      let match = null;
      for (let i = 0; i < rooms1.length; i++) {
        const r1 = rooms1[i];
        if (!r1.poly || !r2.poly) continue;
        if (PL.inPoly(r1.poly, r2.lx, r2.ly) && PL.inPoly(r2.poly, r1.lx, r1.ly)) {
          const p1 = r1.px || 0, p2 = r2.px || 0;
          if (p1 > 0 && p2 > 0 && Math.min(p1, p2) / Math.max(p1, p2) >= 0.7) {
            match = r1;
            break;
          }
        }
      }
      if (match) {
        candidates[r2.id] = match.id;
        hitCount1[match.id] = (hitCount1[match.id] || 0) + 1;
      }
    });
    const matched = [], missing = [];
    rooms2.forEach(function (r2) {
      const id1 = candidates[r2.id];
      if (id1 && hitCount1[id1] === 1 && labById[id1]) {
        matched.push(Object.assign({}, labById[id1], { roomId: r2.id }));
      } else {
        missing.push(r2);
      }
    });
    return { matched: matched, missing: missing };
  }
  function cancelOcrJob(jobId) {
    if (jobId && visionWorker) {
      try { visionWorker.postMessage({ op: 'ocr-cancel', id: jobId }); } catch (e) { /* поток закрыт */ }
    }
  }
  function readPlanLabelsMain(px, w, h, rooms, isStale, readyBoxes) {
    return ensureOcr().then(function (O) {
      if (isStale()) return null;
      return new Promise(function (resolve) { setTimeout(resolve, 0); }).then(function () {
        if (isStale()) return null;
        const boxes = readyBoxes || O.findTextBoxes(px, w, h, rooms);
        const out = rooms.map(function (r) {
          return { roomId: r.id, texts: [], area: null, unit: null, name: '', purpose: null };
        });
        if (!boxes.length) return { labels: out, scale: null };
        const byRoom = {};
        boxes.forEach(function (b) {
          if (!byRoom[b.roomId]) byRoom[b.roomId] = [];
          byRoom[b.roomId].push(b);
        });
        const deadline = Date.now() + OCR_TIMEOUT_MS;
        let chain = Promise.resolve();
        rooms.forEach(function (r, idx) {
          const rBoxes = byRoom[r.id];
          if (!rBoxes || !rBoxes.length) return;
          chain = chain.then(function () {
            if (isStale()) return null;
            const left = deadline - Date.now();
            if (left <= 0) throw new Error('Время вышло: чтение надписей');
            const task = ocrQueue.then(function () {
              if (isStale()) return null;
              const rem = deadline - Date.now();
              if (rem <= 0) throw new Error('Время вышло: чтение надписей');
              return O.readLabels(px, w, h, [r], {
                langs: OCR_LANGS,
                guessPurpose: P.guessPurpose,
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
        return chain.then(function () {
          if (isStale()) return null;
          return { labels: out, scale: O.scaleFromLabels(rooms, out) };
        });
      });
    });
  }
  // Поиск строк текста и нарезка идут в js/vision.worker.js, чтобы главный поток не замирал;
  // если вложенный поток недоступен, чтение выполняется в главном потоке.
  function readPlanLabels(px, w, h, rooms, isStale, onJobId) {
    if (!ocrSupported()) return Promise.reject(new Error('Чтение надписей недоступно'));
    const plain = plainOcrRooms(rooms);
    const fallback = function (boxes) { return readPlanLabelsMain(px, w, h, plain, isStale, boxes); };
    return new Promise(function (resolve, reject) {
      try {
        const wk = getVisionWorker();
        const id = ++visionJobs, copy = new Uint8ClampedArray(px);
        if (onJobId) onJobId(id);
        visionWaiting[id] = { resolve: resolve, reject: reject, here: function () { return fallback(null); } };
        wk.postMessage({
          id: id, op: 'ocr', w: w, h: h, buffer: copy.buffer,
          rooms: plain, langs: OCR_LANGS, timeoutMs: OCR_TIMEOUT_MS
        }, [copy.buffer]);
      } catch (e) {
        fallback(null).then(resolve, reject);
      }
    }).then(function (res) {
      if (isStale() || !res) return null;
      if (res.needMain) return fallback(res.boxes);
      return res;
    });
  }

  const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';

  const TEMPLATE = `
<header class="top">
  <div class="top__in">
    <span class="brand" data-test="brand">
      <img class="brand__icon" src="icons/icon-192.png" alt="" width="24" height="24">
      <span class="brand__name">flan</span>
    </span>
    <span class="net" v-if="offline && webApp" data-test="offline">без сети</span>
    <span class="spacer"></span>
    <div class="menu">
      <button type="button" class="btn btn--sm btn--quiet" data-test="objects" :aria-expanded="menuOpen" @click.stop="menuOpen = !menuOpen">Объекты <span class="num muted">{{ objects.length }}</span></button>
      <div class="menu__panel" v-if="menuOpen" @click.stop>
        <div :class="['menu__item', { 'menu__item--on': o.id === current.id }]" v-for="o in objects" :key="o.id">
          <button type="button" class="menu__open" data-test="object" @click="openObject(o.id)">
            <span class="menu__name">{{ objectName(o) }}</span>
            <span class="menu__meta">{{ objectMeta(o) }}</span>
          </button>
          <button type="button" class="icon icon--danger" title="Удалить объект" aria-label="Удалить объект" data-test="object-del" @click="removeObject(o.id)" v-html="iconTrash"></button>
        </div>
        <div class="menu__foot">
          <button type="button" class="link" data-test="menu-new" @click="newObject">Новый расчёт</button>
          <button type="button" class="link" data-test="open-file" @click="openFilePicker">Открыть файл</button>
        </div>
        <div class="menu__foot">
          <span class="muted">Примеры</span>
          <button type="button" class="link" data-test="example" v-for="(ex, key) in examples" :key="key" @click="loadExample(key)">{{ ex.title }}</button>
        </div>
        <div class="menu__foot">
          <span class="muted">Данные</span>
          <button type="button" class="link" data-test="backup-save" @click="saveBackupFile">Сохранить резервную копию</button>
          <button type="button" class="link" data-test="backup-open" @click="openFilePicker">Восстановить из копии</button>
          <button type="button" class="link" data-test="pilot-csv" v-if="options.pilotMode" @click="savePilotCsv">Сохранить журнал пилота</button>
        </div>
        <div class="menu__foot">
          <span class="muted">Приложение</span>
          <button type="button" class="link" data-test="menu-norms" @click="openLibrary()">Нормы</button>
          <button type="button" class="link" data-test="install" v-if="installable" @click="installApp">Установить на это устройство</button>
        </div>
        <div class="menu__note" v-if="installHint">{{ installHint }}</div>
        <div class="menu__note" v-if="appNote">{{ appNote }}</div>
      </div>
    </div>
    <button type="button" class="btn btn--sm btn--quiet top__norms" data-test="norms" @click="openLibrary()">Нормы</button>
    <button type="button" class="btn btn--sm" data-test="new" @click="newObject">Новый расчёт</button>
  </div>
  <nav class="tabs" aria-label="Разделы">
    <button type="button" :class="['tab', { 'tab--on': tab === 'input' }]" data-test="tab-input" @click="go('input')">Помещения<span class="tab__n" v-if="result.summary.rooms">{{ result.summary.rooms }}</span></button>
    <button type="button" :class="['tab', { 'tab--on': tab === 'result' }]" data-test="tab-result" @click="go('result')">Итог<span class="tab__n" v-if="extTotal">{{ extTotal }}&nbsp;шт.</span></button>
  </nav>
</header>

<main :class="['work', 'work--' + tab]">

  <!-- ВВОД -->
  <section class="pane pane--input" aria-label="Помещения">
    <input type="text" class="title" data-test="title" v-model.trim="building.name" placeholder="Название объекта" aria-label="Название объекта">

    <div class="setup">
      <div class="seg" role="radiogroup" aria-label="Назначение здания">
        <label v-for="k in kinds" :key="k.id" :class="['seg__opt', { 'seg__opt--on': building.kind === k.id }]" :title="k.hint">
          <input type="radio" name="kind" class="sr" :value="k.id" v-model="building.kind"><span>{{ k.label }}</span>
        </label>
      </div>
      <label class="check">
        <input type="checkbox" v-model="building.autoSuppressionAll">
        <span>Автоматическое пожаротушение во всём здании</span>
      </label>
    </div>
    <p class="hint">{{ kindHint }}</p>
    <div class="tip" data-test="bp-tip">
      <span>{{ planTip.text }}</span>
      <button type="button" class="btn btn--sm" data-test="bp-tip-open" @click="addFloorByPlan(null)">{{ planTip.label }}</button>
    </div>

    <div class="floor" v-for="(floor, fi) in floors" :key="floor.id">
      <div class="floor__head">
        <input type="text" class="floor__name" v-model.trim="floor.name" aria-label="Название этажа">
        <span class="floor__meta">{{ floorRooms(floor) }} {{ plural(floorRooms(floor), 'помещение', 'помещения', 'помещений') }}, {{ fmt(floorArea(floor)) }}&nbsp;м²</span>
        <span class="spacer"></span>
        <span class="floor__need" v-if="floorNeed(floor.id)"><b>{{ floorNeed(floor.id) }}</b></span>
        <span class="floor__actions">
          <button type="button" class="btn btn--sm btn--quiet" data-test="dup-floor" @click="duplicateFloor(fi)">Дублировать</button>
          <button type="button" class="btn btn--sm btn--quiet" data-test="del-floor" :disabled="floors.length === 1" @click="removeFloor(fi)">Удалить</button>
        </span>
      </div>

      <div class="rooms">
        <div class="rooms__head" aria-hidden="true">
          <span>Помещение</span><span>Назначение</span><span>Площадь, м²</span><span>Кол-во</span><span>Категория и классы пожара</span><span></span>
        </div>

        <div :class="['room', { 'room--closed': openRoom !== room.id }]" v-for="(room, ri) in floor.rooms" :key="room.id" :data-room="room.id">
          <button type="button" class="room__summary" @click="openRoom = room.id">
            <span>{{ room.name || shortName(room.purpose) }}</span>
            <span class="room__smeta">{{ roomMeta(room) }}</span>
          </button>

          <div class="room__main">
            <label class="field f-name"><span class="sr">Помещение</span>
              <input type="text" v-model.trim="room.name" :placeholder="shortName(room.purpose)" @change="onName(room)" @keydown.enter="onName(room)"></label>
            <label class="field f-purpose"><span class="sr">Назначение</span>
              <select v-model="room.purpose" @change="onPurpose(room)">
                <optgroup v-for="g in purposeGroups" :key="g.group" :label="g.group">
                  <option v-for="p in g.items" :key="p.id" :value="p.id">{{ p.label }}</option>
                </optgroup>
              </select></label>

            <label class="field f-area" v-if="needsArea(room)"><span class="sr">Площадь, м²</span>
              <input type="number" min="0" step="any" inputmode="decimal" v-model="room.area" placeholder="м²"
                :class="{ 'is-missing': areaMissing(floor, room, ri) }" @input="onRoomAreaInput(room)" @change="onRoomAreaChange(room)" @keydown.enter.prevent="addAfter(floor, ri)"></label>
            <div class="field f-area" v-else><span class="sr">Площадь</span><input type="text" value="не нужна" disabled></div>

            <label class="field f-count"><span class="sr">Кол-во</span>
              <input type="number" min="1" step="1" inputmode="numeric" v-model="room.count" title="Сколько таких одинаковых помещений"
                aria-label="Количество одинаковых помещений" @keydown.enter.prevent="addAfter(floor, ri)"></label>

            <div class="field f-norm"><span class="sr">Категория и классы пожара</span>
              <div class="norm">
                <select class="norm__cat" v-if="!room.t5 && building.kind !== 'public'" v-model="room.category" aria-label="Категория" @change="room.forceType = ''">
                  <option v-for="c in categories" :key="c.id" :value="c.id" :title="c.title">{{ c.short }}</option>
                </select>
                <button type="button" class="norm__btn" :aria-expanded="room.more" :title="'Изменить: ' + normSummary(room)" @click="room.more = !room.more">{{ normSummary(room) }}</button>
              </div>
            </div>

            <div class="room__tools">
              <button type="button" class="icon" title="Дублировать помещение" aria-label="Дублировать помещение" @click="duplicateRoom(floor, ri)" v-html="iconCopy"></button>
              <button type="button" class="icon icon--danger" data-test="del-room" title="Удалить помещение" aria-label="Удалить помещение" @click="removeRoom(floor, ri)" v-html="iconTrash"></button>
            </div>
          </div>

          <div class="room__more" v-if="room.more">
            <template v-if="!room.t5">
              <label class="field m-cat"><span>Категория</span>
                <select v-model="room.category" @change="room.forceType = ''">
                  <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.long }}</option>
                </select></label>
              <div class="field m-classes"><span>Классы пожара</span>
                <div class="chips">
                  <button type="button" v-for="k in fireClasses" :key="k.id"
                    :class="['chip', { 'chip--on': room.classes.indexOf(k.id) >= 0 }]"
                    :title="k.id + ': ' + k.name" :aria-pressed="room.classes.indexOf(k.id) >= 0"
                    @click="toggleClass(room, k.id)">{{ k.id }}</button>
                </div>
              </div>
              <label class="field m-dim"><span>Длина, м</span><input type="number" min="0" step="any" inputmode="decimal" v-model="room.length" @change="onDims(room)"></label>
              <label class="field m-dim"><span>Ширина, м</span><input type="number" min="0" step="any" inputmode="decimal" v-model="room.width" @change="onDims(room)"></label>
              <div class="steps">
                <button type="button" class="link" data-test="steps-toggle" :aria-expanded="ui.steps" @click="ui.steps = !ui.steps">{{ ui.steps ? 'Скрыть замер шагами' : 'Замер шагами' }}</button>
                <template v-if="ui.steps">
                  <label class="steps__f"><span>Длина, шагов</span><input type="number" min="0" step="1" inputmode="numeric" data-test="steps-l" v-model="room.stepsL" @input="onSteps(room)"></label>
                  <label class="steps__f"><span>Ширина, шагов</span><input type="number" min="0" step="1" inputmode="numeric" data-test="steps-w" v-model="room.stepsW" @input="onSteps(room)"></label>
                  <label class="steps__f"><span>Длина шага, м</span><input type="number" min="0.3" max="1.2" step="0.05" inputmode="decimal" v-model="ui.step" @input="onSteps(room)"></label>
                </template>
              </div>
            </template>
            <label class="check m-check">
              <input type="checkbox" v-model="room.autoSuppression" :disabled="building.autoSuppressionAll">
              <span>Автоматическое пожаротушение<small>{{ building.autoSuppressionAll ? 'Уже отмечено для всего здания' : 'Ручных огнетушителей 50 % от нормы (п. 10)' }}</small></span>
            </label>
            <label class="check m-check" v-if="!room.t5">
              <input type="checkbox" v-model="room.sensitive" @change="room.forceType = ''">
              <span>Дорогая электроника или ценности<small>Выбирается углекислотный огнетушитель (п. 9)</small></span>
            </label>
            <div class="room__note" v-if="!room.t5">
              Классы: A твёрдые, B жидкости, C газы, D металлы, E электрооборудование; длина и ширина проверяют расстояние (п. 4).
              <template v-if="dimsMismatch(room)"> <b>Длина × ширина = {{ dimsMismatch(room) }} м², а площадь указана {{ fmt(room.area) }} м².</b></template>
            </div>
            <div class="room__note" v-else>Норма по табл. 5: категория и классы пожара не нужны.</div>
          </div>
        </div>
      </div>

      <div class="floor__foot">
        <span class="muted">Добавить</span>
        <button type="button" class="chip chip--add" data-test="quick" v-for="q in quick" :key="q" @click="addRoom(floor, q)">{{ shortName(q) }}</button>
        <button type="button" class="chip chip--add" data-test="quick-other" @click="addRoom(floor, 'custom')">Другое</button>
      </div>

      <div class="plan">
        <div class="plan__head">
          <button type="button" class="btn btn--sm" data-test="plan-toggle" :aria-expanded="floor.plan.open" @click="floor.plan.open = !floor.plan.open">{{ floor.plan.open ? 'Скрыть схему' : 'Схема этажа' }}</button>
          <button type="button" class="btn btn--sm" data-test="bp-open" @click="openBp(floor)">{{ floor.blueprint ? 'Заменить план этажа' : 'Найти помещения по плану' }}</button>
          <span class="plan__stat" data-test="plan-stat">{{ planStat(floor) }}</span>
        </div>
        <template v-if="floor.plan.open">
          <p class="hint" v-if="!sceneOf(floor).rects.length">Схема строится по площадям помещений</p>
          <template v-else>
            <div class="plan__tools">
              <div class="seg seg--sm" role="radiogroup" aria-label="Что показывает схема">
                <label v-for="v in planViews" :key="v.id" :class="['seg__opt', { 'seg__opt--on': floor.plan.view === v.id }]" :title="v.hint">
                  <input type="radio" class="sr" :name="'pv' + floor.id" :value="v.id" v-model="floor.plan.view" :data-test="'plan-view-' + v.id"><span>{{ v.label }}</span>
                </label>
              </div>
              <label class="check plan__color">
                <input type="checkbox" data-test="plan-color" v-model="floor.plan.color" @change="onPlanColor(floor.plan.color)">
                <span>Закрасить помещения</span>
              </label>
              <span class="spacer"></span>
              <button type="button" class="btn btn--sm btn--quiet" data-test="plan-clear" v-if="floor.plan.view === 'fact' && factOf(floor).hasMarks" @click="clearExt(floor)">Убрать все</button>
              <button type="button" class="btn btn--sm btn--quiet" data-test="plan-reset" v-if="floor.plan.pos" @click="resetLayout(floor)">Расставить заново</button>
            </div>
            <div class="tools" role="radiogroup" aria-label="Что отметить нажатием на схему" v-if="floor.plan.view === 'fact'">
              <label v-for="m in planModes" :key="m.id" :class="['tool', { 'tool--on': planMode === m.id }]" :title="m.hint">
                <input type="radio" class="sr" :name="'pm' + floor.id" :value="m.id" v-model="planMode" :data-test="'plan-mode-' + m.id">
                <span class="tool__ic" v-if="m.icon" v-html="m.icon" aria-hidden="true"></span><span>{{ m.label }}</span>
              </label>
            </div>
            <svg :class="['plan__svg', 'plan__svg--' + modeOf(floor), { 'plan__svg--dense': extMarks(floor).length > 8 }]" :data-floor="floor.id" data-test="plan-svg" role="img" :aria-label="'Схема: ' + floor.name"
                 :viewBox="viewBox(floor)" :style="{ aspectRatio: viewRatio(floor) }"
                 @click="planClick(floor, $event)" @pointerdown="planDown(floor, $event)" @pointermove="planMove(floor, $event)"
                 @pointerup="planUp(floor, $event)" @pointercancel="planUp(floor, $event)">
              <image v-if="bgOf(floor)" class="plan__bg" :href="bgOf(floor).src" x="0" y="0" :width="bgOf(floor).w" :height="bgOf(floor).h" preserveAspectRatio="none"></image>
              <template v-for="r in sceneOf(floor).rects" :key="r.key">
                <polygon v-if="r.poly" :data-key="r.key" :class="['plan__room', 'plan__room--bp', { 'plan__room--sens': r.sensitive }]"
                         :style="roomStyle(floor, r)" :points="polyPts(r.poly)"><title>{{ r.name }}</title></polygon>
                <rect v-else :data-key="r.key" :class="['plan__room', { 'plan__room--approx': r.approx, 'plan__room--sens': r.sensitive }]"
                      :style="roomStyle(floor, r)" :x="r.x" :y="r.y" :width="r.w" :height="r.h"><title>{{ r.name }}</title></rect>
              </template>
              <rect v-for="(g, gi) in planGaps(floor)" :key="'g' + gi" class="plan__gap" :x="g.x" :y="g.y" :width="g.w" :height="g.h"></rect>
              <circle v-for="e in extMarks(floor)" :key="'c' + e.id" class="plan__reach" :cx="e.x" :cy="e.y" :r="e.rect.limit"></circle>
              <text v-for="l in planLabels(floor)" :key="'l' + l.key" class="plan__label" :x="l.x" :y="l.y" :font-size="l.size" :text-anchor="l.anchor">
                <tspan :x="l.x">{{ l.no }}</tspan>
                <tspan :x="l.x" :dy="l.dy">{{ l.area }}</tspan>
              </text>
              <g v-for="e in sceneMarks(floor)" :key="e.id" :data-ext="e.id" :class="['plan__ext', 'plan__ext--' + e.t, { 'plan__ext--obj': !e.isExt }]" :transform="'translate(' + e.x + ' ' + e.y + ')'">
                <circle class="plan__hit" :r="px(floor, 16)"></circle>
                <use class="plan__sign" :href="'#sg-' + e.t" :x="-px(floor, 10)" :y="-px(floor, 10)" :width="px(floor, 20)" :height="px(floor, 20)"></use>
                <template v-if="badgeOf(e.t)">
                  <circle class="plan__badge" :cx="px(floor, 8.5)" :cy="px(floor, 8.5)" :r="px(floor, 6.5)" :stroke-width="px(floor, 1)"></circle>
                  <text class="plan__badge-t" text-anchor="middle" :x="px(floor, 8.5)" :y="px(floor, 11.6)" :font-size="px(floor, 9)">{{ badgeOf(e.t) }}</text>
                </template>
                <title>{{ extTitle(e) }}</title>
              </g>
            </svg>
            <div class="legend" data-test="plan-legend" v-if="legendOf(floor).length">
              <span class="legend__item" v-for="t in legendOf(floor)" :key="t"><span class="legend__ic" v-html="signIcon(t, 18)" aria-hidden="true"></span>{{ itemName(t) }}</span>
              <span class="legend__note" v-if="planLegendNote(floor)">{{ planLegendNote(floor) }}</span>
            </div>
            <p class="plan__hint">{{ planHint(floor) }}</p>
            <p class="plan__hint plan__hint--note" v-if="!legendOf(floor).length && planLegendNote(floor)">{{ planLegendNote(floor) }}</p>
          </template>
        </template>
      </div>
    </div>

    <div class="section-foot">
      <button type="button" class="btn" data-test="add-floor" @click="addFloor">Добавить этаж</button>
      <button type="button" class="btn" data-test="add-floor-bp" @click="addFloorByPlan(null)">Добавить этаж по плану</button>
      <button type="button" class="btn btn--quiet" data-test="save-file" @click="saveObjectFile">Сохранить в файл</button>
    </div>
  </section>

  <!-- ИТОГ -->
  <section class="pane pane--result" aria-label="Итог">
    <div class="res-head">
      <h2>Требуется по нормам</h2>
      <button type="button" class="btn btn--primary" data-test="pdf" :disabled="!result.totals.length" @click="openPdf">Сохранить PDF</button>
    </div>

    <div class="empty" v-if="!result.totals.length">
      <p>Введите площадь хотя бы одного помещения</p>
      <p class="quick">
        <span class="muted">Или откройте пример</span>
        <button type="button" class="link" data-test="example-empty" v-for="(ex, key) in examples" :key="key" @click="loadExample(key)">{{ ex.title }}</button>
      </p>
    </div>

    <template v-else>
      <div class="ledger">
        <div v-for="t in result.totals" :key="t.kind + t.code + t.charge" :class="['total', 'total--' + t.agent]">
          <span class="total__sw" v-html="totalIcon(t)" aria-hidden="true"></span>
          <div>
            <div class="total__code">{{ t.code }}</div>
            <div class="total__name">{{ t.name }}<template v-if="t.charge">, порошок {{ t.charge }}</template></div>
          </div>
          <div class="total__n">{{ t.count }}<small>{{ t.kind === 'shield' ? 'компл.' : 'шт.' }}</small></div>
        </div>
      </div>
      <p class="summary">{{ summaryLine }}</p>
      <p class="share" v-if="canShare"><button type="button" class="link" data-test="share" @click="share">Ссылка на этот расчёт</button></p>

      <div class="block">
        <h3>Сверка с фактом</h3>
        <div class="scroll">
          <table class="table">
            <thead>
              <tr><th rowspan="2">Этаж</th><th colspan="3" class="grp">Порошковые, ОП</th><th colspan="3" class="grp">Углекислотные, ОУ</th></tr>
              <tr><th>нужно</th><th>есть</th><th>не хватает</th><th>нужно</th><th>есть</th><th>не хватает</th></tr>
            </thead>
            <tbody>
              <tr v-for="f in checkFloors" :key="f.id">
                <td>{{ f.name }}</td>
                <td>{{ f.portable.powder }}</td>
                <td v-if="f.fromPlan" class="fact--plan" title="Отмечено на схеме этажа">{{ f.check.installedOP }}</td>
                <td v-else><input type="number" min="0" step="1" inputmode="numeric" class="fact" data-test="fact-op" placeholder="–"
                  v-model="floorById(f.id).installedOP" :aria-label="'Установлено порошковых, ' + f.name"></td>
                <td :class="{ bad: f.check && f.check.deficitOP > 0 }">{{ f.check ? f.check.deficitOP : '' }}</td>
                <td>{{ f.portable.co2 }}</td>
                <td v-if="f.fromPlan" class="fact--plan" title="Отмечено на схеме этажа">{{ f.check.installedOU }}</td>
                <td v-else><input type="number" min="0" step="1" inputmode="numeric" class="fact" data-test="fact-ou" placeholder="–"
                  v-model="floorById(f.id).installedOU" :aria-label="'Установлено углекислотных, ' + f.name"></td>
                <td :class="{ bad: f.check && f.check.deficitOU > 0 }">{{ f.check ? f.check.deficitOU : '' }}</td>
              </tr>
            </tbody>
            <tfoot v-if="result.check"><tr>
              <td>Итого</td>
              <td>{{ result.check.requiredOP }}</td><td>{{ result.check.installedOP }}</td><td :class="{ bad: result.check.deficitOP > 0 }">{{ result.check.deficitOP }}</td>
              <td>{{ result.check.requiredOU }}</td><td>{{ result.check.installedOU }}</td><td :class="{ bad: result.check.deficitOU > 0 }">{{ result.check.deficitOU }}</td>
            </tr></tfoot>
          </table>
        </div>
        <div :class="['verdict', { 'verdict--bad': verdictBad }]" v-if="result.check">
          <div class="verdict__title">{{ verdictBad ? 'Не соответствует' : 'Соответствует' }}</div>
          <p>{{ verdictText }}</p>
        </div>
        <p class="hint" v-else>Впишите, сколько огнетушителей установлено на этаже, или отметьте их на схеме</p>
        <ol class="finds" data-test="finds" v-if="audit.findings.length">
          <li v-for="(x, i) in audit.findings" :key="i" :class="'find find--' + x.level">
            <span class="ref">{{ x.floor }}, {{ x.ref }}{{ x.level === 'warn' ? '; проверить на месте' : (x.level === 'note' ? '; рекомендуется' : '') }}</span>
            <span>{{ x.text }}</span>
            <span v-if="x.action">{{ x.action }}.</span>
          </li>
        </ol>
        <p class="hint" v-if="result.check && planFloors">У этажей со схемой числа «есть» взяты с неё</p>
      </div>

      <div class="block notice" v-if="result.warnings.length">
        <h3>Требует внимания</h3>
        <ul><li v-for="(w, i) in result.warnings" :key="i">{{ w }}</li></ul>
      </div>

      <template v-for="f in result.floors" :key="f.id">
        <div class="block" v-if="f.units.length">
          <div class="floorres__head">
            <h3>{{ f.name }}</h3>
            <span class="floorres__meta">{{ floorSummary(f) }}</span>
            <span class="spacer"></span>
            <button type="button" class="link" @click="toggleFloor(f)">{{ floorOpen(f) ? 'Скрыть расчёты' : 'Показать расчёты' }}</button>
          </div>

          <div class="unit" v-for="u in f.units" :key="u.id">
            <div>
              <div class="unit__title">{{ u.title }}</div>
              <div class="unit__meta">{{ unitMeta(u) }}</div>
              <button type="button" class="link unit__toggle" @click="toggle(u.id)" :aria-expanded="!!open[u.id]">{{ open[u.id] ? 'Скрыть расчёт' : 'Показать расчёт' }}</button>
            </div>
            <div class="unit__need">
              <span class="need" v-for="(l, li) in u.lines" :key="li">{{ l.count }} × {{ lineTitle(l) }}</span>
              <span class="need need--none" v-if="!u.lines.length">не требуется</span>
            </div>

            <div class="unit__why" v-if="open[u.id]">
              <div v-if="u.matrix && u.matrix.rows.length">
                <div class="matrix__cap">{{ matrixCaption(u) }}</div>
                <div class="scroll">
                  <table class="matrix">
                    <thead><tr>
                      <th class="rowh">Класс</th>
                      <th v-for="c in u.matrix.columns" :key="c.id">{{ c.code }}</th>
                      <th v-if="matrixMixed(u)"></th>
                    </tr></thead>
                    <tbody>
                      <tr v-for="r in u.matrix.rows" :key="r.cls">
                        <th class="rowh">{{ r.cls }}</th>
                        <td v-for="(c, ci) in r.cells" :key="ci" :class="cellClass(c)">{{ c.mark === '-' ? '–' : c.n + ' ' + c.mark }}</td>
                        <td class="where" v-if="matrixMixed(u)">на {{ r.area }} м²{{ r.fallback ? ', строка «' + r.rowTitle + '»' : '' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div class="matrix__legend">++ рекомендуется, + допускается при обосновании, – не допускается</div>
              </div>

              <div class="whys">
                <div class="why" v-for="(s, si) in u.steps" :key="si"><span class="ref">{{ s.ref }}</span><span>{{ s.text }}</span></div>
              </div>
              <div class="note" v-for="(n, ni) in u.notes" :key="'n' + ni">{{ n }}</div>

              <div class="alts" v-if="u.kind === 'table1' && (u.alternatives.length || isForced(u))">
                <span>Заменить на</span>
                <button type="button" class="chip chip--alt" v-for="a in u.alternatives" :key="a.typeId" @click="force(u, a.typeId)">{{ a.text }}</button>
                <button type="button" class="link" v-if="isForced(u)" @click="force(u, '')">Вернуть автоматический выбор</button>
              </div>
              <div class="alts" v-if="u.kind === 'table5' && u.alternatives.length">
                <span>Заменить на</span>
                <button type="button" class="chip chip--alt" @click="swapT5(u)">{{ u.alternatives[0].text }}</button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div class="block pilot-box" v-if="options.pilotMode" data-test="pilot-box">
        <label class="field pilot-box__field">
          <span>По ручному расчёту, шт.</span>
          <input type="number" min="0" step="1" inputmode="numeric" data-test="pilot-manual"
            :value="pilotManualValue" @input="setPilotManual($event.target.value)" placeholder="–">
        </label>
      </div>
    </template>

    <div class="block">
      <details class="fold" v-if="result.totals.length">
        <summary>Размещение и содержание</summary>
        <div class="fold__body"><ul><li v-for="(p, i) in result.placement" :key="i">{{ p }}</li></ul></div>
      </details>
      <details class="fold">
        <summary>Параметры расчёта</summary>
        <div class="fold__body">
          <div>Как округлять количество</div>
          <label class="radio"><input type="radio" name="rounding" value="proportional" v-model="options.rounding">
            <span>Пропорционально площади<small>450 м² × 4 шт. / 800 м² = 2,25, нужно 3 шт.</small></span></label>
          <label class="radio"><input type="radio" name="rounding" value="block" v-model="options.rounding">
            <span>Полными комплектами<small>На каждые начатые 800 м² все 4 шт. Строже: на 450 м² нужно 4 шт.</small></span></label>
          <label class="check"><input type="checkbox" v-model="options.poolSmallRooms"><span>Считать небольшие помещения одной категории по суммарной площади (п. 7)</span></label>
          <label class="check"><input type="checkbox" v-model="options.onlyPowderAndCO2"><span>Предлагать только порошковые (ОП) и углекислотные (ОУ)</span></label>
          <label class="check"><input type="checkbox" v-model="options.wheeled"><span>Добавлять передвижные огнетушители большим помещениям (табл. 2)</span></label>
          <label class="check"><input type="checkbox" data-test="opt-min-all" v-model="options.floorMinAll">
            <span>Не менее двух огнетушителей на этаже в любом здании<small>Сверх Приложения 3: п. 5 требует этого только в общественных зданиях</small></span></label>
          <label class="check"><input type="checkbox" data-test="opt-pilot" v-model="options.pilotMode" @change="onPilotToggle">
            <span>Режим пилота<small>Ведёт журнал замеров по объектам для выгрузки в CSV</small></span></label>
        </div>
      </details>
      <details class="fold" v-if="result.totals.length">
        <summary>Методика расчёта и допущения</summary>
        <div class="fold__body">
          <p>Допущения расчёта, не заданные Правилами; в PDF попадают только повлиявшие на итог.</p>
          <ul><li v-for="(a, i) in methodology" :key="i">{{ a }}</li></ul>
          <div>Нормативные источники</div>
          <ul><li v-for="s in sources" :key="s.id">{{ s.title }}</li></ul>
          <p>Тексты пунктов: <button type="button" class="link" data-test="fold-norms" @click="openLibrary()">Нормы</button></p>
        </div>
      </details>
    </div>

    <p class="hint" style="margin-top:16px" v-if="selfcheck" id="selfcheck">{{ selfcheck }}</p>
  </section>
</main>

<!-- ДАННЫЕ ДЛЯ ОТЧЁТА -->
<div class="modal" v-if="pdfDialog" @click.self="pdfDialog = false">
  <div class="modal__box" role="dialog" aria-modal="true" aria-labelledby="pdfTitle">
    <h2 id="pdfTitle">Данные для отчёта</h2>
    <p class="hint">Заполненные поля попадут в шапку PDF, пустые останутся строками для записи от руки.</p>
    <div class="modal__grid">
      <label class="field modal__wide"><span>Государственный орган, назначивший проверку</span><input type="text" data-test="pdf-authority" v-model.trim="building.authority"></label>
      <label class="field"><span>Акт о назначении проверки, номер</span><input type="text" maxlength="40" data-test="pdf-actno" v-model.trim="building.actNo"></label>
      <label class="field"><span>Акт о назначении проверки, дата</span><input type="date" data-test="pdf-actdate" v-model="building.actDate"></label>
      <label class="field modal__wide"><span>Название объекта</span><input type="text" data-test="pdf-name" v-model.trim="building.name" placeholder="Школа № 12"></label>
      <label class="field modal__wide"><span>Адрес</span><input type="text" v-model.trim="building.address" placeholder="Город, улица, дом"></label>
      <label class="field modal__wide"><span>Собственник или организация</span><input type="text" v-model.trim="building.owner"></label>
      <label class="field modal__wide"><span>ИИН или БИН</span><input type="text" inputmode="numeric" maxlength="12" data-test="pdf-bin" v-model.trim="building.bin" placeholder="12 цифр"></label>
      <label class="field"><span>Расчёт выполнил</span><input type="text" v-model.trim="building.inspector" placeholder="Фамилия И. О., должность"></label>
      <label class="field"><span>Дата расчёта</span><input type="date" v-model="building.date"></label>
    </div>
    <div class="modal__foot">
      <button type="button" class="btn" data-test="pdf-cancel" @click="pdfDialog = false">Отмена</button>
      <button type="button" class="btn btn--primary" data-test="pdf-go" :disabled="pdfBusy" @click="downloadPdf">{{ pdfBusy ? 'Формирование…' : 'Сохранить PDF' }}</button>
    </div>
  </div>
</div>

<!-- ССЫЛКА НА РАСЧЁТ: показывается, если браузер не дал скопировать её сам -->
<div class="modal" v-if="linkDialog" @click.self="linkDialog = ''">
  <div class="modal__box" role="dialog" aria-modal="true" aria-labelledby="linkTitle" data-test="link-dialog">
    <h2 id="linkTitle">Ссылка на этот расчёт</h2>
    <p class="hint">Ссылка содержит весь расчёт: по ней откроется этот же объект</p>
    <input type="text" class="linkbox" readonly :value="linkDialog" aria-label="Ссылка на расчёт" @focus="$event.target.select()">
    <div class="modal__foot">
      <button type="button" class="btn" data-test="link-close" @click="linkDialog = ''">Закрыть</button>
      <button type="button" class="btn btn--primary" data-test="link-copy" @click="copyLinkNow">Скопировать</button>
    </div>
  </div>
</div>

<!-- ПЛАН ЭТАЖА ПО КАРТИНКЕ -->
<div class="modal modal--full" v-if="bp">
  <div class="modal__box bp" role="dialog" aria-modal="true" aria-labelledby="bpTitle" data-test="bp-dialog">
    <div class="bp__head">
      <h2 id="bpTitle">План этажа{{ bpFloorName ? ': ' + bpFloorName : '' }}</h2>
      <span class="spacer"></span>
      <button type="button" class="btn btn--sm btn--quiet" data-test="bp-close" @click="closeBp">Закрыть</button>
    </div>
    <div class="bp__body">
      <div class="bp__stage" v-if="bp.img">
        <svg class="bp__svg" :viewBox="'0 0 ' + bp.w + ' ' + bp.h" :style="{ aspectRatio: bp.w + ' / ' + bp.h }" data-test="bp-svg" @click="bpClick">
          <image :href="bp.img" x="0" y="0" :width="bp.w" :height="bp.h"></image>
          <template v-if="bp.rooms">
            <polygon v-for="r in bp.rooms" :key="r.id" :data-bp="r.id" :points="polyPts(r.poly)"
                     :class="['bp__room', { 'bp__room--off': !r.on, 'bp__room--sel': bp.sel === r.id, 'bp__room--sens': isSensitive(r.purpose) }]"></polygon>
            <text v-for="r in bp.rooms" :key="'t' + r.id" class="bp__label" :x="r.lx" :y="r.ly + bpFont * 0.35" :font-size="bpFont" text-anchor="middle">{{ r.id }}: {{ fmt(r.area) }} м²</text>
          </template>
          <line v-if="bp.pts.length === 2" class="bp__ruler" :x1="bp.pts[0][0]" :y1="bp.pts[0][1]" :x2="bp.pts[1][0]" :y2="bp.pts[1][1]" :stroke-width="bpFont / 4"></line>
          <circle v-for="(p, i) in bp.pts" :key="'p' + i" class="bp__pt" :cx="p[0]" :cy="p[1]" :r="bpFont / 2"></circle>
        </svg>
      </div>
      <div class="bp__start" v-else>
        <p>Сфотографируйте план эвакуации этажа или выберите файл плана из техпаспорта.</p>
        <p class="hint">Снимайте прямо, чтобы план был целиком в кадре.</p>
        <div class="bp__actions">
          <label class="btn btn--primary" v-if="touch">Сфотографировать план<input type="file" accept="image/*" capture="environment" class="sr" data-test="bp-camera" @change="pickBpFile"></label>
          <label :class="['btn', { 'btn--primary': !touch }]">Выбрать файл плана<input type="file" accept="image/*" class="sr" data-test="bp-file" @change="pickBpFile"></label>
          <button type="button" class="btn" data-test="bp-example" @click="loadBpExample">Пример: план школы</button>
        </div>
        <p class="bp__error" v-if="bp.error">{{ bp.error }}</p>
      </div>
      <div class="bp__panel" v-if="bp.img">
        <template v-if="!bp.rooms">
          <h3>Масштаб</h3>
          <p class="hint" data-test="bp-hint">{{ bpScaleHint }}</p>
          <div class="bp__row">
            <label class="field"><span>Длина отрезка, м<template v-if="bp.pts.length < 2"> (отмечено точек: {{ bp.pts.length }} из 2)</template></span><input type="number" min="0" step="any" inputmode="decimal" v-model="bp.lenM" data-test="bp-len"></label>
            <span class="bp__or">или</span>
            <label class="field"><span>Площадь этажа, м²</span><input type="number" min="0" step="any" inputmode="decimal" v-model="bp.areaM2" data-test="bp-area"></label>
          </div>
          <p class="bp__error" data-test="bp-units" v-if="bpUnits">
            {{ bpUnits.text }} <button type="button" class="link" @click="bpUnits.fix()">{{ bpUnits.label }}</button>
          </p>
          <div class="bp__actions">
            <button type="button" class="btn btn--primary" data-test="bp-run" :disabled="!bpReady || bp.busy" @click="runBp">{{ bp.busy ? 'Поиск помещений…' : 'Найти помещения' }}</button>
            <button type="button" class="btn btn--quiet" v-if="bp.pts.length" @click="bp.pts = []">Сбросить точки</button>
            <label class="btn btn--quiet" v-if="!bp.busy">Выбрать файл плана<input type="file" accept="image/*" class="sr" data-test="bp-file" @change="pickBpFile"></label>
          </div>
        </template>
        <template v-else>
          <h3 data-test="bp-found">Найдено помещений: {{ bpOn.length }}, {{ fmt(bpArea) }} м²</h3>
          <p class="hint" data-test="bp-ocr" v-if="bpOcrText">{{ bpOcrText }}</p>
          <p class="hint">Проверьте названия и назначения помещений, лишние области снимите галочкой.</p>
          <div class="bp__list">
            <div v-for="r in bp.rooms" :key="r.id" :data-bp-item="r.id" :class="['bp__item', { 'bp__item--sel': bp.sel === r.id, 'bp__item--off': !r.on }]">
              <input type="checkbox" v-model="r.on" :aria-label="'Учитывать помещение ' + r.id" @change="bpToggle">
              <span class="bp__no">{{ r.id }}</span>
              <input type="text" class="bp__name" v-model.trim="r.name" :placeholder="shortName(r.purpose)" :aria-label="'Имя помещения ' + r.id" @change="bpName(r)" @focus="bp.sel = r.id">
              <div class="bp__purpose">
                <select v-model="r.purpose" :aria-label="'Назначение помещения ' + r.id" @change="bpPurpose(r)" @focus="bp.sel = r.id">
                  <optgroup v-for="g in areaPurposeGroups" :key="g.group" :label="g.group">
                    <option v-for="p in g.items" :key="p.id" :value="p.id">{{ p.label }}</option>
                  </optgroup>
                </select>
                <span class="bp__src" data-test="bp-src" v-if="r.purposeFrom === 'label'">по надписи</span>
              </div>
              <div class="bp__area-wrap">
                <span class="bp__area">{{ fmt(r.area) }}&nbsp;м²</span>
                <span class="bp__src" data-test="bp-src" v-if="r.areaFrom === 'label'">по надписи</span>
              </div>
              <div class="bp__note" data-test="bp-plan-area" v-if="bpAreaDiff(r)">На плане {{ fmt(r.areaLabel) }}&nbsp;м²</div>
            </div>
          </div>
          <div class="bp__actions">
            <button type="button" class="btn" data-test="bp-back" @click="bpBack">Изменить масштаб</button>
            <button type="button" class="btn btn--primary" data-test="bp-apply" :disabled="!bpOn.length" @click="applyBp">Применить к этажу</button>
            <button type="button" class="btn" data-test="bp-apply-next" :disabled="!bpOn.length" @click="applyBpNext">Применить и добавить этаж</button>
          </div>
          <p class="bp__error" data-test="bp-warn" v-if="bp.scale > 0 && bp.scale < 3">На 1 м плана меньше 3 точек: стены и двери сливаются, помещения могут не найтись. Проверьте масштаб (длина в метрах, площадь в м²) или снимите план крупнее, по частям.</p>
          <p class="bp__error" data-test="bp-area-check" v-if="bpAreaCheck">{{ bpAreaCheck }}</p>
          <p class="bp__error" data-test="bp-ocr-scale" v-if="bp.ocrScaleWarn">{{ bp.ocrScaleWarn }}</p>
        </template>
        <p class="bp__error" v-if="bp.error">{{ bp.error }}</p>
      </div>
    </div>
  </div>
</div>

<!-- СПРАВОЧНИК НОРМ -->
<div class="modal modal--full" v-if="library" @click.self="closeLibrary">
  <div class="modal__box lib" role="dialog" aria-modal="true" aria-labelledby="libTitle" data-test="library">
    <div class="bp__head">
      <h2 id="libTitle">Нормы</h2>
      <span class="spacer"></span>
      <button type="button" class="btn btn--sm btn--quiet" data-test="library-close" @click="closeLibrary">Закрыть</button>
    </div>
    <div class="lib__body">
      <input type="search" class="lib__q" data-test="library-q" v-model.trim="library.q" placeholder="Поиск: огнетушитель, знак, 20 м, категория…" aria-label="Поиск по тексту норм">
      <p class="hint">Дословные тексты пунктов, на которые опирается расчёт.</p>
      <div class="lib__signs" v-if="!library.q">
        <h3>Значки на схеме этажа</h3>
        <p class="hint">Знаки по ГОСТ 12.4.026-2015 (пожарные красные, эвакуационные зелёные), тип огнетушителя показан буквой по ГОСТ 28130-89.</p>
        <div class="lib__sign" v-for="t in allSigns" :key="t"><span class="legend__ic" v-html="signIcon(t, 24)" aria-hidden="true"></span><span>{{ itemName(t) }}<small>{{ signName(t) }}</small></span></div>
      </div>
      <p class="hint" v-if="library.q && !libraryDocs.length" data-test="library-empty">Ничего не найдено</p>
      <details class="lib__doc" v-for="d in libraryDocs" :key="d.id" :open="!!library.q || library.open === d.id" :data-doc="d.id">
        <summary><span class="lib__short">{{ d.short }}</span><span class="lib__title">{{ d.title }}</span></summary>
        <div class="lib__meta">{{ d.doc }}. {{ d.status }}.</div>
        <p class="lib__use">{{ d.use }}</p>
        <div class="lib__item" v-for="(it, i) in d.items" :key="i">
          <div class="ref">{{ it.ref }}</div>
          <p v-for="(t, j) in (it.text || [])" :key="j">{{ t }}</p>
          <div class="scroll" v-if="it.rows">
            <table class="lib__table">
              <thead v-if="it.head"><tr><th v-for="h in it.head" :key="h">{{ h }}</th></tr></thead>
              <tbody><tr v-for="(r, k) in it.rows" :key="k"><td v-for="(c, m) in r" :key="m">{{ c }}</td></tr></tbody>
            </table>
          </div>
          <p class="lib__why" v-if="it.why">{{ it.why }}</p>
        </div>
      </details>
    </div>
  </div>
</div>

<div class="toast toast--update" v-if="updateReady" role="status" data-test="update">
  <span>Вышла новая версия приложения</span>
  <button type="button" class="toast__undo" data-test="update-apply" @click="applyUpdate">Обновить</button>
</div>

<div class="toast" v-if="notice" role="status">
  <span>{{ notice }}</span>
  <button type="button" class="toast__undo" data-test="undo" v-if="undoFn" @click="undo">{{ undoLabel }}</button>
</div>

<div class="toast toast--update" v-if="storeError" role="alert" data-test="store-error">
  <span>{{ storeError }}</span>
</div>

<input type="file" ref="flanInput" accept=".flan,.json,application/json" class="sr" tabindex="-1" aria-label="Открыть файл объекта или резервной копии" data-test="file-input" @change="onFilePicked">

<footer class="bar">
  <div class="bar__in">
    <div class="bar__sum"><span class="bar__label">Требуется по нормам</span><b>{{ totalsLine }}</b></div>
    <button type="button" class="btn btn--primary" v-if="tab === 'input'" @click="go('result')">Открыть итог</button>
    <button type="button" class="btn btn--primary" v-else :disabled="!result.totals.length" @click="openPdf">Сохранить PDF</button>
  </div>
</footer>
`;

  const PLAN_VIEWS = [
    { id: 'fact', label: 'Как есть', hint: 'Огнетушители, которые стоят на объекте: отметьте их нажатием' },
    { id: 'want', label: 'По нормам', hint: 'Расстановка, которую даёт расчёт' }
  ];
  // Что отмечает нажатие на схему: огнетушители и другие предметы плана эвакуации (ППБ РК, прил. 2, п. 1).
  const PLAN_MODES = S.MARKABLE.map(function (t) {
    const it = S.ITEMS[t];
    return { id: t, label: it.short, hint: 'Нажатие отмечает: ' + it.name.toLowerCase() + ' (знак ' + it.sign + ')', icon: S.icon(t, 16, UI_FONT) };
  }).concat([{ id: 'move', label: 'Двигать', hint: 'Перетаскивание помещений и отметок', icon: '' }]);
  const DEFAULT_STEP = 0.75; // м, средняя длина шага
  const MAX_QR_LINK = 1000;  // знаков: длиннее — QR-код в отчёте получается слишком мелким для камеры
  const EMPTY_SCENE = { rects: [], ext: [], cover: { per: {}, bad: 0, total: 0, share: 0 }, box: PL.bbox([]), limits: '', marked: false, findings: [] };

  // Параметры расчёта из сохранённого состояния. До 1.3.1 правило «не менее двух огнетушителей
  // на этаже» было включено для любого здания, хотя п. 5 Приложения 3 относится только к общественным.
  // Один раз оно выключается и у прежних пользователей (ui.optionsRev); включить можно в параметрах.
  function loadOptions(stored) {
    const options = Object.assign({ pilotMode: false }, E.DEFAULT_OPTIONS, stored && stored.options ? stored.options : {});
    options.pilotMode = !!options.pilotMode;
    const ui = Object.assign({ steps: false, step: DEFAULT_STEP }, stored && stored.ui ? stored.ui : {});
    let minAllOff = false;
    if (!(ui.optionsRev >= 1)) {
      minAllOff = !!(stored && stored.options && options.floorMinAll);
      options.floorMinAll = false;
      ui.optionsRev = 1;
    }
    return { options: options, ui: ui, minAllOff: minAllOff };
  }

  function createVueApp(stored) {
    const firstObjects = stored && stored.objects && stored.objects.length ? stored.objects : [blankObject('')];
    const loaded = loadOptions(stored);

    return Vue.createApp({
      template: TEMPLATE,
      data: function () {
        return {
          objects: firstObjects,
          currentId: stored && stored.currentId ? stored.currentId : firstObjects[0].id,
          options: loaded.options,
          ui: loaded.ui,
          planMode: 'op',
          planSize: {},   // размеры схем на экране, px: { id этажа: [ширина, высота] }
          drag: null,     // перетаскивание на схеме
          linkDialog: '', // ссылка на расчёт, если её не удалось скопировать автоматически
          bp: null,       // окно «План этажа»: картинка, масштаб, найденные помещения
          bpImages: {},   // картинки планов, уже прочитанные из хранилища: ключ -> data URL
          offline: typeof navigator !== 'undefined' && navigator.onLine === false,
          swReady: false,
          updateReady: null,   // новая версия скачана: функция, которая её включает
          installable: false,  // браузер готов установить приложение
          persisted: false,    // браузер обещал не удалять сохранённые данные
          storageUsed: '',     // занятое место в хранилище браузера
          library: null,       // открытый справочник норм: { q - поиск, open - раскрытый документ }
          touch: PF.touch,
          webApp: PF.kind === 'web', // сайт в браузере: пометка «без сети» нужна только ему
          tab: 'input',
          open: {},
          openRoom: '',
          menuOpen: false,
          pdfDialog: false,
          notice: '',
          undoFn: null,
          undoLabel: 'Отменить',
          storeError: '',  // сохранение не удалось: память заполнена или недоступна
          pdfBusy: false,
          selfcheck: '',
          iconCopy: ICON_COPY,
          iconTrash: ICON_TRASH
        };
      },
    computed: {
      current: function () {
        const id = this.currentId;
        return this.objects.filter(function (o) { return o.id === id; })[0] || this.objects[0];
      },
      building: function () { return this.current.building; },
      floors: function () { return this.current.floors; },
      kinds: function () { return P.BUILDING_KINDS; },
      purposeGroups: function () { return P.PURPOSE_GROUPS; },
      examples: function () { return P.EXAMPLES; },
      sources: function () { return N.SOURCES; },
      categories: function () {
        return Object.keys(N.CATEGORIES).map(function (id) {
          const c = N.CATEGORIES[id];
          return {
            id: id,
            label: id === 'PUB' ? 'Общественное' : c.label,
            short: id === 'PUB' ? 'Общ.' : c.label, // для узкого поля в строке
            long: id === 'PUB' ? 'Общественное (без категории)' : c.label + ': ' + c.name,
            title: c.name
          };
        });
      },
      fireClasses: function () {
        return Object.keys(N.FIRE_CLASSES).map(function (id) { return { id: id, name: N.FIRE_CLASSES[id].name }; });
      },
      kind: function () {
        const id = this.building.kind;
        return P.BUILDING_KINDS.filter(function (x) { return x.id === id; })[0] || P.BUILDING_KINDS[0];
      },
      quick: function () { return this.kind.quick; },
      planViews: function () { return PLAN_VIEWS; },
      // Ссылка на расчёт есть, только если известен адрес сайта (в приложениях — из js/config.js).
      canShare: function () { return !!PF.publicBase(); },
      // окно «План этажа»
      areaPurposeGroups: function () { return P.PURPOSE_GROUPS.filter(function (g) { return !g.items.some(function (p) { return p.t5; }); }); },
      bpFloorName: function () { return this.bp ? (this.floorById(this.bp.floorId).name || '') : ''; },
      // Подсказка над этажами видна всегда: имя объекта и введённые помещения её не убирают.
      // Кнопка открывает план последнего этажа, если он пуст, иначе добавляет этаж.
      planTip: function () {
        const floors = this.floors, last = floors[floors.length - 1];
        const withPlan = floors.filter(function (f) { return f.blueprint; }).map(function (f) { return f.name; });
        const blankLast = !!(last && this.floorBlank(last));
        let text;
        if (withPlan.length && blankLast) {
          text = 'По плану: ' + withPlan.join(', ') + '; для «' + last.name + '» план ещё не загружен.';
        } else if (withPlan.length) {
          text = 'По плану: ' + withPlan.join(', ') + '.';
        } else if (floors.length > 1 && blankLast) {
          text = 'Помещения для «' + last.name + '» можно найти по фото плана.';
        } else {
          text = 'Помещения этажа можно найти по фото плана эвакуации или техпаспорта.';
        }
        const label = blankLast ? 'Найти помещения по плану' : 'Добавить этаж по плану';
        return { text: text, label: label };
      },
      bpFont: function () { return this.bp ? Math.max(12, Math.round(this.bp.w / 85)) : 12; },
      bpOn: function () { return this.bp && this.bp.rooms ? this.bp.rooms.filter(function (r) { return r.on; }) : []; },
      bpArea: function () { return Math.round(this.bpOn.reduce(function (s, r) { return s + r.area * 10; }, 0)) / 10; },
      bpOcrText: function () {
        const bp = this.bp;
        if (!bp || !bp.rooms) return '';
        if (bp.ocrText) return bp.ocrText;
        if (bp.ocrBusy) return 'Чтение надписей…';
        return '';
      },
      bpReady: function () {
        const bp = this.bp;
        if (!bp || !bp.img) return false;
        const len = toNum(bp.lenM), area = toNum(bp.areaM2), n = bp.pts.length;
        return (n === 2 && len > 0) || area > 0 || (n === 0 && !(len > 0));
      },
      // Что сделать дальше, чтобы задать масштаб: длину можно вписать до того, как отмечены точки.
      bpScaleHint: function () {
        const bp = this.bp, len = toNum(bp.lenM), n = bp.pts.length;
        if (n === 1) return 'Теперь нажмите на второй конец отрезка.';
        if (len > 0 && n < 2) return 'Нажмите на плане на начало и конец отрезка длиной ' + E.fmt(len) + ' м: на стену или линейку, длина которой известна.';
        if (n === 2 && len > 0) return 'Если известна площадь этажа по техпаспорту, впишите и её: найденная площадь будет сверена с ней.';
        if (n === 2 && !(len > 0) && !(toNum(bp.areaM2) > 0)) return 'Впишите длину отмеченного отрезка в метрах.';
        return 'Отметьте отрезок известной длины, впишите площадь этажа или запустите поиск по подписанным площадям: масштаб найдётся по ним.';
      },
      // Сверка найденной площади с площадью этажа по техпаспорту (когда масштаб задан отрезком).
      bpAreaCheck: function () {
        const bp = this.bp;
        if (!bp || !bp.rooms || !(bp.areaCheck > 0)) return '';
        const chk = V.checkFloorArea(this.bpArea, bp.areaCheck);
        if (!chk || (!chk.low && !chk.high)) return '';
        const found = E.fmt(this.bpArea) + '\u00a0м²';
        const floor = E.fmt(bp.areaCheck) + '\u00a0м²';
        const pct = Math.round(chk.ratio * 100);
        if (chk.low) {
          return 'Найдено ' + found + ' из ' + floor + ' площади этажа (' + pct + ' %): часть помещений не найдена или найдена меньше настоящей. Добавьте недостающие помещения на этаже вручную или проверьте длину отрезка.';
        }
        return 'Найдено ' + found + ' при площади этажа ' + floor + ' (' + pct + ' %): проверьте длину отрезка и снимите галочки с лишних областей.';
      },
      // Похоже на другие единицы: длина в миллиметрах или сантиметрах, площадь в см².
      bpUnits: function () {
        const bp = this.bp, len = toNum(bp.lenM), self = this;
        if (len > 300) {
          const m = len >= 3000 ? len / 1000 : len / 100, unit = len >= 3000 ? 'миллиметрах' : 'сантиметрах';
          return { text: 'Отрезок длиннее 300 м. Если длина в ' + unit + ', это ' + E.fmt(m) + ' м.', label: 'Исправить на ' + E.fmt(m) + ' м', fix: function () { self.bp.lenM = String(m); } };
        }
        return null;
      },
      planModes: function () { return PLAN_MODES; },
      allSigns: function () { return S.MARKABLE; },
      // Справочник норм: документы и пункты, где встречается текст поиска.
      libraryDocs: function () {
        const q = this.library ? this.library.q.toLowerCase().replace(/ё/g, 'е') : '';
        if (!q) return LIB;
        function has(s) { return String(s).toLowerCase().replace(/ё/g, 'е').indexOf(q) >= 0; }
        return LIB.map(function (d) {
          const head = has(d.title) || has(d.short);
          const items = d.items.filter(function (it) {
            return head || has(it.ref) || (it.text || []).some(has) || (it.rows || []).some(function (r) { return r.some(has); }) || (it.why && has(it.why));
          });
          return items.length ? Object.assign({}, d, { items: items }) : null;
        }).filter(Boolean);
      },
      // Подсказка, как установить приложение, если браузер не предлагает кнопку (iPhone, iPad).
      installHint: function () {
        if (PF.kind !== 'web' || this.installable || PF.standalone()) return '';
        if (PF.ios) return 'На iPhone и iPad: откройте сайт в Safari, нажмите «Поделиться» и выберите «На экран «Домой»».';
        return '';
      },
      appNote: function () {
        const v = PF.version ? 'Версия ' + PF.version + '. ' : '';
        const parts = [];
        if (PF.kind === 'web') {
          if (this.swReady) parts.push(PF.standalone() ? 'Установлено на устройство и работает без сети.' : 'Сохранено в браузере и работает без сети.');
          if (this.persisted) parts.push('Данные защищены от автоматической очистки.');
        }
        if (this.storageUsed) parts.push('Занято: ' + this.storageUsed + '.');
        if (PF.kind !== 'web') return parts.length ? v + parts.join(' ') : v.trim();
        return parts.length ? v + parts.join(' ') : '';
      },
      // Исходные данные для расчёта и схемы. Если имя помещения не введено, оно называется по назначению.
      input: function () {
        const floors = this.floors.map(function (f) {
          return Object.assign({}, f, {
            rooms: f.rooms.map(function (r) { return Object.assign({}, r, { fallbackName: P.shortName(r.purpose) }); })
          });
        });
        return { building: this.building, floors: floors };
      },
      result: function () { return E.calculate(this.input, this.options); },
      // Схемы этажей с отмеченными огнетушителями и перечень нарушений.
      audit: function () { return PL.audit(this.input, this.result); },
      // Что показывает схема каждого этажа: отмеченное («как есть») или расстановку по расчёту.
      scenes: function () {
        const map = {}, self = this;
        this.audit.floors.forEach(function (fa, i) {
          const floor = self.floors[i];
          const want = floor && floor.plan.open && floor.plan.view === 'want';
          map[fa.id] = want ? PL.wantScene(fa.rects, self.result.floors[i], floor.plan.ext) : fa;
        });
        return map;
      },
      planFloors: function () { return this.result.floors.filter(function (f) { return f.fromPlan; }).length; },
      verdictBad: function () { return !!this.result.check && (!this.result.check.ok || this.audit.status === 'bad'); },
      verdictText: function () {
        const c = this.result.check;
        if (!c) return '';
        return c.ok && this.audit.status === 'bad' ? 'Количество достаточное, но есть нарушения по размещению.' : c.text;
      },
      checkFloors: function () { return this.result.floors.filter(function (f) { return f.units.length; }); },
      extTotal: function () { return this.result.summary.portable + this.result.summary.wheeled; },
      pilotManualValue: function () {
        const p = this.current && this.current.pilot;
        return p && p.manualCount !== '' && p.manualCount !== undefined && p.manualCount !== null ? p.manualCount : '';
      },
      methodology: function () { return E.methodology(this.options, this.building); },
      kindHint: function () {
        return this.building.kind === 'public'
          ? 'В общественном здании на каждом этаже нужно не менее двух огнетушителей (п. 5), а до огнетушителя должно быть не более 20 м (п. 4)'
          : 'В производственном и складском здании норма зависит от категории помещения (А–Д) и класса пожара, до огнетушителя не более 30, 40 или 70 м (п. 4)' +
            (this.options.floorMinAll ? '; на каждом этаже считается не менее двух огнетушителей' : '');
      },
      totalsLine: function () {
        if (!this.result.totals.length) return 'нет данных';
        return this.result.totals.map(function (t) { return t.count + ' × ' + t.code + (t.charge === 'D' ? ' (D)' : ''); }).join(', ');
      },
      summaryLine: function () {
        const s = this.result.summary;
        const parts = [s.portable + ' ' + E.plural(s.portable, 'переносной', 'переносных', 'переносных')];
        if (s.wheeled) parts.push(s.wheeled + ' ' + E.plural(s.wheeled, 'передвижной', 'передвижных', 'передвижных'));
        if (s.shields) parts.push(s.shields + ' ' + E.plural(s.shields, 'пожарный щит', 'пожарных щита', 'пожарных щитов'));
        parts.push(s.rooms + ' ' + E.plural(s.rooms, 'помещение', 'помещения', 'помещений'));
        parts.push(E.fmt(s.area) + ' м²');
        parts.push(s.floors + ' ' + E.plural(s.floors, 'этаж', 'этажа', 'этажей'));
        return parts.join(', ');
      }
    },
    watch: {
      objects: { deep: true, handler: function () { this.save(); } },
      options: { deep: true, handler: function () { this.save(); } },
      ui: { deep: true, handler: function () { this.save(); } },
      currentId: function () { this.save(); },
      menuOpen: function (open) { if (open) this.refreshStorage(); },
      tab: function (value) {
        window.scrollTo(0, 0);
        if (value === 'result') ensurePdf().catch(function () { /* сообщим при скачивании */ });
      }
    },
    methods: {
      fmt: E.fmt,
      plural: E.plural,
      lineTitle: E.lineTitle,
      shortName: P.shortName,
      go: function (tab) { this.tab = tab === 'result' ? 'result' : 'input'; },

      // ----- уведомления и отмена -----
      // undoFn: действие кнопки в сообщении, label: её надпись (по умолчанию «Отменить»).
      say: function (text, undoFn, label, duration) {
        const self = this;
        // Сообщение о запасном режиме хранилища первые 10 с не заменяется другими.
        if (this._pinnedUntil && Date.now() < this._pinnedUntil && text !== this._pinnedText) return;
        this.notice = text;
        this.undoFn = undoFn || null;
        this.undoLabel = label || 'Отменить';
        clearTimeout(this._noticeTimer);
        this._noticeTimer = setTimeout(function () { self.notice = ''; self.undoFn = null; }, duration || (undoFn ? 8000 : 3500));
      },
      undo: function () {
        const fn = this.undoFn;
        this.notice = '';
        this.undoFn = null;
        clearTimeout(this._noticeTimer);
        if (fn) fn();
      },
      storeState: function () {
        return { objects: this.objects, currentId: this.current.id, options: this.options, ui: this.ui };
      },
      save: function () {
        const self = this;
        store.scheduleSave(function () { return self.storeState(); });
      },
      // Запись сразу: при сворачивании и закрытии приложения отложенная запись может не успеть.
      saveNow: function () {
        const self = this;
        return store.flush(function () { return self.storeState(); }).catch(function () { /* сообщение об ошибке уже выставлено */ });
      },
      // Картинки планов, на которые не ссылается ни один этаж (объект или этаж удалён, план заменён).
      // Список нужных картинок собирается в момент удаления, а картинки этого сеанса (применённые
      // и открытые планы, bpImages) не трогаются: план, применённый во время очистки, не теряется.
      cleanImages: function () {
        const self = this;
        // Сначала ссылки из всех объектов IndexedDB (другая вкладка могла добавить свои);
        // после сбоя чтения или восстановления из .bad очистка не выполняется.
        store.storedImageKeys().then(function (stored) {
          return store.imageKeys().then(function (keys) { return { keys: keys, stored: stored }; });
        }).then(function (r) {
          const keys = r.keys;
          const used = {};
          r.stored.forEach(function (k) { used[k] = true; });
          self.objects.forEach(function (o) { o.floors.forEach(function (f) { if (f.blueprint && f.blueprint.img) used[f.blueprint.img] = true; }); });
          Object.keys(self.bpImages).forEach(function (k) { used[k] = true; });
          keys.forEach(function (k) { if (!used[k]) store.deleteImage(k).catch(function () { /* удалится в следующий раз */ }); });
        }).catch(function () { /* хранилище картинок недоступно */ });
      },

      // ----- объекты -----
      isBlank: function (o) {
        if (o.building.name) return false;
        return !o.floors.some(function (f) { return f.rooms.some(function (r) { return r.name || toNum(r.area); }); });
      },
      select: function (id) {
        this.currentId = id;
        this.open = {};
        this.menuOpen = false;
        this.openFirstRoomIfBlank();
        this.pilotRefreshBaseline();
        if (this.options.pilotMode) this.pilotMarkStarted();
      },
      // На телефоне строки свёрнуты; в пустом расчёте первая строка сразу раскрыта для ввода.
      openFirstRoomIfBlank: function () {
        const first = this.floors[0] && this.floors[0].rooms[0];
        this.openRoom = first && this.isBlank(this.current) ? first.id : '';
      },
      objectName: function (o) { return o.building.name || 'Без названия'; },
      objectMeta: function (o) {
        let rooms = 0;
        o.floors.forEach(function (f) { f.rooms.forEach(function (r) { if (toNum(r.area) || r.t5) rooms += Math.max(1, Math.round(toNum(r.count)) || 1); }); });
        return rooms + ' ' + E.plural(rooms, 'помещение', 'помещения', 'помещений') + ', ' + R.formatDate(o.building.date);
      },
      newObject: function () {
        this.menuOpen = false;
        if (this.isBlank(this.current)) {
          this.go('input');
          this.say('Объект пуст: добавьте помещения или снимите план этажа');
        } else {
          const o = blankObject(this.building.inspector);
          this.objects.unshift(o);
          this.select(o.id);
          this.go('input');
        }
        this.focusTitle();
      },
      openObject: function (id) {
        this.select(id);
        this.go('input');
      },
      removeObject: function (id) {
        const self = this;
        const index = this.objects.map(function (o) { return o.id; }).indexOf(id);
        if (index < 0) return;
        const removed = this.objects.splice(index, 1)[0];
        const wasCurrent = this.currentId === id;
        if (!this.objects.length) this.objects.push(blankObject(removed.building.inspector));
        if (wasCurrent) this.select(this.objects[Math.min(index, this.objects.length - 1)].id);
        this.menuOpen = true;
        this.say('Объект «' + this.objectName(removed) + '» удалён', function () {
          self.objects.splice(Math.min(index, self.objects.length), 0, removed);
          if (wasCurrent) self.select(removed.id);
        });
      },
      loadExample: function (key) {
        const existing = this.objects.filter(function (o) { return o.example === key; })[0];
        if (existing) {
          this.select(existing.id);
        } else {
          const o = adoptObject(P.EXAMPLES[key].build());
          o.example = key;
          o.building.inspector = this.building.inspector;
          // пустой текущий расчёт заменяется примером, чтобы не копить пустые объекты
          if (this.isBlank(this.current)) this.objects.splice(this.objects.indexOf(this.current), 1, o);
          else this.objects.unshift(o);
          this.select(o.id);
        }
        this.go('input');
        this.say('Открыт пример: ' + P.EXAMPLES[key].title);
      },
      focusTitle: function () {
        this.$nextTick(function () {
          const el = document.querySelector('.title');
          if (el && window.matchMedia('(min-width: 761px)').matches) el.focus();
        });
      },

      // ----- журнал пилота -----
      pilotRefreshBaseline: function () {
        this._pilotBaseline = PT.snapshotPlanRooms(this.current);
      },
      pilotMarkStarted: function () {
        if (!this.options.pilotMode) return;
        this.current.pilot = PT.markStarted(this.current.pilot, new Date());
      },
      pilotMarkFirstRoom: function () {
        if (!this.options.pilotMode) return;
        this.current.pilot = PT.markFirstRoom(this.current.pilot, new Date());
      },
      pilotCheckRoomEdit: function (room) {
        if (!this.options.pilotMode || !room || room.bp === undefined || room.bp === null) return;
        const base = this._pilotBaseline || (this._pilotBaseline = PT.snapshotPlanRooms(this.current));
        const res = PT.detectPlanRoomEdit(this.current.pilot, room, base);
        if (res.edited) {
          this.current.pilot = res.pilot;
          if (base[room.id]) base[room.id].counted = true;
          else base[room.id] = { area: String(room.area || ''), purpose: room.purpose || '', counted: true };
        }
      },
      onPilotToggle: function () {
        this.pilotRefreshBaseline();
        if (this.options.pilotMode) this.pilotMarkStarted();
      },
      onRoomAreaInput: function (room) {
        if (this.options.pilotMode && toNum(room.area)) this.pilotMarkFirstRoom();
      },
      onRoomAreaChange: function (room) {
        if (!this.options.pilotMode) return;
        if (toNum(room.area)) this.pilotMarkFirstRoom();
        this.pilotCheckRoomEdit(room);
      },
      setPilotManual: function (val) {
        this.current.pilot = PT.setManualCount(this.current.pilot, val, new Date());
      },
      savePilotCsv: function () {
        const self = this, now = new Date();
        const name = PT.fileName(now);
        const csv = PT.toCsv(this.objects, { calcOptions: this.options, appVersion: PF.version });
        this.menuOpen = false;
        return PF.saveFile(name, PT.toBase64(csv), 'text/csv;charset=utf-8').then(function (r) {
          if (r && r.how === 'share') self.say(r.cancelled ? 'Журнал пилота готов: ' + name : 'Журнал пилота сохранён: ' + name);
          else if (r && r.how === 'dialog') {
            if (r.cancelled) self.say('Журнал пилота не сохранён');
            else self.say('Журнал пилота сохранён: ' + r.path);
          } else self.say('Журнал пилота сохранён: ' + name);
        }).catch(function (e) {
          self.say('Не удалось сохранить журнал пилота: ' + (e && e.message ? e.message : e));
        });
      },

      // ----- этажи и помещения -----
      addFloor: function () {
        const f = newFloor(this.nextFloorNumber(), this.kind.purpose);
        if (this.floors[0] && this.floors[0].plan) f.plan.color = this.floors[0].plan.color !== false;
        this.floors.push(f);
      },
      nextFloorNumber: function () {
        let max = 0;
        this.floors.forEach(function (f) { const m = /^(\d+)/.exec(f.name || ''); if (m) max = Math.max(max, parseInt(m[1], 10)); });
        return Math.max(max, this.floors.length) + 1;
      },
      removeFloor: function (i) {
        const floors = this.floors;
        if (floors.length <= 1) return;
        const removed = floors.splice(i, 1)[0];
        this.say('Этаж «' + removed.name + '» удалён', function () { floors.splice(Math.min(i, floors.length), 0, removed); });
      },
      duplicateFloor: function (i) {
        const copy = clone(this.floors[i]);
        const m = /^(\d+)(.*)$/.exec(copy.name || '');
        const idMap = {};
        copy.id = uid('f');
        copy.name = m ? this.nextFloorNumber() + m[2] : (copy.name || 'Этаж') + ' (копия)';
        copy.installedOP = '';
        copy.installedOU = '';
        copy.rooms.forEach(function (r) { const id = uid('r'); idMap[r.id] = id; r.id = id; });
        // расположение помещений копируется, отметки огнетушителей — нет: факт у каждого этажа свой
        copy.plan = adoptPlan({ open: copy.plan && copy.plan.open, color: copy.plan ? copy.plan.color : true, pos: copy.plan && copy.plan.pos }, idMap);
        // копия с номером следующего этажа встаёт в конец, чтобы этажи шли по порядку
        this.floors.splice(m ? this.floors.length : i + 1, 0, copy);
        this.say('Этаж скопирован: ' + copy.name);
      },
      // Добавляет помещение (в конец или после строки index) и ставит курсор в нужное поле.
      addRoom: function (floor, purpose, index, focusField) {
        const room = newRoom(purpose || this.kind.purpose);
        if (index === undefined || index === null) floor.rooms.push(room);
        else floor.rooms.splice(index + 1, 0, room);
        this.openRoom = room.id;
        this.pilotMarkFirstRoom();
        this.focusRoom(room.id, focusField || 'area');
        return room;
      },
      // Enter в площади или количестве: следующая строка того же назначения.
      // Если инспектор называет помещения, курсор встаёт в имя, иначе сразу в площадь.
      addAfter: function (floor, ri) {
        const cur = floor.rooms[ri];
        this.addRoom(floor, cur.purpose, ri, cur.name ? 'name' : 'area');
      },
      focusRoom: function (id, field) {
        this.$nextTick(function () {
          const row = document.querySelector('[data-room="' + id + '"]');
          const el = row && (row.querySelector('.f-' + field + ' input:not(:disabled)') || row.querySelector('.f-name input'));
          if (el) el.focus();
        });
      },
      removeRoom: function (floor, i) {
        const removed = floor.rooms.splice(i, 1)[0];
        this.say('Помещение «' + (removed.name || P.shortName(removed.purpose)) + '» удалено', function () {
          floor.rooms.splice(Math.min(i, floor.rooms.length), 0, removed);
        });
      },
      duplicateRoom: function (floor, i) {
        const copy = clone(floor.rooms[i]);
        copy.id = uid('r');
        delete copy.bp; // контур на плане один — у копии его нет
        floor.rooms.splice(i + 1, 0, copy);
        this.openRoom = copy.id;
      },
      // Назначение, выбранное из списка, по имени помещения больше не меняется.
      onPurpose: function (room) {
        P.applyPurpose(room, room.purpose);
        room.purposeSet = true;
        if (!this.needsArea(room)) this.pilotMarkFirstRoom();
        this.pilotCheckRoomEdit(room);
      },
      // Назначение по имени: «Серверная» становится серверной (углекислотный огнетушитель),
      // если назначение не выбрано из списка вручную. Изменение можно отменить.
      onName: function (room) {
        if (room.purposeSet || room.t5) return;
        const guess = P.guessPurpose(room.name);
        if (!guess || guess === room.purpose) return;
        const before = { purpose: room.purpose, t5: room.t5, t5Alt: room.t5Alt, category: room.category,
          classes: room.classes.slice(), sensitive: room.sensitive, forceType: room.forceType };
        P.applyPurpose(room, guess);
        this.pilotCheckRoomEdit(room);
        this.say('Назначение помещения «' + room.name + '»: ' + P.BY_ID[guess].label, function () {
          Object.assign(room, before);
          room.purposeSet = true;
        });
      },
      toggleClass: function (room, k) {
        const i = room.classes.indexOf(k);
        if (i >= 0) room.classes.splice(i, 1); else room.classes.push(k);
        room.forceType = '';
      },
      needsArea: function (room) {
        if (!room.t5) return true;
        const basis = N.TABLE5[room.t5].basis;
        return basis === 'per100' || basis === 'upTo100';
      },
      // Площадь подсвечивается, когда строку уже заполняли или пошли дальше, а площадь не ввели.
      areaMissing: function (floor, room, ri) {
        if (!this.needsArea(room) || toNum(room.area)) return false;
        return !!room.name || ri < floor.rooms.length - 1 || toNum(room.count) > 1;
      },
      normSummary: function (room) {
        const parts = [];
        if (room.t5) parts.push('табл. 5');
        else {
          if (this.building.kind === 'public') parts.push(room.category === 'PUB' ? 'Общественное' : N.CATEGORIES[room.category].label);
          parts.push(room.classes.length ? room.classes.slice().sort().join(', ') : 'класс не выбран');
          if (room.sensitive) parts.push('электроника');
          if (toNum(room.length) && toNum(room.width)) parts.push(E.fmt(room.length) + ' × ' + E.fmt(room.width) + ' м');
        }
        if (room.autoSuppression && !this.building.autoSuppressionAll) parts.push('АУПТ');
        return parts.join('; ');
      },
      roomMeta: function (room) {
        const parts = [];
        if (this.needsArea(room)) parts.push(toNum(room.area) ? E.fmt(room.area) + ' м²' : 'нет площади');
        if (toNum(room.count) > 1) parts.push('× ' + Math.round(toNum(room.count)));
        return parts.join(' ');
      },
      // Площадь подставляется по размерам, пока её не ввели вручную.
      onDims: function (room) {
        const L = toNum(room.length), W = toNum(room.width);
        if (!(L && W)) return;
        const area = Math.round(L * W * 100) / 100;
        if (!toNum(room.area) || toNum(room.area) === room.autoArea) {
          room.area = area;
          room.autoArea = area;
          this.pilotMarkFirstRoom();
          this.pilotCheckRoomEdit(room);
        }
      },
      // Замер шагами: шаги переводятся в метры по длине шага.
      onSteps: function (room) {
        const step = toNum(this.ui.step) || DEFAULT_STEP;
        if (toNum(room.stepsL)) room.length = Math.round(toNum(room.stepsL) * step * 10) / 10;
        if (toNum(room.stepsW)) room.width = Math.round(toNum(room.stepsW) * step * 10) / 10;
        this.onDims(room);
      },
      dimsMismatch: function (room) {
        const L = toNum(room.length), W = toNum(room.width), S = toNum(room.area);
        if (!(L && W && S) || room.bp) return ''; // у помещения с плана длина и ширина — по рамке контура
        if (!(L && W && S)) return '';
        return Math.abs(L * W - S) / S > 0.1 ? E.fmt(L * W) : '';
      },
      countOf: function (room) { return Math.max(1, Math.round(toNum(room.count)) || 1); },
      floorArea: function (floor) {
        const self = this;
        return floor.rooms.reduce(function (s, r) { return s + toNum(r.area) * self.countOf(r); }, 0);
      },
      floorRooms: function (floor) {
        const self = this;
        return floor.rooms.reduce(function (s, r) { return s + self.countOf(r); }, 0);
      },
      floorById: function (id) {
        return this.floors.filter(function (f) { return f.id === id; })[0] || {};
      },
      resultFloor: function (id) {
        return this.result.floors.filter(function (f) { return f.id === id; })[0] || null;
      },
      floorNeed: function (id) {
        const f = this.resultFloor(id);
        if (!f || !f.units.length) return '';
        const sum = {}, order = [];
        f.units.forEach(function (u) {
          u.lines.forEach(function (l) {
            if (sum[l.code] === undefined) { sum[l.code] = 0; order.push(l.code); }
            sum[l.code] += l.count;
          });
        });
        return order.length ? order.map(function (c) { return sum[c] + ' × ' + c; }).join(', ') : 'не требуется';
      },

      // ----- результат -----
      floorSummary: function (f) {
        const p = f.portable, n = p.powder + p.co2 + p.other;
        const parts = [n + ' ' + E.plural(n, 'переносной', 'переносных', 'переносных')];
        if (f.wheeled) parts.push(f.wheeled + ' ' + E.plural(f.wheeled, 'передвижной', 'передвижных', 'передвижных'));
        return parts.join(', ');
      },
      unitMeta: function (u) {
        if (u.kind === 'floorMin') {
          return u.byRules ? 'п. 5: не менее двух огнетушителей на этаже общественного здания' : 'не менее двух огнетушителей на этаже (параметр расчёта)';
        }
        const parts = [];
        if (u.pooled) parts.push(u.roomCount + ' ' + E.plural(u.roomCount, 'помещение', 'помещения', 'помещений'));
        if (u.areaLabel) parts.push(u.areaLabel + ' м²');
        if (u.kind === 'table5') parts.push('табл. 5');
        else if (u.kind === 'exempt') parts.push('категория Д, менее 100 м²');
        else {
          parts.push(u.category === 'PUB' ? 'общественное' : 'категория ' + u.categoryLabel);
          parts.push((u.classes.length > 1 ? 'классы ' : 'класс ') + u.classes.join(', '));
        }
        return parts.join('; ');
      },
      // Строка нормативной таблицы: подпись и оформление ячеек.
      matrixMixed: function (u) {
        const rows = u.matrix.rows;
        return rows.some(function (r) { return r.fallback || r.area !== rows[0].area; });
      },
      matrixCaption: function (u) {
        if (this.matrixMixed(u)) return 'Табл. 1: число огнетушителей на предельную площадь';
        return 'Табл. 1: ' + u.matrix.rows[0].rowTitle + ', на ' + u.matrix.rows[0].area + ' м²';
      },
      cellClass: function (c) {
        if (c.chosen) return 'on';
        if (c.mark === '-') return 'no';
        return c.mark === '++' ? 'rec' : 'ok';
      },
      toggle: function (id) { this.open[id] = !this.open[id]; },
      floorOpen: function (f) {
        const open = this.open;
        return f.units.length > 0 && f.units.every(function (u) { return open[u.id]; });
      },
      toggleFloor: function (f) {
        const value = !this.floorOpen(f), open = this.open;
        f.units.forEach(function (u) { open[u.id] = value; });
      },
      findRoom: function (id) {
        for (let i = 0; i < this.floors.length; i++) {
          for (let j = 0; j < this.floors[i].rooms.length; j++) {
            if (this.floors[i].rooms[j].id === id) return this.floors[i].rooms[j];
          }
        }
        return null;
      },
      isForced: function (u) { return u.lines.some(function (l) { return l.forced; }); },
      force: function (u, typeId) {
        const self = this;
        u.rooms.forEach(function (r) { const room = self.findRoom(r.id); if (room) room.forceType = typeId; });
      },
      swapT5: function (u) {
        const room = this.findRoom(u.rooms[0].id);
        if (room) room.t5Alt = room.t5Alt ? 0 : 1;
      },

      // ----- схема этажа -----
      sceneOf: function (floor) { return this.scenes[floor.id] || EMPTY_SCENE; },
      factOf: function (floor) {
        return this.audit.floors.filter(function (f) { return f.id === floor.id; })[0] || EMPTY_SCENE;
      },
      // «По нормам» ничего не отмечают — только двигают помещения.
      modeOf: function (floor) { return floor.plan.view === 'want' ? 'move' : this.planMode; },
      // Пока что-то тащат, поле зрения не пересчитывается — иначе схема уезжает из-под пальца.
      viewOf: function (floor) {
        const d = this.drag;
        return d && d.floorId === floor.id ? d.view : PL.view(this.sceneOf(floor).box);
      },
      viewBox: function (floor) { const v = this.viewOf(floor); return [v.x, v.y, v.w, v.h].join(' '); },
      viewRatio: function (floor) { const v = this.viewOf(floor); return v.w + ' / ' + v.h; },
      // Сколько метров схемы занимают n пикселей экрана: метки и подписи не зависят от масштаба.
      px: function (floor, n) {
        const v = this.viewOf(floor), s = this.planSize[floor.id];
        const scale = s && s[0] > 0 && s[1] > 0 ? Math.min(s[0] / v.w, s[1] / v.h) : 600 / v.w;
        return Math.round(n / scale * 1000) / 1000;
      },
      measurePlans: function () {
        const size = {}, old = this.planSize;
        let changed = false;
        Array.prototype.forEach.call(document.querySelectorAll('.plan__svg'), function (el) {
          const id = el.getAttribute('data-floor'), box = el.getBoundingClientRect();
          size[id] = [Math.round(box.width), Math.round(box.height)];
          if (!old[id] || old[id][0] !== size[id][0] || old[id][1] !== size[id][1]) changed = true;
        });
        if (changed || Object.keys(size).length !== Object.keys(old).length) this.planSize = size;
      },
      // Места дальше нормы. Пока ничего не отмечено, красным ничего не закрашивается.
      planGaps: function (floor) { return PL.gaps(this.sceneOf(floor)); },
      onPlanColor: function (val) {
        const v = val !== false;
        this.floors.forEach(function (f) { if (f.plan) f.plan.color = v; });
      },
      roomStyle: function (floor, r) {
        if (!floor.plan || floor.plan.color === false || r.sensitive || !r.color) return null;
        return { fill: r.color };
      },
      planLabels: function (floor) {
        const base = this.px(floor, 11), minSize = this.px(floor, 4.5), pad = this.px(floor, 5), out = [];
        this.sceneOf(floor).rects.forEach(function (r, idx) {
          const no = String(r.no || (idx + 1));
          const area = E.fmt(r.area) + '\u00a0м²';
          const cols = Math.max(no.length, area.length) * 0.52;
          const availW = r.poly ? r.w * 0.92 : r.w - 2 * pad;
          const availH = r.poly ? r.h * 0.92 : r.h - 2 * pad;
          const size = Math.round(Math.min(base, availW / cols, availH / 2.05) * 1000) / 1000;
          if (size < minSize) return;
          const dy = Math.round(size * 1.15 * 1000) / 1000;
          // помещение с плана подписывается в самой просторной точке, остальные в левом верхнем углу
          if (r.poly) out.push({ key: r.key, x: r.lx, y: Math.round((r.ly - size * 0.25) * 1000) / 1000, size: size, dy: dy, no: no, area: area, anchor: 'middle' });
          else out.push({ key: r.key, x: r.x + pad, y: Math.round((r.y + pad + size * 0.85) * 1000) / 1000, size: size, dy: dy, no: no, area: area, anchor: 'start' });
        });
        return out;
      },
      polyPts: function (poly) { return poly.map(function (p) { return p[0] + ',' + p[1]; }).join(' '); },
      isSensitive: function (purpose) { return !!(P.BY_ID[purpose] && P.BY_ID[purpose].sensitive); },
      // Картинка плана под схемой этажа (читается из хранилища при первом показе).
      bgOf: function (floor) {
        const bp = PL.blueprintOf(floor);
        if (!bp || !bp.img) return null;
        const src = this.bpImages[bp.img], self = this;
        if (src === undefined) {
          this._bgLoading = this._bgLoading || {};
          if (!this._bgLoading[bp.img]) {
            this._bgLoading[bp.img] = true;
            store.getImage(bp.img).then(function (v) { self.bpImages[bp.img] = v || ''; }, function () { self.bpImages[bp.img] = ''; });
          }
          return null;
        }
        return src ? { src: src, w: bp.w / bp.scale, h: bp.h / bp.scale } : null;
      },
      planStat: function (floor) {
        const fa = this.factOf(floor);
        if (!fa.hasMarks) return '';
        const n = PL.tally(fa);
        const items = S.ORDER.filter(function (t) { return n.items[t]; }).map(function (t) { return S.ITEMS[t].short + ' ' + n.items[t]; });
        return 'Отмечено: ОП ' + n.op + ', ОУ ' + n.ou + (n.other ? ', других ' + n.other : '') + (items.length ? ', ' + items.join(', ') : '') +
          (fa.marked ? '. ' + (fa.cover.bad > 0 ? 'Дальше нормы ' + Math.max(1, Math.round(fa.cover.share * 100)) + ' % площади' : 'Расстояние в норме') : '');
      },
      // Отметки для рисования: огнетушители поверх остальных знаков.
      sceneMarks: function (floor) {
        const ext = this.sceneOf(floor).ext;
        return ext.filter(function (e) { return !e.isExt; }).concat(ext.filter(function (e) { return e.isExt; }));
      },
      extMarks: function (floor) { return this.sceneOf(floor).ext.filter(function (e) { return e.isExt; }); },
      legendOf: function (floor) { return PL.kindsOf([this.sceneOf(floor)]); },
      badgeOf: function (t) { return S.item(t).badge || ''; },
      itemName: function (t) { return S.item(t).name + (S.item(t).badge ? ' (' + S.item(t).badge + ')' : ''); },
      signName: function (t) { return 'Знак ' + S.SIGN_NAMES[S.item(t).sign]; },
      signIcon: function (t, size) { return S.icon(t, size || 18, UI_FONT); },
      // Значок в итоге: знак огнетушителя с буквой типа, у пожарного щита — знак F06.
      totalIcon: function (t) {
        if (t.kind === 'shield') return S.icon('post', 16, UI_FONT);
        const type = t.agent === 'powder' ? 'op' : (t.agent === 'co2' ? 'ou' : 'x');
        return S.icon(type, 16, UI_FONT, type === 'x');
      },
      planLegendNote: function (floor) {
        const sc = this.sceneOf(floor);
        const parts = [];
        if (sc.limits && this.extMarks(floor).length) parts.push('круг: ' + sc.limits + ' по прямой, красным дальше нормы');
        if (sc.rects.some(function (r) { return r.approx; })) parts.push('пунктир: условная форма без размеров');
        if (this.factOf(floor).skipped) parts.push('показаны первые ' + PL.MAX_RECTS + ' помещений');
        if (!parts.length) return '';
        const text = parts.join('; ') + '.';
        return text.charAt(0).toUpperCase() + text.slice(1);
      },
      planHint: function (floor) {
        const sc = this.sceneOf(floor);
        if (floor.plan.view === 'want') {
          // выходы, краны и прочие отмеченные предметы видны и здесь, но огнетушителями не считаются
          const exts = sc.ext.filter(function (e) { return e.isExt; });
          const extra = exts.filter(function (e) { return e.extra; }).length;
          const fr = this.resultFloor(floor.id);
          return 'Расстановка по расчёту: ' + exts.length + ' ' + E.plural(exts.length, 'огнетушитель', 'огнетушителя', 'огнетушителей') +
            (extra ? ', из них ' + extra + ' по расстоянию (п. 4)' : '') +
            (fr && fr.wheeled ? '; передвижные (' + fr.wheeled + ') не показаны' : '') + '.';
        }
        if (this.planMode === 'move') {
          return floor.blueprint
            ? 'Перетащите отметки на нужные места.'
            : 'Перетащите помещения и отметки так, как они стоят на этаже.';
        }
        return 'Нажмите на помещение, чтобы поставить значок, или на значок, чтобы убрать его.';
      },
      extTitle: function (e) {
        return (e.code || S.item(e.t).name) + ', ' + e.rect.name;
      },
      // Точка нажатия в метрах схемы.
      planPoint: function (svg, ev) {
        const m = svg.getScreenCTM && svg.getScreenCTM();
        if (!m) return null;
        const pt = svg.createSVGPoint();
        pt.x = ev.clientX;
        pt.y = ev.clientY;
        const p = pt.matrixTransform(m.inverse());
        return { x: p.x, y: p.y };
      },
      planClick: function (floor, ev) {
        if (this._dragged) return;
        if (floor.plan.view !== 'fact') { this.say('Это расстановка по расчёту. Огнетушители отмечаются в режиме «Как есть»'); return; }
        if (this.planMode === 'move') return;
        const mark = ev.target.closest ? ev.target.closest('[data-ext]') : null;
        if (mark) { this.removeExt(floor, mark.getAttribute('data-ext')); return; }
        const p = this.planPoint(ev.currentTarget, ev);
        const rect = p && PL.at(this.sceneOf(floor).rects, p.x, p.y);
        if (!rect) { this.say('Нажмите внутри помещения'); return; }
        floor.plan.ext.push({ id: uid('e'), k: rect.key, u: unit((p.x - rect.x) / rect.w), v: unit((p.y - rect.y) / rect.h), t: S.typeOf(this.planMode), code: '' });
        if (this.planMode === 'op' && rect.sensitive) this.say('«' + rect.name + '»: порошковый огнетушитель в помещении с электроникой. Рекомендуется углекислотный (п. 9)');
      },
      removeExt: function (floor, id) {
        const list = floor.plan.ext;
        const i = list.map(function (e) { return e.id; }).indexOf(id);
        if (i < 0) return;
        const removed = list.splice(i, 1)[0];
        this.say((S.isExt(removed.t) ? 'Огнетушитель' : S.item(removed.t).short) + ' убран со схемы', function () { list.splice(Math.min(i, list.length), 0, removed); });
      },
      clearExt: function (floor) {
        const plan = floor.plan, prev = plan.ext;
        plan.ext = [];
        this.say('Отметки убраны', function () { plan.ext = prev; });
      },
      resetLayout: function (floor) {
        const plan = floor.plan, prev = plan.pos;
        plan.pos = null;
        this.say('Помещения расставлены заново', function () { plan.pos = prev; });
      },
      planDown: function (floor, ev) {
        if (this.modeOf(floor) !== 'move') return;
        const svg = ev.currentTarget, p = this.planPoint(svg, ev), sc = this.sceneOf(floor);
        if (!p) return;
        const mark = floor.plan.view === 'fact' && ev.target.closest ? ev.target.closest('[data-ext]') : null;
        let drag = null;
        if (mark) {
          const id = mark.getAttribute('data-ext');
          const e = floor.plan.ext.filter(function (x) { return x.id === id; })[0];
          if (e) drag = { kind: 'ext', e: e };
        } else {
          const key = ev.target.getAttribute ? ev.target.getAttribute('data-key') : '';
          const r = sc.rects.filter(function (x) { return x.key === key; })[0];
          // помещения с загруженного плана стоят на своих местах
          if (r && !r.fixed) drag = { kind: 'room', key: key, ox: r.x, oy: r.y, froze: !floor.plan.pos };
        }
        if (!drag) return;
        drag.floorId = floor.id;
        drag.sx = p.x;
        drag.sy = p.y;
        drag.view = PL.view(sc.box);
        drag.moved = false;
        // первое перетаскивание закрепляет расположение всех помещений
        if (drag.froze) floor.plan.pos = PL.freeze(sc.rects);
        this.drag = drag;
        try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* не страшно: перетаскивание работает и без захвата */ }
        ev.preventDefault();
      },
      planMove: function (floor, ev) {
        const d = this.drag;
        if (!d || d.floorId !== floor.id) return;
        const p = this.planPoint(ev.currentTarget, ev);
        if (!p) return;
        if (Math.abs(p.x - d.sx) + Math.abs(p.y - d.sy) > this.px(floor, 4)) d.moved = true;
        if (!d.moved) return;
        if (d.kind === 'room') {
          floor.plan.pos[d.key] = [d.ox + p.x - d.sx, d.oy + p.y - d.sy];
        } else {
          const r = PL.at(this.factOf(floor).rects, p.x, p.y);
          if (r) { d.e.k = r.key; d.e.u = unit((p.x - r.x) / r.w); d.e.v = unit((p.y - r.y) / r.h); }
        }
      },
      planUp: function (floor) {
        const d = this.drag, self = this;
        if (!d) return;
        if (d.kind === 'room') {
          if (d.moved) {
            const cur = floor.plan.pos[d.key];
            floor.plan.pos[d.key] = PL.snap(this.factOf(floor).rects, d.key, cur[0], cur[1]);
          } else if (d.froze) {
            floor.plan.pos = null;
          }
        }
        this.drag = null;
        if (d.moved) {
          // нажатие, которым закончилось перетаскивание, ничего не отмечает
          this._dragged = true;
          setTimeout(function () { self._dragged = false; }, 0);
        }
      },

      // ----- план этажа по картинке -----
      openBp: function (floor) {
        const self = this;
        this.bp = { floorId: floor.id, img: '', imgKey: '', w: 0, h: 0, pts: [], lenM: '', areaM2: '', busy: false, rooms: null, sel: null, error: '', scale: 0, areaFit: 0, areaCheck: 0, scaleMode: '', ocrBusy: false, ocrRun: 0, ocrJobId: 0, ocrText: '', ocrScaleWarn: '', ms: 0 };
        this._bpPixels = null;
        // план уже загружен — открывается с ним, масштаб прежний
        const old = PL.blueprintOf(floor);
        if (old && old.img) {
          store.getImage(old.img).then(function (src) {
            if (!src || !self.bp || self.bp.floorId !== floor.id) return;
            return loadPicture(src).then(function (pic) {
              self.setBpPicture(pic, old.img);
              self.bp.areaM2 = String(Math.round(self.floorArea(floor)));
            });
          }).catch(function () { /* картинки нет — начинаем с выбора */ });
        }
      },
      // Этаж, добавленный ради плана, остаётся и без плана: следующее «Добавить этаж по плану» возьмёт его же.
      // Если помещения найдены, но не применены, закрытие можно отменить. silent === true — после применения.
      cancelBpOcr: function (bp) {
        if (!bp) return;
        cancelOcrJob(bp.ocrJobId);
        bp.ocrJobId = 0;
        bp.ocrBusy = false;
        bp.ocrRun += 1;
      },
      closeBp: function (silent) {
        const bp = this.bp, px = this._bpPixels, self = this;
        this.cancelBpOcr(bp);
        this.bp = null;
        this._bpPixels = null;
        if (silent !== true && bp && bp.rooms && bp.rooms.length) {
          this.say('План закрыт, найденные помещения не применены', function () { self.bp = bp; self._bpPixels = px; });
        }
      },
      bpBack: function () {
        const bp = this.bp;
        if (!bp) return;
        this.cancelBpOcr(bp);
        bp.ocrText = '';
        bp.ocrScaleWarn = '';
        bp.rooms = null;
      },
      // Пустой этаж: ни плана, ни помещений с именем или площадью.
      floorBlank: function (f) {
        return !f.blueprint && !f.rooms.some(function (r) { return r.name || toNum(r.area); });
      },
      // План следующего этажа: пустой этаж сразу после after (без after — последний, если пуст),
      // иначе новый этаж в конце списка.
      addFloorByPlan: function (after) {
        const floors = this.floors;
        let floor = null;
        if (after) {
          const next = floors[floors.indexOf(after) + 1];
          if (next && this.floorBlank(next)) floor = next;
        } else if (this.floorBlank(floors[floors.length - 1])) {
          floor = floors[floors.length - 1];
        }
        if (!floor) {
          floor = newFloor(this.nextFloorNumber(), this.kind.purpose);
          if (floors[0] && floors[0].plan) floor.plan.color = floors[0].plan.color !== false;
          floors.push(floor);
        }
        this.openBp(floor);
      },
      applyBpNext: function () {
        const floor = this.floorById(this.bp.floorId);
        this.applyBp();
        if (!this.bp) this.addFloorByPlan(floor);
      },
      setBpPicture: function (pic, key) {
        const bp = this.bp;
        if (!bp) return;
        this.cancelBpOcr(bp);
        this._bpPixels = pic.rgba;
        bp.img = pic.img; bp.imgKey = key || ''; bp.w = pic.w; bp.h = pic.h;
        bp.pts = []; bp.rooms = null; bp.sel = null; bp.error = ''; bp.areaCheck = 0;
        bp.scaleMode = ''; bp.ocrText = ''; bp.ocrScaleWarn = '';
      },
      pickBpFile: function (ev) {
        const file = ev.target.files && ev.target.files[0], self = this;
        ev.target.value = '';
        if (!file || !this.bp) return;
        this.bp.error = '';
        loadPicture(file).then(function (pic) { self.setBpPicture(pic, ''); }, function (e) { if (self.bp) self.bp.error = e.message; });
      },
      loadBpExample: function () {
        const self = this;
        loadPicture(EXAMPLE_PLAN.src).then(function (pic) {
          self.setBpPicture(pic, '');
          self.bp.pts = EXAMPLE_PLAN.ruler.map(function (p) { return p.slice(); });
          self.bp.lenM = String(EXAMPLE_PLAN.meters);
        }, function (e) { if (self.bp) self.bp.error = e.message; });
      },
      // Нажатие на план: до распознавания — концы отрезка для масштаба, после — выбор помещения.
      bpClick: function (ev) {
        const bp = this.bp;
        if (!bp || bp.busy) return;
        if (bp.rooms) {
          const el = ev.target.closest ? ev.target.closest('[data-bp]') : null;
          let id = el ? Number(el.getAttribute('data-bp')) : 0;
          if (!id) { // нажали на подпись или рядом — помещение по точке
            const q = this.planPoint(ev.currentTarget, ev);
            const hit = q && bp.rooms.filter(function (r) { return PL.inPoly(r.poly, q.x, q.y); })[0];
            id = hit ? hit.id : 0;
          }
          if (!id) return;
          bp.sel = id;
          this.$nextTick(function () {
            const row = document.querySelector('[data-bp-item="' + bp.sel + '"]');
            if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
          });
          return;
        }
        const p = this.planPoint(ev.currentTarget, ev);
        if (!p) return;
        const pt = [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
        bp.pts = bp.pts.length >= 2 ? [pt] : bp.pts.concat([pt]);
      },
      runBp: function () {
        const bp = this.bp, px = this._bpPixels, self = this;
        if (!bp || !px || !this.bpReady) return;
        this.cancelBpOcr(bp);
        bp.busy = true;
        bp.error = '';
        bp.areaCheck = 0;
        bp.ocrText = '';
        bp.ocrScaleWarn = '';
        const runId = bp.ocrRun;
        const staleRun = function () { return !self.bp || self.bp !== bp || bp.ocrRun !== runId; };
        const areaM2 = toNum(bp.areaM2);
        const byLength = bp.pts.length === 2 && toNum(bp.lenM) > 0 ? V.scaleFromLength(bp.pts[0], bp.pts[1], toNum(bp.lenM)) : 0;
        let scaled;
        if (byLength) {
          scaled = Promise.resolve({ scale: byLength, mode: 'length' });
        } else if (areaM2 > 0) {
          scaled = runVision(px, bp.w, bp.h, { areaM2: areaM2 }).then(function (out) {
            return { scale: V.scaleFromArea(out.rooms, areaM2), mode: 'area' };
          });
        } else {
          // Масштаб не задан: ищем помещения без масштаба и пробуем определить его по подписанным площадям.
          scaled = runVision(px, bp.w, bp.h, {}).then(function (out1) {
            if (staleRun()) return null;
            if (!out1.rooms.length) throw new Error('Помещения не найдены. Проверьте, что план целиком в кадре и стены видны');
            return readPlanLabels(px, bp.w, bp.h, out1.rooms, staleRun, function (jobId) {
              if (!staleRun()) bp.ocrJobId = jobId; else cancelOcrJob(jobId);
            }).catch(function () {
              throw new Error(NO_LABEL_SCALE);
            }).then(function (ocrRes) {
              if (staleRun()) return null;
              bp.ocrJobId = 0;
              const sc = ocrRes && ocrRes.scale;
              if (!sc || !(sc.scale > 0) || sc.inliers < 3 || sc.inliers * 2 < sc.total) {
                throw new Error(NO_LABEL_SCALE);
              }
              return { scale: sc.scale, mode: 'labels', labelScale: sc, rooms1: out1.rooms, labels1: ocrRes.labels };
            });
          });
        }
        scaled.then(function (info) {
          if (!info || staleRun()) return null;
          const scale = info.scale;
          if (!(scale > 0)) throw new Error('Помещения не найдены. Проверьте, что план целиком в кадре и стены видны');
          return runVision(px, bp.w, bp.h, { scale: scale }).then(function (out) {
            // по площади: второй проход с масштабом находит помещения чуть иначе, чем первый,
            // поэтому масштаб уточняется, чтобы сумма площадей совпала с введённой
            const finalScale = info.mode === 'area' ? (V.scaleFromArea(out.rooms, areaM2) || scale) : scale;
            return {
              scale: finalScale, mode: info.mode, out: out,
              labelScale: info.labelScale, rooms1: info.rooms1, labels1: info.labels1
            };
          });
        }).then(function (res) {
          if (!res || staleRun()) return;
          bp.busy = false;
          bp.scale = res.scale;
          // масштаб по площади этажа: при снятии галочки площади пересчитываются (bpToggle);
          // если масштаб задан отрезком, введённая площадь этажа используется для сверки
          bp.areaFit = res.mode === 'area' ? areaM2 : 0;
          bp.areaCheck = res.mode === 'length' ? areaM2 : 0;
          bp.scaleMode = res.mode;
          bp.ms = res.out.ms;
          if (!res.out.rooms.length) {
            bp.error = res.scale < 3
              ? 'Помещения не найдены: при таком масштабе на 1 м плана меньше 3 точек. Проверьте длину (в метрах) или площадь (в м²)'
              : 'Помещения не найдены. Проверьте масштаб и что стены на плане видны';
            return;
          }
          const fallback = self.kind.purpose;
          const areas = V.roundAreas(res.out.rooms, res.scale);
          bp.rooms = res.out.rooms.map(function (r, i) {
            return Object.assign({}, r, {
              area: areas[i], name: '', on: true, purposeSet: false,
              purpose: V.looksLikeCorridor(r, res.scale) ? 'corridor' : fallback,
              purposeFrom: '', areaFrom: '', areaLabel: 0
            });
          });
          if (res.mode === 'labels') {
            const sc = res.labelScale;
            bp.ocrText = 'Масштаб по площадям на плане: совпали ' + sc.inliers + ' из ' + sc.total + ' ' + E.plural(sc.total, 'помещения', 'помещений', 'помещений') + '.';
            const mapped = remapLabels(res.rooms1, res.labels1, bp.rooms);
            self.applyBpLabels(bp, mapped.matched, sc, true);
            if (mapped.missing.length) self.startBpOcr(bp, px, runId, mapped.missing, true);
          } else {
            self.startBpOcr(bp, px, runId);
          }
        }).catch(function (e) {
          if (staleRun()) return;
          bp.busy = false;
          bp.ocrJobId = 0;
          bp.error = e && e.message ? e.message : String(e);
        });
      },
      // Фоновое чтение надписей на плане после поиска помещений; список доступен сразу.
      startBpOcr: function (bp, px, runId, targetRooms, keepOcrText) {
        const self = this, allRooms = bp.rooms, list = targetRooms || allRooms;
        if (!allRooms || !list || !list.length || !ocrSupported()) return;
        const stale = function () { return !self.bp || self.bp !== bp || bp.rooms !== allRooms || bp.ocrRun !== runId; };
        bp.ocrBusy = true;
        readPlanLabels(px, bp.w, bp.h, list, stale, function (jobId) {
          if (!stale()) bp.ocrJobId = jobId; else cancelOcrJob(jobId);
        }).then(function (res) {
          if (stale()) return;
          bp.ocrBusy = false;
          bp.ocrJobId = 0;
          if (!res) return;
          self.applyBpLabels(bp, res.labels, res.scale, !!keepOcrText);
        }, function () {
          if (!stale()) { bp.ocrBusy = false; bp.ocrJobId = 0; }
        });
      },
      // Применение прочитанных надписей к найденным помещениям без затирания правок пользователя.
      applyBpLabels: function (bp, labels, labelScale, keepOcrText) {
        if (!bp || !bp.rooms || !labels) return;
        const byId = {};
        labels.forEach(function (l) { if (l) byId[l.roomId] = l; });
        let purposeUsed = 0, areaUsed = 0;
        const canReplaceArea = !(bp.areaFit > 0);
        bp.rooms.forEach(function (r) {
          const lab = byId[r.id];
          if (!lab) return;
          const hadName = !!String(r.name || '').trim();
          if (lab.name && !hadName) {
            r.name = lab.name;
          }
          if (!hadName && !r.purposeSet && lab.purpose && P.BY_ID[lab.purpose] && !P.BY_ID[lab.purpose].t5) {
            r.purpose = lab.purpose;
            r.purposeFrom = 'label';
            purposeUsed += 1;
          }
          if (lab.area > 0) {
            r.areaLabel = lab.area;
            if (canReplaceArea && r.area > 0 && Math.abs(lab.area - r.area) / r.area <= 0.25) {
              r.area = lab.area;
              r.areaFrom = 'label';
              areaUsed += 1;
            }
          }
        });
        if (bp.scaleMode === 'length' && labelScale && labelScale.scale > 0 && bp.scale > 0) {
          const diff = Math.abs(labelScale.scale - bp.scale) / bp.scale;
          if (diff > 0.05) {
            const pct = Math.round(diff * 100);
            bp.ocrScaleWarn = 'Масштаб по площадям, подписанным на плане, отличается от масштаба по отрезку на ' + pct + ' %. Проверьте длину отрезка.';
          }
        }
        if (!keepOcrText) {
          const m = bp.rooms.length;
          const roomsWord = E.plural(m, 'помещения', 'помещений', 'помещений');
          if (purposeUsed && areaUsed) {
            bp.ocrText = 'По надписям на плане: назначение у ' + purposeUsed + ' из ' + m + ' ' + roomsWord + ', площадь у ' + areaUsed + '. Проверьте их в списке.';
          } else if (purposeUsed) {
            bp.ocrText = 'По надписям на плане: назначение у ' + purposeUsed + ' из ' + m + ' ' + roomsWord + '. Проверьте их в списке.';
          } else if (areaUsed) {
            bp.ocrText = 'По надписям на плане: площадь у ' + areaUsed + ' из ' + m + ' ' + roomsWord + '. Проверьте их в списке.';
          }
        }
      },
      bpPurpose: function (r) {
        r.purposeSet = true;
        r.purposeFrom = '';
      },
      bpAreaDiff: function (r) {
        if (!(r.areaLabel > 0) || r.areaFrom === 'label' || !(r.area > 0)) return false;
        return Math.abs(r.areaLabel - r.area) / r.area > 0.25;
      },
      // Галочка у найденного помещения. Если масштаб подобран по площади этажа, он считался по сумме
      // всех найденных областей, в том числе лишних: без пересчёта площади оставшихся помещений
      // остались бы меньше настоящих, а с ними и число огнетушителей.
      bpToggle: function () {
        const bp = this.bp;
        if (!bp || !bp.rooms || !(bp.areaFit > 0)) return;
        const on = bp.rooms.filter(function (r) { return r.on; });
        if (!on.length) return;
        const s = V.scaleFromArea(on, bp.areaFit);
        if (!(s > 0)) return;
        const areas = V.roundAreas(on, s);
        on.forEach(function (r, i) { r.area = areas[i]; });
        bp.scale = s;
      },
      // Имя в списке подсказывает назначение, как и в строке помещения.
      bpName: function (r) {
        if (r.purposeSet) return;
        const guess = P.guessPurpose(r.name);
        if (guess && P.BY_ID[guess] && !P.BY_ID[guess].t5) {
          r.purpose = guess;
          r.purposeFrom = '';
        }
      },
      // Найденные помещения становятся помещениями этажа; схема строится по плану.
      applyBp: function () {
        const bp = this.bp, floor = this.floorById(bp.floorId), keep = this.bpOn, self = this;
        if (!keep.length || !floor.rooms) return;
        const prev = { rooms: floor.rooms, blueprint: floor.blueprint || null, plan: clone(floor.plan), pilot: this.current.pilot ? clone(this.current.pilot) : null };
        const foundCount = bp.rooms ? bp.rooms.length : keep.length;
        const key = bp.imgKey || uid('img'), s = bp.scale;
        this.bpImages[key] = bp.img;
        store.putImage(key, bp.img).catch(function () { self.say('Изображение плана сохранить не удалось: после перезапуска схема будет без него'); });
        function r1(x) { return Math.round(x * 10) / 10; }
        floor.blueprint = {
          img: key, w: bp.w, h: bp.h, scale: Math.round(s * 10000) / 10000,
          rooms: keep.map(function (r) {
            return { id: r.id, poly: r.poly.map(function (p) { return [r1(p[0]), r1(p[1])]; }), bbox: r.bbox, lx: r1(r.lx), ly: r1(r.ly) };
          })
        };
        floor.rooms = keep.map(function (r) {
          return Object.assign(P.blankRoom(r.purpose), {
            id: uid('r'), more: false, name: r.name, area: r.area, count: 1,
            length: r1((r.bbox[2] - r.bbox[0]) / s), width: r1((r.bbox[3] - r.bbox[1]) / s), bp: r.id, purposeSet: !!r.purposeSet
          });
        });
        floor.plan.open = true;
        floor.plan.view = 'want';
        floor.plan.pos = null;
        floor.plan.ext = [];
        if (this.options.pilotMode) {
          this.current.pilot = PT.markPlanApplied(this.current.pilot, foundCount, keep.length, new Date());
        }
        this.pilotRefreshBaseline();
        // та же сумма, что в списке найденного и в итоге этажа
        const total = r1(floor.rooms.reduce(function (t, r) { return t + r.area; }, 0));
        this.closeBp(true);
        this.keepData();
        this.say('По плану: ' + keep.length + ' ' + E.plural(keep.length, 'помещение', 'помещения', 'помещений') + ', ' + E.fmt(total) + ' м²', function () {
          floor.rooms = prev.rooms;
          floor.blueprint = prev.blueprint;
          floor.plan = prev.plan;
          if (prev.pilot) self.current.pilot = prev.pilot;
          else delete self.current.pilot;
          self.pilotRefreshBaseline();
        });
      },

      // ----- ссылка на расчёт -----
      // Код расчёта для адреса. Весь объект лежит в самой ссылке, сервер не нужен.
      shareCode: function () { return SH.encode(this.current); },
      // Ссылка ведёт на опубликованный сайт: на сайте — на него же, в приложениях — на адрес из js/config.js.
      linkFor: function (code) { const base = PF.publicBase(); return base ? base + '#o=' + code : ''; },
      // Отправляет ссылку меню «Поделиться» (телефон) или копирует; если браузер не даёт
      // скопировать (страница открыта по http с другого устройства) — показывает её в окне.
      share: function () {
        const self = this;
        if (!PF.publicBase()) {
          this.say('Ссылка на расчёт появится, когда в настройках приложения будет указан адрес опубликованного сайта');
          return;
        }
        this.shareCode().then(function (code) {
          const link = self.linkFor(code);
          return PF.shareLink('Расчёт огнетушителей: ' + self.objectName(self.current), link).then(function (sent) {
            if (sent) return;
            return copyText(link).then(function () {
              self.say('Ссылка скопирована: по ней откроется этот расчёт');
            }, function () {
              self.linkDialog = link;
              self.$nextTick(function () {
                const el = document.querySelector('.linkbox');
                if (el) { el.focus(); el.select(); }
              });
            });
          });
        }).catch(function (e) { self.say('Не удалось собрать ссылку: ' + (e && e.message ? e.message : e)); });
      },
      copyLinkNow: function () {
        const self = this, el = document.querySelector('.linkbox');
        if (el) { el.focus(); el.select(); }
        copyText(this.linkDialog).then(function () {
          self.linkDialog = '';
          self.say('Ссылка скопирована: по ней откроется этот расчёт');
        }, function () {
          self.say('Выделите ссылку и скопируйте её вручную');
        });
      },
      // Открывает расчёт из адреса страницы (#o=…), если он там есть.
      importLink: function () {
        const self = this;
        const code = SH.codeFromHash(window.location.hash);
        if (!code) return;
        SH.decode(code).then(function (data) {
          const o = adoptObject(data, { newId: true });
          const sig = JSON.stringify(SH.pack(o));
          const same = self.objects.filter(function (x) { return JSON.stringify(SH.pack(x)) === sig; })[0];
          if (same) self.select(same.id);
          else {
            if (self.isBlank(self.current)) self.objects.splice(self.objects.indexOf(self.current), 1, o);
            else self.objects.unshift(o);
            self.select(o.id);
          }
          self.say('Расчёт открыт по ссылке');
        }).catch(function () {
          self.say('Не удалось открыть расчёт по ссылке');
        }).then(function () {
          try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* адрес остаётся как есть */ }
        });
      },

      // ----- PDF -----
      openPdf: function () {
        this.pdfDialog = true;
        ensurePdf().catch(function () { /* сообщим при скачивании */ });
        this.$nextTick(function () {
          const el = document.querySelector('.modal input');
          if (el) el.focus();
        });
      },
      makePdf: function () {
        const self = this, result = this.result, audit = this.audit, now = new Date();
        const schemes = PL.schemes(this.input, result, audit);
        // QR-код в отчёте ведёт на этот же расчёт — если известен адрес сайта и ссылка помещается в код.
        const link = PF.publicBase()
          ? this.shareCode().then(function (code) { const l = self.linkFor(code); return l.length <= MAX_QR_LINK ? l : ''; }).catch(function () { return ''; })
          : Promise.resolve('');
        return Promise.all([ensurePdf(), link]).then(function (x) {
          const doc = R.buildDoc(result, { generatedAt: now, audit: audit, schemes: schemes, link: x[1] });
          return { pdf: window.pdfMake.createPdf(doc, null, R.FONTS), name: R.fileName(result, now) };
        });
      },
      downloadPdf: function () {
        const self = this;
        this.pdfBusy = true;
        this.makePdf().then(function (x) {
          return PF.savePdf(x.pdf, x.name).then(function (r) {
            self.pdfBusy = false;
            self.pdfDialog = false;
            if (self.options.pilotMode && (!r || !r.cancelled)) {
              self.current.pilot = PT.markPdfSaved(self.current.pilot, new Date());
            }
            if (r && r.how === 'share') self.say(r.cancelled ? 'PDF готов: ' + x.name + '. Чтобы отправить, нажмите «Сохранить PDF» ещё раз' : 'PDF готов: ' + x.name);
            else if (r && r.how === 'dialog') { // Windows: окно «Сохранить как» закрыто
              if (r.cancelled) self.say('PDF не сохранён');
              else self.say('PDF сохранён: ' + r.path, r.open, 'Открыть');
            } else self.say('PDF сохранён: ' + x.name);
            self.keepData();
          });
        }).catch(function (e) {
          self.pdfBusy = false;
          self.say('Не удалось сформировать PDF: ' + (e && e.message ? e.message : e));
        });
      },

      // ----- файл объекта (.flan) и резервная копия -----
      saveObjectFile: function () {
        const self = this, now = new Date();
        const obj = this.current;
        const name = ST.objectFileName(obj, now, PF.safeName);
        return store.exportObjects([obj], {
          format: ST.FORMAT_OBJECT,
          imageCache: this.bpImages,
          now: now
        }).then(function (payload) {
          return PF.saveText(name, JSON.stringify(payload), 'application/json');
        }).then(function (r) {
          if (r && r.how === 'share') self.say(r.cancelled ? 'Файл готов: ' + name + '. Чтобы отправить, нажмите ещё раз' : 'Файл готов: ' + name);
          else if (r && r.how === 'dialog') {
            if (r.cancelled) self.say('Файл не сохранён');
            else self.say('Файл сохранён: ' + r.path, r.open, 'Открыть');
          } else self.say('Файл сохранён: ' + name);
          self.keepData();
        }).catch(function (e) {
          self.say('Не удалось сохранить файл: ' + (e && e.message ? e.message : e));
        });
      },
      saveBackupFile: function () {
        const self = this, now = new Date();
        const name = ST.backupFileName(now);
        this.menuOpen = false;
        return store.exportObjects(this.objects, {
          format: ST.FORMAT_BACKUP,
          imageCache: this.bpImages,
          now: now
        }).then(function (payload) {
          return PF.saveText(name, JSON.stringify(payload), 'application/json');
        }).then(function (r) {
          if (r && r.how === 'share') self.say(r.cancelled ? 'Резервная копия готова: ' + name + '. Чтобы отправить, нажмите ещё раз' : 'Резервная копия готова: ' + name);
          else if (r && r.how === 'dialog') {
            if (r.cancelled) self.say('Резервная копия не сохранена');
            else self.say('Резервная копия сохранена: ' + r.path, r.open, 'Открыть');
          } else self.say('Резервная копия сохранена: ' + name);
          self.keepData();
        }).catch(function (e) {
          self.say('Не удалось сохранить резервную копию: ' + (e && e.message ? e.message : e));
        });
      },
      openFilePicker: function () {
        this.menuOpen = false;
        const input = this.$refs.flanInput;
        if (input) {
          input.value = '';
          input.click();
        }
      },
      onFilePicked: function (ev) {
        const file = ev.target && ev.target.files ? ev.target.files[0] : null;
        if (ev.target) ev.target.value = '';
        if (!file) return;
        const self = this;
        readFileText(file).then(function (text) {
          return self.importFlanText(text, { fileSize: file.size });
        }).catch(function (e) {
          const msg = e && (e.message === ST.ERRORS.NOT_FLAN || e.message === ST.ERRORS.CORRUPT_OR_NEW)
            ? e.message
            : 'Файл не открыт: недостаточно памяти в хранилище.';
          self.say(msg, null, '', 6000);
        });
      },
      importFlanText: function (text, opts) {
        const self = this;
        return store.importFileText(text, opts).then(function (parsed) {
          Object.keys(parsed.images).forEach(function (k) {
            self.bpImages[k] = parsed.images[k];
          });
          if (parsed.format === ST.FORMAT_OBJECT && parsed.objects.length === 1) {
            const obj = parsed.objects[0];
            self.objects.unshift(obj);
            self.select(obj.id);
            self.go('input');
            self.say('Объект открыт из файла');
          } else {
            self.objects.unshift.apply(self.objects, parsed.objects);
            if (parsed.objects.length) self.select(parsed.objects[0].id);
            self.go('input');
            self.say('Добавлено объектов: ' + parsed.objects.length);
          }
          self.keepData();
          self.refreshStorage();
          return self.saveNow().then(function () { return parsed; });
        });
      },

      // ----- справочник норм -----
      openLibrary: function (docId) {
        this.menuOpen = false;
        this.library = { q: '', open: docId || '' };
      },
      closeLibrary: function () { this.library = null; },

      // ----- приложение: установка, обновление, хранение -----
      installApp: function () {
        const self = this;
        this.menuOpen = false;
        PF.install().then(function (ok) { if (ok) { self.say('Приложение устанавливается на устройство'); self.keepData(); } });
      },
      applyUpdate: function () {
        const fn = this.updateReady;
        this.updateReady = null;
        const done = function () { if (fn) fn(); };
        if (store.hasPending()) this.saveNow().then(done, done);
        else done();
      },
      // Просит браузер не удалять объекты и картинки планов (один раз, когда в них уже есть работа).
      keepData: function () {
        const self = this;
        if (this.persisted) return;
        PF.persist().then(function (ok) { self.persisted = !!ok; self.refreshStorage(); });
      },
      refreshStorage: function () {
        const self = this;
        if (!PF.storageEstimate) return;
        PF.storageEstimate().then(function (est) {
          self.storageUsed = est ? ST.formatBytes(est.usage) : '';
        });
      },
      // Картинка плана пришла извне («Поделиться» на телефоне, «Открыть с помощью» на компьютере).
      takePicture: function (file) {
        const self = this;
        this.go('input');
        this.addFloorByPlan(null);
        loadPicture(file).then(function (pic) { self.setBpPicture(pic, ''); self.say('Фото плана получено: задайте масштаб'); },
          function (e) { if (self.bp) self.bp.error = e.message; });
      },
      // Кнопка «Назад» на Android: сначала закрываются окна и меню. true — что-то закрыто.
      back: function () {
        if (this.bp) {
          const bp = this.bp, self = this;
          if (bp.busy) return true; // идёт распознавание: окно остаётся открытым
          if (bp.rooms) { // шаг назад: к масштабу; найденное можно вернуть
            const rooms = bp.rooms;
            this.cancelBpOcr(bp);
            bp.rooms = null;
            this.say('Возврат к масштабу', function () { if (self.bp === bp) bp.rooms = rooms; });
            return true;
          }
          this.closeBp();
          return true;
        }
        if (this.library) { this.library = null; return true; }
        if (this.pdfDialog) { this.pdfDialog = false; return true; }
        if (this.linkDialog) { this.linkDialog = ''; return true; }
        if (this.menuOpen) { this.menuOpen = false; return true; }
        if (this.tab === 'result' && window.matchMedia('(max-width: 1180px)').matches) { this.go('input'); return true; }
        return false;
      }
    },
    updated: function () { this.measurePlans(); },
    mounted: function () {
      const self = this;
      document.addEventListener('click', function () { self.menuOpen = false; });
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if (self.bp) { self.back(); return; } // окно плана: как «Назад», по шагам
        self.menuOpen = false; self.pdfDialog = false; self.linkDialog = ''; self.library = null;
      });
      PF.onBack(function () { return self.back(); });
      // свернули или закрыли приложение: отложенное сохранение выполняется сразу
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && store.hasPending()) self.saveNow(); });
      window.addEventListener('pagehide', function () { if (store.hasPending()) self.saveNow(); });
      setTimeout(function () { self.cleanImages(); }, 5000);

      this.openFirstRoomIfBlank();
      this.pilotRefreshBaseline();
      if (this.options.pilotMode) this.pilotMarkStarted();

      // схема: размеры на экране
      window.addEventListener('resize', function () { self.measurePlans(); });
      this.$nextTick(function () { self.measurePlans(); });
      // если палец отпустили за пределами схемы, перетаскивание всё равно заканчивается
      ['pointerup', 'pointercancel'].forEach(function (type) {
        window.addEventListener(type, function () {
          const d = self.drag;
          if (!d) return;
          const floor = self.floors.filter(function (f) { return f.id === d.floorId; })[0];
          if (floor) self.planUp(floor); else self.drag = null;
        });
      });

      // работа без сети: служебный сценарий кладёт приложение в память браузера;
      // новая версия скачивается сама и включается по кнопке «Обновить»
      window.addEventListener('online', function () { self.offline = false; });
      window.addEventListener('offline', function () { self.offline = true; });
      if (pendingStoreError) this.storeError = pendingStoreError;
      if (loaded.minAllOff) {
        this.say('Правило «не менее двух огнетушителей на этаже» для производственных и складских зданий выключено: п. 5 Приложения 3 устанавливает его только для общественных. Включить можно в параметрах расчёта.', null, '', 10000);
      }
      if (stored && stored.fallback && stored.fallbackNotice) {
        this.say(stored.fallbackNotice, null, '', 10000);
        this._pinnedText = stored.fallbackNotice;
        this._pinnedUntil = Date.now() + 10000;
      }
      PF.registerServiceWorker(function (apply) { self.updateReady = apply; }, function () { self.swReady = true; });
      // установка на устройство (Chrome, Edge, Android) и защита данных от очистки
      this.installable = PF.canInstall();
      PF.onInstallChange(function () { self.installable = PF.canInstall(); });
      PF.persisted().then(function (p) { self.persisted = !!p; if (!p && PF.standalone()) self.keepData(); });
      this.refreshStorage();
      // фото плана, переданное через «Поделиться» или «Открыть с помощью»
      PF.onIncomingPicture(function (file) { self.takePicture(file); });

      // расчёт по ссылке (QR-код из отчёта)
      window.addEventListener('hashchange', function () { self.importLink(); });
      this.importLink();

      const q = new URLSearchParams(window.location.search);
      const demo = q.get('demo');
      if (demo && P.EXAMPLES[demo]) {
        this.loadExample(demo);
        this.notice = '';
      }
      const step = q.get('step');
      if (step === '3' || step === 'result') this.tab = 'result';
      // ярлыки установленного приложения (manifest.webmanifest, shortcuts)
      const action = q.get('action');
      if (action === 'new') this.newObject();
      else if (action === 'plan') this.addFloorByPlan(null);
      else if (action === 'norms') this.openLibrary();
      if (action || q.get('inbox')) {
        try { window.history.replaceState(null, '', window.location.pathname + window.location.hash); } catch (e) { /* адрес остаётся как есть */ }
      }
      if (q.get('open') === 'all') {
        this.result.floors.forEach(function (f) { f.units.forEach(function (u) { self.open[u.id] = true; }); });
      }
      // ?selfcheck=1 — проверка, что PDF формируется в этом браузере
      if (q.get('selfcheck')) {
        this.selfcheck = 'Самопроверка: формирование PDF…';
        this.makePdf().then(function (x) {
          x.pdf.getBuffer(function (buffer) {
            self.selfcheck = 'Самопроверка: PDF сформирован, ' + Math.round(buffer.length / 1024) + ' КБ, файл «' + x.name + '».';
          });
        }).catch(function (e) { self.selfcheck = 'Самопроверка: ошибка PDF: ' + (e && e.message ? e.message : e); });
      }
    }
    });
  }

  // символы знаков для схемы (<use href="#sg-...">): один раз на страницу, вне области Vue
  document.body.insertAdjacentHTML('afterbegin', S.sprite());

  function startApp(loaded) {
    const app = createVueApp(loaded);
    app.config.errorHandler = function (err) {
      // Ошибка в интерфейсе не должна оставлять пустой экран без объяснения.
      console.error(err);
      const box = document.createElement('div');
      box.className = 'toast';
      box.textContent = 'Ошибка интерфейса: ' + (err && err.message ? err.message : err);
      document.body.appendChild(box);
    };
    vm = app.mount('#app');
  }

  // Загружаем данные из IndexedDB до монтирования, чтобы экран загрузки держался без мигания.
  store.load().then(startApp, function () { startApp(null); });
}());
