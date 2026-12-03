# Задание: исправления чистки маски по проверке

Model: Gemini 4 Carbon (High). Branch: ai-post-fix (from main). Read docs/briefs/common.md, docs/ai.md, docs/briefs/ai-post.md first.

## Context

`cleanSeg` in js/vision.js (merged from ai-post) cleans the 4-class mask of the network before rooms are built. A read-only review verified these bugs with small masks; the full review is in `%LOCALAPPDATA%\firecalc-build\logs\review-ai-post.log` (read it). Fix them in priority order:

1. Sheet frame flooding: a closed sheet frame labelled wall plus one room speck turns the whole sheet margin into room. Remove room specks before filling holes, and fill an outside hole only if a meaningful share of its boundary is room (for example at least 25 %) and it is not the area between a sheet frame and the building.
2. Wall piers between two doors are deleted by the wall-speck step (`wallExt`), then both doors fail the "wall on both sides" check, and rooms merge. Fewer rooms is the dangerous direction for the extinguisher count. A wall component that touches an opening must not be removed as a speck; count wall and opening together when measuring the extent of a wall piece.
3. Step 2 (leaks) punches outside holes into the middle of wide rooms with gaps in two opposite walls, and into rooms cropped by the image border on two sides. Only room pixels connected to the region outside the building may be cut; a room pixel enclosed by walls must never become outside.
4. Do not use 255 as a scratch value: 255 is the ignore class. Merge bad openings with the same boundary vote as `mergeSpecks`, classes 0..3, so an opening surrounded by outside becomes outside. Existing 255 pixels stay 255.
5. No per-pixel array allocation in loops (`nbs`, `v`); reuse one ids/stack workspace across `labelClass` calls; remove the dead parameters `holeRoomFrac` and `wallSpeck` or make them real.
6. Tests (tests/seg-clean.test.js): a leak connected to a room through a narrow neck; a sheet frame with a speck in the margin; two adjacent doors with a short pier between them (both doors and the pier survive, rooms stay separate); a 40 x 30 room with gaps in opposite walls (centre stays room); 255 pixels preserved; the time test at most 60 ms for 512 x 512 on a typical mask.

## Measure

Copy `%LOCALAPPDATA%\firecalc-build\ai-runs\model-smoke-v2\plan-seg.{json,bin}` into `models/` of your worktree (never commit models/). Report before and after your change:
- `node tools/bench-vision.js --ai` per kind and synthetic variants (toilets, lowres, sheet, furniture, stubs);
- `node tools/bench-vision.js` (rules, must not change);
- `node tools/bench-report.js --draft --scale gt --engine ai` (area error must not get worse than with the cleanup switched off; today it is 23 % with the cleanup and 15 % without, on model 0.1.0);
- time of `cleanSeg` on 20 masks.
Do not tune thresholds just to raise the bench score: the bench also decides model acceptance. Prefer rules that are right on the hand-made masks.

## Check before you finish

`npm test`, `npm run check:ui`, `node tools/check-pwa.js`. Do not run `npm run build` (the owner stamps the build after merging).

Change only: js/vision.js (the cleanup and the seg path), tests/seg-clean.test.js.
