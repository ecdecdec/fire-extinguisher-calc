# Задание: эталон реальных планов и оценка по итогу расчёта

Model: Gemini 4 Neon (High). Branch: ai-eval. Read docs/briefs/common.md, docs/adr/0008-plan-segmentation-model.md and docs/ai.md first.

## Why

The bench today checks real plans only by a room-count range (`roomsRange` in bench/vision/expect.json, `"areas": []`). Room outlines and areas are compared only on synthetic plans, and nothing checks the number that goes into the report: how many extinguishers are required. A segmentation network is being trained (jobs ai-data, ai-infer, ai-train). To know whether a model is better, we need ground truth on real plans and a metric on the final result.

The owner (a person) will label real plans with the tool you build. You build the tool, the format, the metric and a few draft labels to prove the chain works.

## 1. Ground truth format for real plans

Folder `bench/vision/gt/` (in git). For each labeled plan `<id>` from bench/vision/img (or bench/vision/img/inbox):
- `<id>.png`: label map in the docs/ai.md classes (0 outside, 1 wall, 2 opening, 3 room, 255 ignore), 8-bit gray, same size as the picture in bench/vision/img (not resized);
- `<id>.json`: `{ "image": "<file name>", "w", "h", "pxPerM": number or null, "scaleBasis": "segment|area|printed|estimate", "scaleSegment": [[x1, y1], [x2, y2], metres] or null, "rooms": [{ "poly": [[x, y], ...], "areaM2": number or null, "name": "", "purpose": "" }], "status": "draft|checked", "labeledBy": "tool|owner", "date": "ДД.ММ.ГГГГ" }`.

Append a section «Эталон реальных планов» to docs/ai.md describing this (do not change the existing sections). `rooms` are derived from the label map by the tool (connected components of class 3), never typed by hand.

## 2. Labeling tool `tools/label/`

An offline page (vanilla JS like the app, no dependencies, no network) plus `tools/label/serve.js` (Node 22, `node tools/label/serve.js`, listens on 127.0.0.1 only, serves the page, lists pictures in bench/vision/img and bench/vision/img/inbox, reads and writes `bench/vision/gt/<id>.{png,json}`; refuses paths outside these folders).

Several team members will label and check plans, later also through a shared web page hosted elsewhere. So keep storage behind one adapter object and nothing else in the page may touch storage:
- `tools/label/editor.js`: the whole editor (UMD like js/vision.js, global `FireLabel`), `FireLabel.mount(rootElement, store, options)`; no fetch calls inside it except through `store`;
- `store` interface (all methods return promises): `list()` → `[{ id, image, status, labeledBy, checkedBy, comment }]`; `image(id)` → Blob; `load(id)` → `{ png: Blob, json }` or null; `save(id, png Blob, json)`; `setStatus(id, status, comment)`; `me()` → `{ id, name }`;
- `tools/label/store-local.js`: the adapter for serve.js; `tools/label/index.html` mounts the editor with it;
- statuses: `new`, `work` (taken by one person), `labeled`, `checked`, `returned` (with a comment why). The page shows a queue: «Разметить» (new and returned), «Проверить» (labeled by someone else; the person who labeled a plan cannot check it), «Готово». Checking means opening the label, fixing it if needed and pressing «Принять» or «Вернуть» with a comment; json keeps `labeledBy`, `checkedBy` and dates;
- `tools/label/guide.html`: a one-page instruction in Russian for labelers: the four classes with small drawn examples (a door gap is an opening, a window is a wall, a legend and a key map are outside, furniture and text inside a room are room), the order of work (pre-fill, outside, walls, openings, rooms check, scale, save), typical mistakes. The editor links to it.

