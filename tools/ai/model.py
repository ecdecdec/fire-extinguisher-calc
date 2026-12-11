# U-Net сегментации плана на разрешённых слоях docs/ai.md:
# conv (ядро 1 или 3, шаг 1 или 2, groups 1 или depthwise), BatchNorm, ReLU6, upsample x2, concat, add.
# Граф задаётся списком записей: по нему же работает forward и выгрузка (export.py).

import torch
import torch.nn as nn
import torch.nn.functional as F

CLASSES = ['outside', 'wall', 'opening', 'room']
MULTIPLE = 32
INPUT_CFG = {'size': 512, 'multiple': MULTIPLE, 'mean': [0.5, 0.5, 0.5], 'std': [0.25, 0.25, 0.25]}

# Ширины по уровням: s0 при 512, e0 при 256, затем 128, 64, 32, 16 (после последнего шага 2 уровня 16 px).
DEFAULT_CFG = {'s0': 12, 'e0': 16, 'w': [32, 48, 64, 96], 'expand': 3, 'deep': 2}
# Модель на 1,25 млн параметров: пятый уровень (1/64) с тремя блоками, умножений больше на 22 %.
CFG_C = {'s0': 12, 'e0': 16, 'w': [32, 48, 64, 128, 192], 'expand': 4, 'deep': 3}


def multiple_of(cfg):
    # снимок дополняется до кратного 2^(число шагов 2): e0 и каждый уровень w
    return 2 ** (1 + len(cfg['w']))


def input_cfg(cfg):
    return dict(INPUT_CFG, multiple=max(MULTIPLE, multiple_of(cfg)))


class ConvBN(nn.Module):
    def __init__(self, cin, cout, k, stride, groups, act, bn=True):
        super().__init__()
        self.conv = nn.Conv2d(cin, cout, k, stride, (k - 1) // 2, groups=groups, bias=not bn)
        self.bn = nn.BatchNorm2d(cout) if bn else None
        self.act = act

    def forward(self, x):
        x = self.conv(x)
        if self.bn is not None:
            x = self.bn(x)
        if self.act == 'relu6':
            x = F.relu6(x)
        elif self.act == 'relu':
            x = F.relu(x)
        return x


class PlanSeg(nn.Module):
    def __init__(self, cfg=None):
        super().__init__()
        c = dict(DEFAULT_CFG)
        if cfg:
            c.update(cfg)
        self.cfg = c
        self.multiple = max(MULTIPLE, multiple_of(c))
        self.entries = []  # записи графа в порядке выполнения
        self.mods = nn.ModuleDict()
        self._build(c)

    # ---- построение ----
    def _conv(self, src, name, cin, cout, k, stride, groups, act, bn=True):
        self.mods[name] = ConvBN(cin, cout, k, stride, groups, act, bn)
        self.entries.append({'op': 'conv', 'in': src, 'out': name, 'cin': cin, 'cout': cout,
                             'k': k, 'stride': stride, 'groups': groups, 'act': act})
        return name

    def _dwpw(self, src, name, cin, cout, stride):
        t = self._conv(src, name + '_dw', cin, cin, 3, stride, cin, 'relu6')
        return self._conv(t, name + '_pw', cin, cout, 1, 1, 1, 'relu6')

    def _inv(self, src, name, c, expand):
        # обратный остаточный блок: pw вверх, dw, pw вниз, сложение со входом
        m = c * expand
        t = self._conv(src, name + '_ex', c, m, 1, 1, 1, 'relu6')
        t = self._conv(t, name + '_dw', m, m, 3, 1, m, 'relu6')
        t = self._conv(t, name + '_pj', m, c, 1, 1, 1, 'none')
        self.entries.append({'op': 'add', 'in': [src, t], 'out': name})
        return name

    def _up(self, src, skip, name, cskip, cout, cin_up):
        self.entries.append({'op': 'upsample', 'in': src, 'out': name + '_u'})
        self.entries.append({'op': 'concat', 'in': [name + '_u', skip], 'out': name + '_c'})
        return self._conv(name + '_c', name + '_p', cin_up + cskip, cout, 1, 1, 1, 'relu6')

    def _build(self, c):
        s0, e0, w = c['s0'], c['e0'], c['w']
        self._conv('input', 's0', 3, s0, 3, 1, 1, 'relu6')
        self._dwpw('s0', 'e0', s0, e0, 2)
        skips = [('s0', s0), ('e0_pw', e0)]
        cur, cc = 'e0_pw', e0
        for i, wo in enumerate(w):
            nm = 'e%d' % (i + 1)
            cur = self._dwpw(cur, nm, cc, wo, 2)
            cc = wo
            n = c['deep'] if i == len(w) - 1 else 1
            for j in range(n):
                cur = self._inv(cur, '%s_r%d' % (nm, j), cc, c['expand'])
            if i < len(w) - 1:
                skips.append((cur, cc))
        # декодер: от глубокого уровня к s0
        for d in range(len(skips) - 1, -1, -1):
            sk, sc = skips[d]
            nm = 'd%d' % d
            cur = self._up(cur, sk, nm, sc, sc, cc)
            cc = sc
            cur = self._conv(cur, nm + '_dw', cc, cc, 3, 1, cc, 'relu6')
            if d > 0:
                cur = self._conv(cur, nm + '_pw', cc, cc, 1, 1, 1, 'relu6')
        self._conv(cur, 'logits', cc, 4, 1, 1, 1, 'none', bn=False)
        self.output = 'logits'

    # ---- расчёт ----
    def forward(self, x):
        t = {'input': x}
        for e in self.entries:
            op = e['op']
            if op == 'conv':
                t[e['out']] = self.mods[e['out']](t[e['in']])
            elif op == 'upsample':
                t[e['out']] = F.interpolate(t[e['in']], scale_factor=2, mode='bilinear', align_corners=False)
            elif op == 'concat':
                t[e['out']] = torch.cat([t[n] for n in e['in']], dim=1)
            else:
                t[e['out']] = t[e['in'][0]] + t[e['in'][1]]
        return t[self.output]


def count_params(m):
    return sum(p.numel() for p in m.parameters())
