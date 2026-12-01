# Дополнения набора v2: выбор признаков, тонкие перегородки, текстура бумаги, поля letterbox.

import math
import random
import numpy as np
from PIL import Image, ImageDraw

# Вероятность признака по виду плана (сумма даёт около трети примеров хотя бы с одним признаком).
FEATURE_RATES = {
    "big_rooms": 0.055,
    "texture": {"scan": 0.70, "sketch": 0.65, "photo": 0.55, "evacuation": 0.05,
                "bti": 0.05, "colored": 0.04, "cad": 0.04},
    "thin": {"bti": 0.22, "cad": 0.22, "scan": 0.18, "sketch": 0.12, "photo": 0.12,
             "evacuation": 0.05, "colored": 0.05},
    "fill": 0.055,
    "letterbox": 0.06,
}

FILL_MODES = ("single", "zones", "partial", "tile", "parquet", "floors")

# Насыщенные и пастельные заливки для зон, этажей и функциональных карт.
STRONG_FILLS = [
    (226, 92, 78), (244, 162, 60), (250, 214, 70), (96, 176, 108), (76, 140, 206),
    (150, 110, 196), (70, 170, 170), (214, 120, 170), (150, 150, 156), (190, 140, 96),
    (255, 200, 200), (200, 230, 255), (210, 245, 200), (255, 238, 170),
]


def pick_features(r2, kind, will_photo=False):
    """Выбирает признаки v2 для примера отдельным генератором, не трогая основной поток случайных чисел."""
    key = kind
    f = {"big_rooms": None, "texture": False, "thin": False, "fill": None, "letterbox": False}
    if r2.random() < FEATURE_RATES["big_rooms"]:
        f["big_rooms"] = "big_rooms" if r2.random() < 0.65 else "long_corridor"
    tex_rate = FEATURE_RATES["texture"].get(key, 0.04)
    if will_photo and kind != "photo":
        tex_rate = 0.18  # снимки уже напечатанных листов: бумага со следами
    f["texture"] = r2.random() < tex_rate
    f["thin"] = r2.random() < FEATURE_RATES["thin"].get(key, 0.05)
    if r2.random() < FEATURE_RATES["fill"]:
        f["fill"] = r2.choice(FILL_MODES)
    f["letterbox"] = r2.random() < FEATURE_RATES["letterbox"]
    return f


def feature_tags(f):
    tags = []
    if f.get("big_rooms") == "big_rooms":
        tags.append("v2-big-rooms")
    elif f.get("big_rooms") == "long_corridor":
        tags.append("v2-long-corridor")
    if f.get("texture"):
        tags.append("v2-texture")
    if f.get("thin"):
        tags.append("v2-thin")
    if f.get("fill"):
        tags.append("v2-fill-" + f["fill"])
    if f.get("letterbox"):
        tags.append("v2-letterbox")
    return tags


# --- Тонкие перегородки ---

def apply_thin_partitions(r2, plan, hard_to_warp=False):
    """Часть внутренних стен становится перегородкой в одну линию 1-2 px. Возвращает теги."""
    elig = []
    for w in plan.walls:
        if w.is_ext or w.is_curved or w.room_a <= 0 or w.room_b <= 0:
            continue
        dx = abs(w.p2[0] - w.p1[0])
        dy = abs(w.p2[1] - w.p1[1])
        if min(dx, dy) > 1e-4 or max(dx, dy) < 0.3:
            continue
        elig.append(w)
    if not elig:
        return []
    mode_all = r2.random() < 0.5
    share = 1.0 if mode_all else r2.uniform(0.4, 0.8)
    widths = [1.0, 1.3, 1.6, 2.0]
    if hard_to_warp:
        widths = [1.5, 1.8, 2.0]
    base = r2.choice(widths)
    dashed_plan = r2.random() < 0.18
    n = 0
    for w in elig:
        if r2.random() > share:
            continue
        w.thin = base if r2.random() < 0.7 else r2.choice(widths)
        if dashed_plan and r2.random() < 0.7 and math.hypot(w.p2[0] - w.p1[0], w.p2[1] - w.p1[1]) > 1.5:
            w.dashed = True
        n += 1
    if n == 0:
        return []
    return ["thin-dashed"] if dashed_plan and any(w.dashed for w in elig) else []


