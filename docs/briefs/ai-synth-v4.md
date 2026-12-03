# Задание: синтетика v4, маленькие размытые цветные планы, бледные залы, коридор другого цвета

Model: Gemini 4 Neon (XHigh). Branch: ai-synth-v4 (from main). Read docs/briefs/common.md, docs/ai.md, docs/briefs/ai-synth-v2.md and docs/briefs/ai-synth-v3.md first. Time limit: 30 minutes for code and tests, then generate the set. Commit after each working step.

## Context

Model 0.2.1 (trained on v1, v2, v3) fails on a kind of plan that inspectors bring as a screenshot from a website or a document: a small colour plan, about 600 x 500 px, blurry (upscaled and JPEG-compressed before the screenshot). Rooms are filled pale blue, corridors pale yellow, walls are thin mid-grey lines 1 px wide at that size, sometimes with nothing but the change of fill colour between a corridor and the rooms along it. The building has long wings at angles, a curved (arc) corridor, and big halls (canteen, assembly hall, sports hall) filled with the same pale blue, with a few thin lines inside. The owner cannot share the picture; this description is all there is.

Errors of the network on it:

- rooms along a wing merge into one, because the 1 px grey partitions on the pale fill disappear at network resolution;
- a corridor and the rooms beside it merge where only the fill colour changes;
- a big pale hall and a whole pale wing are labelled outside (0), as if they were paper.

## Do

Add set v4 to the generator (tools/ai/synth), without changing v1, v2 or v3 output for the same seed (separate random generator, as v2 and v3 do):

1. Style "colour screenshot" (about 50 % of v4): pastel fills (pale blue rooms, pale yellow or beige corridors; also pale green, pink, lilac rooms), walls drawn at low resolution: render the plan at 350 to 700 px on the long side with walls 1 to 2 px, mid-grey to dark grey (not black), then resize to the dataset size of 512 with bilinear or bicubic upsampling, optional blur (sigma 0.5 to 1.2) and JPEG 40 to 80. Labels are drawn at the final size and must keep every partition as wall (at least 1 px, the network needs to learn faint lines).
2. Colour-only boundaries (about 40 % of colour screenshots): between a corridor and adjacent rooms there is no line, only the change of fill. Label a wall line 1 to 2 px wide along that boundary (rooms are separated by wall per docs/ai.md).
3. Big pale halls (about 50 % of v4): one to three halls of 150 to 900 m² with the same pale fill as the rooms, sometimes split by 1 or 2 thin lines into sections, with a name inside («Спортивный зал», «Актовый зал», «Столовая», «Спорт залы»); labelled room. Also whole wings with very pale fill (almost white, 5 to 15 % darker than the paper) labelled room, never outside.
4. Layouts: wings at angles (radial, 3 to 5 wings from an arc corridor), arc corridors, as v1 curved buildings do. Reuse what exists.
5. Tests in tools/ai/synth/test_synth.py: colour-only boundary is labelled wall; pale hall pixels are labelled room; v1 to v3 output unchanged for the same seed.
6. Generate: 3000 images into `%LOCALAPPDATA%\firecalc-build\ai-data\v4` (follow how v3 was generated), report feature shares and time, 12 previews with label overlay into `%LOCALAPPDATA%\firecalc-build\ai-runs\preview-synth-v4\`. When the set is complete, create the empty file `%LOCALAPPDATA%\firecalc-build\logs\v4-ready`.

Do not train or export a model; the owner does that.

## Check before you finish

The synth tests, `npm test`. Change only tools/ai/synth/* and tools/ai/README.md (one paragraph about v4).
