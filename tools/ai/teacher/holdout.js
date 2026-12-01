/*
 * Какие общедоступные планы нельзя брать в обучение: они проверяют модель.
 * Планы стенда (bench/vision/expect.json) решают приёмку модели (docs/ai.md),
 * эталон людей (bench/vision/gt, любой статус) и планы общей страницы разметки
 * (bench/vision/holdout.json) дают оценку по итогу расчёта.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const VISION = path.join(__dirname, '..', '..', '..', 'bench', 'vision');

function readIds(file, pick) {
  try { return pick(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { return []; }
}

// Множество id отложенных планов. dir: папка bench/vision (для тестов).
function heldOut(dir) {
  const base = dir || VISION;
  const set = new Set();
  readIds(path.join(base, 'expect.json'), function (o) { return Object.keys(o); }).forEach(function (id) { set.add(id); });
  readIds(path.join(base, 'holdout.json'), function (o) { return o.ids || []; }).forEach(function (id) { set.add(id); });
  const gt = path.join(base, 'gt');
  if (fs.existsSync(gt)) {
    fs.readdirSync(gt).forEach(function (f) { if (/\.json$/.test(f)) set.add(f.replace(/\.json$/, '')); });
  }
  return set;
}

module.exports = { heldOut: heldOut };
