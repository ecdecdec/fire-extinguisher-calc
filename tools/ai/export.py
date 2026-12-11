# Выгрузка обученной модели в models/plan-seg.json и models/plan-seg.bin (формат docs/ai.md).
# Влияет BatchNorm в веса, веса int8 по выходному каналу (ref_numpy.pack_model).
# Затем сверка: js/nn.js через node против torch fp32 на 20 снимках val.
#   python -m tools.ai.export --ckpt <run>/final.pt --out models --version 0.1.0

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time

import numpy as np
import torch
from PIL import Image

from tools.ai import ref_numpy as ref
from tools.ai.dataset import dataset_dir, list_stems, pad_to_multiple, to_tensor
from tools.ai.eval import confusion, iou_from_conf, load_checkpoint
from tools.ai.model import CLASSES, input_cfg

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def fold_layers(model):
    # BatchNorm вливается в веса и смещение
    defs = []
    for e in model.entries:
        if e['op'] != 'conv':
            defs.append(dict(e))
            continue
        m = model.mods[e['out']]
        w = m.conv.weight.detach().double()
        if m.bn is not None:
            bn = m.bn
            sc = bn.weight.detach().double() / torch.sqrt(bn.running_var.detach().double() + bn.eps)
            w = w * sc.view(-1, 1, 1, 1)
            b = bn.bias.detach().double() - bn.running_mean.detach().double() * sc
        else:
            b = m.conv.bias.detach().double()
        d = dict(e)
        d['w'] = w.float().numpy()
        d['b'] = b.float().numpy()
        defs.append(d)
    return defs


def build(model, name, version):
    base = {'name': name, 'version': version, 'input': input_cfg(model.cfg), 'output': model.output}
    spec, binb = ref.pack_model(base, fold_layers(model))
    spec['classes'] = CLASSES
    return spec, binb


def run_node(items, spec_path, bin_path):
    # items: список (имя, RGB PIL); возвращает метки и время
    tmp = tempfile.mkdtemp(prefix='fc-export-')
    man = []
    for name, img in items:
        rgba = np.dstack([np.asarray(img), np.full((img.size[1], img.size[0]), 255, np.uint8)])
        with open(os.path.join(tmp, name + '.rgba'), 'wb') as f:
            f.write(rgba.tobytes())
        man.append({'name': name, 'w': img.size[0], 'h': img.size[1]})
    with open(os.path.join(tmp, 'manifest.json'), 'w') as f:
        json.dump(man, f)
    subprocess.check_call(['node', os.path.join(ROOT, 'tools', 'ai', 'js-labels.js'), tmp, spec_path, bin_path])
    out = {}
    for m in man:
        a = np.fromfile(os.path.join(tmp, m['name'] + '.labels'), dtype=np.uint8)
        out[m['name']] = a.reshape(m['h'], m['w'])
    with open(os.path.join(tmp, 'timing.json')) as f:
        timing = json.load(f)
    return out, timing


def agreement(model, spec_path, bin_path, data='v1', n=20):
    folder = os.path.join(dataset_dir(data), 'val')
    stems = list_stems(folder)
    stems = stems[::max(1, len(stems) // n)][:n]
    items, gts = [], {}
    for s in stems:
        items.append((s, Image.open(os.path.join(folder, s + '.jpg')).convert('RGB')))
        gts[s] = np.asarray(Image.open(os.path.join(folder, s + '.png')))
    js, timing = run_node(items, spec_path, bin_path)
    same = tot = 0
    cm_t = np.zeros((4, 4), np.int64)
    cm_j = np.zeros((4, 4), np.int64)
    model.eval()
    for s, img in items:
        x = pad_to_multiple(to_tensor(img), model.multiple)[None]
        with torch.no_grad():
            lg = model(x)
        h, w = img.size[1], img.size[0]
        pt = lg[0, :, :h, :w].argmax(0).numpy().astype(np.uint8)
        pj = js[s]
        same += int((pt == pj).sum())
        tot += pt.size
        cm_t += confusion(pt, gts[s])
        cm_j += confusion(pj, gts[s])
    return {'agreement': same / tot, 'n': len(items), 'miouTorch': float(np.nanmean(iou_from_conf(cm_t))),
            'miouJs': float(np.nanmean(iou_from_conf(cm_j))), 'timing': timing}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ckpt', required=True)
    ap.add_argument('--out', default=os.path.join(ROOT, 'models'))
    ap.add_argument('--name', default='plan-seg')
    ap.add_argument('--version', default='0.1.0')
    ap.add_argument('--data', default='v1')
    ap.add_argument('--dataset-label', default='')
    ap.add_argument('--val-miou', type=float, default=0.0)
    ap.add_argument('--epochs', type=float, default=0.0)
    ap.add_argument('--no-check', action='store_true')
    a = ap.parse_args()
    torch.set_num_threads(6)
    model, ck = load_checkpoint(a.ckpt)
    spec, binb = build(model, a.name, a.version)
    val_miou = a.val_miou
    if not val_miou:
        ev = os.path.join(os.path.dirname(a.ckpt), 'eval.json')
        if os.path.exists(ev):
            with open(ev, encoding='utf-8') as f:
                val_miou = json.load(f)['miou']
    spec['train'] = {'dataset': a.dataset_label or ','.join(ck.get('data', [a.data])),
                     'epochs': round(a.epochs or ck.get('seen', 0) / 6000.0, 1), 'valMiou': round(val_miou, 4),
                     'date': time.strftime('%d.%m.%Y')}
    os.makedirs(a.out, exist_ok=True)
    jp = os.path.join(a.out, a.name + '.json')
    bp = os.path.join(a.out, a.name + '.bin')
    with open(bp, 'wb') as f:
        f.write(binb)
    with open(jp, 'w', encoding='utf-8') as f:
        json.dump(spec, f, ensure_ascii=False, indent=1)
    print('записано: %s (%d КБ весов), слоёв %d' % (jp, len(binb) // 1024, len(spec['graph'])))
    if not a.no_check:
        r = agreement(model, jp, bp, a.data)
        print(json.dumps(r, ensure_ascii=False))
        print('совпадение меток js и torch fp32: %.3f %%' % (100 * r['agreement']))
        if r['agreement'] < 0.99:
            print('ВНИМАНИЕ: совпадение ниже 99 %')
            return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
