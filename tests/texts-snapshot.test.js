// Снимок русских текстов: расчёт (calculate, methodology), перечень нарушений (audit.findings)
// и описание PDF-документа (buildDoc) для всех встроенных примеров и 40 случайных объектов.
// Обновление снимка (только при осознанном изменении русских текстов):
//   UPDATE_SNAPSHOT=1 node --test tests/texts-snapshot.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../js/engine.js');
const P = require('../js/presets.js');
const PL = require('../js/plan.js');
const R = require('../js/report.js');
const { mulberry32, randomObject, randomOptions } = require('./helpers.js');

const SNAP_PATH = path.join(__dirname, 'fixtures', 'texts-snapshot.json');
const FIXED_DATE = new Date(2026, 10, 11);
const FIXED_APP_VER = '1.3.0';
const SEED = 20261211;
const RANDOM_COUNT = 40;

function docSnapshot(dd) {
  return {
    pageSize: dd.pageSize,
    pageMargins: dd.pageMargins,
    info: dd.info,
    header1: dd.header(1, 3),
    header2: dd.header(2, 3),
    footer1: dd.footer(1, 3),
    content: dd.content,
    defaultStyle: dd.defaultStyle,
    styles: dd.styles
  };
}

function runCase(input, options, link) {
  const calc = E.calculate(input, options);
  const audit = PL.audit(input, calc);
  const schemes = PL.schemes(input, calc, audit);
  const dd = R.buildDoc(calc, {
    generatedAt: FIXED_DATE,
    audit: audit,
    schemes: schemes,
    link: link,
    appVersion: FIXED_APP_VER
  });
  return {
    calc: calc,
    findings: audit.findings,
    doc: docSnapshot(dd)
  };
}

function buildSnapshot() {
  const methodology = [
    { name: 'public-default', value: E.methodology({}, { kind: 'public' }) },
    { name: 'industrial-block-minall', value: E.methodology({ rounding: 'block', floorMinAll: true, onlyPowderAndCO2: false }, { kind: 'industrial' }) },
    { name: 'warehouse-default', value: E.methodology({}, { kind: 'warehouse' }) }
  ];

  const examples = {};
  Object.keys(P.EXAMPLES).forEach(function (key) {
    const input = P.EXAMPLES[key].build();
    input.building.inspector = 'Иванов И. И., инспектор';
    input.building.date = '2026-11-11';
    if (key === 'business') {
      input.building.authority = 'ДЧС г. Астаны МЧС РК';
      input.building.actNo = '145/2026';
      input.building.actDate = '2026-11-10';
      input.building.bin = '180540001234';
    }
    if (key === 'factory') {
      input.floors.forEach(function (f, fi) {
        f.rooms.forEach(function (r, ri) { r.id = 'x' + fi + '_' + ri; });
        f.plan = { open: true, ext: [] };
      });
    }
    examples[key] = runCase(input, undefined, 'https://example.kz/#o=snap_' + key);
  });

  const rnd = mulberry32(SEED);
  const random = [];
  for (let i = 0; i < RANDOM_COUNT; i++) {
    const input = randomObject(rnd, i);
    const opts = randomOptions(rnd);
    input.building = {
      name: 'Объект ' + i,
      address: 'г. Астана, ул. Тестовая, ' + (i + 1),
      owner: 'ТОО «Тест ' + i + '»',
      inspector: i % 2 === 0 ? 'Иванов И. И., инспектор' : '',
      date: '2026-11-11',
      kind: input.kind
    };
    input.floors.forEach(function (f) {
      if (i < 8 && rnd() < 0.6) {
        f.plan = {
          open: true,
          ext: f.rooms.filter(function () { return rnd() < 0.4; }).map(function (r) {
            return { k: r.id + ':0', u: rnd(), v: rnd(), t: rnd() < 0.7 ? 'op' : 'ou' };
          })
        };
      } else if (rnd() < 0.5) {
        f.installedOP = Math.floor(rnd() * 6);
        f.installedOU = Math.floor(rnd() * 3);
      }
    });
    const link = rnd() < 0.5 ? 'https://example.kz/#o=r' + i : undefined;
    random.push(runCase(input, opts, link));
  }

  return { methodology: methodology, examples: examples, random: random };
}

function formatSnapshot(snap) {
  const lines = ['{'];
  lines.push('  "methodology": [');
  snap.methodology.forEach(function (m, i) {
    lines.push('    ' + JSON.stringify(m) + (i + 1 < snap.methodology.length ? ',' : ''));
  });
  lines.push('  ],');
  lines.push('  "examples": {');
  const keys = Object.keys(snap.examples);
  keys.forEach(function (k, i) {
    lines.push('    ' + JSON.stringify(k) + ': ' + JSON.stringify(snap.examples[k]) + (i + 1 < keys.length ? ',' : ''));
  });
  lines.push('  },');
  lines.push('  "random": [');
  snap.random.forEach(function (r, i) {
    lines.push('    ' + JSON.stringify(r) + (i + 1 < snap.random.length ? ',' : ''));
  });
  lines.push('  ]');
  lines.push('}');
  return lines.join('\n') + '\n';
}

test('русские тексты расчёта, проверки схемы и отчёта совпадают со снимком', function () {
  const actual = JSON.parse(JSON.stringify(buildSnapshot()));
  if (process.env.UPDATE_SNAPSHOT === '1') {
    fs.mkdirSync(path.dirname(SNAP_PATH), { recursive: true });
    fs.writeFileSync(SNAP_PATH, formatSnapshot(actual), 'utf8');
  }
  assert.ok(fs.existsSync(SNAP_PATH), 'файл снимка существует: ' + SNAP_PATH);
  const expected = JSON.parse(fs.readFileSync(SNAP_PATH, 'utf8'));
  assert.deepEqual(actual.methodology, expected.methodology, 'methodology');
  assert.deepEqual(Object.keys(actual.examples), Object.keys(expected.examples), 'список примеров');
  Object.keys(actual.examples).forEach(function (key) {
    assert.deepEqual(actual.examples[key], expected.examples[key], 'пример ' + key);
  });
  assert.equal(actual.random.length, expected.random.length, 'число случайных объектов');
  for (let i = 0; i < actual.random.length; i++) {
    assert.deepEqual(actual.random[i], expected.random[i], 'случайный объект ' + i);
  }
});
