# Предсказания модели (js/nn.js через node) поверх общедоступных планов: слева снимок, справа метки.
#   python -m tools.ai.preview_real --model models/plan-seg --out <папка> bench/vision/img/a.png ...
# Цвета: outside серый, wall чёрный, opening красный, room светло-зелёный.
import argparse
import os
import sys

import numpy as np
from PIL import Image

from tools.ai.export import run_node

PALETTE = np.array([[150, 150, 150], [0, 0, 0], [230, 40, 40], [170, 230, 170]], dtype=np.uint8)


def load512(path):
    im = Image.open(path)
    if im.mode in ('RGBA', 'LA', 'P'):
        im = im.convert('RGBA')
        bg = Image.new('RGBA', im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(bg, im)
    im = im.convert('RGB')
    k = 512.0 / max(im.size)
    return im.resize((max(1, round(im.size[0] * k)), max(1, round(im.size[1] * k))), Image.LANCZOS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', required=True, help='путь без расширения')
    ap.add_argument('--out', required=True)
    ap.add_argument('images', nargs='+')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    items = [(os.path.splitext(os.path.basename(p))[0], load512(p)) for p in a.images]
    labels, _ = run_node(items, a.model + '.json', a.model + '.bin')
    for name, im in items:
        ov = PALETTE[labels[name]]
        cat = np.concatenate([np.asarray(im), ov], axis=1)
        Image.fromarray(cat).save(os.path.join(a.out, name + '.png'))
        share = np.bincount(labels[name].ravel(), minlength=4) / labels[name].size
        print(name, 'доли классов', np.round(share, 3))


if __name__ == '__main__':
    sys.exit(main())
