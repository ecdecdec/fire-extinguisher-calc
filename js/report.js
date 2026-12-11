/*
 * PDF-отчёт: описание документа для pdfmake из результата расчёта.
 * Чистая функция — без DOM и без pdfmake, поэтому проверяется тестами в Node.
 * В браузере: pdfMake.createPdf(FireReport.buildDoc(result, meta), null, FireReport.FONTS).
 *
 * Отчёт оформлен как служебный документ, а не как экран приложения: шрифт с засечками
 * (Tinos — метрика Times New Roman), только чёрный цвет, пронумерованные разделы,
 * таблицы с сеткой, вывод обычной фразой, подписи, приложения с новой страницы.
 * Без плашек, карточек, цветных полос и надписей заглавными буквами с разрядкой.
 *
 * Первая страница: сведения об объекте, требуемое количество по этажам, сверка
 * с фактом, нарушения и меры, вывод, подписи. Приложения: схемы размещения, расчёт
 * по помещениям, требования и допущения.
 *
 * В тексте только знаки из подмножества шрифта vendor/fonts/Tinos-*.ttf
 * (проверяет tests/report.test.js).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./norms.js'), require('./engine.js'), require('./plan.js'), require('./texts-kk.js'));
  else root.FireReport = factory(root.FireNorms, root.FireEngine, root.FirePlan, root.FireTextsKk);
}(typeof self !== 'undefined' ? self : this, function (N, E, PL, KK) {
  'use strict';

  function isKk(lang) { return lang === 'kk' && !!KK; }

  const APP_NAME = 'flan';
  const KIND_LABEL = {
    public: 'Общественное здание',
    industrial: 'Производственное здание',
    warehouse: 'Складское здание'
  };
  // Шрифт отчёта: файлы лежат в pdfMake.vfs (vendor/vfs_report.js).
  const FONTS = { Tinos: { normal: 'Tinos-Regular.ttf', bold: 'Tinos-Bold.ttf', italics: 'Tinos-Regular.ttf', bolditalics: 'Tinos-Bold.ttf' } };
  const INK = '#000000';
  const SOFT = '#333333';

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function formatDate(value) {
    if (!value) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
    if (m) return m[3] + '.' + m[2] + '.' + m[1];
    const d = value instanceof Date ? value : new Date(value);
    if (isNaN(d.getTime())) return String(value);
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
  }

  function isoDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function plural(n, a, b, c) { return E.plural(n, a, b, c); }

  // ---------- QR-код ----------

  // Ёмкость QR-кода в байтах при уровне коррекции L, версии 1–40.
  const QR_CAP_L = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367, 425, 458, 520, 586, 644, 718, 792, 858,
    929, 1003, 1091, 1171, 1273, 1367, 1465, 1528, 1628, 1732, 1840, 1952, 2068, 2188, 2303, 2431, 2563, 2699, 2809, 2953];

  // Сторона QR-кода со ссылкой, pt. pdfmake округляет клетку вниз до целого пункта, поэтому
  // сторона кратна числу клеток (с запасом на версию больше). Клетка 1 pt (0,35 мм), у короткой
  // ссылки 2 pt: код 2–4 см, как обычно на документах. С бумаги читается камерой телефона,
  // с экрана — при увеличении страницы.
  function qrSide(text) {
    const bytes = new TextEncoder().encode(text).length;
    let v = 1;
    while (v < 40 && QR_CAP_L[v - 1] < bytes) v += 1;
    const n = 17 + 4 * v;
    return (2 * (n + 4) <= 92 ? 2 : 1) * (n + 4);
  }

  // ---------- таблицы ----------

  // Таблица с сеткой тонких чёрных линий, как в служебных документах.
  const GRID = {
    hLineWidth: function () { return 0.5; },
    vLineWidth: function () { return 0.5; },
    hLineColor: function () { return INK; },
    vLineColor: function () { return INK; },
    paddingLeft: function () { return 4; },
    paddingRight: function () { return 4; },
    paddingTop: function () { return 1.5; },
    paddingBottom: function () { return 1.5; }
  };

  function th(text, extra) { return Object.assign({ text: text, bold: true, alignment: 'center' }, extra || {}); }
  function num(value, extra) { return Object.assign({ text: value === '' || value === null || value === undefined ? '' : String(value), alignment: 'center' }, extra || {}); }
  function heading(text) { return { text: text, style: 'section' }; }

  // Тип огнетушителя для таблиц: «ОП-5, порошковый, заряд ABC(E)».
  function typeName(t, kk) {
    if (kk) return KK.report.typeName(t);
    const kind = t.kind === 'wheeled' ? 'передвижной' : '';
    if (t.kind === 'shield') return t.code + ', щит пожарный (комплект)';
    if (t.agent === 'powder') return t.code + ', порошковый' + (kind ? ' ' + kind : '') + ', заряд ' + (t.charge || 'ABC(E)');
    if (t.agent === 'co2') return t.code + ', углекислотный' + (kind ? ' ' + kind : '');
    return t.code + (t.name ? ', ' + t.name : '');
  }
  function lineKey(l) { return l.kind + '|' + l.code + '|' + l.charge; }

  function floorRooms(f) {
    let n = 0, area = 0;
    f.units.forEach(function (u) { u.rooms.forEach(function (r) { n += r.count; area += r.area * r.count; }); });
    return { n: n, area: area };
  }

  // ---------- разделы первой страницы ----------

  function actText(b, lang) {
    const no = String(b.actNo || '').trim();
    const dt = formatDate(b.actDate);
    const noPart = no ? (/^№/.test(no) ? no : '№ ' + no) : '';
    if (isKk(lang)) return KK.report.actText(noPart, dt);
    if (noPart && dt) return noPart + ' от ' + dt;
    return noPart || (dt ? 'от ' + dt : '');
  }

  function subjectText(b) {
    return [b.owner, b.name].map(function (x) { return String(x || '').trim(); }).filter(Boolean).join(', ');
  }

  // Версия приложения: из meta, из window.FIRECALC_CONFIG (браузер) или из package.json (Node, тесты).
  function appVersionOf(meta, kk) {
    if (meta && meta.appVersion) return String(meta.appVersion);
    let c = (meta && meta.config) || null;
    if (!c && typeof window !== 'undefined') c = window.FIRECALC_CONFIG || null;
    if (!c && typeof self !== 'undefined') c = self.FIRECALC_CONFIG || null;
    if (!c && typeof module === 'object' && module.exports && typeof require === 'function') {
      try { c = { version: require('../package.json').version }; } catch (e) { c = null; }
    }
    if (c && c.version) return kk ? KK.report.buildLabel(c.version, c.build) : (c.version + (c.build ? ' (сборка ' + c.build + ')' : ''));
    return '';
  }

  function objectTable(result, kk) {
    const b = result.building, s = result.summary;
    const kind = (kk ? KK.report.kindLabel[b.kind] : KIND_LABEL[b.kind]) || '';
    const size = kk
      ? KK.report.objectSize(s.floors, s.rooms, E.fmt(s.area))
      : (s.floors + ' ' + plural(s.floors, 'этаж', 'этажа', 'этажей') + ', ' + s.rooms + ' ' +
        plural(s.rooms, 'помещение', 'помещения', 'помещений') + ', ' + E.fmt(s.area) + ' м²');
    const hf = kk ? KK.report.headerFields : null;
    const rows = kk
      ? [
        [hf.authority, b.authority],
        [hf.act, actText(b, 'kk')],
        [hf.subject, subjectText(b)],
        [hf.bin, b.bin],
        [hf.address, b.address],
        [hf.purposeArea, (kind ? kind + ': ' : '') + size]
      ]
      : [
        ['Государственный орган, назначивший проверку/профилактического контроля с посещением субъекта (объекта) контроля и надзора', b.authority],
        ['Акт о назначении проверки/профилактического контроля с посещением субъекта (объекта) контроля и надзора (№, дата)', actText(b)],
        ['Наименование субъекта (объекта) контроля и надзора', subjectText(b)],
        ['(Индивидуальный идентификационный номер), бизнес-идентификационный номер субъекта (объекта) контроля и надзора', b.bin],
        ['Адрес места нахождения', b.address],
        ['Функциональное назначение, площадь', (kind ? kind + ': ' : '') + size]
      ];
    return { table: { widths: [248, '*'], body: rows.map(function (r) { return [r[0], r[1] || '']; }) }, layout: GRID, fontSize: 9.5, lineHeight: 1.05 };
  }

  // Требуемое количество: типы по строкам, этажи по столбцам (до пяти этажей), итог.
  function needTable(result, kk) {
    const floors = result.floors.filter(function (f) { return f.units.length; });
    const byFloor = floors.length > 1 && floors.length <= 5;
    const nh = kk ? KK.report.needHead : null;
    const head = [th(kk ? nh.no : '№'), th(kk ? nh.type : 'Тип огнетушителя')];
    if (byFloor) floors.forEach(function (f) { head.push(th(f.name)); });
    head.push(th(kk ? nh.total : 'Всего, шт.'));
    const body = [head];
    const sums = floors.map(function () { return 0; });
    let total = 0, shields = 0;
    result.totals.forEach(function (t, i) {
      const row = [num(i + 1), typeName(t, kk)];
      if (byFloor) {
        floors.forEach(function (f, fi) {
          let c = 0;
          f.units.forEach(function (u) { u.lines.forEach(function (l) { if (lineKey(l) === lineKey(t)) c += l.count; }); });
          if (t.kind !== 'shield') sums[fi] += c;
          row.push(num(c || ''));
        });
      }
      row.push(num(t.count, { bold: true }));
      if (t.kind === 'shield') shields += t.count; else total += t.count;
      body.push(row);
    });
    const foot = [{ text: kk ? KK.report.needFoot : 'Итого огнетушителей', bold: true, colSpan: 2 }, {}];
    if (byFloor) sums.forEach(function (c) { foot.push(num(c, { bold: true })); });
    foot.push(num(total, { bold: true }));
    body.push(foot);
    const widths = [18, '*'];
    if (byFloor) floors.forEach(function () { widths.push(52); });
    widths.push(56);
    const out = [{ table: { headerRows: 1, widths: widths, body: body }, layout: GRID, fontSize: 10, lineHeight: 1.05 }];
    if (shields) out.push({ text: kk ? KK.report.shieldsNote(shields) : ('Пожарные щиты (комплектов): ' + shields + '; в итог огнетушителей не входят.'), style: 'note' });
    return out;
  }

  function checkTable(result, kk) {
    const c = result.check;
    const ch = kk ? KK.report.checkHead : null;
    const body = [
      [th(kk ? ch.floor : 'Этаж', { rowSpan: 2 }), th(kk ? ch.op : 'Порошковые (ОП)', { colSpan: 3 }), {}, {}, th(kk ? ch.ou : 'Углекислотные (ОУ)', { colSpan: 3 }), {}, {}],
      [{}, th(kk ? ch.req : 'требуется'), th(kk ? ch.inst : 'установлено'), th(kk ? ch.def : 'недостаёт'), th(kk ? ch.req : 'требуется'), th(kk ? ch.inst : 'установлено'), th(kk ? ch.def : 'недостаёт')]
    ];
    result.floors.forEach(function (f) {
      if (!f.units.length) return;
      if (!f.check) { body.push([f.name, { text: kk ? ch.unchecked : 'наличие не проверялось', colSpan: 6, alignment: 'center' }, {}, {}, {}, {}, {}]); return; }
      const k = f.check;
      body.push([f.name, num(k.requiredOP), num(k.installedOP), num(k.deficitOP || '', { bold: true }), num(k.requiredOU), num(k.installedOU), num(k.deficitOU || '', { bold: true })]);
    });
    body.push([{ text: kk ? ch.total : 'Итого', bold: true }, num(c.requiredOP, { bold: true }), num(c.installedOP, { bold: true }), num(c.deficitOP || '', { bold: true }),
      num(c.requiredOU, { bold: true }), num(c.installedOU, { bold: true }), num(c.deficitOU || '', { bold: true })]);
    const out = [{ table: { headerRows: 2, widths: kk ? ['*', 58, 60, 56, 58, 60, 56] : ['*', 54, 62, 58, 54, 62, 58], body: body }, layout: GRID, fontSize: kk ? 9.5 : 10, lineHeight: 1.05 }];
    if (result.floors.some(function (f) { return f.fromPlan; })) {
      out.push({ text: kk ? KK.report.checkFromPlanNote : 'На этажах со схемой количество установленных огнетушителей взято с неё (отмечено при осмотре).', style: 'note' });
    }
    return out;
  }

  function findingsTable(findings, kk) {
    const list = findings.filter(function (f) { return f.level === 'bad'; }).concat(findings.filter(function (f) { return f.level !== 'bad'; }));
    const fh = kk ? KK.report.findingsHead : null;
    const body = [[th(kk ? fh.no : '№'), th(kk ? fh.place : 'Место'), th(kk ? fh.what : 'Выявлено'), th(kk ? fh.action : 'Необходимо'), th(kk ? fh.ref : 'Основание')]];
    list.forEach(function (f, i) {
      body.push([num(i + 1), f.floor + (f.place ? ', ' + f.place : ''), f.what || f.text, f.action || '', { text: f.ref, fontSize: 9 }]);
    });
    return { table: { headerRows: 1, widths: [18, 80, '*', '*', 74], body: body }, layout: GRID, fontSize: 10, lineHeight: 1.05 };
  }

  // Вывод по п. 51 Приложения 3 к совместному приказу МВД РК № 758 и МНЭ РК № 31 от 30.10.2018.
  function conclusion(result, audit, kk) {
    const c = result.check, s = result.summary, findings = audit ? audit.findings : [];
    if (!result.totals.length) return { text: kk ? KK.report.conclusionEmpty : 'Помещения не введены или по нормам огнетушители не требуются, расчёт не выполнен.' };
    if (!c) {
      if (kk) return { text: KK.report.conclusionNoCheck(s.portable, s.wheeled) };
      const parts = ['Для объекта требуется ' + s.portable + ' ' + plural(s.portable, 'переносной огнетушитель', 'переносных огнетушителя', 'переносных огнетушителей')];
      if (s.wheeled) parts.push(s.wheeled + ' ' + plural(s.wheeled, 'передвижной', 'передвижных', 'передвижных'));
      return { text: parts.join(' и ') + ' (раздел 2). Фактическое наличие огнетушителей не проверялось.' };
    }
    const place = findings.filter(function (f) { return f.level === 'bad' && f.kind !== 'deficit'; }).length;
    const warn = findings.filter(function (f) { return f.level === 'warn'; }).length;
    const note = findings.filter(function (f) { return f.level === 'note'; }).length;
    const floors = result.floors.filter(function (f) { return f.units.length; }).length;
    const bad = !c.ok || place > 0;
    const details = [];
    if (bad) details.push(kk ? KK.report.degreeSignificant : 'Степень нарушения: значительное (приложение 1 к тому же приказу, строка 57).');
    if (!c.ok) details.push(c.text);
    if (place) details.push(kk ? KK.report.detailPlacement(place) : ('Нарушений размещения: ' + place + '.'));
    if (warn) details.push(kk ? KK.report.detailWarn(warn) : ('Требует проверки на месте: ' + warn + '.'));
    if (c.floorsChecked < floors) details.push(kk ? KK.report.detailUnchecked(floors - c.floorsChecked) : ('Не проверено этажей: ' + (floors - c.floorsChecked) + '.'));
    if (note) details.push(kk ? KK.report.detailNote(note) : ('Рекомендуемых мер: ' + note + '.'));
    return {
      text: [
        kk
          ? KK.report.conclusionReq51Prefix
          : 'Приложение 3 к совместному приказу МВД РК от 30.10.2018 № 758 и МНЭ РК от 30.10.2018 № 31, п. 51: Наличие требуемого количества исправных и прошедших техническое обслуживание первичных средств пожаротушения. Осуществление эксплуатации и технического обслуживания огнетушителей в соответствии с требованиями документов по стандартизации: ',
        { text: kk ? (bad ? KK.report.verdictBad : KK.report.verdictOk) : (bad ? 'не соответствует' : 'соответствует'), bold: true },
        '.' + (details.length ? ' ' + details.join(' ') : '')
      ],
      fontSize: 10,
      lineHeight: 1.1
    };
  }

  // Подпись: одна таблица, значения в первой строке с нижней чертой, подписи под чертой во второй.
  // Подписи (должность, подпись, ФИО) стоят на одной линии, даже если должность переносится.
  function signature(role, raw, kk) {
    const parts = String(raw || '').split(',');
    const name = parts[0].trim();
    const pos = parts.slice(1).join(',').trim();
    const none = [false, false, false, false];
    const under = [false, false, false, true];
    const gap = { text: '', border: none };
    const val = function (t) { return { text: t || ' ', fontSize: 10, border: under, margin: [0, 6, 0, 0] }; };
    const cap = function (t, al) { return { text: t, style: 'caption', alignment: al, border: none }; };
    const sg = kk ? KK.report.signatures : null;
    return {
      table: {
        widths: [112, 5, 70, 5, 46, 5, '*'],
        body: [
          [{ text: role, fontSize: 9.5, border: none, margin: [0, 6, 0, 0] }, gap, Object.assign(val(pos), { alignment: 'center' }), gap, val(''), gap, val(name)],
          [cap('', 'left'), gap, cap(kk ? sg.position : 'должность', 'center'), gap, cap(kk ? sg.sign : 'подпись', 'center'), gap, cap(kk ? sg.fio : 'фамилия, имя, отчество (при наличии)', 'left')]
        ]
      },
      layout: {
        hLineWidth: function () { return 0.5; }, hLineColor: function () { return INK; }, vLineWidth: function () { return 0; },
        paddingLeft: function () { return 0; }, paddingRight: function () { return 0; },
        paddingTop: function () { return 0; }, paddingBottom: function () { return 1; }
      },
      margin: [0, 3, 0, 0]
    };
  }

  // ---------- приложения ----------

  function appendixHead(n, title, dateText, kk) {
    return {
      stack: [
        { text: kk ? KK.report.appendixNo(n) : ('Приложение ' + n), alignment: 'right' },
        { text: kk ? KK.report.appendixToCalc(dateText) : ('к расчёту от ' + dateText), alignment: 'right' },
        { text: title, style: 'appendix' }
      ],
      pageBreak: 'before'
    };
  }

  function schemeBlock(caption, sc, width, roomMap) {
    const pic = PL.svg(sc, width, 230);
    if (roomMap && pic.rooms) {
      pic.rooms.forEach(function (rm) { roomMap[rm.no] = rm.name; });
    }
    return { width: width, stack: [{ svg: pic.svg, width: pic.width, height: pic.height, alignment: 'center' }, { text: caption, style: 'caption', alignment: 'center', margin: [0, 3, 0, 0] }] };
  }

  // Компактная расшифровка номеров помещений на схеме этажа: «3–6: Кладовая, 7: Венткамера».
  function formatRoomLegend(roomMap) {
    const nos = Object.keys(roomMap).map(Number).sort(function (a, b) { return a - b; });
    if (!nos.length) return '';
    const groups = [];
    for (let i = 0; i < nos.length; i++) {
      const no = nos[i], name = roomMap[no];
      const prev = groups[groups.length - 1];
      if (prev && prev.name === name && prev.to + 1 === no) prev.to = no;
      else groups.push({ from: no, to: no, name: name });
    }
    return groups.map(function (g) {
      return (g.from === g.to ? String(g.from) : (g.from + '–' + g.to)) + ': ' + g.name;
    }).join(', ');
  }

  // «ОП 3, ОУ 1»; прочие отметки (пожарные краны, выходы…) — в условных обозначениях, не в подписи.
  function countMarks(sc, kk) {
    const n = PL.tally(sc);
    if (kk) return KK.report.countMarks(n.op, n.ou, n.other);
    return 'ОП ' + n.op + ', ОУ ' + n.ou + (n.other ? ', других ' + n.other : '');
  }

  function normText(u, kk) {
    if (kk) {
      if (u.kind === 'table1') return KK.report.normTable1(u.rowTitle, u.rowArea);
      if (u.kind === 'table5') return KK.report.normTable5(String(u.rowTitle).split(/[:,]/)[0]);
      if (u.kind === 'exempt') return KK.report.normExempt;
      if (u.kind === 'floorMin') return u.byRules ? KK.report.normFloorMinRules : KK.report.normFloorMinOpt;
      return u.norm;
    }
    if (u.kind === 'table1') return u.rowTitle + ', ' + u.rowArea + ' м²';
    if (u.kind === 'table5') return 'Табл. 5: ' + String(u.rowTitle).split(/[:,]/)[0];
    if (u.kind === 'exempt') return 'п. 6: допускается не оснащать';
    if (u.kind === 'floorMin') return u.byRules ? 'п. 5: не менее двух на этаже' : 'Не менее двух на этаже (параметр расчёта)';
    return u.norm;
  }

  function classText(u, kk) {
    if (u.kind === 'table5') return kk ? KK.report.classTable5 : 'табл. 5';
    if (u.kind === 'floorMin') return '';
    const cat = kk
      ? (u.category === 'PUB' ? KK.report.classPub : KK.report.classCat(u.categoryLabel))
      : (u.category === 'PUB' ? 'Общественное' : 'Категория ' + u.categoryLabel);
    return cat + (u.classes.length ? '; ' + u.classes.join(', ') : '');
  }

  function requiredText(u, kk) {
    if (!u.lines.length) return kk ? KK.report.notRequired : 'не требуется';
    return { text: u.lines.map(function (l) { return l.count + ' × ' + E.lineTitle(l); }).join('\n'), bold: true };
  }

  function basisText(u, kk) {
    if (!u.lines.length) return u.kind === 'exempt' ? (kk ? KK.report.exemptBasis : 'Помещение категории Д менее 100 м²') : '';
    return u.lines.map(function (l) { return l.basis; }).join('\n');
  }

  // meta: generatedAt — дата формирования; audit — проверка объекта (plan.js: audit);
  // schemes — схемы этажей (plan.js: schemes); link — ссылка на этот расчёт для QR-кода;
  // lang: язык отчёта ('ru' или 'kk').
  function buildDoc(result, meta) {
    meta = meta || {};
    const lang = meta.lang || (result && result.options && result.options.lang) || 'ru';
    const kk = isKk(lang);
    const kr = kk ? KK.report : null;
    const audit = meta.audit || null;
    const findings = audit ? audit.findings : [];
    const schemes = meta.schemes || [];
    const b = result.building;
    const generated = meta.generatedAt instanceof Date ? meta.generatedAt : new Date();
    const dateText = formatDate(b.date) || formatDate(generated);
    const appName = meta.appName || APP_NAME;
    const content = [];
    let section = 0;
    function next(title) { section += 1; return heading(section + '. ' + title); }

    // ---------- первая страница ----------
    content.push({ text: kk ? kr.title : 'РАСЧЁТ', style: 'title' });
    content.push({ text: kk ? kr.subtitle : 'необходимого количества первичных средств пожаротушения (огнетушителей)', alignment: 'center', fontSize: 12 });
    content.push({
      text: kk ? kr.legalBasis : 'по Приложению 3 к Правилам пожарной безопасности, утверждённым приказом Министра по чрезвычайным ситуациям Республики Казахстан от 21 февраля 2022 года № 55, и СТ РК 1487-2006',
      alignment: 'center', fontSize: 10, margin: [30, 3, 30, 0]
    });
    const addr = b.address || '';
    const city = /^(г\.|город|пос\.|с\.)\s*[^,]+/i.exec(addr) || (kk ? /^[^,]+?\s+(?:қ\.|қаласы|к\.|а\.|ауылы)(?=,|$)/i.exec(addr) : null);
    content.push({ columns: [{ text: city ? city[0] : '' }, { text: dateText, alignment: 'right' }], margin: [0, 6, 0, 0] });

    content.push(next(kk ? kr.sections.object : 'Сведения об объекте'));
    content.push(objectTable(result, kk));

    content.push(next(kk ? kr.sections.need : 'Требуемое количество огнетушителей'));
    if (result.totals.length) needTable(result, kk).forEach(function (x) { content.push(x); });
    else content.push({ text: kk ? kr.noDataNeed : 'Помещения не введены или по нормам огнетушители не требуются.' });

    if (result.check) {
      content.push(next(kk ? kr.sections.check : 'Сверка с фактическим наличием'));
      checkTable(result, kk).forEach(function (x) { content.push(x); });
    }

    const violations = findings.filter(function (f) { return f.level === 'bad' || f.level === 'warn'; });
    const recommendations = findings.filter(function (f) { return f.level === 'note'; });

    if (violations.length) {
      content.push(next(kk ? kr.sections.findings : 'Выявленные нарушения и меры по их устранению'));
      content.push(findingsTable(violations, kk));
    }

    if (recommendations.length) {
      content.push(next(kk ? kr.sections.recommendations : 'Рекомендуемые меры'));
      content.push(findingsTable(recommendations, kk));
    }

    content.push(next(kk ? kr.sections.conclusion : 'Вывод'));
    content.push(conclusion(result, audit, kk));
    if (result.warnings.length) {
      content.push({ text: kk ? kr.warningsNote(result.warnings.length) : ('Замечания к исходным данным (' + result.warnings.length + ') приведены в приложении «Расчёт по помещениям».'), style: 'note' });
    }

    // подписи и QR-код одним блоком, чтобы не разрывались между страницами
    const sign = {
      stack: [
        signature(kk ? kr.signatures.official : 'Должностное (ые) лицо (а)', b.inspector, kk),
        signature(kk ? kr.signatures.head : 'Руководитель субъекта контроля и надзора', '', kk),
        { text: kk ? kr.programNote(appName) : ('Расчёт выполнен в программе «' + appName + '» по исходным данным, введённым пользователем. Расчёт по помещениям и принятые допущения приведены в приложениях.'), style: 'note', margin: [0, 3, 0, 0] }
      ]
    };
    if (meta.link) {
      const side = qrSide(meta.link);
      content.push({
        columns: [
          { width: '*', stack: [sign] },
          { width: Math.max(side, 72), stack: [
            { qr: meta.link, fit: side, eccLevel: 'L', foreground: INK, alignment: 'center' },
            { text: kk ? kr.qrCaption : 'Электронная версия расчёта', style: 'caption', alignment: 'center', margin: [0, 3, 0, 0] }
          ] }
        ],
        columnGap: 18,
        unbreakable: true,
        margin: [0, 6, 0, 0]
      });
    } else {
      content.push(Object.assign(sign, { unbreakable: true, margin: [0, 6, 0, 0] }));
    }

    // ---------- приложения ----------
    let appendix = 0;

    if (schemes.length) {
      appendix += 1;
      content.push(appendixHead(appendix, kk ? kr.appendixSchemesTitle : 'Схемы размещения огнетушителей', dateText, kk));
      let approx = false, planned = false;
      schemes.forEach(function (sc) {
        // широкий этаж (длинное здание) — схемы друг под другом во всю ширину, иначе рядом
        const v = PL.view(sc.want.box);
        const both = !!sc.fact, wide = v.w > v.h * 1.6;
        const width = wide ? 500 : (both ? 240 : 400);
        const extra = sc.want.ext.filter(function (e) { return e.extra; }).length;
        const blocks = [];
        const roomMap = {};
        if (both) {
          const capFact = kk
            ? kr.schemeFactCaption(countMarks(sc.fact, true))
            : ('а) фактическое размещение, отмечено при осмотре: ' + countMarks(sc.fact));
          blocks.push(schemeBlock(capFact, sc.fact, width, roomMap));
        }
        const capWant = kk
          ? kr.schemeWantCaption(both, countMarks(sc.want, true), extra)
          : ((both ? 'б) ' : '') + 'размещение по расчёту: ' + countMarks(sc.want) + (extra ? ', из них по расстоянию ' + extra : ''));
        blocks.push(schemeBlock(capWant, sc.want, width, roomMap));
        if (sc.want.rects.some(function (r) { return r.approx; })) approx = true;
        if (sc.want.rects.some(function (r) { return r.poly; })) planned = true;
        const body = wide || !both
          ? { stack: blocks.map(function (x) { return { stack: x.stack, margin: [0, 0, 0, 8] }; }) }
          : { columns: blocks, columnGap: 14 };
        const floorStack = [{ text: sc.name, bold: true, margin: [0, 6, 0, 4] }, body];
        const roomLegend = formatRoomLegend(roomMap);
        if (roomLegend) {
          floorStack.push({
            text: kk ? kr.schemeRoomsLegend(roomLegend) : ('Помещения на схеме: ' + roomLegend + '.'),
            style: 'caption',
            margin: [0, 3, 0, 0]
          });
        }
        content.push({ stack: floorStack, unbreakable: true, margin: [0, 0, 0, 8] });
      });
      // условные обозначения: знаки по ГОСТ 12.4.026-2015, буквы типа огнетушителя по ГОСТ 28130-89 (п. 1.2, 1.5)
      const kinds = PL.kindsOf([].concat.apply([], schemes.map(function (sc) { return [sc.fact, sc.want]; })));
      const legend = PL.legendSvg(kinds, [
        { draw: 'gap', text: kk ? kr.legendGap : 'Места дальше нормы' }
      ], 500, lang);
      content.push({
        stack: [
          { text: kk ? kr.legendTitle : 'Условные обозначения. Знаки безопасности по ГОСТ 12.4.026-2015 (п. 18 Правил), тип огнетушителя обозначен буквой у знака (ГОСТ 28130-89, п. 1.2).', style: 'note', margin: [0, 2, 0, 4] },
          { svg: legend.svg, width: legend.width, height: legend.height }
        ],
        unbreakable: true
      });
      const extra = [];
      if (planned) extra.push(kk ? kr.schemeNotePlanned : 'контуры помещений построены по загруженному плану этажа');
      if (approx) extra.push(kk ? kr.schemeNoteApprox : 'помещения с пунктирным контуром введены без размеров, их форма условная');
      extra.push(kk ? kr.schemeNoteExcluded : 'передвижные огнетушители и пожарные щиты на схемах не показаны');
      content.push({ text: kk ? kr.schemeNotePrefix(extra.join('; ')) : ('Примечание: ' + extra.join('; ') + '.'), style: 'note' });
    }

    appendix += 1;
    content.push(appendixHead(appendix, kk ? kr.appendixBreakdownTitle : 'Расчёт по помещениям', dateText, kk));
    if (!result.floors.some(function (f) { return f.units.length; })) content.push({ text: kk ? kr.noData : 'Нет данных.' });
    result.floors.forEach(function (f) {
      if (!f.units.length) return;
      const s = floorRooms(f);
      content.push({ text: [{ text: f.name, bold: true }, kk ? kr.floorSummary(s.n, E.fmt(s.area)) : ('. Помещений: ' + s.n + ', площадь ' + E.fmt(s.area) + ' м².')], margin: [0, 8, 0, 4] });
      const bh = kk ? kr.breakdownHead : null;
      const body = [[th(kk ? bh.no : '№'), th(kk ? bh.room : 'Помещение'), th(kk ? bh.area : 'Площадь, м²'), th(kk ? bh.catClass : 'Категория, классы пожара'), th(kk ? bh.norm : 'Норма'), th(kk ? bh.need : 'Требуется'), th(kk ? bh.calc : 'Расчёт')]];
      f.units.forEach(function (u, i) {
        // большая группа небольших помещений (п. 7) — числом и первыми именами, а не столбцом из всех
        const names3 = u.rooms.slice(0, 3).map(function (r) { return r.name; }).join(', ');
        const title = u.rooms.length > 4
          ? (kk ? kr.pooledTitleShort(u.roomCount, names3) : (u.roomCount + ' ' + plural(u.roomCount, 'помещение', 'помещения', 'помещений') + ': ' + names3 + ' и др.'))
          : u.title;
        body.push([num(i + 1), title, num(u.areaLabel || ''), classText(u, kk), normText(u, kk), requiredText(u, kk), basisText(u, kk)]);
      });
      content.push({ table: { headerRows: 1, widths: [16, 74, 42, 70, 82, 70, '*'], body: body }, layout: GRID, fontSize: 9.5, lineHeight: 1.05 });
      // пояснения: всё, чего нет в таблице (расстояние, суммирование, АУПТ, серверная…)
      const notes = [];
      f.units.forEach(function (u, i) {
        u.steps.forEach(function (st) {
          if (st.kind === 'row' || st.kind === 'line' || st.kind === 'minor') return;
          notes.push({ text: [{ text: kk ? kr.noteForRow(i + 1) : ('К строке ' + (i + 1) + '. '), bold: true }, String(st.text).replace(/\.$/, '') + ' (' + st.ref + ').'] });
        });
        u.notes.forEach(function (n) { notes.push({ text: [{ text: kk ? kr.noteForRow(i + 1) : ('К строке ' + (i + 1) + '. '), bold: true }, n] }); });
      });
      if (notes.length) content.push({ stack: notes, fontSize: 9.5, margin: [0, 5, 0, 0] });
    });
    if (result.warnings.length) {
      content.push({ text: kk ? kr.warningsHeading : 'Замечания к исходным данным', bold: true, margin: [0, 10, 0, 4] });
      content.push({ ol: result.warnings.slice(), fontSize: 9.5 });
    }

    appendix += 1;
    content.push(appendixHead(appendix, kk ? kr.appendixNormsTitle : 'Требования к размещению, принятые допущения и нормативные документы', dateText, kk));
    content.push({ text: kk ? kr.normsSub1 : '1. Требования к размещению и содержанию огнетушителей', bold: true, margin: [0, 4, 0, 4] });
    content.push({ ol: result.placement.slice(), fontSize: 10 });
    content.push({ text: kk ? kr.normsSub2 : '2. Принятые при расчёте допущения', bold: true, margin: [0, 10, 0, 2] });
    content.push({ text: kk ? kr.normsSub2Intro : 'Правила не определяют некоторые детали расчёта. Ниже указано, как они решены в этом расчёте.', fontSize: 10, margin: [0, 0, 0, 4] });
    content.push({ ol: result.assumptions.slice(), fontSize: 10 });
    const sources = kk ? KK.SOURCES : N.SOURCES;
    content.push({
      stack: [{ text: kk ? kr.normsSub3 : '3. Нормативные документы', bold: true, margin: [0, 10, 0, 4] }, { ol: sources.map(function (x) { return x.title + '.'; }), fontSize: 10 }],
      unbreakable: true
    });

    const appVer = appVersionOf(meta, kk);
    const normsVer = kk ? KK.VERSION : ((result && result.version) || N.VERSION);
    const footerText = kk ? kr.footer(appName, appVer, normsVer) : (appName + ', версия ' + appVer + '. Нормы: ' + normsVer);

    return {
      pageSize: 'A4',
      pageMargins: [57, 40, 34, 42],
      info: {
        title: kk ? kr.infoTitle(b.name) : ('Расчёт огнетушителей' + (b.name ? ': ' + b.name : '')),
        author: b.inspector || appName,
        subject: kk ? kr.infoSubject(normsVer) : ('Расчёт необходимого количества огнетушителей по Приложению 3 к ППБ РК и СТ РК 1487-2006. Нормы: ' + normsVer),
        creator: appName + ' ' + appVer
      },
      // номер страницы посередине верхнего поля, начиная со второй
      header: function (currentPage) {
        if (currentPage === 1) return null;
        return { text: String(currentPage), alignment: 'center', fontSize: 10, margin: [0, 20, 0, 0] };
      },
      footer: function () {
        return { text: footerText, style: 'caption', alignment: 'center', margin: [57, 4, 34, 0] };
      },
      content: content,
      defaultStyle: { font: 'Tinos', fontSize: 11, color: INK, lineHeight: 1.15 },
      styles: {
        title: { fontSize: 14, bold: true, alignment: 'center', characterSpacing: 0.5 },
        section: { fontSize: 11, bold: true, margin: [0, 6, 0, 2] },
        appendix: { fontSize: 12, bold: true, alignment: 'center', margin: [0, 12, 0, 8] },
        note: { fontSize: 9.5, color: SOFT, margin: [0, 4, 0, 0] },
        caption: { fontSize: 8.5, color: SOFT }
      }
    };
  }

  function fileName(result, generatedAt, lang) {
    const kk = isKk(lang || (result && result.options && result.options.lang));
    const d = generatedAt instanceof Date ? generatedAt : new Date();
    const date = /^\d{4}-\d{2}-\d{2}/.test(result.building.date || '') ? result.building.date.slice(0, 10) : isoDate(d);
    const fallback = kk ? KK.report.fileNameFallback : 'объект';
    const name = (result.building.name || fallback).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
    return (kk ? KK.report.fileNamePrefix : 'Расчёт_огнетушителей_') + (name || fallback) + '_' + date + '.pdf';
  }

  return { APP_NAME: APP_NAME, KIND_LABEL: KIND_LABEL, FONTS: FONTS, buildDoc: buildDoc, fileName: fileName, formatDate: formatDate, qrSide: qrSide, actText: actText, subjectText: subjectText };
}));
