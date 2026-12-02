# Задание: синтетика v3, стрелки путей эвакуации в коридорах и надписи на полях

Model: Gemini 4 Neon (High). Branch: ai-synth-v3 (from main). Read docs/briefs/common.md, docs/ai.md, docs/briefs/ai-synth-v2.md first.

## Context

The network trained on synthetic sets v1 and v2 (model full-v2, accepted by the bench) fails on the app's own example plan `examples/plan-school.png` (an evacuation plan, look at it):

- a long green dashed line with arrowheads along the corridor centre (the evacuation route, with the word «Коридор» on it) is labelled as wall, so the corridor is cut into pieces;
- the scale bar «10 м» in the bottom margin and the «Выход» labels outside the exits are labelled as room.

Result: 22 rooms instead of 16, and `npm run check:ui` fails. Real evacuation plans (bench/vision/img/evac-*) have the same elements. In the synthetic sets, routes go from room centres through doors (tools/ai/synth/styles.py `_draw_evac_routes_and_signs`), while dashed thin partitions (v2 `apply_thin_partitions`) are labelled wall. So the network has learnt «dashed line = wall» and has never seen a route running along a whole corridor. Note that training augmentation shifts hue in 30 % of crops and makes 15 % grey (tools/ai/dataset.py), so colour alone is not a reliable cue.

## Do

Add set v3 to the generator (tools/ai/synth), on top of v2 and without changing v1/v2 output for the same seed (use a separate random generator, as v2 does):

1. Corridor routes, evacuation style mostly (about 60 % of evacuation plans, about 8 % of other styles): straight lines along the centre line of corridors and long halls, end to end or between exits, solid or dashed (short and long dashes, gaps from 0.3 to 1.5 of the dash), thin (1–2 px at 512) and thick (3–5 px), arrowheads at one or both ends and sometimes repeated along the line, sometimes the corridor name on top of the line («Коридор», «Дәліз», «Холл», «Вестибюль»). Colours: green shades mostly, also red, dark blue and black. Labels under the line stay what they were (room); the line must never be labelled wall.
2. Margin items outside the building, labelled outside (0): scale bars («0 5 10 м», «10 м» with ticks), «Выход» / «Шығу» / «Exit» labels with or without an arrow just outside exits, north arrows, small notes. Make sure some of them sit close to the outer wall (within 0.5–2 m), where the network is most likely to confuse them with rooms.
3. Keep a fair share of the v2 dashed thin partitions labelled wall, so the network has to use geometry: a partition runs between walls and splits a room, a route runs inside a room and carries arrowheads or text.
4. Tests in tools/ai/synth/test_synth.py: pixels under a corridor route are labelled room; margin items are labelled outside; v1 and v2 output unchanged for the same seed.
5. Generate the set: `python -m tools.ai.synth.gen --set v3 ...` (follow how v2 was generated), 4000 images, into `%LOCALAPPDATA%\firecalc-build\ai-data\v3`. Report the share of examples with each new feature and the generation time. Put 12 preview images (with label overlay) into `%LOCALAPPDATA%\firecalc-build\ai-runs\preview-synth-v3\`.

Do not train or export a model; the owner does that. Do not copy the example plan pixel for pixel or tune to it: it is the UI test, the goal is the general case.

## Check before you finish

`npm test`, `npm run check:ui` (it fails without a model only if something else broke; there is no model in models/), `node tools/check-pwa.js`, and the synth tests (`python -m pytest tools/ai/synth/test_synth.py` or the way the existing tests run). Do not run `npm run build`.

Change only: tools/ai/synth/*, tools/ai/README.md (one paragraph about v3). Commit after each working step.
