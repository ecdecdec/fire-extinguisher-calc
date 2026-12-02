/*
 * Редактор разметки реальных планов этажей (UMD, глобальное имя FireLabel).
 * Точка входа: FireLabel.mount(rootElement, store, options).
 * Все обращения к хранилищу идут только через объект store (внутри нет fetch).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./label-map.js'),
      require('./png.js'),
      require('../../js/presets.js')
    );
  } else {
    root.FireLabel = factory(root.FireLabelMap, root.FirePng, root.FirePresets);
  }
}(typeof self !== 'undefined' ? self : this, function (LM, PNG, Presets) {
  'use strict';

  const CLS = LM.CLS;
  const MAX_UNDO = 50;
  const MIN_ROOM_PX = 4;

  // Палитра классов в обычном режиме: [R, G, B, A]
  const CLASS_RGBA = {
    0: [100, 116, 139, 175], // не план
    1: [220, 38, 38, 225],   // стена
    2: [245, 158, 11, 240],  // проём
    3: [34, 197, 94, 165],   // помещение
    255: [168, 85, 247, 190] // ignore
  };

  // Контрастная палитра отдельных помещений в режиме проверки
  const ROOM_PALETTE = [
    [37, 99, 235], [220, 38, 38], [22, 163, 74], [147, 51, 234], [234, 88, 12],
    [8, 145, 178], [219, 39, 119], [101, 163, 13], [79, 70, 229], [202, 138, 4],
    [13, 148, 136], [190, 24, 93], [3, 105, 161], [124, 58, 237], [180, 83, 9]
  ];

  const STATUS_LABEL = {
    new: 'Новый',
    work: 'В работе',
    draft: 'Черновик',
    labeled: 'На проверке',
    checked: 'Принят',
    returned: 'Возвращён'
  };

  function todayRu() {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return dd + '.' + mm + '.' + d.getFullYear();
  }

  function fmtNum(v, dec) {
    if (v === null || v === undefined || !isFinite(v)) return '';
    return Number(v).toFixed(dec === undefined ? 1 : dec).replace('.', ',');
  }

  function parseNum(s) {
    if (s === null || s === undefined || s === '') return 0;
    const n = parseFloat(String(s).replace(',', '.').replace(/\s+/g, ''));
    return isFinite(n) && n > 0 ? n : 0;
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function roomColorCss(idx) {
    const c = ROOM_PALETTE[idx % ROOM_PALETTE.length];
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  }

  function buildPurposeOptionsHtml(selected) {
    const out = ['<option value="">Кабинет (по умолчанию)</option>'];
    const groups = (Presets && Presets.PURPOSE_GROUPS) || [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      out.push('<optgroup label="' + esc(g.group) + '">');
      for (let i = 0; i < g.items.length; i++) {
        const it = g.items[i];
        const sel = it.id === selected ? ' selected' : '';
        out.push('<option value="' + esc(it.id) + '"' + sel + '>' + esc(it.label) + '</option>');
      }
      out.push('</optgroup>');
    }
    return out.join('');
  }

  function mount(rootElement, store, options) {
    const opts = options || {};
    const workerUrl = opts.workerUrl || 'worker.js';
    const guideUrl = opts.guideUrl || 'guide.html';

    // ---------- состояние ----------
    const state = {
      me: { id: 'owner', name: 'owner' },
      aiAvailable: !!opts.aiAvailable,
      plans: [],
      tab: 'todo', // todo | review | done
      search: '',
      queueOpen: true,
      helpOpen: false,

      plan: null, // элемент из store.list()
      img: null,
      imgW: 0,
      imgH: 0,
      imgRgba: null,
      labels: null, // Uint8Array(w * h)
      compMap: null, // Int32Array(w * h)
      rooms: [],
      selectedRoomId: 0,

      pxPerM: null,
      scaleBasis: 'estimate',
      scaleSegment: null, // [[x1, y1], [x2, y2], metres]
      floorAreaM2: null,

      status: 'new',
      labeledBy: null,
      labeledDate: null,
      checkedBy: null,
      checkedDate: null,
      comment: '',
      dirty: false,
      busy: false,

      tool: 'wall', // wall | room | opening | lasso | fill | scale | pan
      brushSize: 8,
      opacity: 0.55,
      roomCheck: false,

      zoom: 1,
      panX: 0,
      panY: 0,
      spaceDown: false,

      undoStack: [],
      redoStack: []
    };

    let worker = null;
    let workerSeq = 0;
    const workerPending = {};
    let roomsTimer = null;

    // Холсты: основной экранный и вспомогательный для слоя меток (полного разрешения)
    const overlayCanvas = document.createElement('canvas');
    const overlayCtx = overlayCanvas.getContext('2d');
    let overlayImgData = null;
    let overlayData32 = null;

    // Временное состояние активного жеста
    let pointerActive = false;
    let pointerMode = ''; // draw | pan | opening | lasso | scale
    let strokeSnap = null;
    let strokeDirty = null; // { x0, y0, x1, y1 }
    let lastImgPt = null;
    let panStart = null;
    let openingStart = null;
    let openingCur = null;
    let lassoPts = [];
    let scaleDraft = null;
    let cursorImgPt = null;
    const activePointers = new Map();
    let pinchStart = null;

    // ---------- разметка DOM ----------

    rootElement.innerHTML =
      '<div class="fl-app">' +
        '<header class="fl-head">' +
          '<button type="button" class="fl-btn" data-act="toggle-queue" title="Показать или скрыть список планов">Очередь</button>' +
          '<span class="fl-brand">Разметка планов</span>' +
          '<span class="fl-plan-title" data-el="plan-title">План не выбран</span>' +
          '<span class="fl-badge fl-badge--new" data-el="plan-status" style="display:none"></span>' +
          '<span class="fl-spacer"></span>' +
          '<button type="button" class="fl-btn" data-act="prefill" disabled>Предзаполнение</button>' +
          '<button type="button" class="fl-btn" data-act="prefill-ai" style="display:none" disabled>Предзаполнение AI</button>' +
          '<button type="button" class="fl-btn" data-act="save-draft" disabled>Сохранить черновик</button>' +
          '<button type="button" class="fl-btn fl-btn--primary" data-act="send-review" disabled>На проверку</button>' +
          '<a class="fl-link" href="' + esc(guideUrl) + '" target="_blank" rel="noopener">Инструкция</a>' +
          '<span class="fl-user" data-el="user-box"></span>' +
        '</header>' +
        '<div class="fl-main">' +
          '<aside class="fl-queue" data-el="queue">' +
            '<div class="fl-tabs">' +
              '<button type="button" class="fl-tab fl-tab--on" data-tab="todo">Разметить (<span data-cnt="todo">0</span>)</button>' +
              '<button type="button" class="fl-tab" data-tab="review">Проверить (<span data-cnt="review">0</span>)</button>' +
              '<button type="button" class="fl-tab" data-tab="done">Готово (<span data-cnt="done">0</span>)</button>' +
            '</div>' +
            '<div class="fl-qsearch"><input type="search" data-el="qsearch" placeholder="Поиск по имени плана"></div>' +
            '<div class="fl-qlist" data-el="qlist"></div>' +
          '</aside>' +
          '<section class="fl-center">' +
            '<div class="fl-toolbar">' +
              '<button type="button" class="fl-btn fl-btn--on" data-tool="wall" title="Кисть стены, клавиша 1"><span class="fl-sw" style="background:#dc2626"></span>Стена</button>' +
              '<button type="button" class="fl-btn" data-tool="opening" title="Линия проёма поперёк стены, клавиша 2"><span class="fl-sw" style="background:#f59e0b"></span>Проём</button>' +
              '<button type="button" class="fl-btn" data-tool="room" title="Ластик в помещение, клавиша 3"><span class="fl-sw" style="background:#22c55e"></span>Помещение</button>' +
              '<button type="button" class="fl-btn" data-tool="lasso" title="Лассо: не план, клавиша 4"><span class="fl-sw" style="background:#64748b"></span>Лассо: не план</button>' +
              '<button type="button" class="fl-btn" data-tool="fill" title="Заливка области классом не план, клавиша 5">Заливка: не план</button>' +
              '<button type="button" class="fl-btn" data-tool="scale" title="Провести отрезок масштаба, клавиша 6">Отрезок</button>' +
              '<button type="button" class="fl-btn" data-tool="pan" title="Перемещение плана (или Пробел)">Рука</button>' +
              '<span class="fl-sep"></span>' +
              '<label class="fl-ctrl">Размер <input type="range" min="1" max="40" value="8" data-el="brush"> <span data-el="brush-val">8</span></label>' +
              '<label class="fl-ctrl">Слой <input type="range" min="0" max="100" value="55" data-el="opacity"> <span data-el="opacity-val">55%</span></label>' +
              '<span class="fl-sep"></span>' +
              '<button type="button" class="fl-btn" data-act="room-check" title="Показать каждое помещение своим цветом и площадью, клавиша R">Проверка помещений</button>' +
              '<button type="button" class="fl-btn" data-act="undo" title="Отменить (Ctrl+Z)" disabled>Отменить</button>' +
              '<button type="button" class="fl-btn" data-act="redo" title="Повторить (Ctrl+Y)" disabled>Повторить</button>' +
              '<button type="button" class="fl-btn" data-act="fit" title="Вписать план в экран, клавиша 0">Вписать</button>' +
              '<button type="button" class="fl-btn" data-act="help" title="Горячие клавиши">Клавиши</button>' +
            '</div>' +
            '<div class="fl-viewport" data-el="viewport">' +
              '<canvas data-el="canvas"></canvas>' +
              '<div class="fl-placeholder" data-el="placeholder">Выберите план этажа из очереди слева</div>' +
            '</div>' +
            '<div class="fl-help" data-el="help" style="display:none">' +
              '<h4>Горячие клавиши</h4>' +
              '<table>' +
                '<tr><td><kbd>1</kbd></td><td>Кисть стены (класс 1)</td></tr>' +
                '<tr><td><kbd>2</kbd></td><td>Линия проёма (класс 2)</td></tr>' +
                '<tr><td><kbd>3</kbd></td><td>Ластик в помещение (класс 3)</td></tr>' +
                '<tr><td><kbd>4</kbd></td><td>Лассо «не план» (класс 0)</td></tr>' +
                '<tr><td><kbd>5</kbd></td><td>Заливка «не план» (класс 0)</td></tr>' +
                '<tr><td><kbd>6</kbd></td><td>Отрезок масштаба</td></tr>' +
                '<tr><td><kbd>R</kbd></td><td>Проверка помещений</td></tr>' +
                '<tr><td><kbd>[</kbd> / <kbd>]</kbd></td><td>Уменьшить / увеличить размер</td></tr>' +
                '<tr><td><kbd>Пробел</kbd></td><td>Перемещение плана</td></tr>' +
                '<tr><td><kbd>0</kbd></td><td>Вписать план в экран</td></tr>' +
                '<tr><td><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd></td><td>Отменить / повторить</td></tr>' +
                '<tr><td><kbd>Ctrl+S</kbd></td><td>Сохранить черновик</td></tr>' +
              '</table>' +
            '</div>' +
            '<div class="fl-status">' +
              '<span class="fl-msg" data-el="msg">Готово к работе</span>' +
              '<span class="fl-spacer"></span>' +
              '<span data-el="coords"></span>' +
              '<span data-el="zoom-info">100%</span>' +
            '</div>' +
          '</section>' +
          '<aside class="fl-side">' +
            '<div class="fl-box fl-review-box" data-el="review-box" style="display:none">' +
              '<h3>Проверка разметки</h3>' +
              '<div class="fl-note" data-el="review-meta"></div>' +
              '<div class="fl-warn" data-el="review-self" style="display:none">План размечен вами. Принять или вернуть разметку должен другой участник.</div>' +
              '<textarea data-el="review-comment" placeholder="Комментарий при возврате на доработку"></textarea>' +
              '<div class="fl-actions">' +
                '<button type="button" class="fl-btn fl-btn--ok" data-act="approve">Принять</button>' +
                '<button type="button" class="fl-btn fl-btn--danger" data-act="reject">Вернуть</button>' +
              '</div>' +
            '</div>' +
            '<div class="fl-box" data-el="scale-box">' +
              '<h3>Масштаб</h3>' +
              '<div class="fl-row">' +
                '<label for="fl-basis">Способ</label>' +
                '<select id="fl-basis" data-el="scale-basis">' +
                  '<option value="segment">По отрезку</option>' +
                  '<option value="area">По общей площади</option>' +
                  '<option value="printed">С надписей на плане</option>' +
                  '<option value="estimate">Оценка</option>' +
                '</select>' +
              '</div>' +
              '<div class="fl-row" data-scale-row="segment">' +
                '<label for="fl-seg-m">Длина, м</label>' +
                '<input id="fl-seg-m" type="number" step="0.1" min="0.1" data-el="seg-m" placeholder="например, 10">' +
                '<button type="button" class="fl-btn" data-act="draw-scale">Отрезок</button>' +
              '</div>' +
              '<div class="fl-row" data-scale-row="area" style="display:none">' +
                '<label for="fl-area-m2">Этаж, м²</label>' +
                '<input id="fl-area-m2" type="number" step="1" min="1" data-el="area-m2" placeholder="например, 450">' +
              '</div>' +
              '<div class="fl-row" data-scale-row="manual" style="display:none">' +
                '<label for="fl-pxpm">Точек на м</label>' +
                '<input id="fl-pxpm" type="number" step="0.1" min="0.5" data-el="pxpm" placeholder="например, 25">' +
                '<button type="button" class="fl-btn" data-act="use-hint" style="display:none">Подсказка</button>' +
              '</div>' +
              '<p class="fl-note" data-el="scale-info">Масштаб не задан</p>' +
            '</div>' +
            '<div class="fl-rooms-wrap">' +
              '<div class="fl-rooms-head">' +
                '<h3>Помещения</h3>' +
                '<span class="fl-rooms-total" data-el="rooms-total">0 шт.</span>' +
              '</div>' +
              '<div class="fl-rooms" data-el="rooms-list"></div>' +
            '</div>' +
          '</aside>' +
        '</div>' +
      '</div>';

    function qs(sel) { return rootElement.querySelector(sel); }
    function qsa(sel) { return Array.prototype.slice.call(rootElement.querySelectorAll(sel)); }

    const elQueue = qs('[data-el="queue"]');
    const elQList = qs('[data-el="qlist"]');
    const elQSearch = qs('[data-el="qsearch"]');
    const elPlanTitle = qs('[data-el="plan-title"]');
    const elPlanStatus = qs('[data-el="plan-status"]');
    const elUserBox = qs('[data-el="user-box"]');
    const elViewport = qs('[data-el="viewport"]');
    const elCanvas = qs('[data-el="canvas"]');
    const elPlaceholder = qs('[data-el="placeholder"]');
    const elMsg = qs('[data-el="msg"]');
    const elCoords = qs('[data-el="coords"]');
    const elZoomInfo = qs('[data-el="zoom-info"]');
    const elBrush = qs('[data-el="brush"]');
    const elBrushVal = qs('[data-el="brush-val"]');
    const elOpacity = qs('[data-el="opacity"]');
    const elOpacityVal = qs('[data-el="opacity-val"]');
    const elHelp = qs('[data-el="help"]');
    const elReviewBox = qs('[data-el="review-box"]');
    const elReviewMeta = qs('[data-el="review-meta"]');
    const elReviewSelf = qs('[data-el="review-self"]');
    const elReviewComment = qs('[data-el="review-comment"]');
    const elScaleBasis = qs('[data-el="scale-basis"]');
    const elSegM = qs('[data-el="seg-m"]');
    const elAreaM2 = qs('[data-el="area-m2"]');
    const elPxPerM = qs('[data-el="pxpm"]');
    const elScaleInfo = qs('[data-el="scale-info"]');
    const elRoomsTotal = qs('[data-el="rooms-total"]');
    const elRoomsList = qs('[data-el="rooms-list"]');

    const btnPrefill = qs('[data-act="prefill"]');
    const btnPrefillAi = qs('[data-act="prefill-ai"]');
    const btnSaveDraft = qs('[data-act="save-draft"]');
    const btnSendReview = qs('[data-act="send-review"]');
    const btnRoomCheck = qs('[data-act="room-check"]');
    const btnUndo = qs('[data-act="undo"]');
    const btnRedo = qs('[data-act="redo"]');
    const btnApprove = qs('[data-act="approve"]');
    const btnReject = qs('[data-act="reject"]');
    const btnUseHint = qs('[data-act="use-hint"]');

    const ctx = elCanvas.getContext('2d');

    // ---------- служебные сообщения ----------

    function setMsg(text, isErr) {
      elMsg.textContent = text;
      elMsg.className = isErr ? 'fl-msg fl-msg--err' : 'fl-msg';
    }

    function updateButtons() {
      const hasPlan = !!state.plan && !!state.labels;
      btnPrefill.disabled = !hasPlan || state.busy;
      btnPrefillAi.style.display = state.aiAvailable ? '' : 'none';
      btnPrefillAi.disabled = !hasPlan || state.busy;
      btnSaveDraft.disabled = !hasPlan || state.busy;
      btnSendReview.disabled = !hasPlan || state.busy;
      btnUndo.disabled = !hasPlan || state.undoStack.length === 0 || state.busy;
      btnRedo.disabled = !hasPlan || state.redoStack.length === 0 || state.busy;
      btnRoomCheck.classList.toggle('fl-btn--on', state.roomCheck);

      if (state.plan) {
        elPlanTitle.textContent = state.plan.id + (state.dirty ? ' *' : '');
        elPlanStatus.style.display = '';
        elPlanStatus.textContent = STATUS_LABEL[state.status] || state.status;
        elPlanStatus.className = 'fl-badge fl-badge--' + state.status;
      } else {
        elPlanTitle.textContent = 'План не выбран';
        elPlanStatus.style.display = 'none';
      }

      // Блок проверки виден для планов со статусом labeled или returned
      const showReview = hasPlan && (state.status === 'labeled' || state.status === 'returned' || state.status === 'checked');
      elReviewBox.style.display = showReview ? '' : 'none';
      if (showReview) {
        const parts = [];
        if (state.labeledBy) parts.push('Разметил: ' + state.labeledBy + (state.labeledDate ? ' (' + state.labeledDate + ')' : ''));
        if (state.checkedBy) parts.push('Проверил: ' + state.checkedBy + (state.checkedDate ? ' (' + state.checkedDate + ')' : ''));
        if (state.status === 'returned' && state.comment) parts.push('Замечание: ' + state.comment);
        elReviewMeta.textContent = parts.join('. ');
        const isSelf = state.labeledBy && state.labeledBy === state.me.id;
        const canJudge = state.status === 'labeled' && !isSelf && !state.busy;
        elReviewSelf.style.display = (state.status === 'labeled' && isSelf) ? '' : 'none';
        elReviewComment.style.display = state.status === 'labeled' ? '' : 'none';
        btnApprove.style.display = state.status === 'labeled' ? '' : 'none';
        btnReject.style.display = state.status === 'labeled' ? '' : 'none';
        btnApprove.disabled = !canJudge;
        btnReject.disabled = !canJudge;
      }
    }

    // ---------- очередь планов ----------

    function tabOfPlan(p) {
      if (p.status === 'checked') return 'done';
      if (p.status === 'labeled') return 'review';
      return 'todo';
    }

    function renderQueue() {
      const counts = { todo: 0, review: 0, done: 0 };
      const q = state.search.trim().toLowerCase();
      for (let i = 0; i < state.plans.length; i++) counts[tabOfPlan(state.plans[i])] += 1;
      qs('[data-cnt="todo"]').textContent = String(counts.todo);
      qs('[data-cnt="review"]').textContent = String(counts.review);
      qs('[data-cnt="done"]').textContent = String(counts.done);

      qsa('.fl-tab').forEach(function (btn) {
        btn.classList.toggle('fl-tab--on', btn.getAttribute('data-tab') === state.tab);
      });

      const items = state.plans.filter(function (p) {
        if (tabOfPlan(p) !== state.tab) return false;
        if (q && p.id.toLowerCase().indexOf(q) < 0 && (p.kind || '').toLowerCase().indexOf(q) < 0) return false;
        return true;
      });

      if (!items.length) {
        elQList.innerHTML = '<div class="fl-qempty">В этом разделе планов нет</div>';
        return;
      }

      const html = items.map(function (p) {
        const active = state.plan && state.plan.id === p.id ? ' fl-qitem--on' : '';
        const meta = [];
        meta.push('<span class="fl-badge fl-badge--' + esc(p.status) + '">' + esc(STATUS_LABEL[p.status] || p.status) + '</span>');
        if (p.roomsCount > 0) meta.push(p.roomsCount + ' пом.');
        if (p.labeledBy) meta.push(esc(p.labeledBy));
        if (p.status === 'labeled' && p.labeledBy === state.me.id) meta.push('своя разметка');
        if (p.source === 'inbox') meta.push('inbox');
        const cmt = (p.status === 'returned' && p.comment)
          ? '<div class="fl-qitem__comment">' + esc(p.comment) + '</div>'
          : '';
        return '<button type="button" class="fl-qitem' + active + '" data-plan-id="' + esc(p.id) + '">' +
          '<div class="fl-qitem__name">' + esc(p.id) + '</div>' +
          '<div class="fl-qitem__meta">' + meta.join(' ') + '</div>' +
          cmt +
        '</button>';
      }).join('');
      elQList.innerHTML = html;
    }

    function renderUser() {
      if (typeof store.setMe === 'function') {
        elUserBox.innerHTML = '<label>Участник <input type="text" data-el="user-input" value="' + esc(state.me.name) + '"></label>';
        const inp = qs('[data-el="user-input"]');
        inp.addEventListener('change', function () {
          store.setMe(inp.value).then(function (u) {
            state.me = u;
            inp.value = u.name;
            renderQueue();
            updateButtons();
          });
        });
      } else {
        elUserBox.textContent = state.me.name;
      }
    }

    // ---------- преобразование координат и отрисовка холста ----------

    function resizeCanvas() {
      const rect = elViewport.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.max(1, Math.round(rect.width * dpr));
      const ch = Math.max(1, Math.round(rect.height * dpr));
      if (elCanvas.width !== cw || elCanvas.height !== ch) {
        elCanvas.width = cw;
        elCanvas.height = ch;
      }
      render();
    }

    function fitView() {
      if (!state.imgW || !state.imgH) return;
      const cw = elCanvas.width, ch = elCanvas.height;
      const pad = 24;
      const scale = Math.min((cw - pad * 2) / state.imgW, (ch - pad * 2) / state.imgH);
      state.zoom = clamp(scale, 0.05, 20);
      state.panX = (cw - state.imgW * state.zoom) / 2;
      state.panY = (ch - state.imgH * state.zoom) / 2;
      render();
    }

    function clientToImg(clientX, clientY) {
      const rect = elCanvas.getBoundingClientRect();
      const dpr = elCanvas.width / Math.max(1, rect.width);
      const cx = (clientX - rect.left) * dpr;
      const cy = (clientY - rect.top) * dpr;
      return [(cx - state.panX) / state.zoom, (cy - state.panY) / state.zoom];
    }

    function updateOverlayRect(x0, y0, x1, y1) {
      if (!overlayImgData || !state.labels) return;
      const w = state.imgW, h = state.imgH;
      const rx0 = clamp(Math.floor(x0), 0, w - 1);
      const ry0 = clamp(Math.floor(y0), 0, h - 1);
      const rx1 = clamp(Math.ceil(x1), 0, w - 1);
      const ry1 = clamp(Math.ceil(y1), 0, h - 1);
      if (rx1 < rx0 || ry1 < ry0) return;

      const data = overlayImgData.data;
      const labels = state.labels;
      const compMap = state.compMap;
      const roomCheck = state.roomCheck;

      for (let y = ry0; y <= ry1; y++) {
        const row = y * w;
        for (let x = rx0; x <= rx1; x++) {
          const i = row + x;
          const o = i * 4;
          const v = labels[i];
          if (roomCheck && v === CLS.ROOM && compMap && compMap[i] > 0) {
            const c = ROOM_PALETTE[(compMap[i] - 1) % ROOM_PALETTE.length];
            data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 205;
          } else {
            const c = CLASS_RGBA[v] || CLASS_RGBA[0];
            data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = c[3];
          }
        }
      }
      overlayCtx.putImageData(overlayImgData, 0, 0, rx0, ry0, rx1 - rx0 + 1, ry1 - ry0 + 1);
    }

    function rebuildFullOverlay() {
      if (!state.imgW || !state.imgH) return;
      overlayCanvas.width = state.imgW;
      overlayCanvas.height = state.imgH;
      overlayImgData = overlayCtx.createImageData(state.imgW, state.imgH);
      updateOverlayRect(0, 0, state.imgW - 1, state.imgH - 1);
    }

    function render() {
      const cw = elCanvas.width, ch = elCanvas.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      if (!state.img) return;

      ctx.save();
      ctx.translate(state.panX, state.panY);
      ctx.scale(state.zoom, state.zoom);
      ctx.imageSmoothingEnabled = state.zoom < 3;
      ctx.drawImage(state.img, 0, 0);

      if (state.opacity > 0.001 && state.labels) {
        ctx.save();
        ctx.globalAlpha = state.opacity;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(overlayCanvas, 0, 0);
        ctx.restore();
      }

      // Контур выбранного помещения
      if (state.selectedRoomId > 0) {
        const sel = state.rooms.filter(function (r) { return r.id === state.selectedRoomId; })[0];
        if (sel && sel.poly && sel.poly.length >= 3) {
          ctx.beginPath();
          ctx.moveTo(sel.poly[0][0], sel.poly[0][1]);
          for (let i = 1; i < sel.poly.length; i++) ctx.lineTo(sel.poly[i][0], sel.poly[i][1]);
          ctx.closePath();
          ctx.lineWidth = Math.max(2, 3 / state.zoom);
          ctx.strokeStyle = '#1d4ed8';
          ctx.stroke();
        }
      }

      // Подписи помещений в режиме проверки
      if (state.roomCheck && state.rooms.length) {
        const fontSize = Math.max(10, Math.round(13 / state.zoom));
        ctx.font = 'bold ' + fontSize + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, 3 / state.zoom);
        for (let i = 0; i < state.rooms.length; i++) {
          const r = state.rooms[i];
          const label = '#' + r.id + (r.areaM2 !== null ? ' ' + fmtNum(r.areaM2, 1) + ' м²' : '');
          ctx.strokeStyle = '#ffffff';
          ctx.strokeText(label, r.lx, r.ly);
          ctx.fillStyle = '#0f172a';
          ctx.fillText(label, r.lx, r.ly);
        }
      }

      // Отрезок масштаба
      const seg = scaleDraft || (state.scaleSegment ? [state.scaleSegment[0], state.scaleSegment[1]] : null);
      if (seg && seg[0] && seg[1]) {
        ctx.beginPath();
        ctx.moveTo(seg[0][0], seg[0][1]);
        ctx.lineTo(seg[1][0], seg[1][1]);
        ctx.lineWidth = Math.max(2, 2.5 / state.zoom);
        ctx.strokeStyle = '#0284c7';
        ctx.stroke();
        const r = Math.max(3, 4.5 / state.zoom);
        ctx.fillStyle = '#0284c7';
        ctx.beginPath(); ctx.arc(seg[0][0], seg[0][1], r, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(seg[1][0], seg[1][1], r, 0, Math.PI * 2); ctx.fill();
      }

      // Предпросмотр проёма
      if (pointerMode === 'opening' && openingStart && openingCur) {
        ctx.beginPath();
        ctx.moveTo(openingStart[0], openingStart[1]);
        ctx.lineTo(openingCur[0], openingCur[1]);
        ctx.lineWidth = state.brushSize;
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
        ctx.stroke();
      }

      // Предпросмотр лассо
      if (pointerMode === 'lasso' && lassoPts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(lassoPts[0][0], lassoPts[0][1]);
        for (let i = 1; i < lassoPts.length; i++) ctx.lineTo(lassoPts[i][0], lassoPts[i][1]);
        ctx.closePath();
        ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, 2 / state.zoom);
        ctx.strokeStyle = '#334155';
        ctx.stroke();
      }

      // Кольцо курсора кисти
      if (cursorImgPt && (state.tool === 'wall' || state.tool === 'room' || state.tool === 'opening') && !state.spaceDown) {
        ctx.beginPath();
        ctx.arc(cursorImgPt[0], cursorImgPt[1], Math.max(0.5, state.brushSize / 2), 0, Math.PI * 2);
        ctx.lineWidth = 1.5 / state.zoom;
        ctx.strokeStyle = '#0f172a';
        ctx.stroke();
      }

      ctx.restore();
      elZoomInfo.textContent = Math.round(state.zoom * 100) + '%';
    }

    // ---------- история отмен (патчи по изменённому прямоугольнику) ----------

    function copyPatch(arr, w, x0, y0, x1, y1) {
      const pw = x1 - x0 + 1, ph = y1 - y0 + 1;
      const out = new Uint8Array(pw * ph);
      for (let y = 0; y < ph; y++) {
        const srcOff = (y0 + y) * w + x0;
        out.set(arr.subarray(srcOff, srcOff + pw), y * pw);
      }
      return out;
    }

    function applyPatch(arr, w, x0, y0, x1, y1, patch) {
      const pw = x1 - x0 + 1, ph = y1 - y0 + 1;
      for (let y = 0; y < ph; y++) {
        const dstOff = (y0 + y) * w + x0;
        arr.set(patch.subarray(y * pw, (y + 1) * pw), dstOff);
      }
    }

    function pushUndoPatch(x0, y0, x1, y1, beforeBuf, afterBuf) {
      if (x1 < x0 || y1 < y0) return;
      state.undoStack.push({ x0: x0, y0: y0, x1: x1, y1: y1, before: beforeBuf, after: afterBuf });
      if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
      state.redoStack.length = 0;
      state.dirty = true;
      updateButtons();
    }

    function undo() {
      if (!state.undoStack.length || !state.labels) return;
      const p = state.undoStack.pop();
      applyPatch(state.labels, state.imgW, p.x0, p.y0, p.x1, p.y1, p.before);
      state.redoStack.push(p);
      state.dirty = true;
      if (state.roomCheck) {
        recomputeRoomsNow();
      } else {
        updateOverlayRect(p.x0, p.y0, p.x1, p.y1);
        scheduleRoomsRecompute();
        render();
      }
      updateButtons();
    }

    function redo() {
      if (!state.redoStack.length || !state.labels) return;
      const p = state.redoStack.pop();
      applyPatch(state.labels, state.imgW, p.x0, p.y0, p.x1, p.y1, p.after);
      state.undoStack.push(p);
      state.dirty = true;
      if (state.roomCheck) {
        recomputeRoomsNow();
      } else {
        updateOverlayRect(p.x0, p.y0, p.x1, p.y1);
        scheduleRoomsRecompute();
        render();
      }
      updateButtons();
    }

    // ---------- рисование на карте меток ----------

    function extendDirty(box, x0, y0, x1, y1) {
      const w = state.imgW, h = state.imgH;
      const cx0 = clamp(Math.floor(x0), 0, w - 1);
      const cy0 = clamp(Math.floor(y0), 0, h - 1);
      const cx1 = clamp(Math.ceil(x1), 0, w - 1);
      const cy1 = clamp(Math.ceil(y1), 0, h - 1);
      if (cx1 < cx0 || cy1 < cy0) return box;
      if (!box) return { x0: cx0, y0: cy0, x1: cx1, y1: cy1 };
      if (cx0 < box.x0) box.x0 = cx0;
      if (cy0 < box.y0) box.y0 = cy0;
      if (cx1 > box.x1) box.x1 = cx1;
      if (cy1 > box.y1) box.y1 = cy1;
      return box;
    }

    function paintDisc(cx, cy, radius, clsVal) {
      const w = state.imgW, h = state.imgH, labels = state.labels;
      const r = Math.max(0.5, radius);
      const r2 = r * r;
      const x0 = clamp(Math.floor(cx - r), 0, w - 1);
      const y0 = clamp(Math.floor(cy - r), 0, h - 1);
      const x1 = clamp(Math.ceil(cx + r), 0, w - 1);
      const y1 = clamp(Math.ceil(cy + r), 0, h - 1);
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - cy;
        const dy2 = dy * dy;
        const row = y * w;
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - cx;
          if (dx * dx + dy2 <= r2) labels[row + x] = clsVal;
        }
      }
      return { x0: x0, y0: y0, x1: x1, y1: y1 };
    }

    function paintStroke(p0, p1, diameter, clsVal) {
      const r = Math.max(0.5, diameter / 2);
      const dist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const step = Math.max(0.5, r * 0.45);
      const n = Math.max(1, Math.ceil(dist / step));
      let box = null;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const b = paintDisc(p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, r, clsVal);
        box = extendDirty(box, b.x0, b.y0, b.x1, b.y1);
      }
      if (box) {
        updateOverlayRect(box.x0, box.y0, box.x1, box.y1);
        strokeDirty = extendDirty(strokeDirty, box.x0, box.y0, box.x1, box.y1);
      }
    }

    // Линия проёма (класс 2) заданной толщины между точками a и b.
    function paintOpeningRect(a, b, thickness) {
      const w = state.imgW, h = state.imgH, labels = state.labels;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1) return;
      const half = Math.max(1, thickness / 2);
      const nx = -dy / len, ny = dx / len;
      const poly = [
        [a[0] + nx * half, a[1] + ny * half],
        [b[0] + nx * half, b[1] + ny * half],
        [b[0] - nx * half, b[1] - ny * half],
        [a[0] - nx * half, a[1] - ny * half]
      ];
      const rast = LM.rasterizePoly(poly, w, h);
      if (!rast.px) return;
      const x0 = rast.minX, y0 = rast.minY, x1 = Math.min(w - 1, rast.maxX - 1), y1 = rast.maxY;
      const before = copyPatch(labels, w, x0, y0, x1, y1);
      for (let y = rast.minY; y <= rast.maxY; y++) {
        const spans = rast.rows[y - rast.y0];
        if (!spans) continue;
        const row = y * w;
        for (let k = 0; k < spans.length; k += 2) labels.fill(CLS.OPENING, row + spans[k], row + spans[k + 1]);
      }
      const after = copyPatch(labels, w, x0, y0, x1, y1);
      pushUndoPatch(x0, y0, x1, y1, before, after);
      if (state.roomCheck) recomputeRoomsNow();
      else { updateOverlayRect(x0, y0, x1, y1); scheduleRoomsRecompute(); render(); }
    }

    function applyLassoOutside(pts) {
      if (!pts || pts.length < 3 || !state.labels) return;
      const w = state.imgW, h = state.imgH, labels = state.labels;
      const rast = LM.rasterizePoly(pts, w, h);
      if (!rast.px) return;
      const x0 = rast.minX, y0 = rast.minY, x1 = Math.min(w - 1, rast.maxX - 1), y1 = rast.maxY;
      const before = copyPatch(labels, w, x0, y0, x1, y1);
      for (let y = rast.minY; y <= rast.maxY; y++) {
        const spans = rast.rows[y - rast.y0];
        if (!spans) continue;
        const row = y * w;
        for (let k = 0; k < spans.length; k += 2) labels.fill(CLS.OUTSIDE, row + spans[k], row + spans[k + 1]);
      }
      const after = copyPatch(labels, w, x0, y0, x1, y1);
      pushUndoPatch(x0, y0, x1, y1, before, after);
      if (state.roomCheck) recomputeRoomsNow();
      else { updateOverlayRect(x0, y0, x1, y1); scheduleRoomsRecompute(); render(); }
    }

    function floodFillOutside(ix, iy) {
      const w = state.imgW, h = state.imgH, labels = state.labels;
      if (!labels || ix < 0 || iy < 0 || ix >= w || iy >= h) return;
      const start = iy * w + ix;
      const target = labels[start];
      if (target === CLS.OUTSIDE) return;
      const n = w * h;
      const visited = new Uint8Array(n);
      const queue = new Int32Array(n);
      let head = 0, tail = 0;
      visited[start] = 1;
      queue[tail++] = start;
      let x0 = ix, y0 = iy, x1 = ix, y1 = iy;
      while (head < tail) {
        const cur = queue[head++];
        const x = cur % w, y = (cur - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        let j;
        if (x > 0 && !visited[j = cur - 1] && labels[j] === target) { visited[j] = 1; queue[tail++] = j; }
        if (x + 1 < w && !visited[j = cur + 1] && labels[j] === target) { visited[j] = 1; queue[tail++] = j; }
        if (y > 0 && !visited[j = cur - w] && labels[j] === target) { visited[j] = 1; queue[tail++] = j; }
        if (y + 1 < h && !visited[j = cur + w] && labels[j] === target) { visited[j] = 1; queue[tail++] = j; }
      }
      const before = copyPatch(labels, w, x0, y0, x1, y1);
      for (let i = 0; i < tail; i++) labels[queue[i]] = CLS.OUTSIDE;
      const after = copyPatch(labels, w, x0, y0, x1, y1);
      pushUndoPatch(x0, y0, x1, y1, before, after);
      if (state.roomCheck) recomputeRoomsNow();
      else { updateOverlayRect(x0, y0, x1, y1); scheduleRoomsRecompute(); render(); }
    }

    // ---------- помещения и масштаб ----------

    function updateScaleCalc() {
      const basis = state.scaleBasis;
      let pxPerM = state.pxPerM;
      if (basis === 'segment') {
        const m = parseNum(elSegM.value);
        if (state.scaleSegment && state.scaleSegment[0] && state.scaleSegment[1] && m > 0) {
          const d = Math.hypot(state.scaleSegment[1][0] - state.scaleSegment[0][0], state.scaleSegment[1][1] - state.scaleSegment[0][1]);
          pxPerM = d > 0 ? Math.round((d / m) * 1000) / 1000 : null;
          state.scaleSegment = [state.scaleSegment[0], state.scaleSegment[1], m];
        } else {
          pxPerM = null;
        }
      } else if (basis === 'area') {
        const area = parseNum(elAreaM2.value);
        state.floorAreaM2 = area > 0 ? area : null;
        let sumPx = 0;
        for (let i = 0; i < state.rooms.length; i++) sumPx += state.rooms[i].px;
        pxPerM = (area > 0 && sumPx > 0) ? Math.round(Math.sqrt(sumPx / area) * 1000) / 1000 : null;
      } else {
        const v = parseNum(elPxPerM.value);
        pxPerM = v > 0 ? v : null;
      }
      state.pxPerM = pxPerM;
      for (let i = 0; i < state.rooms.length; i++) {
        state.rooms[i].areaM2 = pxPerM > 0 ? Math.round((state.rooms[i].px / (pxPerM * pxPerM)) * 100) / 100 : null;
      }
      renderScaleUi();
      renderRoomsList();
      render();
    }

    function renderScaleUi() {
      elScaleBasis.value = state.scaleBasis;
      qs('[data-scale-row="segment"]').style.display = state.scaleBasis === 'segment' ? '' : 'none';
      qs('[data-scale-row="area"]').style.display = state.scaleBasis === 'area' ? '' : 'none';
      qs('[data-scale-row="manual"]').style.display = (state.scaleBasis === 'printed' || state.scaleBasis === 'estimate') ? '' : 'none';
      const hasHint = state.plan && state.plan.hintScale > 0;
      btnUseHint.style.display = hasHint ? '' : 'none';
      if (hasHint) btnUseHint.textContent = fmtNum(state.plan.hintScale, 1) + ' т/м';

      if (state.pxPerM > 0) {
        let extra = '';
        if (state.scaleBasis === 'segment' && state.scaleSegment) {
          const d = Math.hypot(state.scaleSegment[1][0] - state.scaleSegment[0][0], state.scaleSegment[1][1] - state.scaleSegment[0][1]);
          extra = ' (' + Math.round(d) + ' т / ' + fmtNum(state.scaleSegment[2], 2) + ' м)';
        }
        elScaleInfo.textContent = 'Масштаб: ' + fmtNum(state.pxPerM, 2) + ' точек на метр' + extra;
      } else if (state.scaleBasis === 'segment') {
        elScaleInfo.textContent = 'Проведите отрезок на плане и введите его длину в метрах';
      } else if (state.scaleBasis === 'area') {
        elScaleInfo.textContent = 'Введите общую площадь этажа в м²';
      } else {
        elScaleInfo.textContent = 'Масштаб не задан';
      }
    }

    function recomputeRoomsNow() {
      if (roomsTimer) { clearTimeout(roomsTimer); roomsTimer = null; }
      if (!state.labels) return;
      const prev = state.rooms;
      const res = LM.extractRooms(state.labels, state.imgW, state.imgH, { pxPerM: state.pxPerM, minPx: MIN_ROOM_PX });
      LM.transferRoomMeta(prev, res.rooms, state.imgW, state.imgH);
      state.rooms = res.rooms;
      state.compMap = res.compMap;
      if (state.scaleBasis === 'area' && state.floorAreaM2 > 0) {
        let sumPx = 0;
        for (let i = 0; i < state.rooms.length; i++) sumPx += state.rooms[i].px;
        state.pxPerM = sumPx > 0 ? Math.round(Math.sqrt(sumPx / state.floorAreaM2) * 1000) / 1000 : null;
        for (let i = 0; i < state.rooms.length; i++) {
          state.rooms[i].areaM2 = state.pxPerM > 0 ? Math.round((state.rooms[i].px / (state.pxPerM * state.pxPerM)) * 100) / 100 : null;
        }
        renderScaleUi();
      }
      if (state.roomCheck) updateOverlayRect(0, 0, state.imgW - 1, state.imgH - 1);
      renderRoomsList();
      render();
    }

    function scheduleRoomsRecompute() {
      if (roomsTimer) clearTimeout(roomsTimer);
      roomsTimer = setTimeout(recomputeRoomsNow, 160);
    }

    function renderRoomsList() {
      let totalArea = 0;
      for (let i = 0; i < state.rooms.length; i++) {
        if (state.rooms[i].areaM2 > 0) totalArea += state.rooms[i].areaM2;
      }
      elRoomsTotal.textContent = state.rooms.length + ' шт.' + (state.pxPerM > 0 ? ', ' + fmtNum(totalArea, 1) + ' м²' : '');

      if (!state.rooms.length) {
        elRoomsList.innerHTML = '<div class="fl-qempty">Помещения класса 3 не найдены</div>';
        return;
      }

      const html = state.rooms.map(function (r, idx) {
        const sel = r.id === state.selectedRoomId ? ' fl-room--sel' : '';
        const areaTxt = r.areaM2 !== null ? (fmtNum(r.areaM2, 1) + ' м²') : (r.px + ' т²');
        return '<div class="fl-room' + sel + '" data-room-id="' + r.id + '">' +
          '<div class="fl-room__top" data-room-pick="' + r.id + '">' +
            '<span class="fl-sw" style="background:' + roomColorCss(idx) + '"></span>' +
            '<span class="fl-room__id">Помещение ' + r.id + '</span>' +
            '<span class="fl-room__area">' + areaTxt + '</span>' +
          '</div>' +
          '<div class="fl-room__inputs">' +
            '<input type="text" data-room-name="' + r.id + '" value="' + esc(r.name) + '" placeholder="Название (необязательно)">' +
            '<select data-room-purpose="' + r.id + '">' + buildPurposeOptionsHtml(r.purpose) + '</select>' +
          '</div>' +
        '</div>';
      }).join('');
      elRoomsList.innerHTML = html;
    }

    // ---------- предзаполнение в фоновом потоке ----------

    function ensureWorker() {
      if (worker) return worker;
      worker = new Worker(workerUrl);
      worker.onmessage = function (e) {
        const d = e.data || {};
        const p = workerPending[d.id];
        if (!p) return;
        delete workerPending[d.id];
        if (d.ok) p.resolve(d);
        else p.reject(new Error(d.error || 'Ошибка предзаполнения'));
      };
      worker.onerror = function (err) {
        const msg = err && err.message ? err.message : 'Сбой фонового потока';
        Object.keys(workerPending).forEach(function (k) {
          workerPending[k].reject(new Error(msg));
          delete workerPending[k];
        });
      };
      return worker;
    }

    function runPrefill(mode) {
      if (!state.plan || !state.imgRgba || state.busy) return Promise.resolve();
      state.busy = true;
      updateButtons();
      setMsg(mode === 'ai' ? 'Предзаполнение нейросетью...' : 'Поиск помещений по правилам...', false);

      const copy = new Uint8ClampedArray(state.imgRgba);
      const id = ++workerSeq;
      const w = ensureWorker();
      return new Promise(function (resolve, reject) {
        workerPending[id] = { resolve: resolve, reject: reject };
        w.postMessage({
          id: id,
          mode: mode,
          w: state.imgW,
          h: state.imgH,
          scale: state.pxPerM || (state.plan.hintScale || 0),
          buffer: copy.buffer
        }, [copy.buffer]);
      }).then(function (res) {
        const nextLabels = new Uint8Array(res.labels);
        const before = new Uint8Array(state.labels);
        state.labels = nextLabels;
        pushUndoPatch(0, 0, state.imgW - 1, state.imgH - 1, before, new Uint8Array(nextLabels));
        recomputeRoomsNow();
        updateOverlayRect(0, 0, state.imgW - 1, state.imgH - 1);
        render();
        setMsg('Предзаполнение выполнено за ' + res.ms + ' мс, помещений: ' + state.rooms.length, false);
      }).catch(function (err) {
        setMsg('Не удалось выполнить предзаполнение: ' + err.message, true);
      }).then(function () {
        state.busy = false;
        updateButtons();
      });
    }

    // ---------- загрузка и сохранение плана ----------

    function decodeImageBlob(blob) {
      return new Promise(function (resolve, reject) {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = function () {
          URL.revokeObjectURL(url);
          const cv = document.createElement('canvas');
          cv.width = img.naturalWidth;
          cv.height = img.naturalHeight;
          const c = cv.getContext('2d');
          c.drawImage(img, 0, 0);
          const rgba = c.getImageData(0, 0, cv.width, cv.height).data;
          resolve({ img: img, w: cv.width, h: cv.height, rgba: rgba });
        };
        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('Не удалось открыть файл плана этажа'));
        };
        img.src = url;
      });
    }

    function openPlan(id) {
      const item = state.plans.filter(function (p) { return p.id === id; })[0];
      if (!item) return Promise.resolve();
      if (state.dirty && state.plan && state.plan.id !== id) {
        if (typeof window.confirm === 'function' && !window.confirm('Есть несохранённые изменения. Открыть другой план?')) {
          return Promise.resolve();
        }
      }
      state.busy = true;
      updateButtons();
      setMsg('Загрузка плана ' + id + '...', false);

      return Promise.all([store.image(id), store.load(id)]).then(function (pair) {
        const imgBlob = pair[0];
        const gt = pair[1];
        return decodeImageBlob(imgBlob).then(function (pic) {
          state.plan = item;
          state.img = pic.img;
          state.imgW = pic.w;
          state.imgH = pic.h;
          state.imgRgba = pic.rgba;
          state.undoStack = [];
          state.redoStack = [];
          state.selectedRoomId = 0;
          state.dirty = false;
          elPlaceholder.style.display = 'none';

          const decodeP = (gt && gt.png)
            ? PNG.decodeGrayPng(gt.png).then(function (g) {
              if (g.w === pic.w && g.h === pic.h) return g.data;
              return new Uint8Array(pic.w * pic.h);
            })
            : Promise.resolve(new Uint8Array(pic.w * pic.h));

          return decodeP.then(function (labels) {
            state.labels = labels;
            const j = (gt && gt.json) ? gt.json : null;
            state.pxPerM = j && j.pxPerM > 0 ? j.pxPerM : null;
            state.scaleBasis = (j && j.scaleBasis) ? j.scaleBasis : (item.hintScale > 0 ? 'estimate' : 'segment');
            state.scaleSegment = (j && Array.isArray(j.scaleSegment)) ? j.scaleSegment : null;
            state.floorAreaM2 = (j && j.floorAreaM2 > 0) ? j.floorAreaM2 : null;
            state.status = (j && j.status) ? j.status : item.status;
            state.labeledBy = (j && j.labeledBy) ? j.labeledBy : item.labeledBy;
            state.labeledDate = (j && j.labeledDate) ? j.labeledDate : null;
            state.checkedBy = (j && j.checkedBy) ? j.checkedBy : item.checkedBy;
            state.checkedDate = (j && j.checkedDate) ? j.checkedDate : null;
            state.comment = (j && j.comment) ? j.comment : (item.comment || '');
            elReviewComment.value = '';

            elSegM.value = (state.scaleSegment && state.scaleSegment[2] > 0) ? String(state.scaleSegment[2]) : '';
            elAreaM2.value = state.floorAreaM2 > 0 ? String(state.floorAreaM2) : '';
            elPxPerM.value = state.pxPerM > 0 ? String(state.pxPerM) : '';

            // Первичное извлечение помещений и перенос имён из json
            const res = LM.extractRooms(state.labels, state.imgW, state.imgH, { pxPerM: state.pxPerM, minPx: MIN_ROOM_PX });
            if (j && Array.isArray(j.rooms) && j.rooms.length) {
              LM.transferRoomMeta(j.rooms, res.rooms, state.imgW, state.imgH);
            }
            state.rooms = res.rooms;
            state.compMap = res.compMap;

            rebuildFullOverlay();
            renderScaleUi();
            renderRoomsList();
            fitView();

            // Если план новый, отмечаем «в работе»
            if (state.status === 'new') {
              state.status = 'work';
              state.labeledBy = state.me.id;
              return store.setStatus(id, 'work', '').catch(function () { /* не блокируем открытие */ }).then(function () {
                return refreshList();
              });
            }
            renderQueue();
          });
        });
      }).then(function () {
        setMsg('Открыт план ' + id + ' (' + state.imgW + ' × ' + state.imgH + ')', false);
      }).catch(function (err) {
        setMsg('Ошибка открытия плана: ' + err.message, true);
      }).then(function () {
        state.busy = false;
        updateButtons();
      });
    }

    function buildPayload(nextStatus, commentText) {
      recomputeRoomsNow();
      const now = todayRu();
      let labeledBy = state.labeledBy;
      let labeledDate = state.labeledDate;
      let checkedBy = state.checkedBy;
      let checkedDate = state.checkedDate;
      let comment = state.comment || '';

      if (nextStatus === 'draft' || nextStatus === 'work') {
        labeledBy = state.me.id;
        labeledDate = now;
      } else if (nextStatus === 'labeled') {
        labeledBy = state.me.id;
        labeledDate = now;
        comment = '';
      } else if (nextStatus === 'checked') {
        checkedBy = state.me.id;
        checkedDate = now;
        comment = '';
      } else if (nextStatus === 'returned') {
        checkedBy = state.me.id;
        checkedDate = now;
        comment = commentText || '';
      }

      return {
        image: state.plan.image,
        w: state.imgW,
        h: state.imgH,
        pxPerM: state.pxPerM > 0 ? state.pxPerM : null,
        scaleBasis: state.scaleBasis,
        scaleSegment: state.scaleBasis === 'segment' ? state.scaleSegment : null,
        floorAreaM2: state.floorAreaM2 > 0 ? state.floorAreaM2 : null,
        rooms: state.rooms.map(function (r) {
          return {
            poly: r.poly,
            areaM2: r.areaM2,
            name: r.name || '',
            purpose: r.purpose || ''
          };
        }),
        status: nextStatus,
        labeledBy: labeledBy || state.me.id,
        labeledDate: labeledDate || now,
        checkedBy: checkedBy || null,
        checkedDate: checkedDate || null,
        comment: comment,
        date: now
      };
    }

    function savePlan(nextStatus, commentText) {
      if (!state.plan || !state.labels || state.busy) return Promise.resolve();
      if (nextStatus === 'returned' && (!commentText || !commentText.trim())) {
        setMsg('Укажите комментарий перед возвратом разметки', true);
        elReviewComment.focus();
        return Promise.resolve();
      }
      state.busy = true;
      updateButtons();
      setMsg('Сохранение разметки...', false);

      const payload = buildPayload(nextStatus, commentText ? commentText.trim() : '');
      return PNG.encodeGrayPng(state.labels, state.imgW, state.imgH).then(function (pngBlob) {
        return store.save(state.plan.id, pngBlob, payload);
      }).then(function () {
        state.status = payload.status;
        state.labeledBy = payload.labeledBy;
        state.labeledDate = payload.labeledDate;
        state.checkedBy = payload.checkedBy;
        state.checkedDate = payload.checkedDate;
        state.comment = payload.comment;
        state.dirty = false;
        elReviewComment.value = '';
        return refreshList();
      }).then(function () {
        setMsg('Сохранено (' + (STATUS_LABEL[state.status] || state.status) + ')', false);
      }).catch(function (err) {
        setMsg('Не удалось сохранить: ' + err.message, true);
      }).then(function () {
        state.busy = false;
        updateButtons();
      });
    }

    function refreshList() {
      return store.list().then(function (list) {
        state.plans = Array.isArray(list) ? list : [];
        if (state.plan) {
          const updated = state.plans.filter(function (p) { return p.id === state.plan.id; })[0];
          if (updated) state.plan = updated;
        }
        renderQueue();
        updateButtons();
      });
    }

    // ---------- выбор инструментов ----------

    function setTool(tool) {
      state.tool = tool;
      qsa('[data-tool]').forEach(function (btn) {
        btn.classList.toggle('fl-btn--on', btn.getAttribute('data-tool') === tool);
      });
      elViewport.style.cursor = tool === 'pan' ? 'grab' : (tool === 'fill' || tool === 'scale' ? 'crosshair' : 'default');
      render();
    }

    function setBrushSize(sz) {
      state.brushSize = clamp(Math.round(sz), 1, 40);
      elBrush.value = String(state.brushSize);
      elBrushVal.textContent = String(state.brushSize);
      render();
    }

    function toggleRoomCheck() {
      state.roomCheck = !state.roomCheck;
      if (state.roomCheck) recomputeRoomsNow();
      else if (state.labels) { updateOverlayRect(0, 0, state.imgW - 1, state.imgH - 1); render(); }
      updateButtons();
    }

    // ---------- события указателя и масштабирования ----------

    function onPointerDown(e) {
      if (!state.img || !state.labels) return;
      elCanvas.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Два пальца: масштабирование и перемещение
      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          zoom: state.zoom,
          panX: state.panX,
          panY: state.panY
        };
        pointerActive = false;
        pointerMode = '';
        strokeSnap = null;
        return;
      }

      const pt = clientToImg(e.clientX, e.clientY);
      const ix = Math.floor(pt[0]), iy = Math.floor(pt[1]);

      if (e.button === 1 || state.spaceDown || state.tool === 'pan') {
        pointerActive = true;
        pointerMode = 'pan';
        panStart = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
        return;
      }
      if (e.button !== 0) return;

      // В режиме проверки помещений клик с зажатым Alt выбирает помещение
      if (state.roomCheck && e.altKey && state.compMap && ix >= 0 && iy >= 0 && ix < state.imgW && iy < state.imgH) {
        const rid = state.compMap[iy * state.imgW + ix];
        if (rid > 0) selectRoom(rid, true);
        return;
      }

      if (state.tool === 'fill') {
        floodFillOutside(ix, iy);
        return;
      }

      if (state.tool === 'wall' || state.tool === 'room') {
        pointerActive = true;
        pointerMode = 'draw';
        strokeSnap = new Uint8Array(state.labels);
        strokeDirty = null;
        lastImgPt = pt;
        paintStroke(pt, pt, state.brushSize, state.tool === 'wall' ? CLS.WALL : CLS.ROOM);
        render();
        return;
      }

      if (state.tool === 'opening') {
        pointerActive = true;
        pointerMode = 'opening';
        openingStart = pt;
        openingCur = pt;
        render();
        return;
      }

      if (state.tool === 'lasso') {
        pointerActive = true;
        pointerMode = 'lasso';
        lassoPts = [pt];
        render();
        return;
      }

      if (state.tool === 'scale') {
        pointerActive = true;
        pointerMode = 'scale';
        scaleDraft = [pt, pt];
        render();
      }
    }

    function onPointerMove(e) {
      if (!state.img) return;
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (activePointers.size === 2 && pinchStart) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = elCanvas.getBoundingClientRect();
        const dpr = elCanvas.width / Math.max(1, rect.width);
        const factor = dist / pinchStart.dist;
        const nextZoom = clamp(pinchStart.zoom * factor, 0.05, 20);
        const rx = (pinchStart.midX - rect.left) * dpr;
        const ry = (pinchStart.midY - rect.top) * dpr;
        const imgX = (rx - pinchStart.panX) / pinchStart.zoom;
        const imgY = (ry - pinchStart.panY) / pinchStart.zoom;
        state.zoom = nextZoom;
        state.panX = (midX - rect.left) * dpr - imgX * nextZoom;
        state.panY = (midY - rect.top) * dpr - imgY * nextZoom;
        render();
        return;
      }

      const pt = clientToImg(e.clientX, e.clientY);
      cursorImgPt = pt;
      const ix = Math.floor(pt[0]), iy = Math.floor(pt[1]);
      if (ix >= 0 && iy >= 0 && ix < state.imgW && iy < state.imgH) {
        elCoords.textContent = ix + ', ' + iy;
      } else {
        elCoords.textContent = '';
      }

      if (!pointerActive) {
        render();
        return;
      }

      if (pointerMode === 'pan' && panStart) {
        const rect = elCanvas.getBoundingClientRect();
        const dpr = elCanvas.width / Math.max(1, rect.width);
        state.panX = panStart.panX + (e.clientX - panStart.x) * dpr;
        state.panY = panStart.panY + (e.clientY - panStart.y) * dpr;
        render();
      } else if (pointerMode === 'draw' && lastImgPt) {
        paintStroke(lastImgPt, pt, state.brushSize, state.tool === 'wall' ? CLS.WALL : CLS.ROOM);
        lastImgPt = pt;
        render();
      } else if (pointerMode === 'opening') {
        openingCur = pt;
        render();
      } else if (pointerMode === 'lasso') {
        const prev = lassoPts[lassoPts.length - 1];
        if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 2) lassoPts.push(pt);
        render();
      } else if (pointerMode === 'scale' && scaleDraft) {
        scaleDraft[1] = pt;
        render();
      }
    }

    function finishPointer(e) {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStart = null;
      if (!pointerActive) return;

      if (pointerMode === 'draw' && strokeSnap && strokeDirty) {
        const b = strokeDirty;
        const before = copyPatch(strokeSnap, state.imgW, b.x0, b.y0, b.x1, b.y1);
        const after = copyPatch(state.labels, state.imgW, b.x0, b.y0, b.x1, b.y1);
        pushUndoPatch(b.x0, b.y0, b.x1, b.y1, before, after);
        if (state.roomCheck) recomputeRoomsNow();
        else scheduleRoomsRecompute();
      } else if (pointerMode === 'opening' && openingStart && openingCur) {
        paintOpeningRect(openingStart, openingCur, state.brushSize);
      } else if (pointerMode === 'lasso' && lassoPts.length >= 3) {
        applyLassoOutside(lassoPts);
      } else if (pointerMode === 'scale' && scaleDraft) {
        const d = Math.hypot(scaleDraft[1][0] - scaleDraft[0][0], scaleDraft[1][1] - scaleDraft[0][1]);
        if (d >= 3) {
          const r1 = function (x) { return Math.round(x * 10) / 10; };
          const curM = parseNum(elSegM.value) || (state.scaleSegment ? state.scaleSegment[2] : 0) || 10;
          state.scaleBasis = 'segment';
          state.scaleSegment = [[r1(scaleDraft[0][0]), r1(scaleDraft[0][1])], [r1(scaleDraft[1][0]), r1(scaleDraft[1][1])], curM];
          elSegM.value = String(curM);
          state.dirty = true;
          updateScaleCalc();
          updateButtons();
          elSegM.focus();
          elSegM.select();
        }
      }

      pointerActive = false;
      pointerMode = '';
      strokeSnap = null;
      strokeDirty = null;
      lastImgPt = null;
      panStart = null;
      openingStart = null;
      openingCur = null;
      lassoPts = [];
      scaleDraft = null;
      render();
    }

    function onWheel(e) {
      if (!state.img) return;
      e.preventDefault();
      const rect = elCanvas.getBoundingClientRect();
      const dpr = elCanvas.width / Math.max(1, rect.width);
      const cx = (e.clientX - rect.left) * dpr;
      const cy = (e.clientY - rect.top) * dpr;
      const imgX = (cx - state.panX) / state.zoom;
      const imgY = (cy - state.panY) / state.zoom;
      const factor = e.deltaY < 0 ? 1.15 : (1 / 1.15);
      const nextZoom = clamp(state.zoom * factor, 0.05, 20);
      state.zoom = nextZoom;
      state.panX = cx - imgX * nextZoom;
      state.panY = cy - imgY * nextZoom;
      render();
    }

    function selectRoom(rid, scroll) {
      state.selectedRoomId = rid;
      renderRoomsList();
      render();
      if (scroll) {
        const row = qs('[data-room-id="' + rid + '"]');
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
      }
    }

    // ---------- обработчики интерфейса ----------

    function onRootClick(e) {
      const target = e.target;
      const toolBtn = target.closest ? target.closest('[data-tool]') : null;
      if (toolBtn) { setTool(toolBtn.getAttribute('data-tool')); return; }

      const tabBtn = target.closest ? target.closest('[data-tab]') : null;
      if (tabBtn) { state.tab = tabBtn.getAttribute('data-tab'); renderQueue(); return; }

      const planBtn = target.closest ? target.closest('[data-plan-id]') : null;
      if (planBtn) { openPlan(planBtn.getAttribute('data-plan-id')); return; }

      const pickRoom = target.closest ? target.closest('[data-room-pick]') : null;
      if (pickRoom) { selectRoom(Number(pickRoom.getAttribute('data-room-pick')), false); return; }

      const actBtn = target.closest ? target.closest('[data-act]') : null;
      if (!actBtn) return;
      const act = actBtn.getAttribute('data-act');
      if (act === 'toggle-queue') {
        state.queueOpen = !state.queueOpen;
        elQueue.classList.toggle('fl-queue--collapsed', !state.queueOpen);
        resizeCanvas();
      } else if (act === 'prefill') runPrefill('rules');
      else if (act === 'prefill-ai') runPrefill('ai');
      else if (act === 'save-draft') savePlan('draft', '');
      else if (act === 'send-review') savePlan('labeled', '');
      else if (act === 'approve') savePlan('checked', '');
      else if (act === 'reject') savePlan('returned', elReviewComment.value);
      else if (act === 'room-check') toggleRoomCheck();
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'fit') fitView();
      else if (act === 'help') {
        state.helpOpen = !state.helpOpen;
        elHelp.style.display = state.helpOpen ? '' : 'none';
      } else if (act === 'draw-scale') {
        state.scaleBasis = 'segment';
        renderScaleUi();
        setTool('scale');
      } else if (act === 'use-hint' && state.plan && state.plan.hintScale > 0) {
        state.scaleBasis = 'estimate';
        elPxPerM.value = String(state.plan.hintScale);
        state.dirty = true;
        updateScaleCalc();
        updateButtons();
      }
    }

    function onRoomsInput(e) {
      const t = e.target;
      if (t.hasAttribute('data-room-name')) {
        const rid = Number(t.getAttribute('data-room-name'));
        const r = state.rooms.filter(function (x) { return x.id === rid; })[0];
        if (r) {
          r.name = t.value;
          state.dirty = true;
          updateButtons();
          if (!r.purpose && Presets && Presets.guessPurpose) {
            const g = Presets.guessPurpose(r.name);
            if (g) {
              r.purpose = g;
              const sel = qs('[data-room-purpose="' + rid + '"]');
              if (sel) sel.value = g;
            }
          }
        }
      } else if (t.hasAttribute('data-room-purpose')) {
        const rid = Number(t.getAttribute('data-room-purpose'));
        const r = state.rooms.filter(function (x) { return x.id === rid; })[0];
        if (r) { r.purpose = t.value; state.dirty = true; updateButtons(); }
      }
    }

    function onKeyDown(e) {
      const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        savePlan('draft', '');
        return;
      }
      if (typing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        state.spaceDown = true;
        elViewport.style.cursor = 'grab';
        return;
      }
      const k = e.key.toLowerCase();
      if (k === '1') setTool('wall');
      else if (k === '2') setTool('opening');
      else if (k === '3') setTool('room');
      else if (k === '4') setTool('lasso');
      else if (k === '5') setTool('fill');
      else if (k === '6') setTool('scale');
      else if (k === 'r' || k === 'к') toggleRoomCheck();
      else if (k === '[' || k === 'х') setBrushSize(state.brushSize - 2);
      else if (k === ']' || k === 'ъ') setBrushSize(state.brushSize + 2);
      else if (k === '0') fitView();
      else if (k === '?') { state.helpOpen = !state.helpOpen; elHelp.style.display = state.helpOpen ? '' : 'none'; }
    }

    function onKeyUp(e) {
      if (e.code === 'Space') {
        state.spaceDown = false;
        setTool(state.tool);
      }
    }

    rootElement.addEventListener('click', onRootClick);
    elQSearch.addEventListener('input', function () { state.search = elQSearch.value; renderQueue(); });
    elBrush.addEventListener('input', function () { setBrushSize(Number(elBrush.value)); });
    elOpacity.addEventListener('input', function () {
      const v = clamp(Number(elOpacity.value), 0, 100);
      state.opacity = v / 100;
      elOpacityVal.textContent = v + '%';
      render();
    });
    elScaleBasis.addEventListener('change', function () {
      state.scaleBasis = elScaleBasis.value;
      state.dirty = true;
      updateScaleCalc();
      updateButtons();
    });
    elSegM.addEventListener('input', function () { state.dirty = true; updateScaleCalc(); updateButtons(); });
    elAreaM2.addEventListener('input', function () { state.dirty = true; updateScaleCalc(); updateButtons(); });
    elPxPerM.addEventListener('input', function () { state.dirty = true; updateScaleCalc(); updateButtons(); });
    elRoomsList.addEventListener('input', onRoomsInput);
    elRoomsList.addEventListener('change', onRoomsInput);

    elCanvas.addEventListener('pointerdown', onPointerDown);
    elCanvas.addEventListener('pointermove', onPointerMove);
    elCanvas.addEventListener('pointerup', finishPointer);
    elCanvas.addEventListener('pointercancel', finishPointer);
    elCanvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', resizeCanvas);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // ---------- инициализация ----------

    resizeCanvas();
    const aiP = typeof store.aiStatus === 'function' ? store.aiStatus() : Promise.resolve({ available: !!opts.aiAvailable });
    Promise.all([store.me(), store.list(), aiP]).then(function (all) {
      state.me = all[0] || { id: 'owner', name: 'owner' };
      state.plans = Array.isArray(all[1]) ? all[1] : [];
      state.aiAvailable = !!(all[2] && all[2].available);
      renderUser();
      renderQueue();
      updateButtons();
      setMsg('Загружено планов: ' + state.plans.length, false);
    }).catch(function (err) {
      setMsg('Ошибка загрузки списка планов: ' + err.message, true);
    });

    return {
      open: openPlan,
      refresh: refreshList,
      prefill: runPrefill,
      save: savePlan,
      toggleRoomCheck: toggleRoomCheck,
      setTool: setTool,
      getState: function () {
        return {
          planId: state.plan ? state.plan.id : null,
          status: state.status,
          roomsCount: state.rooms.length,
          pxPerM: state.pxPerM,
          dirty: state.dirty,
          plansCount: state.plans.length
        };
      },
      destroy: function () {
        if (worker) { worker.terminate(); worker = null; }
        window.removeEventListener('resize', resizeCanvas);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        rootElement.innerHTML = '';
      }
    };
  }

  return { mount: mount };
}));
