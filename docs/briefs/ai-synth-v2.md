# Задание: синтетические планы v2 по ошибкам пробной модели

Model: Gemini 4 Neon (XHigh) or Sonnet when the Gemini limit is out. Branch: ai-synth-v2. Read docs/briefs/common.md, docs/ai.md, docs/briefs/ai-data.md and tools/ai/README.md first.

## Goal

The trial model 0.1.0 was trained 25 minutes on synthetic set v1 only. On real plans (previews in `%LOCALAPPDATA%\firecalc-build\ai-runs\preview\`: left plan, right mask; grey outside, black wall, red opening, green room) it makes mistakes that point to what v1 lacks:

1. Large plain rooms get patches of outside in the middle. v1 has few rooms that are large compared with the picture, so the network learned "far from any line = paper".
2. The room class leaks into textured, stained or yellowed paper around the building (old scans, engravings, photos of drawings). v1 paper is too clean outside the building.
3. Thin interior partitions drawn as one thin line (1–2 px) are missed and rooms merge. v1 draws most walls thick or double.
4. Big flat colour fills inside rooms, and coloured zones, are taken as outside.
5. White or grey margins around a downscaled plan (letterbox padding) shift statistics.

Extend tools/ai/synth so set v2 covers these, without breaking what v1 already does well (doors, evacuation photos, legends and titles outside the building).

## What to change

- Layouts: a share of buildings with few, big rooms (halls, gyms, warehouses, open offices, churches) drawn at a scale where one room spans 30–70 % of the picture width; long corridors with few doors.
- Paper outside the building: textures (grain, stains, foxing, fold lines, yellowing, gradients, engraving hatch in the margin, faint grid), at least in scan, sketch and photo kinds. Inside the building the paper looks the same as outside: the network must use walls, not paper colour.
- Thin partitions: single lines 1–2 px (and dashed) between rooms, mixed with thick outer walls, also in bti and cad kinds. Label them wall (class 1) with the true line width, at least 1 px.
- Flat colour fills: whole rooms or zones filled with one strong or pastel colour (evacuation zones, functional colour maps), and floors with tile or parquet patterns.
- Margins: a share of samples are a smaller plan pasted on a plain white, grey or black canvas (letterbox), labels 0 for the margin.
- Keep the label rules of docs/ai.md: windows are wall; balconies and terraces outside; text inside a room is room.

Set weights in `DEFAULT_KIND_WEIGHTS` or new tags so v2 has about 30 % of samples with at least one of the new features. Write the shares into index.json.

## Run

Generate `ai-data/v2` with 6000 train and 300 val (`python -m tools.ai.synth.gen --name v2 --train 6000 --val 300`), write the time it took, then `python -m tools.ai.synth.preview` for v2. Look at at least 48 previews and at least 10 real plans from bench/vision/img of the kinds above, and fix what does not look real.

Optional if time allows: a 25-minute smoke run `python -m tools.ai.train --run smoke-v2 --data v2:1 --minutes 25 --workers 4`, export into a temporary folder (not models/ in git), and compare with model 0.1.0 on `python -m tools.ai.preview_real` and `node tools/bench-vision.js --ai` (copy the model into models/ of your worktree only, do not commit it).

## Check before you finish

`$LOCALAPPDATA/firecalc-build/ai-venv/Scripts/python.exe -m unittest tools.ai.synth.test_synth`, add tests for the new features (thin lines are labelled wall and at least 1 px, margins are 0, same seed gives same files), `npm test`.

Change only: tools/ai/synth/, tools/ai/README.md (synthetic data section). Data stays in `%LOCALAPPDATA%\firecalc-build\ai-data`, never in the repository.