The page must make labeling one plan take 10 to 20 minutes:
- pre-fill: run `FireVision.findRooms` (js/vision.js, in a worker) and turn its result into a label map: room polygons as class 3, everything outside the building as 0, the rest between rooms as 1; if `js/nn.js` and `models/plan-seg.*` exist (another job adds them), offer «AI» pre-fill with `FireNN.run` per docs/ai.md;
- tools: wall brush (class 1) with size, eraser to room (class 3), opening line (class 2, drawn across a wall with the wall thickness), outside lasso and outside fill (class 0), room fill check (shows each connected class-3 region in its own color with its area), undo and redo (at least 30 steps), zoom and pan (wheel, drag with space or middle button, pinch on touch), overlay opacity slider, keyboard shortcuts shown in a small help panel;
- scale: draw a segment and type its length in metres, or type the total area of the floor, or mark it as estimate; areas in the room list update at once;
- room list: area, optional name and purpose (purpose list from js/presets.js);
- save writes png and json through serve.js; status draft or checked;
- works at 1600 px pictures smoothly (typed arrays, redraw only the changed rectangle).

Interface texts in Russian per docs/style.md.

## 3. Metric on the final result `tools/bench-report.js`

For every plan that has `bench/vision/gt/<id>.json` with status checked (flag `--draft` includes drafts):
1. Ground truth rooms with their areas (from the label map and `pxPerM`).
2. Predicted rooms: run recognition like tools/bench-vision.js `recognize()` does (copy what you need, do not edit bench-vision.js, another job changes it). Two scale modes: `--scale gt` passes the ground-truth `pxPerM` (measures segmentation only), `--scale auto` uses what the app would get without the inspector (area from `floorAreaM2` if present in the json, OCR scale if js/vision-ocr.js gives one, otherwise skip the plan and count it as «no scale»).
3. Engine options `--engine rules|ai` (ai requires js/nn.js and models/plan-seg.*; if missing, say so and exit with code 2).
4. For both room sets compute what the app computes: `FireEngine.calculate` for a public building (`kind: 'public'`), purposes from the json (empty purpose: office); and the «по нормам» placement count from js/plan.js (`propose` or what the app uses for «По нормам», find it in js/app.js) on the floor scene built from the polygons.
5. Per plan: required extinguishers by type (GT, predicted, difference), placement count (GT, predicted), total area error %, room matching (IoU at least 0.5): found, missed, extra, merged, split, median area error.
6. Summary: plans with exact required count, plans with undercount (any type below GT: this is the dangerous case, print them first), plans with overcount, mean absolute count error, median total area error, «no scale» count.
7. Output: table in the terminal, `bench/vision/out/report-bench.json` and `bench/vision/out/report-bench.html` (per plan: picture, GT overlay, predicted overlay, numbers; plain page, no styling effort).
8. `--robust`: for each plan also run predictions on transformed copies (rotate 90 degrees, scale 0.7, perspective about 10 degrees, brightness minus 30 %, warm white balance, Gaussian blur 1.5 px, JPEG quality 50) and report how often the required count changes against the untransformed prediction. Labels are not needed for this part, so it also runs on plans without gt (flag `--robust --all`).

Add npm scripts `bench:report` and `label`.

## 4. Tests and drafts

- `tools/label/agree.js`: agreement between two labelings of the same plan (per-class IoU, room matching, area difference, required count difference), for calibration when two people label the same plan; prints which areas of the plan differ.
- `tests/bench-report.test.js` (node:test): label map to rooms and areas (rectangles, L-shape, a room touching the image edge, class 0 inside the building outline not counted), count comparison on a hand-made pair of room sets (undercount detected), polygon matching.
- Make draft ground truth for 3 plans of different kinds (one evacuation photo, one BTI-like drawing, one clean architectural plan) with your own tool (pre-fill plus corrections, look at the pictures), status draft, labeledBy tool. Run `node tools/bench-report.js --draft --scale gt` and `--robust --all` and put the numbers in the report.

## Check before you finish

`npm test` (only the pwa build stamp failure may remain), `node tools/bench-vision.js` total unchanged against main, the tool opens in headless Edge without console errors (use tools/cdp.js like tools/check-ui.js does) and a screenshot of it with a pre-filled plan in the report.

Change only: tools/label/ (new), tools/bench-report.js (new), tests/bench-report.test.js (new), bench/vision/gt/ (new), docs/ai.md (append one section), package.json (two scripts). Do not touch js/, sw.js, index.html, tools/bench-vision.js, tools/ai/.
