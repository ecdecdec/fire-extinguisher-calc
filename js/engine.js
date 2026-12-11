/*
 * Расчётный модуль: тип и количество огнетушителей по Приложению 3 к Правилам
 * пожарной безопасности РК (приказ МЧС РК № 55) и СТ РК 1487-2006.
 *
 * Чистые функции без доступа к DOM: один и тот же код работает в браузере и в
 * Node (тесты: node --test tests/).
 *
 * Порядок расчёта:
 *   1. Для каждого помещения определяется строка табл. 1 (по категории и
 *      классам пожара) и подбирается тип огнетушителя.
 *   2. Небольшие помещения одной категории с одинаковой нормой объединяются в
 *      расчётную группу (п. 7) — считается суммарная площадь.
 *   3. Количество = площадь × норма / предельная площадь, с округлением вверх.
 *   4. Поправки: АУПТ — 50 % (п. 10); расстояние до огнетушителя (п. 4);
 *      передвижные огнетушители для больших помещений (п. 2, табл. 2).
 *   5. По этажу: не менее двух огнетушителей в общественном здании (п. 5).
 *   6. Сверка с фактическим наличием, если оно указано: числом по этажу или
 *      отметками на схеме этажа (сама схема и перечень нарушений — в plan.js).
 *
 * Все тексты шагов рассчитаны на вывод в PDF шрифтом отчёта (Tinos), поэтому в них нет
 * стрелок, скобок «потолка» и других знаков, которых нет в этом шрифте.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./norms.js'), require('./signs.js'), require('./texts-kk.js'));
  else root.FireEngine = factory(root.FireNorms, root.FireSigns, root.FireTextsKk);
}(typeof self !== 'undefined' ? self : this, function (N, S, KK) {
  'use strict';

  const DEFAULT_OPTIONS = {
    rounding: 'proportional', // 'proportional': S × n / Sпред вверх; 'block': на каждую начатую Sпред — полный комплект n
    poolSmallRooms: true,     // п. 7 — суммировать площади небольших помещений
    onlyPowderAndCO2: true,   // рассматривать только ОП и ОУ (условие задачи)
    wheeled: true,            // рассчитывать передвижные огнетушители (п. 2, табл. 2)
    floorMinAll: false        // не менее двух огнетушителей на этаже и в производственном, и в складском здании: сверх п. 5, он только для общественных
  };

  const MAX_PLAUSIBLE_AREA = 100000; // м²; больше — скорее опечатка, чем помещение
  const CLASS_ORDER = ['A', 'B', 'C', 'D', 'E'];
  const PREF_PORTABLE = ['P5', 'P10', 'P2', 'C35', 'C2', 'W10', 'E6', 'E3'];
  const PREF_WHEELED = ['WP100', 'WC80', 'WC25', 'WF100', 'WE50', 'WE25'];
  const BRIEF_AGENTS = { powder: true, co2: true };

  // ---------- общие вспомогательные функции ----------

  function parseCell(s) {
    if (!s) return null;
    const m = /^(\d+)(\+\+|\+)$/.exec(String(s).replace(/\s+/g, ''));
    return m ? { n: parseInt(m[1], 10), mark: m[2] } : null;
  }

  function ceilSafe(x) { return Math.ceil(x - 1e-9); }

  function fmt(x) {
    const r = Math.round(Number(x) * 100) / 100;
    return String(r).replace('.', ',');
  }

  function toNumber(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = parseFloat(String(v).replace(',', '.').replace(/\s+/g, ''));
    return isFinite(n) && n > 0 ? n : 0;
  }

  function toCount(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Math.round(Number(String(v).replace(',', '.')));
    return isFinite(n) && n >= 0 ? n : null;
  }

  function lexLess(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] || 0) < (b[i] || 0)) return true;
      if ((a[i] || 0) > (b[i] || 0)) return false;
    }
    return false;
  }

  function normClasses(list) {
    const set = {};
    (list || []).forEach(function (k) { if (CLASS_ORDER.indexOf(k) >= 0) set[k] = true; });
    return CLASS_ORDER.filter(function (k) { return set[k]; });
  }

  function isKk(lang) { return lang === 'kk' && !!KK; }
  function categoryLabel(c, kk) { return kk ? (KK.CATEGORIES[c] || KK.CATEGORIES.PUB) : (N.CATEGORIES[c] || N.CATEGORIES.PUB).label; }
  function t1Title(key, kk) { return kk ? KK.TABLE1_TITLES[key] : N.TABLE1[key].title; }
  function t2Title(key, kk) { return kk ? KK.TABLE2_TITLES[key] : N.TABLE2[key].title; }
  function t5Title(key, kk) { return kk ? KK.TABLE5_TITLES[key] : N.TABLE5[key].title; }

  // kind: 'row' — строка таблицы норм, 'line' — формула количества (в PDF они в таблице, а не в пояснениях).
  function step(ref, text, kind) { const s = { ref: ref, text: text }; if (kind) s.kind = kind; return s; }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function lineTitle(l) { return l.code + (l.charge ? ' (' + l.charge + ')' : ''); }

  // ---------- строки таблиц и предельные расстояния ----------

  // Строка табл. 1 для помещения. Для категорий В1–В4 строка зависит от того,
  // что горит: при классах B или C — «горючие газы и жидкости», иначе — «твёрдые».
  function rowKeyFor(category, classes) {
    const c = category || 'PUB';
    if (c === 'PUB') return 'G4';
    if (c === 'CA' || c === 'CB') return 'G1';
    if (/^CV[1-4]$/.test(c)) return (classes.indexOf('B') >= 0 || classes.indexOf('C') >= 0) ? 'G1' : 'G2';
    return 'G3';
  }

  // Строка табл. 2 (передвижные). Для категории Д и общественных помещений не применяется.
  function wheeledRowKeyFor(category, classes) {
    const c = category || 'PUB';
    if (c === 'CA' || c === 'CB') return 'G1';
    if (/^CV[1-4]$/.test(c)) return (classes.indexOf('B') >= 0 || classes.indexOf('C') >= 0) ? 'G1' : 'G2G';
    if (c === 'CG') return 'G2G';
    return null;
  }

  // Ячейки табл. 1 для класса пожара; если в строке помещения класса нет —
  // берётся самая строгая строка (FALLBACK_ROW) с пометкой.
  function classCells(rowKey, cls) {
    const row = N.TABLE1[rowKey];
    if (row.classes[cls]) return { rowKey: rowKey, area: row.area, cells: row.classes[cls], fallback: false };
    const fb = N.TABLE1[N.FALLBACK_ROW];
    if (fb.classes[cls]) return { rowKey: N.FALLBACK_ROW, area: fb.area, cells: fb.classes[cls], fallback: true };
    return null;
  }

  // Предельное расстояние до огнетушителя (п. 4).
  function distanceLimit(category, building, lang) {
    const c = category || 'PUB';
    const kk = isKk(lang);
    if (building.kind === 'public') return { m: N.DISTANCE.PUBLIC, why: kk ? KK.engine.distanceWhy.public : 'общественное здание' };
    if (c === 'PUB') return { m: N.DISTANCE.PUBLIC, why: kk ? KK.engine.distanceWhy.PUB : 'помещение общественного назначения' };
    if (c === 'CG') return { m: N.DISTANCE.G, why: kk ? KK.engine.distanceWhy.CG : 'категория Г' };
    if (c === 'CD') return { m: N.DISTANCE.D, why: kk ? KK.engine.distanceWhy.CD : 'категория Д' };
    return { m: N.DISTANCE.ABV, why: kk ? KK.engine.distanceWhy.ABV : 'категории А, Б, В1–В4' };
  }

  // Минимальное число мест размещения в прямоугольном помещении L×W, при котором
  // расстояние по прямой от любой точки до ближайшего огнетушителя не больше R.
  //   points     — при наилучшей расстановке (сетка, огнетушители в центрах ячеек);
  //                меньшим числом мест требование п. 4 выполнить нельзя;
  //   wallPoints — если размещать только у стен (как обычно и делают);
  //                null — у стен требование не выполнить, нужны места в глубине.
  function placement(L, W, R) {
    function grid() {
      let best = Infinity;
      for (let kx = 1; kx <= 500; kx++) {
        const hx = L / (2 * kx);
        if (hx >= R) continue;
        const hy = Math.sqrt(R * R - hx * hx);
        const ky = Math.max(1, ceilSafe(W / (2 * hy)));
        best = Math.min(best, kx * ky);
        if (ky === 1) break;
      }
      return isFinite(best) ? best : 1;
    }
    // Огнетушители вдоль стен длиной len; глубина помещения depth.
    function alongWalls(len, depth) {
      let best = Infinity;
      if (depth < R) best = ceilSafe(len / (2 * Math.sqrt(R * R - depth * depth)));
      if (depth / 2 < R) best = Math.min(best, 2 * ceilSafe(len / (2 * Math.sqrt(R * R - depth * depth / 4))));
      return Math.max(1, best);
    }
    const wall = Math.min(alongWalls(L, W), alongWalls(W, L));
    return { points: grid(), wallPoints: isFinite(wall) ? wall : null };
  }

  // ---------- количество ----------

  function quantity(area, sMax, n, rounding) {
    if (!(area > 0)) return 0;
    if (rounding === 'block') return ceilSafe(area / sMax) * n;
    return Math.max(1, ceilSafe(area * n / sMax));
  }

  function basisText(area, sMax, n, rounding, result, kk) {
    if (rounding === 'block') {
      const blocks = ceilSafe(area / sMax);
      const ratio = area / sMax;
      if (kk) return KK.engine.basisBlock(fmt(area), sMax, fmt(ratio), Math.abs(ratio - blocks) < 1e-9, blocks, n, result);
      const head = fmt(area) + ' м² / ' + sMax + ' м² = ' + fmt(ratio);
      return head + (Math.abs(ratio - blocks) < 1e-9 ? '' : ', с округлением вверх ' + blocks) +
        '; ' + blocks + ' × ' + n + ' шт. = ' + result + ' шт.';
    }
    const raw = area * n / sMax;
    if (kk) return KK.engine.basisProp(fmt(area), n, sMax, fmt(raw), Math.abs(raw - result) < 1e-9, result);
    const head = fmt(area) + ' м² × ' + n + ' шт. / ' + sMax + ' м² = ' + fmt(raw);
    return head + (Math.abs(raw - result) < 1e-9 ? ' шт.' : ', с округлением вверх ' + result + ' шт.');
  }

  // Количество для выбранного типа: по самому требовательному из классов пожара.
  function pickCount(pick, area, rounding, kk) {
    let best = null;
    pick.classes.forEach(function (k) {
      const p = pick.per[k];
      const count = quantity(area, p.area, p.n, rounding);
      if (!best || count > best.count) best = { count: count, cls: k, n: p.n, area: p.area };
    });
    best.basis = basisText(area, best.area, best.n, rounding, best.count, kk);
    return best;
  }

  // ---------- подбор типа огнетушителя для помещения ----------

  function buildPlan(room, opts) {
    const classes = room.classes.length ? room.classes.slice() : ['A'];
    const rowKey = rowKeyFor(room.category, classes);
    const info = {}, fallback = [], missing = [];
    classes.forEach(function (k) {
      const c = classCells(rowKey, k);
      if (!c) { missing.push(k); return; }
      info[k] = c;
      if (c.fallback) fallback.push(k);
    });
    const allowed = N.T1_COLUMNS.filter(function (t) {
      return !opts.onlyPowderAndCO2 || BRIEF_AGENTS[N.PORTABLE_TYPES[t].agent];
    });
    function cell(t, k) { return info[k] ? parseCell(info[k].cells[N.T1_COLUMNS.indexOf(t)]) : null; }
    function evaluate(t, ks) {
      const per = {};
      let recommended = true;
      for (let i = 0; i < ks.length; i++) {
        const c = cell(t, ks[i]);
        if (!c) return null;
        per[ks[i]] = { n: c.n, mark: c.mark, area: info[ks[i]].area, rowKey: info[ks[i]].rowKey };
        if (c.mark !== '++') recommended = false;
      }
      return { typeId: t, classes: ks.slice(), per: per, recommended: recommended, viaP9: false, forced: false };
    }
    // Лучший тип для набора классов: покрывает больше классов (п. 2 —
    // универсальность); затем рекомендуемый «++» для всех классов; затем
    // рекомендуемый для определяющего класса (того, что требует больше всего
    // огнетушителей на единицу площади); затем распространённость.
    function best(ks, candidates) {
      let win = null;
      candidates.forEach(function (t) {
        const cov = ks.filter(function (k) { return cell(t, k); });
        if (!cov.length) return;
        const ev = evaluate(t, cov);
        let binding = cov[0];
        cov.forEach(function (k) {
          if (ev.per[k].n / ev.per[k].area > ev.per[binding].n / ev.per[binding].area) binding = k;
        });
        const p = PREF_PORTABLE.indexOf(t);
        const key = [-cov.length, ev.recommended ? 0 : 1, ev.per[binding].mark === '++' ? 0 : 1, p < 0 ? 99 : p];
        if (!win || lexLess(key, win.key)) win = { ev: ev, key: key };
      });
      return win ? win.ev : null;
    }

    const picks = [];
    let rest = classes.filter(function (k) { return info[k] && k !== 'D'; });
    function take(ev) {
      picks.push(ev);
      rest = rest.filter(function (k) { return ev.classes.indexOf(k) < 0; });
    }
    let forcedIgnored = false, powderRefused = false;
    const co2 = allowed.filter(function (t) { return N.PORTABLE_TYPES[t].agent === 'co2'; });
    if (room.forceType) {
      // В помещении с электроникой порошковый вручную не выбирается, если
      // классы пожара можно закрыть углекислотным.
      const refuse = !!room.sensitive && (N.PORTABLE_TYPES[room.forceType] || {}).agent === 'powder' &&
        rest.some(function (k) { return co2.some(function (t) { return cell(t, k); }); });
      const ev = !refuse && allowed.indexOf(room.forceType) >= 0 ? best(rest, [room.forceType]) : null;
      if (ev) { ev.forced = true; take(ev); } else if (refuse) powderRefused = true; else forcedIgnored = true;
    }
    if (room.sensitive && rest.length) {
      const ev = best(rest, co2);
      if (ev) { ev.viaP9 = true; take(ev); }
    }
    while (rest.length) {
      const ev = best(rest, allowed);
      if (!ev) break;
      take(ev);
    }
    const uncovered = rest.slice();
    // Класс D требует специального порошка — подбирается отдельным огнетушителем.
    if (info.D) {
      const ev = best(['D'], allowed);
      if (ev) picks.push(ev); else uncovered.push('D');
    }
    picks.forEach(function (p) {
      p.charge = N.PORTABLE_TYPES[p.typeId].agent === 'powder' ? (p.classes.indexOf('D') >= 0 ? 'D' : 'ABC(E)') : '';
    });
    return {
      rowKey: rowKey, classes: classes, info: info, picks: picks, uncovered: uncovered,
      missing: missing, fallback: fallback, forcedIgnored: forcedIgnored, powderRefused: powderRefused, allowed: allowed, evaluate: evaluate
    };
  }

  // Ключ объединения помещений (п. 7): одна категория, одинаковые тип и норма.
  function poolKey(room, plan) {
    return JSON.stringify([room.category, room.autoSuppression ? 1 : 0, room.sensitive ? 1 : 0, plan.picks.map(function (p) {
      const pairs = {};
      p.classes.forEach(function (k) { pairs[p.per[k].n + '/' + p.per[k].area] = true; });
      return [p.typeId, p.charge, p.viaP9 ? 1 : 0, p.forced ? 1 : 0, Object.keys(pairs).sort()];
    })]);
  }

  // ---------- расчётная группа по таблице 1 ----------

  function rowStep(room, plan, kk) {
    const row = N.TABLE1[plan.rowKey];
    if (kk) return KK.engine.rowStep(room.category, plan.rowKey, t1Title(plan.rowKey, true), row.area, categoryLabel(room.category, true));
    const tail = 'строка «' + row.title + '» табл. 1, предельная защищаемая площадь ' + row.area + ' м².';
    const c = room.category;
    if (c === 'PUB') return 'Помещение общественного назначения: ' + tail;
    if (/^CV[1-4]$/.test(c)) {
      return 'Категория ' + categoryLabel(c) + (plan.rowKey === 'G1'
        ? ', возможны пожары классов B или C (горючие жидкости, газы): '
        : ', твёрдые горючие вещества и материалы: ') + tail;
    }
    return 'Категория ' + categoryLabel(c) + ': ' + tail;
  }

  function makeLine(kind, meta, pick, count, basis, kk) {
    const m = meta[pick.typeId];
    const marks = {};
    pick.classes.forEach(function (k) { marks[k] = pick.per[k].mark; });
    const name = kk ? ((kind === 'wheeled' ? KK.WHEELED_NAMES[pick.typeId] : KK.PORTABLE_NAMES[pick.typeId]) || m.name) : m.name;
    return {
      kind: kind, typeId: pick.typeId, code: m.code, name: name, agent: m.agent, charge: pick.charge || '',
      classes: pick.classes.slice(), marks: marks, recommended: pick.recommended,
      viaP9: !!pick.viaP9, forced: !!pick.forced, count: count, basis: basis
    };
  }

  function normText(pick, kk) {
    return pick.classes.map(function (k) {
      const p = pick.per[k];
      return kk ? KK.engine.normCell(k, p.n, p.area, p.mark) : ('класс ' + k + ': ' + p.n + ' шт. на ' + p.area + ' м² («' + p.mark + '»)');
    }).join('; ');
  }

  // Название расчётной группы: одинаковые имена сворачиваются в «Кабинет × 12».
  function titleOf(rooms) {
    const order = [], qty = {};
    rooms.forEach(function (r) {
      if (qty[r.name] === undefined) { qty[r.name] = 0; order.push(r.name); }
      qty[r.name] += r.count;
    });
    return order.map(function (n) { return qty[n] > 1 ? n + ' × ' + qty[n] : n; }).join(', ');
  }

  // Строки табл. 1 для классов пожара помещения: что допускает таблица и что выбрано.
  // Показывается в интерфейсе рядом с расчётом — видно, из какой ячейки взята норма.
  function buildMatrix(plan, kk) {
    const cols = plan.allowed;
    return {
      columns: cols.map(function (t) { return { id: t, code: N.PORTABLE_TYPES[t].code }; }),
      rows: plan.classes.filter(function (k) { return plan.info[k]; }).map(function (k) {
        const info = plan.info[k];
        return {
          cls: k, area: info.area, rowTitle: t1Title(info.rowKey, kk), fallback: info.fallback,
          cells: cols.map(function (t) {
            const c = parseCell(info.cells[N.T1_COLUMNS.indexOf(t)]);
            const chosen = plan.picks.some(function (p) { return p.typeId === t && p.classes.indexOf(k) >= 0; });
            return c ? { n: c.n, mark: c.mark, chosen: chosen } : { n: 0, mark: '-', chosen: false };
          })
        };
      })
    };
  }

  function computeUnit(group, building, opts, kk) {
    // Пояснения строятся по помещению с самым полным набором классов пожара.
    const rep = group.planRoom || group.rooms[0];
    const plan = group.plan;
    const row = N.TABLE1[plan.rowKey];
    const rowTitle = t1Title(plan.rowKey, kk);
    const area = group.area;
    const classSet = {};
    group.rooms.forEach(function (r) { (r.classes.length ? r.classes : ['A']).forEach(function (k) { classSet[k] = true; }); });
    // mult — число одинаковых помещений, введённых одной строкой и не вошедших в
    // общую группу: расчёт ведётся для одного помещения, итог умножается.
    const mult = group.pool ? 1 : group.rooms[0].count;
    const roomsInGroup = group.rooms.reduce(function (s, r) { return s + r.count; }, 0);
    const unit = {
      id: 'u_' + group.rooms[0].id,
      kind: 'table1',
      title: titleOf(group.rooms),
      rooms: group.rooms.map(function (r) { return { id: r.id, name: r.name, area: r.area, count: r.count }; }),
      roomCount: roomsInGroup,
      count: mult,
      pooled: !!group.pool && roomsInGroup > 1,
      area: area,
      areaLabel: mult > 1 ? fmt(area) + ' × ' + mult : fmt(area),
      category: rep.category,
      categoryLabel: categoryLabel(rep.category, kk),
      rowTitle: rowTitle,
      rowArea: row.area,
      norm: kk ? KK.engine.unitNormTable1(rowTitle) : ('Табл. 1: ' + row.title),
      classes: CLASS_ORDER.filter(function (k) { return classSet[k]; }),
      fallback: plan.fallback.slice(),
      autoSuppression: !!rep.autoSuppression,
      sensitive: !!rep.sensitive,
      matrix: buildMatrix(plan, kk),
      lines: [], steps: [], warnings: [], notes: [], alternatives: [], placement: []
    };

    unit.steps.push(step(kk ? KK.REFS.app3p3t1 : 'Прил. 3, п. 3; табл. 1', rowStep(rep, plan, kk), 'row'));
    if (unit.pooled) {
      const parts = group.rooms.length <= 8
        ? group.rooms.map(function (r) { return r.count > 1 ? fmt(r.area) + ' × ' + r.count : fmt(r.area); }).join(' + ') + ' = ' + fmt(area) + (kk ? KK.engine.pooledSumSuffix : ' м²')
        : (kk ? KK.engine.pooledMany(fmt(area), roomsInGroup) : (fmt(area) + ' м² (' + roomsInGroup + ' ' + plural(roomsInGroup, 'помещение', 'помещения', 'помещений') + ')'));
      unit.steps.push(step(kk ? KK.REFS.app3p7 : 'Прил. 3, п. 7', kk ? KK.engine.pooledStep(parts) : ('Небольшие помещения одной категории с одинаковой нормой считаются по суммарной площади: ' + parts + '.')));
    }
    if (group.rooms.some(function (r) { return !r.classes.length; })) {
      unit.warnings.push(kk ? KK.engine.warnNoClasses : 'Классы пожара не выбраны, принят класс A (твёрдые горючие вещества).');
    }
    if (plan.fallback.length) {
      const fb = N.TABLE1[N.FALLBACK_ROW];
      const msg = kk
        ? KK.engine.warnFallback(plan.fallback.join(', '), rowTitle, t1Title(N.FALLBACK_ROW, true), fb.area)
        : ('Класс пожара ' + plan.fallback.join(', ') + ' строкой «' + row.title + '» табл. 1 не предусмотрен, для него применена наиболее строгая строка «' +
          fb.title + '» (' + fb.area + ' м²). Это допущение: проверьте категорию помещения.');
      unit.steps.push(step(kk ? KK.REFS.app3t1 : 'Прил. 3, табл. 1', msg));
      unit.warnings.push(msg);
    }
    if (plan.missing.length || plan.uncovered.length) {
      const unc = plan.missing.concat(plan.uncovered).join(', ');
      unit.warnings.push(kk
        ? KK.engine.warnUncovered(unc, opts.onlyPowderAndCO2)
        : ('Для класса пожара ' + unc + ' допустимый огнетушитель не найден' +
          (opts.onlyPowderAndCO2 ? ' среди ОП и ОУ' : '') + ', требуется индивидуальное решение.'));
    }
    if (plan.forcedIgnored) {
      const ft = N.PORTABLE_TYPES[rep.forceType];
      const code = ft ? ft.code : rep.forceType;
      unit.warnings.push(kk
        ? KK.engine.warnForcedIgnored(code)
        : ('Выбранный вручную тип ' + code + ' не допускается табл. 1 для этих классов пожара, тип подобран автоматически.'));
    }
    if (plan.powderRefused) {
      unit.warnings.push(kk ? KK.engine.warnPowderRefused : 'Порошковый огнетушитель в помещении с электронным оборудованием не применяется, оставлен углекислотный.');
    }

    plan.picks.forEach(function (p) {
      const c = pickCount(p, area, opts.rounding, kk);
      const line = makeLine('portable', N.PORTABLE_TYPES, p, c.count, c.basis, kk);
      unit.lines.push(line);
      const hasBinding = p.classes.length > 1 && p.classes.some(function (k) { return p.per[k].n / p.per[k].area !== c.n / c.area; });
      if (kk) {
        unit.steps.push(step(KK.REFS.app3t1, KK.engine.pickStep(lineTitle(line), normText(p, true), hasBinding ? c.cls : '', c.basis, p.forced), 'line'));
      } else {
        let text = lineTitle(line) + ': ' + normText(p) + '.';
        if (hasBinding) text += ' Определяющий класс: ' + c.cls + '.';
        text += ' Расчёт: ' + c.basis;
        if (p.forced) text += ' Тип выбран вручную.';
        unit.steps.push(step('Прил. 3, табл. 1', text, 'line'));
      }
      if (p.viaP9) {
        unit.steps.push(step(kk ? KK.REFS.app3p9 : 'Прил. 3, п. 9', kk ? KK.engine.viaP9Step : 'Помещение с дорогостоящим электронным оборудованием или ценностями: выбран углекислотный огнетушитель, чтобы не повредить их огнетушащим веществом.'));
      }
      if (!p.recommended && !p.viaP9) {
        unit.notes.push(kk ? KK.engine.noteNotRecommended(lineTitle(line)) : (lineTitle(line) + ': отметка «+», применяется при отсутствии рекомендуемых и при обосновании (прим. 1 к табл. 1).'));
      }
      if (rep.sensitive && line.agent === 'powder') {
        unit.notes.push(kk
          ? KK.engine.noteSensitivePowder(lineTitle(line), p.classes.join(', '), p.classes.length > 1)
          : (lineTitle(line) + ': для ' + (p.classes.length > 1 ? 'классов ' : 'класса ') + p.classes.join(', ') +
            ' углекислотный огнетушитель табл. 1 не предусмотрен. По электронному оборудованию порошковый не применять.'));
      }
    });
    // п. 10 — автоматическая установка пожаротушения
    if (rep.autoSuppression && unit.lines.length) {
      unit.lines.forEach(function (l) {
        const before = l.count;
        l.count = Math.max(1, ceilSafe(before * 0.5));
        l.basis += kk
          ? KK.engine.autoBasis(before, fmt(before * 0.5), !!(before % 2), l.count)
          : (' АУПТ: ' + before + ' × 50 % = ' + fmt(before * 0.5) + (before % 2 ? ', с округлением вверх ' + l.count : '') + ' шт.');
      });
      unit.steps.push(step(kk ? KK.REFS.app3p10 : 'Прил. 3, п. 10', kk
        ? KK.engine.autoStep(unit.lines.map(function (l) { return KK.engine.autoLineItem(lineTitle(l), l.count); }).join('; '))
        : ('Помещение оборудовано автоматической установкой пожаротушения, принято 50 % от нормы: ' +
          unit.lines.map(function (l) { return lineTitle(l) + ': ' + l.count + ' шт'; }).join('; ') + '.')));
    }

    // п. 4 — расстояние до огнетушителя (для помещений с указанными размерами)
    let needPoints = 0;
    group.rooms.forEach(function (r) {
      const L = toNumber(r.length), W = toNumber(r.width);
      if (!(L > 0 && W > 0)) return;
      const lim = distanceLimit(r.category, building, kk ? 'kk' : 'ru');
      const pl = placement(L, W, lim.m);
      unit.placement.push({ room: r.name, length: L, width: W, limit: lim.m, why: lim.why, points: pl.points, wallPoints: pl.wallPoints });
      needPoints = Math.max(needPoints, pl.points);
      let text;
      if (kk) {
        text = KK.engine.placementStep(r.name, fmt(L), fmt(W), lim.m, lim.why, pl.points, pl.wallPoints);
      } else {
        text = '«' + r.name + '», ' + fmt(L) + ' × ' + fmt(W) + ' м: расстояние до огнетушителя не более ' + lim.m + ' м (' + lim.why +
          '), нужно не менее ' + pl.points + ' ' + plural(pl.points, 'места', 'мест', 'мест') + ' размещения';
        if (pl.wallPoints === null) text += '; у стен требование не выполнить, нужны места в глубине помещения (на колоннах)';
        else if (pl.wallPoints > pl.points) text += ' (при размещении только у стен ' + pl.wallPoints + ')';
        text += '.';
      }
      // одного места размещения хватает — в пояснениях отчёта такой шаг не повторяется
      unit.steps.push(step(kk ? KK.REFS.app3p4 : 'Прил. 3, п. 4', text, pl.points <= 1 && pl.wallPoints === 1 ? 'minor' : undefined));
    });
    group.rooms.forEach(function (r) {
      if (r.purpose !== 'corridor' || (toNumber(r.length) > 0 && toNumber(r.width) > 0)) return;
      const lim = distanceLimit(r.category, building, kk ? 'kk' : 'ru');
      // при ширине около 1,5 м одного места размещения хватает на длину 2 × предел
      if (r.area / 1.5 <= 2 * lim.m) return;
      unit.warnings.push(kk
        ? KK.engine.warnCorridorNoDims(r.name, fmt(r.area), lim.m)
        : ('«' + r.name + '», ' + fmt(r.area) + ' м²: длина и ширина не указаны, поэтому расстояние до огнетушителя (не более ' + lim.m +
          ' м, п. 4) не проверено. В длинном коридоре огнетушителей может понадобиться больше.'));
    });
    const totalPortable = unit.lines.reduce(function (s, l) { return s + l.count; }, 0);
    if (unit.lines.length && needPoints > totalPortable) {
      const l = unit.lines[0];
      l.count += needPoints - totalPortable;
      l.basis += kk
        ? KK.engine.distanceBasis(needPoints, l.count)
        : (' По расстоянию (п. 4) нужно не менее ' + needPoints + ' мест размещения, принято ' + l.count + ' шт.');
      unit.steps.push(step(kk ? KK.REFS.app3p4 : 'Прил. 3, п. 4', kk
        ? KK.engine.distanceStep(totalPortable, needPoints, lineTitle(l), l.count)
        : ('По площади получено ' + totalPortable + ' шт., а мест размещения нужно не менее ' + needPoints +
          ', поэтому количество ' + lineTitle(l) + ' увеличено до ' + l.count + ' шт.')));
    }
    if (!unit.pooled && !unit.placement.length && unit.lines.length) {
      // Размеры не указаны: оценка по квадратному помещению той же площади.
      const lim = distanceLimit(rep.category, building, kk ? 'kk' : 'ru');
      const side = Math.sqrt(area);
      const pl = placement(side, side, lim.m);
      if (pl.points > totalPortable) {
        unit.warnings.push(kk
          ? KK.engine.warnSquareDistance(lim.m)
          : ('При такой площади одного места размещения мало: до огнетушителя должно быть не более ' + lim.m +
            ' м (п. 4). Укажите длину и ширину помещения, и расчёт проверит расстояние.'));
      }
    }

    // п. 2, табл. 2 — передвижные огнетушители для больших производственных и складских помещений
    const wKey = wheeledRowKeyFor(rep.category, plan.classes);
    if (opts.wheeled && wKey && !group.pool && area > N.TABLE2[wKey].area) {
      addWheeled(unit, rep, plan, wKey, opts, kk);
    }

    // Допустимые замены одним типом (кроме класса D)
    const nonD = plan.classes.filter(function (k) { return plan.info[k] && k !== 'D'; });
    if (nonD.length) {
      plan.allowed.forEach(function (t) {
        if (rep.sensitive && N.PORTABLE_TYPES[t].agent !== 'co2') return;
        const ev = plan.evaluate(t, nonD);
        if (!ev) return;
        const chosen = plan.picks.filter(function (p) { return p.classes.indexOf('D') < 0; });
        if (chosen.length === 1 && chosen[0].typeId === t) return;
        let count = pickCount(ev, area, opts.rounding, kk).count;
        if (rep.autoSuppression) count = Math.max(1, ceilSafe(count * 0.5));
        count = Math.max(count, needPoints);
        const m = N.PORTABLE_TYPES[t];
        unit.alternatives.push({ typeId: t, code: m.code, name: kk ? (KK.PORTABLE_NAMES[t] || m.name) : m.name, count: count, recommended: ev.recommended,
          text: kk ? KK.engine.altText(count, m.code, ev.recommended) : (count + ' × ' + m.code + (ev.recommended ? ' («++»)' : ' («+», при обосновании)')) });
      });
    }

    if (mult > 1) {
      unit.lines.forEach(function (l) {
        const one = l.count;
        l.count = one * mult;
        l.basis += kk
          ? KK.engine.multBasis(mult, one, l.count)
          : (' Одинаковых помещений ' + mult + ': ' + one + ' × ' + mult + ' = ' + l.count + ' шт.');
      });
      unit.alternatives.forEach(function (a) {
        a.count *= mult;
        a.text = kk ? KK.engine.altText(a.count, a.code, a.recommended) : (a.count + ' × ' + a.code + (a.recommended ? ' («++»)' : ' («+», при обосновании)'));
      });
      const list = unit.lines.map(function (l) { return l.count + ' × ' + lineTitle(l); }).join(', ');
      unit.steps.push(step(kk ? KK.REFS.inputData : 'Исходные данные', kk
        ? KK.engine.multStep(mult, list)
        : ('Одинаковых помещений: ' + mult + '. Расчёт выполнен для одного и умножен на ' + mult + '. Итого: ' + list + '.')));
    }
    return unit;
  }

  function addWheeled(unit, room, plan, wKey, opts, kk) {
    const row = N.TABLE2[wKey];
    const rowTitle = t2Title(wKey, kk);
    const allowed = N.T2_COLUMNS.filter(function (t) { return !opts.onlyPowderAndCO2 || BRIEF_AGENTS[N.WHEELED_TYPES[t].agent]; });
    let rest = plan.classes.filter(function (k) { return row.classes[k]; });
    function cell(t, k) { return parseCell(row.classes[k][N.T2_COLUMNS.indexOf(t)]); }
    while (rest.length) {
      let win = null;
      allowed.forEach(function (t) {
        const cov = rest.filter(function (k) { return cell(t, k); });
        if (!cov.length) return;
        const per = {};
        let recommended = true;
        cov.forEach(function (k) { const c = cell(t, k); per[k] = { n: c.n, mark: c.mark, area: row.area, rowKey: wKey }; if (c.mark !== '++') recommended = false; });
        const p = PREF_WHEELED.indexOf(t);
        const key = [-cov.length, recommended ? 0 : 1, p < 0 ? 99 : p];
        if (!win || lexLess(key, win.key)) win = { key: key, pick: { typeId: t, classes: cov, per: per, recommended: recommended } };
      });
      if (!win) break;
      const pick = win.pick;
      pick.charge = N.WHEELED_TYPES[pick.typeId].agent === 'powder' ? (pick.classes.indexOf('D') >= 0 ? 'D' : 'ABC(E)') : '';
      const c = pickCount(pick, unit.area, opts.rounding, kk);
      const line = makeLine('wheeled', N.WHEELED_TYPES, pick, c.count, c.basis, kk);
      unit.lines.push(line);
      unit.steps.push(step(kk ? KK.REFS.app3p2t2 : 'Прил. 3, п. 2; табл. 2', kk
        ? KK.engine.wheeledStep(fmt(unit.area), rowTitle, row.area, lineTitle(line), normText(pick, true), c.basis)
        : ('Площадь ' + fmt(unit.area) + ' м² больше предельной для строки «' + row.title + '» табл. 2 (' + row.area +
          ' м²), поэтому дополнительно нужны передвижные: ' + lineTitle(line) + ', ' + normText(pick) + '. Расчёт: ' + c.basis)));
      rest = rest.filter(function (k) { return pick.classes.indexOf(k) < 0; });
    }
  }

  // ---------- объекты обслуживания по таблице 5 ----------

  function computeT5Unit(room, kk) {
    const e = N.TABLE5[room.t5];
    const eTitle = t5Title(room.t5, kk);
    const area = room.area;
    const mult = room.count;
    const unit = {
      id: 'u_' + room.id, kind: 'table5', title: titleOf([room]),
      rooms: [{ id: room.id, name: room.name, area: area, count: mult }], roomCount: mult, count: mult, pooled: false,
      area: area, areaLabel: area > 0 ? (mult > 1 ? fmt(area) + ' × ' + mult : fmt(area)) : '',
      category: null, categoryLabel: '—', rowTitle: eTitle, rowArea: null,
      norm: kk ? KK.engine.unitNormTable5(eTitle) : ('Табл. 5: ' + e.title), classes: [],
      fallback: [], autoSuppression: !!room.autoSuppression, matrix: null,
      lines: [], steps: [], warnings: [], notes: [], alternatives: [], placement: []
    };
    // blocks — число комплектов на один объект
    let blocks = 1, basis;
    if (e.basis === 'per100' || e.basis === 'upTo100') {
      if (!(area > 0)) unit.warnings.push(kk ? KK.engine.t5WarnNoArea : 'Площадь не указана, принят один комплект.');
      blocks = Math.max(1, ceilSafe(area / 100));
      basis = kk
        ? KK.engine.t5BasisArea(e.basis === 'upTo100', fmt(area), fmt(area / 100), area % 100 === 0 && area > 0, blocks)
        : ((e.basis === 'upTo100' ? 'до 100 м² один комплект, далее на каждые 100 м²' : 'комплект на каждые 100 м²') +
          ': ' + fmt(area) + ' / 100 = ' + fmt(area / 100) + (area % 100 === 0 && area > 0 ? '' : ', с округлением вверх ' + blocks) + ' компл');
      if (room.t5 === 'parking_admin' && area > 100) {
        unit.warnings.push(kk ? KK.engine.t5WarnAdminOver100 : 'Для помещения охраны норма задана только «до 100 м²», для большей площади применён расчёт на каждые 100 м² (допущение).');
      }
    } else if (e.basis === 'perUnit') {
      basis = kk ? KK.engine.t5BasisPerUnit : 'норма на каждый гараж';
    } else {
      basis = kk ? KK.engine.t5BasisFixed : 'постоянный набор на объект';
    }
    unit.steps.push(step(kk ? KK.REFS.app3t5 : 'Прил. 3, табл. 5', '«' + eTitle + '»: ' + basis + '.'));

    const picked = [];
    e.items.forEach(function (it) {
      const idx = it.options.length > 1 && room.t5Alt ? 1 : 0;
      const o = it.options[idx];
      const kind = o.agent === 'shield' ? 'shield' : (o.wheeled ? 'wheeled' : 'portable');
      const pcs = kk ? KK.engine.t5UnitPcs(kind) : (kind === 'shield' ? ' компл.' : ' шт.');
      const line = {
        kind: kind, typeId: o.code, code: o.code, name: '', agent: o.agent,
        charge: o.agent === 'powder' ? 'ABC(E)' : '',
        classes: [], marks: {}, recommended: true, viaP9: false, forced: false, count: o.n * blocks,
        basis: o.n + pcs + ' × ' + blocks + ' = ' + (o.n * blocks) + pcs
      };
      unit.lines.push(line);
      picked.push({ line: line, pcs: pcs, other: it.options.filter(function (x, i) { return i !== idx; }), altIdx: idx ? 0 : 1 });
    });

    if (room.autoSuppression) {
      unit.lines.forEach(function (l) {
        if (l.kind !== 'portable') return;
        const before = l.count;
        l.count = Math.max(1, ceilSafe(before * 0.5));
        l.basis += kk ? KK.engine.t5AutoBasis(before, l.count) : (' АУПТ: ' + before + ' × 50 %, принято ' + l.count + ' шт.');
      });
    }
    picked.forEach(function (x) {
      const l = x.line;
      if (mult > 1) {
        const one = l.count;
        l.count = one * mult;
        l.basis += kk
          ? KK.engine.t5MultBasis(mult, one, l.count, x.pcs)
          : (' Одинаковых объектов ' + mult + ': ' + one + ' × ' + mult + ' = ' + l.count + x.pcs);
      }
      const other = x.other.map(function (o) { return (o.n * blocks * mult) + ' × ' + o.code; });
      const altStr = other.join(kk ? KK.engine.t5Or : ' или ');
      unit.steps.push(step(kk ? KK.REFS.app3t5 : 'Прил. 3, табл. 5', kk
        ? KK.engine.t5LineStep(lineTitle(l), l.basis, altStr)
        : (lineTitle(l) + ': ' + l.basis + (other.length ? ' Допустимая замена: ' + altStr + '.' : '')), 'line'));
      if (other.length) unit.alternatives.push({ t5Alt: x.altIdx, text: altStr });
    });
    if (room.autoSuppression) {
      unit.steps.push(step(kk ? KK.REFS.app3p10 : 'Прил. 3, п. 10', kk ? KK.engine.t5AutoStep : 'Помещение оборудовано автоматической установкой пожаротушения, ручных огнетушителей 50 % от нормы.'));
    }
    unit.notes.push(kk ? KK.engine.t5NoteEmulsion : 'Порошковые огнетушители допускается заменять воздушно-эмульсионными (прим. 3 к табл. 5).');
    return unit;
  }

  function exemptUnit(room, kk) {
    return {
      id: 'u_' + room.id, kind: 'exempt', title: titleOf([room]),
      rooms: [{ id: room.id, name: room.name, area: room.area, count: room.count }], roomCount: room.count, count: room.count, pooled: false,
      area: room.area, areaLabel: room.count > 1 ? fmt(room.area) + ' × ' + room.count : fmt(room.area),
      category: 'CD', categoryLabel: 'Д', rowTitle: '', rowArea: null, norm: kk ? KK.engine.unitNormExempt : 'Прил. 3, п. 6',
      classes: room.classes.slice(), fallback: [], autoSuppression: false, matrix: null, lines: [],
      steps: [step(kk ? KK.REFS.app3p6 : 'Прил. 3, п. 6', kk ? KK.engine.exemptStep(fmt(room.area)) : ('Помещение категории Д площадью ' + fmt(room.area) + ' м² (менее 100 м²) допускается не оснащать ручными огнетушителями.'))],
      warnings: [], notes: [], alternatives: [], placement: []
    };
  }

  // typeId — ОП-5; если на этаже только помещения с электроникой — ОУ-3.
  // byRules — здание общественное, минимум прямо требует п. 5 Приложения 3;
  // иначе он применён по параметру расчёта floorMinAll.
  function floorMinUnit(floor, have, add, typeId, byRules, kk) {
    const m = N.PORTABLE_TYPES[typeId];
    const powder = m.agent === 'powder';
    const cells = N.TABLE1.G4.classes, col = N.T1_COLUMNS.indexOf(typeId);
    const marks = { A: parseCell(cells.A[col]).mark, E: parseCell(cells.E[col]).mark };
    const title = m.code + (powder ? ' (ABC(E))' : '');
    const haveText = 'По расчёту на этаже ' + have + ' ' + plural(have, 'ручной огнетушитель', 'ручных огнетушителя', 'ручных огнетушителей');
    return {
      id: 'u_min_' + floor.id, kind: 'floorMin', title: kk ? KK.engine.floorMinTitle : 'Минимум на этаж', byRules: !!byRules,
      rooms: [], pooled: false, area: 0, category: null, categoryLabel: '—', rowTitle: '', rowArea: null,
      norm: kk ? (byRules ? KK.engine.unitNormFloorMinRules : KK.engine.unitNormFloorMinOpt) : (byRules ? 'Прил. 3, п. 5' : 'Параметр расчёта: не менее двух на этаже'),
      classes: ['A', 'E'], fallback: [], autoSuppression: false, matrix: null, roomCount: 0, count: 1, areaLabel: '',
      lines: [{
        kind: 'portable', typeId: typeId, code: m.code, name: kk ? (KK.PORTABLE_NAMES[typeId] || m.name) : m.name, agent: m.agent, charge: powder ? 'ABC(E)' : '',
        classes: ['A', 'E'], marks: marks, recommended: marks.A === '++' && marks.E === '++', viaP9: !powder, forced: false,
        count: add, basis: kk ? KK.engine.floorMinBasis(have, add) : ('2 − ' + have + ' = ' + add + ' шт.')
      }],
      steps: [step(kk ? (byRules ? KK.REFS.app3p5 : KK.REFS.calcParam) : (byRules ? 'Прил. 3, п. 5' : 'Параметр расчёта'), kk
        ? KK.engine.floorMinStep(have, add, title, byRules, powder)
        : (haveText +
          (byRules
            ? ', а в общественном здании на каждом этаже их должно быть не менее двух, поэтому добавлено '
            : '. Не менее двух на этаже Приложение 3 (п. 5) требует в общественных зданиях; в этом расчёте правило применено ко всем зданиям, поэтому добавлено ') +
          add + ' × ' + title +
          (powder ? '.' : ': на этаже только помещения с электронным оборудованием, порошковые для них не применяются.')))],
      warnings: [], notes: [], alternatives: [], placement: []
    };
  }

  // ---------- нормализация входных данных ----------

  // Число одинаковых помещений в строке. Для гаражей раньше было отдельное поле units.
  function countOf(r) {
    let n = Math.round(toNumber(r.count));
    if (!n && r.t5 === 'garage_box') n = toCount(r.units) || 0;
    return Math.min(999, Math.max(1, n || 1));
  }

  // Огнетушители, отмеченные на схеме этажа (floor.plan.ext), — это фактическое
  // наличие: если отмечен хотя бы один, числа «есть» берутся со схемы.
  // Метка привязана к помещению ключом «id помещения:номер копии».
  // Пожарные краны, кнопки, выходы и прочие знаки на схеме огнетушителями не считаются.
  function markedOnPlan(f) {
    const ext = f && f.plan && Array.isArray(f.plan.ext) ? f.plan.ext : [];
    if (!ext.length) return null;
    const copies = {};
    (f.rooms || []).forEach(function (r) { if (r.id) copies[r.id] = countOf(r); });
    const sum = { op: 0, ou: 0, n: 0 };
    ext.forEach(function (e) {
      const m = /^(.*):(\d+)$/.exec(String(e && e.k));
      if (!m || !(parseInt(m[2], 10) < (copies[m[1]] || 0))) return;
      if (!S.isExt(e.t)) return;
      sum.n += 1;
      if (e.t === 'op') sum.op += 1; else if (e.t === 'ou') sum.ou += 1;
    });
    return sum.n ? sum : null;
  }

  function normalize(input, kk) {
    const b = input || {};
    const src = b.building || b;
    const building = {
      name: src.name || '', address: src.address || '', owner: src.owner || '',
      inspector: src.inspector || '', date: src.date || '', kind: src.kind || 'public',
      // шапка проверочного листа, необязательные поля
      authority: src.authority || '', actNo: src.actNo || '', actDate: src.actDate || '', bin: src.bin || ''
    };
    const allAuto = !!(src.autoSuppressionAll || b.autoSuppressionAll);
    const floors = (b.floors || []).map(function (f, fi) {
      const marked = markedOnPlan(f);
      return {
        id: f.id || ('f' + fi),
        name: kk ? (f.name ? KK.engine.floorName(f.name) : KK.engine.defaultFloor(fi + 1)) : (f.name || ((fi + 1) + ' этаж')),
        installedOP: marked ? marked.op : toCount(f.installedOP),
        installedOU: marked ? marked.ou : toCount(f.installedOU),
        fromPlan: !!marked,
        rooms: (f.rooms || []).map(function (r, ri) {
          return {
            id: r.id || ('r' + fi + '_' + ri),
            name: (r.name || '').trim() || (r.fallbackName || '').trim() || (kk ? KK.engine.defaultRoom(ri + 1) : ('Помещение ' + (ri + 1))),
            count: countOf(r),
            purpose: r.purpose || '',
            category: r.t5 ? null : (N.CATEGORIES[r.category] ? r.category : 'PUB'),
            area: toNumber(r.area),
            classes: normClasses(r.classes),
            sensitive: !!(r.sensitive || r.electronics),
            autoSuppression: !!(r.autoSuppression || allAuto),
            length: toNumber(r.length), width: toNumber(r.width),
            forceType: N.PORTABLE_TYPES[r.forceType] ? r.forceType : '',
            t5: N.TABLE5[r.t5] ? r.t5 : '',
            t5Alt: r.t5Alt ? 1 : 0
          };
        })
      };
    });
    return { building: building, floors: floors };
  }

  // ---------- основной расчёт ----------

  function calculate(input, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options || {});
    const kk = isKk(opts.lang);
    const data = normalize(input, kk);
    const building = data.building;
    const result = {
      building: building, options: opts, version: kk ? KK.VERSION : N.VERSION,
      floors: [], totals: [], warnings: [], assumptions: [], placement: [], check: null,
      summary: { rooms: 0, area: 0, floors: data.floors.length, portable: 0, wheeled: 0, shields: 0 }
    };
    let anyInstalled = false;

    data.floors.forEach(function (floor) {
      const fr = { id: floor.id, name: floor.name, units: [], warnings: [], portable: { powder: 0, co2: 0, other: 0 }, wheeled: 0, check: null, fromPlan: false };
      const position = {};
      const placed = [];   // { pos, unit }
      const groups = [];
      const byKey = {};

      floor.rooms.forEach(function (room, i) {
        position[room.id] = i;
        result.summary.rooms += room.count;
        result.summary.area += room.area * room.count;
        if (room.t5) { placed.push({ pos: i, unit: computeT5Unit(room, kk) }); return; }
        if (!(room.area > 0)) { fr.warnings.push(kk ? KK.engine.warnNoArea(room.name) : ('«' + room.name + '»: не указана площадь, помещение не рассчитано.')); return; }
        if (room.area > MAX_PLAUSIBLE_AREA) fr.warnings.push(kk ? KK.engine.warnHugeArea(room.name, fmt(room.area)) : ('«' + room.name + '»: площадь ' + fmt(room.area) + ' м², проверьте ввод.'));
        if (room.category === 'CD' && room.area < 100) { placed.push({ pos: i, unit: exemptUnit(room, kk) }); return; }
        const plan = buildPlan(room, opts);
        const wKey = wheeledRowKeyFor(room.category, plan.classes);
        const small = room.area < N.TABLE1[plan.rowKey].area && !(opts.wheeled && wKey && room.area > N.TABLE2[wKey].area);
        if (opts.poolSmallRooms && small) {
          const key = poolKey(room, plan);
          const g = byKey[key];
          if (g) {
            g.rooms.push(room);
            g.area += room.area * room.count;
            if (plan.classes.length > g.plan.classes.length) { g.plan = plan; g.planRoom = room; }
            return;
          }
          byKey[key] = { rooms: [room], area: room.area * room.count, plan: plan, planRoom: room, pool: true };
          groups.push(byKey[key]);
        } else {
          groups.push({ rooms: [room], area: room.area, plan: plan, planRoom: room, pool: false });
        }
      });
      groups.forEach(function (g) { placed.push({ pos: position[g.rooms[0].id], unit: computeUnit(g, building, opts, kk) }); });
      placed.sort(function (a, b) { return a.pos - b.pos; });
      fr.units = placed.map(function (x) { return x.unit; });

      function tally() {
        fr.portable = { powder: 0, co2: 0, other: 0 };
        fr.wheeled = 0;
        fr.units.forEach(function (u) {
          u.lines.forEach(function (l) {
            if (l.kind === 'wheeled') { fr.wheeled += l.count; return; }
            if (l.kind !== 'portable') return;
            if (l.agent === 'powder') fr.portable.powder += l.count;
            else if (l.agent === 'co2') fr.portable.co2 += l.count;
            else fr.portable.other += l.count;
          });
        });
        return fr.portable.powder + fr.portable.co2 + fr.portable.other;
      }

      // Не менее двух ручных огнетушителей на этаже.
      //   — общественное здание: п. 5 Приложения 3, для любого этажа с введёнными данными;
      //   — производственное и складское: по параметру floorMinAll и только если на этаже
      //     есть помещения, которые считаются по табл. 1. Освобождение по п. 6 и нормы
      //     табл. 5 — прямые требования Приложения 3, расширенное правило их не перекрывает.
      const have = tally();
      const byRules = building.kind === 'public';
      const extended = !byRules && opts.floorMinAll && fr.units.some(function (u) { return u.kind === 'table1'; });
      if ((byRules || extended) && fr.units.length && have < 2) {
        const counted = floor.rooms.filter(function (r) { return r.t5 || r.area > 0; });
        const onlySensitive = counted.length > 0 && counted.every(function (r) { return !r.t5 && r.sensitive; });
        fr.units.push(floorMinUnit(floor, have, 2 - have, onlySensitive ? 'C35' : 'P5', byRules, kk));
        tally();
      }

      // Сверка с фактическим наличием (если заполнено)
      if (floor.installedOP !== null || floor.installedOU !== null) {
        anyInstalled = true;
        const instOP = floor.installedOP || 0, instOU = floor.installedOU || 0;
        fr.check = {
          requiredOP: fr.portable.powder, installedOP: instOP, deficitOP: Math.max(0, fr.portable.powder - instOP),
          requiredOU: fr.portable.co2, installedOU: instOU, deficitOU: Math.max(0, fr.portable.co2 - instOU)
        };
        fr.check.ok = fr.check.deficitOP === 0 && fr.check.deficitOU === 0;
        fr.fromPlan = !!floor.fromPlan;
      }
      result.floors.push(fr);
    });

    // Итог по типам
    const totals = {};
    result.floors.forEach(function (fr) {
      fr.units.forEach(function (u) {
        u.lines.forEach(function (l) {
          const key = l.kind + '|' + l.code + '|' + l.charge;
          if (!totals[key]) totals[key] = { kind: l.kind, code: l.code, charge: l.charge, agent: l.agent, name: l.name || nameByCode(l.code, kk), count: 0 };
          totals[key].count += l.count;
          if (l.kind === 'portable') result.summary.portable += l.count;
          else if (l.kind === 'wheeled') result.summary.wheeled += l.count;
          else result.summary.shields += l.count;
        });
      });
    });
    const kindOrder = { portable: 0, wheeled: 1, shield: 2 };
    result.totals = Object.keys(totals).map(function (k) { return totals[k]; })
      .filter(function (t) { return t.count > 0; })
      .sort(function (a, b) { return (kindOrder[a.kind] - kindOrder[b.kind]) || (b.count - a.count) || a.code.localeCompare(b.code); });

    if (anyInstalled) {
      const c = { requiredOP: 0, installedOP: 0, deficitOP: 0, requiredOU: 0, installedOU: 0, deficitOU: 0, floorsChecked: 0, floorsTotal: result.floors.length };
      result.floors.forEach(function (fr) {
        if (!fr.check) return;
        c.floorsChecked += 1;
        ['requiredOP', 'installedOP', 'deficitOP', 'requiredOU', 'installedOU', 'deficitOU'].forEach(function (k) { c[k] += fr.check[k]; });
      });
      c.ok = c.deficitOP === 0 && c.deficitOU === 0;
      c.text = kk
        ? (c.ok ? KK.engine.checkOk : KK.engine.checkDeficit(c.deficitOP, c.deficitOU))
        : (c.ok
          ? 'Фактическое количество ручных огнетушителей на проверенных этажах не меньше расчётного.'
          : 'Не хватает: ' + [
            c.deficitOP ? c.deficitOP + ' ' + plural(c.deficitOP, 'порошкового', 'порошковых', 'порошковых') + ' (ОП)' : '',
            c.deficitOU ? c.deficitOU + ' ' + plural(c.deficitOU, 'углекислотного', 'углекислотных', 'углекислотных') + ' (ОУ)' : ''
          ].filter(Boolean).join(' и ') + '.');
      result.check = c;
    }

    result.floors.forEach(function (fr) {
      fr.warnings.forEach(function (w) { result.warnings.push(fr.name + ': ' + w); });
      fr.units.forEach(function (u) { u.warnings.forEach(function (w) { result.warnings.push(fr.name + ', «' + u.title + '»: ' + w); }); });
    });
    // В отчёт попадают только те допущения, которые повлияли на этот расчёт.
    const used = { table1: false, pooled: false, rowByClass: false, fallback: false, exempt: false, auto: false,
      dims: false, wheeled: false, t5: false, sensitive: false, pub: false, multi: false, minAll: false };
    result.floors.forEach(function (fr) {
      fr.units.forEach(function (u) {
        if (u.kind === 'table1') {
          used.table1 = true;
          if (u.pooled) used.pooled = true;
          if (/^CV[1-4]$/.test(u.category)) used.rowByClass = true;
          if (u.category === 'PUB') used.pub = true;
          if (u.fallback.length) used.fallback = true;
          if (u.placement.length) used.dims = true;
          if (u.lines.some(function (l) { return l.kind === 'wheeled'; })) used.wheeled = true;
          if (u.lines.some(function (l) { return l.viaP9; })) used.sensitive = true;
        }
        if (u.kind === 'table5') used.t5 = true;
        if (u.kind === 'exempt') used.exempt = true;
        if (u.kind === 'floorMin' && !u.byRules) used.minAll = true;
        if (u.rooms.some(function (r) { return r.count > 1; })) used.multi = true;
        if (u.autoSuppression) used.auto = true;
      });
    });
    result.assumptions = assumptionList(opts, building, used, kk);
    result.placement = placementRules(building, result, kk);
    return result;
  }

  // Полный перечень правил и допущений расчёта — для раздела «Как считаем».
  function methodology(options, building) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options || {});
    return assumptionList(opts, building || { kind: 'public' }, null, isKk(opts.lang));
  }

  function nameByCode(code, kk) {
    const all = Object.assign({}, N.PORTABLE_TYPES, N.WHEELED_TYPES);
    const id = Object.keys(all).filter(function (k) { return all[k].code === code; })[0];
    if (id) {
      if (kk) return KK.PORTABLE_NAMES[id] || KK.WHEELED_NAMES[id] || all[id].name;
      return all[id].name;
    }
    if (code === 'ЩП-В') return kk ? KK.SHIELD_B_NAME : 'щит пожарный для очагов класса B (комплект)';
    return '';
  }

  // used === null — полный перечень; иначе только то, что применялось в расчёте.
  function assumptionList(opts, building, used, kk) {
    const a = [];
    const kka = kk ? KK.engine.assumptions : null;
    function on(flag) { return !used || used[flag]; }
    if (on('table1')) {
      a.push(opts.rounding === 'block'
        ? (kk ? kka.roundingBlock : 'Количество: на каждую начатую предельную площадь полный комплект по табл. 1 (S / Sпред с округлением вверх, умноженное на норму).')
        : (kk ? kka.roundingProp : 'Количество: S × норма / Sпред с округлением вверх, не менее 1 шт. на расчётную группу. Основание: п. 3, число определяется «в зависимости от предельной площади, защищаемой одним огнетушителем» (например, 4 шт. на 800 м² = 1 шт. на 200 м²).'));
    }
    if (opts.poolSmallRooms && on('pooled')) {
      a.push(kk ? kka.poolSmallRooms : 'Пункт 7: «небольшим» считается помещение площадью меньше предельной по табл. 1; суммируются помещения одного этажа одной категории, для которых подобран один и тот же тип огнетушителя с одинаковой нормой.');
    }
    if (on('rowByClass')) {
      a.push(kk ? kka.rowByClass : 'Для категорий В1–В4 строка табл. 1 выбирается по классам пожара: при классах B или C строка «горючие газы и жидкости» (200 м²), иначе «твёрдые горючие вещества и материалы» (400 м²).');
    }
    if (on('fallback')) {
      a.push(kk ? kka.fallback : 'Если класс пожара не предусмотрен строкой табл. 1 (например, B и C для категории Г или для общественных зданий), для него применяется наиболее строгая строка «А, Б, В1–В4 (горючие газы и жидкости)»; результат помечается предупреждением.');
    }
    if (on('exempt')) {
      a.push(kk ? kka.exempt : 'Пункт 6 применяется к каждому помещению категории Д отдельно, до суммирования площадей.');
    }
    if (opts.floorMinAll && on('minAll')) {
      a.push(kk ? kka.minAll : 'Не менее двух ручных огнетушителей на этаже Приложение 3 (п. 5) требует в общественных зданиях. По выбору пользователя в параметрах расчёта это правило применено и к производственным и складским зданиям; это сверх требований Приложения 3. Этажи без помещений, которые считаются по табл. 1 (только объекты табл. 5 или помещения категории Д менее 100 м²), не дополняются: для них действуют табл. 5 и п. 6.');
    }
    if (on('multi')) {
      a.push(kk ? kka.multi : 'Одинаковые помещения, введённые одной строкой с количеством, считаются как отдельные помещения: небольшие суммируются по п. 7, для остальных расчёт одного помещения умножается на количество.');
    }
    if (on('auto')) {
      a.push(kk ? kka.auto : 'Пункт 10 (АУПТ): 50 % от нормы с округлением вверх, не менее 1 шт.; минимум два огнетушителя на этаж (п. 5) проверяется после этой поправки.');
    }
    if (on('dims')) {
      a.push(kk ? kka.dims(building.kind === 'public') : ('Пункт 4: расстояние проверяется по прямой для прямоугольного помещения с указанными длиной и шириной; минимальное число мест размещения определено для наилучшей расстановки. Фактический путь обхода по плану может быть длиннее' +
        (building.kind === 'public' ? '; для всех помещений общественного здания принято 20 м.' : '.')));
    }
    if (opts.wheeled && on('wheeled')) {
      a.push(kk ? kka.wheeled : 'Передвижные огнетушители (п. 2, табл. 2) добавляются помещениям категорий А, Б, В1–В4 и Г, площадь которых больше предельной по табл. 2 (500 или 800 м²). Порог в Правилах прямо не назван, принят по табл. 2.');
    }
    if (on('pub')) {
      a.push(kk ? kka.pub : 'Помещения общественного назначения считаются по строке «Общественные здания» табл. 1. Встроенные объекты обслуживания из перечня табл. 5 (магазины, кафе, офисы и др.) считаются по табл. 5, только если для них выбрано такое назначение.');
    }
    if (on('t5')) {
      a.push(kk ? kka.t5 : 'Для объектов обслуживания по табл. 5 заряд порошковых огнетушителей принят ABC(E): в таблице он не указан.');
    }
    if (on('sensitive')) {
      a.push(kk ? kka.sensitive : 'Для помещений с дорогостоящей электроникой, архивов и музеев выбирается углекислотный огнетушитель: п. 9 допускает для них хладоновые и углекислотные огнетушители, чтобы огнетушащее вещество не повредило оборудование и ценности. Порошковый для них не предлагается и вручную не выбирается.');
    }
    if (opts.onlyPowderAndCO2) {
      a.push(kk ? kka.onlyPowderAndCO2 : 'Рассматриваются только порошковые (ОП) и углекислотные (ОУ) огнетушители; пенные, водные и воздушно-эмульсионные не предлагаются.');
    }
    a.push(kk ? kka.bodyCapacity : 'Обозначения огнетушителей даны по вместимости корпуса, как в табл. 1 и 5: ОП-5 означает 5 л (заряд 4 кг), ОП-10 означает 10 л (заряд 9 кг); огнетушитель с большим зарядом допускается.');
    a.push(kk ? kka.excludedObjects : 'Не рассчитываются объекты со специальными нормами: предприятия нефтепродуктообеспечения (Прил. 10), строящиеся здания (Прил. 11), транспорт, а также пожарные щиты по табл. 3 и 4.');
    return a;
  }

  function placementRules(building, result, kk) {
    const p = [];
    const kkp = kk ? KK.engine.placement : null;
    const cats = {};
    result.floors.forEach(function (fr) { fr.units.forEach(function (u) { if (u.lines.length && u.category) cats[u.category] = true; }); });
    if (building.kind === 'public') {
      p.push(kk ? kkp.distPublic : 'Расстояние от возможного очага пожара до огнетушителя не более 20 м (п. 4, общественные здания).');
    } else {
      if (cats.PUB) p.push(kk ? kkp.distPubRoom : 'В помещениях общественного назначения до огнетушителя не более 20 м (п. 4).');
      if (cats.CA || cats.CB || cats.CV1 || cats.CV2 || cats.CV3 || cats.CV4) p.push(kk ? kkp.distABV : 'В помещениях категорий А, Б, В1–В4 до огнетушителя не более 30 м (п. 4).');
      if (cats.CG) p.push(kk ? kkp.distG : 'В помещениях категории Г до огнетушителя не более 40 м (п. 4).');
      if (cats.CD) p.push(kk ? kkp.distD : 'В помещениях категории Д до огнетушителя не более 70 м (п. 4).');
    }
    p.push(kk ? kkp.mount : 'Огнетушители размещаются на видных местах и у эвакуационных выходов, не мешая эвакуации. Верх огнетушителя массой менее 15 кг располагается не выше 1,5 м от пола, массой 15 кг и более не выше 1,0 м (п. 12).');
    p.push(kk ? kkp.charge : 'Заряд порошковых огнетушителей: для класса A порошок ABC(E); для классов B, C и E порошок BC(E) или ABC(E); для класса D порошок D (прим. 2 к табл. 1).');
    p.push(kk ? kkp.passport : 'Каждый огнетушитель обеспечивается паспортом (п. 11). Запорно-пусковые устройства пломбируются (п. 56 Правил).');
    p.push(kk ? kkp.signs : 'Места размещения обозначаются знаками пожарной безопасности (п. 18 Правил).');
    p.push(kk ? kkp.service : 'Эксплуатация и техническое обслуживание выполняются по СТ РК 1487-2006 (п. 9 Правил). Огнетушители, отправленные на перезарядку, заменяются заряженными (п. 8).');
    return p;
  }

  // Короткая строка итога латиницей — для QR-кода в отчёте.
  function summaryCode(result) {
    const map = { 'О': 'O', 'П': 'P', 'У': 'U', 'В': 'V', 'Э': 'E', 'Щ': 'SH' };
    return result.totals.map(function (t) {
      const code = t.code.split('').map(function (ch) { return map[ch] !== undefined ? map[ch] : ch; }).join('');
      return code + (t.charge === 'D' ? '(D)' : '') + 'x' + t.count;
    }).join(';');
  }

  return {
    DEFAULT_OPTIONS: DEFAULT_OPTIONS,
    calculate: calculate,
    methodology: methodology,
    placement: placement,
    distanceLimit: distanceLimit,
    toNumber: toNumber,
    countOf: countOf,
    rowKeyFor: rowKeyFor,
    quantity: quantity,
    summaryCode: summaryCode,
    lineTitle: lineTitle,
    plural: plural,
    fmt: fmt
  };
}));
