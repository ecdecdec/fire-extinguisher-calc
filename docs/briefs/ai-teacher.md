# Задание: разметка реальных планов по подсказкам большой модели

Model: Gemini 4 Neon (XHigh). Branch: ai-teacher. Read docs/briefs/common.md, docs/adr/0008-plan-segmentation-model.md and docs/ai.md first.

## Idea

The small network (docs/ai.md) learns from labels. Synthetic labels are exact but synthetic pictures never look fully real. A big vision model understands real plans well: where the building is, what is a legend, a title, a key map, where each room is. It is bad at exact pixel coordinates. Pixel scripts are the opposite: they find dark wall lines exactly but do not understand the sheet.

So we combine them. The big model gives hints, a script turns hints plus pixels into an exact label map, the small network is trained on synthetic data plus these labels (distillation). At run time on the phone only the small network works, offline.

The hints are already collected by `tools/ai/teacher/ask.js` (do not change it, do not run it: it calls agy and is run by the owner) into `bench/vision/teacher/<id>.json`. Format (`hints` field): `sheet` box, `building` boxes, `outside` boxes with `what`, `rooms` with one `seed` point, `label` and `kind` each, `printedAreas`, `wallColor`, `notes`. Boxes are `[ymin, xmin, ymax, xmax]`, points `[y, x]`, all normalized to 0..1000 of the picture. Pictures: `bench/vision/img/<image>` (the `image` field). Look at several pictures together with their hints before you design anything: the building boxes and outside boxes are usually accurate to a few pixels, seeds are usually inside rooms but some land on a wall, a sign or text, and a long corridor sometimes gets several seeds.

## What to build

`tools/ai/teacher/refine.js` (Node 22, may use js/vision.js and js/vision-geom.js functions, including the test exports `_inkMask`, `_edt`, `_components`; copy small helpers instead of changing js/): hints plus picture to a label map in the docs/ai.md classes and the ground truth format of real plans (bench/vision/gt format: see docs/ai.md section «Эталон реальных планов» if the ai-eval job already merged it, otherwise the same png plus json with `rooms` polygons, `pxPerM` null, `status: "draft"`, `labeledBy: "teacher"`). Steps, as a starting point (improve them if the pictures show a better way):
1. Outside: everything outside the union of building boxes, plus every outside box, is class 0. Inside a building box, regions connected to the building box border through non-wall pixels and not containing a seed are class 0 too (street, yard).
2. Walls: ink inside the building (dark or the `wallColor` hue, robust to uneven light and glare: local contrast, not a global threshold), thin text and sign blobs removed unless they touch a wall, small gaps in walls closed. Class 1.
3. Seeds: snap each seed to the nearest non-wall pixel that is not text or a sign; drop seeds that fall outside the building; seeds that end up in the same region with no narrow passage between them belong to one room (corridors).
4. Rooms: seeded region growing (marker watershed on the distance transform of non-wall pixels) from the seeds. Where two regions of different seeds meet across a passage narrower than about 1.6 times the typical wall gap of doors on this plan, the meeting line is an opening, class 2, drawn across the wall thickness. Wide meeting lines (corridor into a hall) are openings too if both seeds are rooms of different kinds, otherwise the regions merge. Free regions inside the building without a seed: room if enclosed and larger than the smallest seeded room, else class 1 or 255.
5. Output: label png at the picture size, json with room polygons (from class 3 components), the seed of each room, a confidence per room (how cleanly it was closed) and per plan; and a preview `bench/vision/out/teacher/<id>.jpg` (picture, label overlay with a light random color per room, outside dimmed, openings orange).

`tools/ai/teacher/refine-all.js`: runs refine on every hints file, writes `bench/vision/out/teacher/index.html` (one card per plan: preview, rooms count from hints vs found, confidence, notes) and a summary line.

`tools/ai/teacher/to-train.js`: copies labels with confidence above a threshold (flag) into a training set in the docs/ai.md dataset format (`$LOCALAPPDATA/firecalc-build/ai-data/teacher-v1/{train,val}`, long side 512, area-average for the picture, nearest neighbour for labels, `kind` from the picture, tag `teacher`). Plans that have human ground truth in bench/vision/gt (status checked) are never copied: they are the test set.

Tests `tests/teacher.test.js` (node:test) on small synthetic pictures made in the test: outside box becomes class 0, two seeds in two rooms joined by a door give two rooms and an opening, two seeds in one corridor give one room, a seed on a wall is snapped, a free street region touching the building box border is class 0.

## Quality check

Run refine-all on all hints that exist (at least the ones in bench/vision/teacher; there is at least one). For the plans that also have human ground truth (bench/vision/gt, status draft or checked), compare the teacher labels with them (per-class IoU, room F1) and with the rules recognizer (`node tools/bench-vision.js` numbers for the same plans). In the report: per plan rooms from hints vs found, confidence, the 5 worst plans and why, what hints would help the script more (the owner can change the prompt in ask.js).

## Check before you finish

`npm test` (only the pwa build stamp failure may remain), `node tools/bench-vision.js` total unchanged against main.

Change only: tools/ai/teacher/ (except ask.js), tests/teacher.test.js. Do not touch js/, sw.js, index.html, tools/bench-vision.js, tools/ai/synth/, bench/vision/teacher/*.json.
