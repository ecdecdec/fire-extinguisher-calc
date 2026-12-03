/*
 * Подсказки «учителя» (большая модель через agy) для общедоступных планов: рамка здания,
 * области вне плана, по точке в каждом помещении. Только планы из bench/vision (правило 7:
 * реальные планы объектов ДЧС во внешние модели не отправляются).
 *
 *   node tools/ai/teacher/ask.js [--model "Gemini 4 Neon (High)"] [--jobs 2] [--only id] [--force] [--all]
 *
 * Результат: bench/vision/teacher/<id>.json. Уже готовые пропускаются. Отложенные для проверки
 * планы (holdout.js) в обучение не идут, поэтому без --all их не размечаем: бережём лимит модели.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { heldOut } = require('./holdout.js');

const ROOT = path.join(__dirname, '..', '..', '..');
const IMG_DIRS = [path.join(ROOT, 'bench', 'vision', 'img'), path.join(ROOT, 'bench', 'vision', 'img', 'inbox')];
const OUT_DIR = path.join(ROOT, 'bench', 'vision', 'teacher');
const AGY = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');

const PROMPT = [
  'Open the image file plan.png in the current directory and look at it carefully. It is a floor plan',
  '(an evacuation plan photo, a technical drawing, a scan or a sketch). Do not modify any files.',
  'Reply with ONLY a JSON object, no prose. Coordinates are normalized to 0..1000 of the image height (y) and width (x):',
  'boxes [ymin, xmin, ymax, xmax], points [y, x].',
  '{"sheet": box of the paper sheet or null,',
  ' "building": [box of each separate building drawing; a building that continues past the image edge goes to the edge],',
  ' "outside": [{"what": "title|legend|keymap|text|stamp|table|dimension|photo-background|other", "box": box}] for everything',
  '   that is not the building floor plan itself: titles, legends, key maps of the whole complex, text blocks, stamps,',
  '   explication tables, labels of streets and exits outside the walls, dimension lines outside the building;',
  '   Also put an outside box over balconies, terraces, bay windows and open galleries that are not rooms;',
  ' "rooms": [{"seed": point at the centre of the free floor of the room, at least a door width away from every wall, text and sign,',
  '   "label": text written in the room or "", "kind": "room|corridor|hall|stair|toilet|closet|lift|shaft"}] with exactly one seed',
  '   per room. Every long, branching or open circulation space is kind "corridor" and gets ONE seed for the whole connected space,',
  '   even if it is large; small storage rooms and cupboards are "closet";',
  ' "printedAreas": true if room areas are printed in the rooms,',
  ' "wallColor": main wall color in words, "wallStyle": "thin-lines|solid-black|double-lines|hatched|color-fill",',
  ' "glare": true if light reflections hide parts of the drawing, "notes": anything unusual about this plan in one sentence}.',
  'List every room you can see, including small ones.'
].join(' ');

function args() {
  const a = process.argv.slice(2), o = { model: 'Gemini 4 Neon (High)', jobs: 2, only: null, force: false, all: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--model') o.model = a[++i];
    else if (a[i] === '--all') o.all = true;
    else if (a[i] === '--jobs') o.jobs = Math.max(1, Number(a[++i]) || 1);
    else if (a[i] === '--only') o.only = a[++i];
    else if (a[i] === '--force') o.force = true;
  }
  return o;
}

function images() {
  const list = [];
  IMG_DIRS.forEach(function (dir) {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).forEach(function (f) {
      if (!/\.(png|jpe?g)$/i.test(f)) return;
      list.push({ id: f.replace(/\.[a-z]+$/i, ''), file: path.join(dir, f) });
    });
  });
  return list;
}

// Первый JSON-объект в ответе модели.
function parseJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { return null; }
}

function ask(item, model) {
  return new Promise(function (resolve) {
    // Модель видит только копию одной картинки во временной папке.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teacher-'));
    const ext = path.extname(item.file).toLowerCase();
    const name = ext === '.png' ? 'plan.png' : 'plan.jpg';
    fs.copyFileSync(item.file, path.join(dir, name));
    const prompt = name === 'plan.png' ? PROMPT : PROMPT.replace('plan.png', 'plan.jpg');
    const t0 = Date.now();
    const p = spawn(AGY, ['-p', prompt, '--model', model, '--dangerously-skip-permissions', '--sandbox', '--print-timeout', '20m'],
      { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    p.stdout.on('data', function (d) { out += d; });
    p.stderr.on('data', function (d) { out += d; });
    p.on('close', function (code) {
      fs.rmSync(dir, { recursive: true, force: true });
      resolve({ code: code, text: out, sec: Math.round((Date.now() - t0) / 1000) });
    });
  });
}

async function main() {
  const o = args();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const held = heldOut();
  let queue = images().filter(function (it) { return o.only ? it.id === o.only : (o.all || !held.has(it.id)); });
  if (!o.force) queue = queue.filter(function (it) { return !fs.existsSync(path.join(OUT_DIR, it.id + '.json')); });
  console.log('планов в очереди: ' + queue.length + ', модель: ' + o.model + ', параллельно: ' + o.jobs);
  let done = 0, failed = 0, quota = false;
  async function worker() {
    for (;;) {
      if (quota) return;
      const it = queue.shift();
      if (!it) return;
      const r = await ask(it, o.model);
      // Лимит модели исчерпан: остальные планы не трогаем, их возьмёт следующий запуск.
      if (/RESOURCE_EXHAUSTED|quota reached/i.test(r.text)) {
        quota = true;
        console.log('лимит модели исчерпан, остановка: ' + it.id);
        return;
      }
      const hints = parseJson(r.text);
      if (!hints || !Array.isArray(hints.rooms)) {
        failed += 1;
        fs.writeFileSync(path.join(OUT_DIR, it.id + '.err.txt'), r.text);
        console.log('ошибка ' + it.id + ' (' + r.sec + ' с, код ' + r.code + ')');
        continue;
      }
      const rec = {
        image: path.relative(path.join(ROOT, 'bench', 'vision', 'img'), it.file).replace(/\\/g, '/'),
        model: o.model, date: new Date().toISOString().slice(0, 10), seconds: r.sec, hints: hints
      };
      fs.writeFileSync(path.join(OUT_DIR, it.id + '.json'), JSON.stringify(rec, null, 1));
      done += 1;
      console.log('готово ' + it.id + ': помещений ' + hints.rooms.length + ', ' + r.sec + ' с');
    }
  }
  const workers = [];
  for (let i = 0; i < o.jobs; i++) workers.push(worker());
  await Promise.all(workers);
  console.log('итог: готово ' + done + ', ошибок ' + failed);
}

main();
