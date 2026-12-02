# Задание: помещения из маски сети без дыр и протечек

Model: Gemini 4 Neon (XHigh) or Sonnet when the Gemini limit is out. Branch: ai-post. Read docs/briefs/common.md, docs/ai.md and docs/adr/0008-plan-segmentation-model.md first.

## Goal

`findRoomsFromSeg` in js/vision.js turns the 4-class mask of the network (0 outside, 1 wall, 2 opening, 3 room) into room polygons. The trial model 0.1.0 makes three kinds of mistakes on real plans that cleanup of the mask can fix without retraining:

1. Holes: patches labelled outside (0) in the middle of large plain rooms, far from walls. The room then has a hole or splits in two.
2. Leaks: the room class spreads through a gap in the outer wall into the paper texture around the building (scans, photos of old drawings).
3. Specks: small room or opening blobs around text, hatching and furniture.

See the previews in `%LOCALAPPDATA%\firecalc-build\ai-runs\preview\` (left: plan, right: mask; grey outside, black wall, red opening, green room), for example scan-fever-hospital.png, arch-apt-black-walls.png, evac-de-1.png.

## Environment

- Trial model: copy `%LOCALAPPDATA%\firecalc-build\ai-runs\model-0.1.0\plan-seg.{json,bin}` into `models/` of your worktree. Never commit files in models/ (the app loads the model from there automatically; it has not passed acceptance).
- Bench: `node tools/bench-vision.js` (rules) and `node tools/bench-vision.js --ai`; `node tools/bench-report.js --draft --scale gt --engine ai` and `--engine rules`. Images are in bench/vision/img (junction in the worktree).
- `node tools/vision-gallery.js` draws the found rooms; look at the pictures, not only the numbers.

## What to build

A cleanup step for the class mask before rooms are built, in js/vision.js (or a new js file added to sw.js ASSETS and to vision.worker.js). Ideas, measure each one:

- Outside components that do not touch the image border (or the sheet border, if the plan sits on a sheet) and are surrounded only by room, wall and opening become room. An enclosed courtyard then becomes a room: this overcounts extinguishers, which is the safe direction; say in a comment why.
- Room components that touch the image border through a thin neck (narrower than a door), or whose pixels mostly lie outside the building box, are cut at the neck; the outer part becomes outside. The building box: the bounding box of wall pixels after removing small wall specks.
- Room and opening specks smaller than a threshold tied to the door width (`o.doorM`, scale) are merged into the neighbouring class.
- Opening pixels that do not touch walls on two sides become wall or room.

Keep it fast: at most 60 ms on a 1600 x 1200 plan on this machine, no recursion, typed arrays, no `?.` and `??`.

## Tests

- tests/vision.test.js (or a new tests/seg-clean.test.js): small hand-made masks for each case: a hole in a room is filled, a courtyard reachable from the border stays outside, a leak through a narrow neck is cut, specks are removed, a real narrow corridor is not cut.
- The rules engine (without `--ai`) must give exactly the same bench numbers as before.

## Report

Bench totals and per kind, rules vs ai before your change vs ai after; bench-report numbers; time of the cleanup step; three or four gallery pictures before and after (paths). Acceptance rule from docs/ai.md: the total with `--ai` above rules and no kind more than 5 points below rules. Say whether the cleanup alone reaches it with model 0.1.0.

## Check before you finish

`npm test`, `npm run check:ui`, `node tools/check-pwa.js`, `npm run build`.

Change only: js/vision.js (the seg path), a new js file for the cleanup if you need one (plus sw.js ASSETS and vision.worker.js importScripts), tests, tools/bench-vision.js only if you need a flag. Do not touch js/norms.js, the rules engine path, tools/ai/synth/, models/ in git.
