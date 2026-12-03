# Задание: движок нейросети на JS и подключение к распознаванию

Model: Gemini 4 Neon (XHigh). Branch: ai-infer. Read docs/briefs/common.md, docs/adr/0008-plan-segmentation-model.md and docs/ai.md first. docs/ai.md is the contract (layers, file format, API). Follow it exactly; if something there is impossible or ambiguous, say so in the report instead of changing it.

The trained model does not exist yet (another job trains it). You build and test the engine with random weights and hand-made label maps.

## Environment

- Python for reference numbers: `$LOCALAPPDATA/firecalc-build/ai-venv/Scripts/python.exe` (numpy, pillow, torch, all CPU). Do not pip install anything, no network.
- Node 22 for the app code and tests.

## 1. `js/nn.js`

- UMD module `FireNN` (browser window, Web Worker, Node), plain ES2015, no `?.` or `??`, no WebAssembly, no WebGL.
- `load(json, arrayBuffer)`, `run(model, rgba, w, h, opts)` exactly as in docs/ai.md, including preprocessing (area-average downscale to longest side `input.size`, pad right and bottom with white to a multiple of `input.multiple`, normalize) and cropping the padding from the result.
- Layers: `conv` (k 1 or 3, stride 1 or 2, groups 1 or depthwise, act none, relu, relu6), `upsample` (x2 bilinear, PyTorch `align_corners=False` semantics, edges clamped), `concat`, `add`. Output: labels by argmax.
- Speed matters: separate fast paths for depthwise 3x3, pointwise 1x1 (as a matrix product over the channel axis with a cache-friendly loop order) and the generic 3x3 conv. Reuse activation buffers (free a tensor after its last use in the graph). Peak memory for 512 x 512 at most 60 MB.

## 2. Reference and tests

- `tools/ai/ref_numpy.py`: numpy implementation of every layer and of a whole graph read from the same json and bin format; a command that writes small random test models and their inputs and outputs into `tests/fixtures/nn/` (all fixtures together under 400 KB).
- `tools/ai/golden_torch.py`: builds the same random graph as a torch module (Conv2d with groups, ReLU6, F.interpolate bilinear align_corners=False, cat, add), checks that torch and numpy agree, writes one fixture from torch. This proves the format matches PyTorch semantics the training job will use.
- `tests/nn.test.js` (node:test): every layer type including stride 2 on odd sizes, depthwise, padding crop, int8 dequantization; whole random graph against the fixtures: max abs logit difference at most 1e-3, labels equal on at least 99.9 % of pixels; `run` on a non-square picture returns the right `w`, `h`, `scale`.
- `tools/ai/bench-nn.js`: builds a random model with the reference architecture below and prints the time of `FireNN.run` at 512 x 512 (best of 5) and peak memory (`process.memoryUsage().rss` delta). Target: at most 1000 ms here. Report the number; optimise the hot loops until you reach it or explain what limits it.

Reference architecture for speed tests (the training job may change channel counts, not the layer types): stem conv3x3 stride 1, 3 to 8 at full resolution; conv3x3 stride 2, 8 to 16; then four stages of [depthwise 3x3 stride 2 + pointwise to 24, 32, 48, 64, each followed by one more depthwise 3x3 + pointwise]; decoder: at each level upsample, concat with the skip, pointwise to the skip width, depthwise 3x3 + pointwise; final pointwise to 4 classes at full resolution. All activations relu6 except the last.

## 3. Connect to recognition

- `js/vision.js`: `findRooms(rgba, w, h, opts)` accepts `opts.seg = { labels, w, h, model }` (labels in the network resolution, any size; scale them to the working resolution with nearest neighbour). With `opts.seg`: walls are class 1 plus class 2 (openings close the rooms), everything of class 0 is outside the building, rooms come from class 3 through the existing split, contour, area and scale code. Without `opts.seg` nothing changes (all existing tests and the bench must give identical results). Put `out.engine` = "ai" or "rules" and `out.model` = `{ version, binSha256 }` or null.
- `js/vision.worker.js`: if `opts.ai !== false`, load `js/nn.js` and the model files (`models/plan-seg.json`, `models/plan-seg.bin`) once with fetch, run the network, pass the labels to findRooms. Any failure (no files, out of memory, error) falls back to the rules path and puts the reason into `out.aiError`. The model files do not exist yet: the fallback must work silently.
- Tests in `tests/vision.test.js`: hand-made label maps (a building of 4 rooms, a corridor, an opening between two rooms, a legend block of class 0 next to the building, a curved outer wall) passed as `opts.seg` give the right rooms and areas; class 0 regions never produce rooms.
- `tools/bench-vision.js`: flag `--ai` loads `models/plan-seg.*` with FireNN in Node, runs the network for every picture and passes `seg`; prints network time separately. Flag `--seg-oracle <dir>` for synthetic sets in the docs/ai.md format: passes the ground-truth labels as `seg` and scores rooms against the json polygons (IoU 0.5 matching like the synthetic bench). This shows the best result a perfect network could give with our room code.
- `sw.js`: add `js/nn.js` to ASSETS (not the model files yet, they would break install while missing).

## Check before you finish

`npm test` (only the pwa build stamp failure may remain), `npm run check:ui`, `node tools/check-pwa.js`, `node tools/bench-vision.js` without flags gives exactly the same total as on main, `node tools/ai/bench-nn.js` numbers in the report.

Change only: js/nn.js (new), js/vision.js, js/vision.worker.js, sw.js, tools/bench-vision.js, tools/ai/ref_numpy.py, tools/ai/golden_torch.py, tools/ai/bench-nn.js, tests/nn.test.js, tests/vision.test.js, tests/fixtures/nn/. Do not touch tools/ai/synth/ (another job writes it), norms, report or the interface.
