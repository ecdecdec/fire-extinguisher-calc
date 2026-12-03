# Фикстура выгруженной модели для tests/nn.test.js: малая сеть той же архитектуры (model.py)
# со случайными весами, выгруженная через export.py, и ответ эталона numpy (ref_numpy) на малом кадре.
#   python -m tools.ai.golden.make
import os
import sys

import numpy as np
import torch
from PIL import Image

from tools.ai import ref_numpy as ref
from tools.ai.dataset import dataset_dir, pad_to_multiple
from tools.ai.export import build
from tools.ai.model import PlanSeg

HERE = os.path.dirname(os.path.abspath(__file__))
TINY = {'s0': 4, 'e0': 8, 'w': [8, 12, 16, 24], 'expand': 2, 'deep': 1}


def main():
    torch.manual_seed(7)
    m = PlanSeg(TINY)
    for mod in m.mods.values():
        if mod.bn is not None:
            mod.bn.running_mean.normal_(0, 0.3)
            mod.bn.running_var.uniform_(0.5, 1.5)
            mod.bn.weight.data.uniform_(0.5, 1.5)
            mod.bn.bias.data.normal_(0, 0.3)
    m.mods['logits'].conv.weight.data.normal_(0, 1.5)
    m.mods['logits'].conv.bias.data.normal_(0, 1.0)
    m.eval()
    # выход в начале почти постоянный: нормируем так, чтобы классы различались
    img = Image.open(os.path.join(dataset_dir('v1'), 'val', '000001.jpg')).convert('RGB').crop((100, 100, 180, 156))
    with torch.no_grad():
        x = torch.from_numpy(((np.asarray(img, dtype=np.float32) / 255 - 0.5) / 0.25).transpose(2, 0, 1)[None].copy())
        lg = m(pad_to_multiple(x))
        mu, sd = lg.mean((0, 2, 3)), lg.std((0, 2, 3)) + 1e-6
        lc = m.mods['logits'].conv
        lc.weight.data /= sd.view(-1, 1, 1, 1)
        lc.bias.data = (lc.bias.data - mu) / sd
    spec, binb = build(m, 'plan-seg-tiny', '0.0.1')
    spec['train'] = {'dataset': 'random', 'epochs': 0, 'valMiou': 0, 'date': '01.12.2026'}
    w, h = img.size
    rgba = np.dstack([np.asarray(img), np.full((h, w), 255, np.uint8)])
    model = ref.load_model(spec, binb)
    res = ref.run_model(model, rgba, w, h)
    print('классы в ответе:', np.bincount(res['labels'].ravel(), minlength=4))
    ref.write_rgba_fixture(HERE, 'plan-seg-tiny', spec, binb, rgba, w, h, res)


if __name__ == '__main__':
    sys.exit(main())
