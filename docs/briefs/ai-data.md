# Задание: синтетические планы с разметкой для обучения нейросети

Model: Gemini 4 Neon (XHigh). Branch: ai-data. Read docs/briefs/common.md, docs/adr/0008-plan-segmentation-model.md and docs/ai.md first. docs/ai.md is the contract: classes, file formats, folders. Follow it exactly.

## Goal

A generator of synthetic floor-plan pictures with exact per-pixel labels (4 classes) and room polygons, realistic enough that a small segmentation network trained only on it works on real plans: evacuation plans photographed on a wall, BTI drawings, colored plans, scans, sketches, CAD exports. The real public plans in bench/vision/img show what the network will meet. Look at at least 15 of them (all 7 kinds in bench/vision/expect.json) before you start and again when you compare your output.

## Environment

- Python: `$LOCALAPPDATA/firecalc-build/ai-venv/Scripts/python.exe` (Python 3.12 with numpy, pillow, torch). Use only numpy and pillow here. Do not pip install anything, no network.
- Fonts: Windows TrueType fonts from C:/Windows/Fonts (arial, arialbd, times, calibri, consola, tahoma, verdana and others that exist). Text must be real Cyrillic (and some Latin and Kazakh) words: room names, numbers, areas like "12,5", legend lines, titles like "ПЛАН ЭВАКУАЦИИ", "1 ЭТАЖ", "Условные обозначения", "Вы находитесь здесь".
- Output folder: `$LOCALAPPDATA/firecalc-build/ai-data/<set name>/{train,val}`, never inside the repository.

## What to build (files)

- `tools/ai/synth/` Python package: layout, drawing styles, label rendering, degradations, CLI `gen.py`.
- `tools/ai/synth/preview.py`: writes `<set>/preview.html` with 48 random samples: picture, label overlay (0 transparent, 1 black, 2 orange, 3 one random light color per room), kind and tags.
- `tools/ai/synth/test_synth.py` (unittest, run with the venv python): labels only contain 0, 1, 2, 3, 255; every room polygon in the json matches one connected component of class 3 (IoU at least 0.9); rooms are separated by classes 1 and 2 only; pictures and labels have the same size; same seed gives the same files.
- `tools/ai/README.md`: how to generate a set, how long it takes, what each kind looks like.

## Layouts (geometry first, then style)

Build the building geometry in metres, then draw it with a random scale (pxPerM so that a door is 4 to 30 px wide at 512 px). Mix:
- rectangular buildings split recursively into rooms; L, T, U, П and courtyard shapes; corridors (straight, L, ring) with rooms on one or both sides; open halls with columns;
- curved buildings: arc wings, a semicircular block with radial wings, rooms along a curved corridor, a corridor along a curved or broken outer wall;
- stair cells (marches drawn as many parallel lines, label class 3), toilets with small cubicles, lift shafts, tiny rooms (1 to 3 m²), huge halls (300 m² and more);
- two or three separate buildings on one sheet; a building touching the sheet edge;
- doors: gap in a wall with a swing arc, double doors, sliding, arches without doors, wide openings between a corridor and a hall; every opening is class 2 across the full wall thickness;
- windows: three thin parallel lines or a thin rectangle in the outer wall (class 1).

## Styles (each sample gets one kind plus random tags)

- evacuation: thick colored or black walls, green evacuation arrows and running-man signs, red fire signs (extinguisher, hydrant, button, phone) as small squares with pictograms, "Вы находитесь здесь" marker, legend table on the side or bottom with icons and text, title, a small key map of the whole complex in a corner (class 0), action list text block (class 0);
- bti: thin black lines, double-line walls with hatching or solid fill, dimension lines with ticks and numbers outside and inside, room numbers and areas in rooms, an explication table next to the plan (class 0), stamp in the corner (class 0);
- colored: rooms filled with pastel colors per function, walls dark gray or brown, furniture symbols;
- cad: thin lines, grid axes with circles and letters around the building (class 0 outside the walls), dense furniture;
- scan: paper yellowing, skew up to 3 degrees, folds, low contrast, speckles, blue ink (blueprint) option;
- sketch: wobbly hand lines of varying width, handwritten-like text;
- photo (applied on top of evacuation, bti or colored, often): sheet in a frame on a wall or under glass, perspective up to 25 degrees, the wall and frame around it (class 0), uneven light, warm or cold white balance, glare spots, shadow gradient, slight motion or focus blur, noise, JPEG artefacts, low resolution then upscaled.

Labels go through exactly the same geometric transforms as the picture (nearest neighbour). Anything outside the building outline is class 0, including captions placed outside.

## Size and speed

- Default set `v1`: 6000 train and 300 val, kinds roughly evacuation 30 %, bti 20 %, colored 15 %, cad 10 %, scan 10 %, sketch 5 %, and 40 % of evacuation, bti and colored also get the photo treatment.
- Use multiprocessing; target at least 5 samples per second on this machine (12 logical cores). Report the real speed and the set size on disk.
- Generate `v1` fully at the end and run preview.py on it.

## Check before you finish

1. `python -m unittest tools/ai/synth/test_synth.py` passes.
2. Open the preview and 15 real pictures side by side and write in the report what still looks different from real plans (be specific). Fix the biggest differences before finishing.
3. `npm test` still passes (you do not touch JS, so it must).

Change only files under tools/ai/ (new). Do not touch js/, tests/, sw.js, index.html or bench/.
