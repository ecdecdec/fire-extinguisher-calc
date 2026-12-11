# Оценка модели на val: IoU по классам, mIoU и счёт по помещениям (связные области класса 3).
# Запуск: python -m tools.ai.eval --ckpt <run>/last.pt --data v1 [--limit 100]

import argparse
import json
import os
import sys

import numpy as np
import torch
from PIL import Image, ImageDraw

from tools.ai.dataset import dataset_dir, list_stems, pad_to_multiple, to_tensor
from tools.ai.model import CLASSES, PlanSeg


def components(mask):
    # связные области (4 соседа) без scipy: объединение горизонтальных отрезков
    h, w = mask.shape
    lab = np.zeros((h, w), dtype=np.int32)
    m = np.zeros((h, w + 2), dtype=np.int8)
    m[:, 1:-1] = mask
    d = np.diff(m, axis=1)
    ys, xs = np.nonzero(d == 1)
    ye, xe = np.nonzero(d == -1)
    n = len(ys)
    if n == 0:
        return lab, 0
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    row_start = np.searchsorted(ys, np.arange(h + 1))
    for y in range(h - 1):
        a0, a1 = row_start[y], row_start[y + 1]
        b0, b1 = row_start[y + 1], row_start[y + 2]
        i, j = a0, b0
        while i < a1 and j < b1:
            if xs[i] < xe[j] and xs[j] < xe[i]:
                ra, rb = find(i), find(j)
                if ra != rb:
                    parent[rb] = ra
            if xe[i] < xe[j]:
                i += 1
            else:
                j += 1
    ids = {}
    for r in range(n):
        root = find(r)
        if root not in ids:
            ids[root] = len(ids) + 1
        lab[ys[r], xs[r]:xe[r]] = ids[root]
    return lab, len(ids)


def room_score(pred, rooms, shape, min_area=40):
    # pred: метки HxW; rooms: многоугольники из json. Сопоставление по IoU не ниже 0,5.
    lab, n = components(pred == 3)
    areas = np.bincount(lab.ravel(), minlength=n + 1)
    pred_ids = [i for i in range(1, n + 1) if areas[i] >= min_area]
    tp, errs = 0, []
    used = set()
    for r in rooms:
        pts = [tuple(p) for p in r['poly']]
        if len(pts) < 3:
            continue
        im = Image.new('L', (shape[1], shape[0]), 0)
        ImageDraw.Draw(im).polygon(pts, fill=1)
        g = np.asarray(im, dtype=bool)
        ga = int(g.sum())
        if ga == 0:
            continue
        cnt = np.bincount(lab[g], minlength=n + 1)
        cnt[0] = 0
        best = int(cnt.argmax())
        if best == 0 or best in used:
            continue
        inter = int(cnt[best])
        iou = inter / float(ga + areas[best] - inter)
        if iou >= 0.5:
            tp += 1
            used.add(best)
            errs.append(abs(int(areas[best]) - ga) / float(ga))
    ng = sum(1 for r in rooms if len(r['poly']) >= 3)
    return {'tp': tp, 'pred': len(pred_ids), 'gt': ng, 'errs': errs}


def summarize_rooms(parts):
    tp = sum(p['tp'] for p in parts)
    pr = sum(p['pred'] for p in parts)
    gt = sum(p['gt'] for p in parts)
    errs = [e for p in parts for e in p['errs']]
    prec = tp / pr if pr else 0.0
    rec = tp / gt if gt else 0.0
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return {'precision': prec, 'recall': rec, 'f1': f1,
            'medianAreaErr': float(np.median(errs)) if errs else None, 'pred': pr, 'gt': gt, 'tp': tp}


def confusion(pred, gt, n=4):
    ok = gt < n
    return np.bincount(gt[ok].astype(np.int64) * n + pred[ok].astype(np.int64), minlength=n * n).reshape(n, n)


def iou_from_conf(cm):
    out = []
    for c in range(cm.shape[0]):
        u = cm[c].sum() + cm[:, c].sum() - cm[c, c]
        out.append(float(cm[c, c]) / u if u else float('nan'))
    return out


def predict(model, img):
    # целый снимок -> метки HxW (как js/nn.js: белое поле справа и снизу до кратного input.multiple)
    dev = next(model.parameters()).device
    x = pad_to_multiple(to_tensor(img), getattr(model, 'multiple', 32))[None].to(dev)
    with torch.no_grad():
        lg = model(x)
    h, w = img.size[1], img.size[0]
    return lg[0, :, :h, :w].argmax(0).cpu().numpy().astype(np.uint8)


def evaluate(model, folder, limit=None, rooms=True, step=1):
    model.eval()
    stems = list_stems(folder)[::step]
    if limit:
        stems = stems[:limit]
    cm = np.zeros((4, 4), dtype=np.int64)
    parts = []
    for s in stems:
        base = os.path.join(folder, s)
        img = Image.open(base + '.jpg').convert('RGB')
        gt = np.asarray(Image.open(base + '.png'))
        pr = predict(model, img)
        cm += confusion(pr, gt)
        if rooms:
            with open(base + '.json', encoding='utf-8') as f:
                info = json.load(f)
            parts.append(room_score(pr, info.get('rooms', []), gt.shape))
    iou = iou_from_conf(cm)
    res = {'iou': dict(zip(CLASSES, iou)), 'miou': float(np.nanmean(iou)), 'n': len(stems)}
    if rooms:
        res['rooms'] = summarize_rooms(parts)
    model.train()
    return res


def load_checkpoint(path):
    ck = torch.load(path, map_location='cpu', weights_only=False)
    m = PlanSeg(ck.get('cfg'))
    m.load_state_dict(ck['model'])
    m.eval()
    return m, ck


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ckpt', required=True)
    ap.add_argument('--data', default='v1')
    ap.add_argument('--split', default='val')
    ap.add_argument('--limit', type=int, default=0)
    a = ap.parse_args()
    torch.set_num_threads(6)
    m, _ = load_checkpoint(a.ckpt)
    r = evaluate(m, os.path.join(dataset_dir(a.data), a.split), a.limit or None)
    print(json.dumps(r, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    sys.exit(main())