# --- Текстура бумаги: одинаковая внутри здания и снаружи ---

def _smooth(nrng, H, W, gh, gw):
    small = nrng.uniform(0.0, 1.0, size=(gh, gw)).astype(np.float32)
    im = Image.fromarray((small * 255.0).astype(np.uint8), mode="L")
    return np.asarray(im.resize((W, H), Image.Resampling.BICUBIC), dtype=np.float32) / 255.0


def _box_any(mask, r):
    """Расширение маски квадратом радиуса r через интегральное изображение."""
    H, W = mask.shape
    ii = np.zeros((H + 1, W + 1), dtype=np.int32)
    ii[1:, 1:] = mask.astype(np.int32).cumsum(0).cumsum(1)
    ys = np.arange(H)
    xs = np.arange(W)
    y0 = np.clip(ys - r, 0, H)
    y1 = np.clip(ys + r + 1, 0, H)
    x0 = np.clip(xs - r, 0, W)
    x1 = np.clip(xs + r + 1, 0, W)
    s = ii[y1][:, x1] - ii[y0][:, x1] - ii[y1][:, x0] + ii[y0][:, x0]
    return s > 0


def apply_paper_texture(rng, rgb, lbl, zones, kind):
    """Зерно, пятна, пожелтение, сгибы, штриховка гравюры в полях, клетка. Поле умножается на весь лист."""
    nrng = np.random.default_rng(rng.randrange(0, 2 ** 32))
    W, H = rgb.size
    arr = np.asarray(rgb, dtype=np.float32)
    mult = np.ones((H, W, 3), dtype=np.float32)
    add = np.zeros((H, W), dtype=np.float32)
    tags = []
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    if rng.random() < 0.65:
        if rng.random() < 0.65:
            tint = np.array([rng.uniform(0.88, 0.99), rng.uniform(0.80, 0.95), rng.uniform(0.58, 0.85)], dtype=np.float32)
            tags.append("paper-yellow")
        else:
            g = rng.uniform(0.62, 0.9)
            tint = np.array([g * rng.uniform(0.97, 1.02), g, g * rng.uniform(0.98, 1.05)], dtype=np.float32)
            tint = np.clip(tint, 0.0, 1.0)
            tags.append("paper-grey")
        m = 0.35 + 0.65 * _smooth(nrng, H, W, rng.choice([3, 5, 8]), rng.choice([3, 5, 8]))
        mult *= 1.0 - m[:, :, None] * (1.0 - tint)[None, None, :]
    if rng.random() < 0.5:
        ang = rng.uniform(0.0, math.tau)
        d = ((xx / W - 0.5) * math.cos(ang) + (yy / H - 0.5) * math.sin(ang))
        mult *= (1.0 - rng.uniform(0.06, 0.24) * (d + 0.5))[:, :, None]
        tags.append("paper-gradient")
    if rng.random() < 0.55:
        for _ in range(rng.randint(1, 4)):
            cx, cy = rng.uniform(0, W), rng.uniform(0, H)
            alpha = rng.uniform(0.06, 0.32)
            col = np.array([rng.uniform(0.62, 0.85), rng.uniform(0.52, 0.75), rng.uniform(0.36, 0.6)], dtype=np.float32)
            r2d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
            if rng.random() < 0.45:
                big_r = rng.uniform(18.0, 60.0)
                prof = np.exp(-((r2d - big_r) / rng.uniform(2.0, 6.0)) ** 2)
                prof = np.maximum(prof, 0.25 * np.exp(-(r2d / big_r) ** 2))
            else:
                sg = rng.uniform(14.0, 70.0)
                prof = np.exp(-0.5 * (r2d / sg) ** 2)
            mult *= 1.0 - (alpha * prof)[:, :, None] * (1.0 - col)[None, None, :]
        tags.append("paper-stains")
    if rng.random() < 0.4:
        n = rng.randint(25, 320)
        col = np.array([0.74, 0.56, 0.36], dtype=np.float32)
        for _ in range(n):
            cx, cy = rng.randrange(0, W), rng.randrange(0, H)
            rad = rng.uniform(0.8, 4.2)
            x0, x1 = max(0, int(cx - 6)), min(W, int(cx + 7))
            y0, y1 = max(0, int(cy - 6)), min(H, int(cy + 7))
            sub = np.exp(-0.5 * (((xx[y0:y1, x0:x1] - cx) ** 2 + (yy[y0:y1, x0:x1] - cy) ** 2) / (rad * rad)))
            mult[y0:y1, x0:x1] *= 1.0 - (rng.uniform(0.15, 0.55) * sub)[:, :, None] * (1.0 - col)[None, None, :]
        tags.append("paper-foxing")
    if rng.random() < 0.4:
        for _ in range(rng.randint(1, 3)):
            if rng.random() < 0.5:
                dist = (yy - rng.uniform(0.2, 0.8) * H) - rng.uniform(-0.04, 0.04) * (xx - 0.5 * W)
            else:
                dist = (xx - rng.uniform(0.2, 0.8) * W) - rng.uniform(-0.04, 0.04) * (yy - 0.5 * H)
            wd = rng.uniform(1.5, 4.5)
            add += rng.uniform(8.0, 26.0) * (dist / wd) * np.exp(-0.5 * (dist / wd) ** 2)
        tags.append("paper-folds")
    if rng.random() < 0.22:
        step = rng.choice([8, 10, 12, 16, 20])
        gcol = np.array([rng.uniform(0.82, 0.93), rng.uniform(0.88, 0.96), 1.0], dtype=np.float32)
        gl = ((xx.astype(np.int32) % step) == 0) | ((yy.astype(np.int32) % step) == 0)
        mult[gl] *= gcol[None, :]
        tags.append("paper-grid")
    if rng.random() < 0.55:
        add += (_smooth(nrng, H, W, 64, 64) - 0.5) * rng.uniform(6.0, 16.0)
        tags.append("paper-fibre")
    add += nrng.normal(0.0, rng.uniform(1.2, 5.5), size=(H, W)).astype(np.float32)

    out = arr * mult + add[:, :, None]

    # Штриховка гравюры только в полях вокруг здания и вне зон заголовка, легенды и таблиц.
    if rng.random() < 0.30 and lbl is not None:
        nonzero = lbl != 0
        near = _box_any(nonzero, rng.randint(14, 48))
        far = _box_any(nonzero, rng.randint(3, 8))
        region = near & ~far & (lbl == 0)
        for (zx0, zy0, zx1, zy1) in (zones or {}).values():
            region[max(0, int(zy0) - 4):int(zy1) + 4, max(0, int(zx0) - 4):int(zx1) + 4] = False
        region[:10, :] = False
        region[-10:, :] = False
        region[:, :10] = False
        region[:, -10:] = False
        a = rng.uniform(0.0, math.pi)
        spacing = rng.uniform(2.6, 5.0)
        phase = (xx * math.cos(a) + yy * math.sin(a)) % spacing
        lines = phase < rng.uniform(0.7, 1.2)
        dens = _smooth(nrng, H, W, 6, 6) > rng.uniform(0.25, 0.55)
        hm = region & lines & dens
        ink = np.array([rng.uniform(55, 95), rng.uniform(48, 85), rng.uniform(40, 75)], dtype=np.float32)
        al = rng.uniform(0.35, 0.75)
        out[hm] = out[hm] * (1.0 - al) + ink[None, :] * al
        tags.append("paper-hatch")

    # Помарки вокруг здания: деревья, дорожки, трава, пунктирные линии участка. Только класс 0 и вне зон.
    if rng.random() < 0.30 and lbl is not None:
        nonzero = lbl != 0
        far = _box_any(nonzero, rng.randint(3, 7))
        near = _box_any(nonzero, rng.randint(40, 110))
        region = near & ~far & (lbl == 0)
        for (zx0, zy0, zx1, zy1) in (zones or {}).values():
            region[max(0, int(zy0) - 4):int(zy1) + 4, max(0, int(zx0) - 4):int(zx1) + 4] = False
        region[:10, :] = False
        region[-10:, :] = False
        region[:, :10] = False
        region[:, -10:] = False
        ink_img = Image.new("L", (W, H), 0)
        dd = ImageDraw.Draw(ink_img)
        for _ in range(rng.randint(5, 28)):
            t = rng.random()
            cx, cy = rng.uniform(0, W), rng.uniform(0, H)
            if t < 0.35:
                rad = rng.uniform(4.0, 14.0)
                dd.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), outline=255, width=1)
                for _k in range(rng.randint(3, 8)):
                    a2 = rng.uniform(0, math.tau)
                    dd.line([(cx, cy), (cx + rad * 0.9 * math.cos(a2), cy + rad * 0.9 * math.sin(a2))], fill=255, width=1)
            elif t < 0.6:
                rad = rng.uniform(40.0, 160.0)
                a0 = rng.uniform(0, 360)
                dd.arc((cx - rad, cy - rad, cx + rad, cy + rad), a0, a0 + rng.uniform(40, 140), fill=255, width=1)
            elif t < 0.85:
                for _k in range(rng.randint(4, 12)):
                    gx, gy = cx + rng.uniform(-14, 14), cy + rng.uniform(-14, 14)
                    dd.line([(gx, gy), (gx + rng.uniform(-3, 3), gy - rng.uniform(2, 6))], fill=255, width=1)
            else:
                x2, y2 = cx + rng.uniform(-90, 90), cy + rng.uniform(-90, 90)
                n_seg = max(2, int(math.hypot(x2 - cx, y2 - cy) / 8.0))
                for k in range(0, n_seg, 2):
                    f0, f1 = k / n_seg, min(1.0, (k + 1) / n_seg)
                    dd.line([(cx + (x2 - cx) * f0, cy + (y2 - cy) * f0), (cx + (x2 - cx) * f1, cy + (y2 - cy) * f1)], fill=255, width=1)
        al = (np.asarray(ink_img, dtype=np.float32) / 255.0) * rng.uniform(0.45, 0.9)
        al[~region] = 0.0
        ink = np.array([rng.uniform(40, 90), rng.uniform(40, 85), rng.uniform(40, 80)], dtype=np.float32)
        out = out * (1.0 - al[:, :, None]) + ink[None, None, :] * al[:, :, None]
        tags.append("paper-clutter")

    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB"), tags


