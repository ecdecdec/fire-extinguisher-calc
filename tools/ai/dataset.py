# Загрузка наборов формата docs/ai.md и искажения на лету.
# Набор: папка с train и val, в каждой тройки NNNNNN.jpg, NNNNNN.png (метки 0..3, 255), NNNNNN.json.

import io
import json
import os
import random
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import torch
from PIL import Image, ImageEnhance, ImageFilter
from torch.utils.data import Dataset

MEAN = np.array([0.5, 0.5, 0.5], dtype=np.float32)
STD = np.array([0.25, 0.25, 0.25], dtype=np.float32)
DATA_ROOT = os.path.join(os.environ.get('LOCALAPPDATA', '.'), 'firecalc-build', 'ai-data')


def dataset_dir(name):
    # имя набора или готовый путь
    if os.path.isdir(name):
        return name
    return os.path.join(DATA_ROOT, name)


def list_stems(folder):
    return sorted(f[:-4] for f in os.listdir(folder) if f.endswith('.jpg'))


def to_tensor(img):
    # RGB PIL -> float32 CHW с нормировкой docs/ai.md
    a = np.asarray(img, dtype=np.float32) / 255.0
    a = (a - MEAN) / STD
    return torch.from_numpy(np.ascontiguousarray(a.transpose(2, 0, 1)))


def pad_to_multiple(x, m=32, value=2.0):
    # справа и снизу белым (после нормировки белое = 2.0)
    h, w = x.shape[-2:]
    ph, pw = (-h) % m, (-w) % m
    if ph or pw:
        x = torch.nn.functional.pad(x, (0, pw, 0, ph), value=value)
    return x


class Source:
    # один набор с весом выборки
    def __init__(self, name, weight, split, min_conf=0.0, skip_degraded=False):
        self.name = name
        self.weight = float(weight)
        self.folder = os.path.join(dataset_dir(name), split)
        stems = list_stems(self.folder)
        idx = os.path.join(self.folder, 'index.json')
        teacher = False
        if os.path.exists(idx):
            with open(idx, encoding='utf-8') as f:
                teacher = str(json.load(f).get('generator', '')).startswith('teacher')
        metas = read_metas([os.path.join(self.folder, s + '.json') for s in stems])
        bad = sum(m is None for m in metas)
        if bad:
            print('набор %s: не прочитано описаний %d из %d' % (name, bad, len(metas)))
        if teacher and min_conf > 0:
            # снимок учителя без описания не проходит порог уверенности
            keep = [(s, m) for s, m in zip(stems, metas)
                    if m is not None and (m.get('conf') is None or m['conf'] >= min_conf)]
            stems = [s for s, _m in keep]
            metas = [m for _s, m in keep]
        self.stems = stems
        # снимки, которые генератор уже испортил как фото или скан: размытие, шум и JPEG поверх не накладываются
        self.degraded = [is_degraded(m) for m in metas]
        if skip_degraded:
            self.stems = [s for s, d in zip(stems, self.degraded) if not d]
            self.degraded = [False] * len(self.stems)


def read_meta(path):
    # описание снимка или None, если файла нет или он испорчен
    try:
        with open(path, encoding='utf-8') as f:
            m = json.load(f)
    except (OSError, ValueError):
        return None
    return m if isinstance(m, dict) else None


def read_metas(paths):
    # на Kaggle первое чтение файла из /kaggle/input занимает около 0,1 с: подряд 17 тысяч файлов шли 29 минут
    with ThreadPoolExecutor(max_workers=32) as ex:
        return list(ex.map(read_meta, paths))


def is_degraded(m):
    if not m:
        return False
    tags = m.get('tags') or ()
    return m.get('kind') in ('photo', 'scan') or 'photo' in tags


