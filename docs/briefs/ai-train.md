# Задание: обучение сети сегментации плана и выгрузка модели

Model: Gemini 4 Neon (XHigh). Branch: ai-train (from main after ai-data and ai-infer are merged). Read docs/briefs/common.md, docs/adr/0008-plan-segmentation-model.md and docs/ai.md first. docs/ai.md is the contract: classes, dataset format, allowed layers, model file format. Follow it exactly.

## Environment

- Python: `$LOCALAPPDATA/firecalc-build/ai-venv/Scripts/python.exe` (torch CPU, numpy, pillow). No GPU. 12 logical cores, 16 GB RAM. Do not pip install anything, no network.
- Dataset: `$LOCALAPPDATA/firecalc-build/ai-data/v1/{train,val}` made by tools/ai/synth (see tools/ai/README.md). You may generate more or different sets with it, but do not change the generator in this job; write what it lacks into the report.
- Real public plans labeled by the teacher (docs/briefs/ai-teacher.md, decision Д11 in docs/plan.md): `node tools/ai/teacher/refine-all.js` then `node tools/ai/teacher/to-train.js --out <dir>` builds a set in the same format (tag `teacher`). Today only 4 plans have hints; about 100 more arrive in the next hours. train.py must accept several datasets with sampling weights (for example `--data v1:1 --data teacher-v1:4`) and a minimum teacher confidence; the smoke run may use v1 only.
- Human ground truth for the final check: bench/vision/gt (3 drafts now, more later); it is never used for training.
- Reference implementation of the format: tools/ai/ref_numpy.py and the JS engine js/nn.js (with tests/nn.test.js).

## What to build

- `tools/ai/model.py`: U-Net with depthwise-separable blocks using only the layers in docs/ai.md (Conv2d with groups 1 or depthwise, BatchNorm2d, ReLU or ReLU6, F.interpolate bilinear align_corners=False x2, cat, add). Start from the reference architecture in docs/briefs/ai-infer.md; you may change widths and depth. Limits: weights at most 3 MB after int8, `node tools/ai/bench-nn.js`-style time at most 1000 ms for 512 x 512 in js/nn.js.
- `tools/ai/dataset.py`: loader of the docs/ai.md format with augmentation on the fly (flips, 90 degree rotations, random crops, scale 0.6 to 1.2, brightness, contrast, hue, blur, JPEG); labels with nearest neighbour.
- `tools/ai/train.py`: AdamW, cosine or one-cycle schedule, loss = cross-entropy with class weights plus Dice for wall and opening (thin classes matter most), crops 256 x 256 for most of the training and full 512 pictures at the end; `torch.set_num_threads(12)`; checkpoints and a csv log in `$LOCALAPPDATA/firecalc-build/ai-runs/<run>/`; resumable (`--resume`).
- `tools/ai/eval.py`: per-class IoU and mIoU on val; room-level score: connected components of class 3 vs json polygons (IoU 0.5 matching), precision, recall, F1, median area error.
- `tools/ai/export.py`: folds BatchNorm, quantizes conv weights to int8 per output channel, writes `models/plan-seg.json` and `models/plan-seg.bin` exactly in the docs/ai.md format (with binSha256, version, train info); then checks that the exported model in js/nn.js (run through node) and in torch fp32 give the same labels on 20 val pictures (agreement at least 99 %) and prints both mIoU.
- `tools/ai/golden/`: one exported tiny fixture so tests/nn.test.js can check a real exported file (keep it under 300 KB).

## Your run

You cannot wait for a full training run here. Do a smoke run: 15 to 25 minutes of training on v1, export, `node tools/bench-vision.js --ai` and `--seg-oracle` on the val set. Report: seconds per 100 crops, the estimated time for a full run that should reach a good mIoU (and your suggested epochs), val mIoU per class after the smoke run, bench numbers with and without `--ai`, and `node tools/bench-report.js --draft --scale gt --engine ai` against `--engine rules` (required extinguisher counts on real plans). Add a training section to tools/ai/README.md (keep the existing synthetic data section) with the exact command for the full run; the owner will run it overnight.

## Check before you finish

`npm test` (only the pwa build stamp failure may remain), the export agreement check, the smoke numbers above. Commit models/plan-seg.json and models/plan-seg.bin from the smoke run only if the bench total with `--ai` is not lower than without it; otherwise do not commit the model files.

Change only: tools/ai/ (except tools/ai/synth/), models/, tests/nn.test.js (only to add the exported fixture check).