# --- Поля letterbox ---

def _canvas_color(rng):
    r = rng.random()
    if r < 0.40:
        return (255, 255, 255)
    if r < 0.62:
        g = rng.randint(198, 240)
        return (g, g, g)
    if r < 0.78:
        g = rng.randint(90, 150)
        return (g, g, g)
    if r < 0.94:
        g = rng.randint(0, 22)
        return (g, g, g)
    return (rng.randint(236, 252), rng.randint(232, 248), rng.randint(220, 238))


def paste_on_canvas(rng, rgb, lbl, rids, shrink=None):
    """Кладёт план на ровный холст с длинной стороной 512. Метка поля 0. shrink: масштаб для готового кадра."""
    f = 1.0
    if shrink is not None:
        f = shrink
        w0, h0 = rgb.size
        nw, nh = max(64, int(round(w0 * f))), max(64, int(round(h0 * f)))
        rgb = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
        lbl = np.asarray(Image.fromarray(lbl, mode="L").resize((nw, nh), Image.Resampling.NEAREST))
        rids = np.asarray(Image.fromarray(rids.astype(np.int32), mode="I").resize((nw, nh), Image.Resampling.NEAREST)).astype(np.int32)
    w, h = rgb.size
    if w >= h:
        CW = 512
        CH = rng.randint(max(256, h + 6), 512) if h + 6 <= 512 else 512
    else:
        CH = 512
        CW = rng.randint(max(256, w + 6), 512) if w + 6 <= 512 else 512
    CW, CH = max(CW, w), max(CH, h)
    CW, CH = (CW // 2) * 2, (CH // 2) * 2
    col = _canvas_color(rng)
    canvas = Image.new("RGB", (CW, CH), col)
    fx = rng.uniform(0.2, 0.8)
    fy = rng.uniform(0.2, 0.8)
    px = int(round((CW - w) * fx))
    py = int(round((CH - h) * fy))
    canvas.paste(rgb, (px, py))
    cl = np.zeros((CH, CW), dtype=np.uint8)
    cl[py:py + h, px:px + w] = lbl
    cr = np.zeros((CH, CW), dtype=np.int32)
    cr[py:py + h, px:px + w] = rids
    return canvas, cl, cr, f