class PlanData(Dataset):
    # train: случайный кадр crop x crop с искажениями; val: целый снимок без искажений
    # stack: накладывать размытие, шум и JPEG и на уже испорченные снимки (как до 10.12.2026)
    def __init__(self, sources, train=True, crop=256, scale=(0.6, 1.2), stack=False):
        self.items = []
        self.weights = []
        self.degraded = []
        for s in sources:
            n = max(1, len(s.stems))
            for st, dg in zip(s.stems, s.degraded):
                self.items.append(os.path.join(s.folder, st))
                self.weights.append(s.weight / n)
                self.degraded.append(dg)
        self.train = train
        self.crop = crop
        self.scale = scale
        self.stack = stack

    def __len__(self):
        return len(self.items)

    def load(self, base):
        img = Image.open(base + '.jpg').convert('RGB')
        lab = Image.open(base + '.png')
        if lab.mode != 'L':
            lab = lab.convert('L')
        return img, lab

    def __getitem__(self, i):
        img, lab = self.load(self.items[i])
        if not self.train:
            return to_tensor(img), torch.from_numpy(np.asarray(lab, dtype=np.int64).copy())
        rnd = random.Random()
        img, lab = self.geometry(img, lab, rnd)
        img = self.colour(img, rnd, self.degraded[i] and not self.stack)
        return to_tensor(img), torch.from_numpy(np.asarray(lab, dtype=np.int64).copy())

    def geometry(self, img, lab, rnd):
        s = rnd.uniform(*self.scale)
        w, h = img.size
        nw, nh = max(8, int(round(w * s))), max(8, int(round(h * s)))
        if (nw, nh) != (w, h):
            img = img.resize((nw, nh), Image.BILINEAR)
            lab = lab.resize((nw, nh), Image.NEAREST)
        k = rnd.randint(0, 3)
        if k:
            m = [Image.ROTATE_90, Image.ROTATE_180, Image.ROTATE_270][k - 1]
            img, lab = img.transpose(m), lab.transpose(m)
        if rnd.random() < 0.5:
            img, lab = img.transpose(Image.FLIP_LEFT_RIGHT), lab.transpose(Image.FLIP_LEFT_RIGHT)
        c = self.crop
        w, h = img.size
        # кадр: если снимок меньше, он ложится на белое поле, метки поля 255
        ox = rnd.randint(0, max(0, w - c))
        oy = rnd.randint(0, max(0, h - c))
        img = img.crop((ox, oy, ox + min(c, w - ox), oy + min(c, h - oy)))
        lab = lab.crop((ox, oy, ox + img.size[0], oy + img.size[1]))
        if img.size != (c, c):
            ci = Image.new('RGB', (c, c), (255, 255, 255))
            cl = Image.new('L', (c, c), 255)
            ci.paste(img, (0, 0))
            cl.paste(lab, (0, 0))
            img, lab = ci, cl
        return img, lab

    def colour(self, img, rnd, keep_detail=False):
        # keep_detail: снимок уже размыт и пережат генератором, меняются только яркость и цвет
        if rnd.random() < 0.8:
            img = ImageEnhance.Brightness(img).enhance(rnd.uniform(0.6, 1.4))
            img = ImageEnhance.Contrast(img).enhance(rnd.uniform(0.6, 1.4))
        if rnd.random() < 0.3:
            img = ImageEnhance.Color(img).enhance(rnd.uniform(0.0, 1.8))
        if rnd.random() < 0.3:
            hsv = np.asarray(img.convert('HSV')).copy()
            hsv[..., 0] = (hsv[..., 0].astype(np.int16) + rnd.randint(0, 255)).astype(np.uint8)
            img = Image.fromarray(hsv, 'HSV').convert('RGB')
        if rnd.random() < 0.15:
            img = img.convert('L').convert('RGB')
        if keep_detail:
            return img
        if rnd.random() < 0.25:
            img = img.filter(ImageFilter.GaussianBlur(rnd.uniform(0.3, 1.5)))
        if rnd.random() < 0.2:
            a = np.asarray(img, dtype=np.float32)
            a = a + np.random.normal(0, rnd.uniform(2, 10), a.shape).astype(np.float32)
            img = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
        if rnd.random() < 0.4:
            b = io.BytesIO()
            img.save(b, 'JPEG', quality=rnd.randint(40 if self.stack else 60, 90))
            b.seek(0)
            img = Image.open(b).convert('RGB')
        return img


def make_sources(specs, split, min_conf=0.0, skip_degraded=False):
    # specs: ['v1:1', 'teacher-v1:4']
    out = []
    for sp in specs:
        name, _, w = sp.rpartition(':')
        if not name or not w.replace('.', '', 1).isdigit():
            name, w = sp, '1'
        out.append(Source(name, w, split, min_conf, skip_degraded))
    return out
