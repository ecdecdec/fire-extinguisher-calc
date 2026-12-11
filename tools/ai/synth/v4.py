# Дополнения набора v4: цветные скриншоты малого размера, границы только цветом, бледные залы и крылья.
# Работает над готовым примером (rgb, метки) отдельным генератором r4: v1 до v3 не меняются.

import io
import random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOM_FILLS = [(205, 222, 242), (206, 224, 244), (200, 218, 240), (212, 234, 216), (244, 214, 222), (226, 214, 240)]
CORR_FILLS = [(250, 240, 190), (240, 228, 200), (252, 244, 206), (238, 226, 190)]
HALL_NAMES = ["Спортивный зал", "Актовый зал", "Столовая", "Спорт залы", "Асхана"]
RATES = {"color": 0.5, "color_only": 0.4, "hall": 0.5, "pale_wing": 0.2}


def components(mask):
    """Связные области маски (4 соседа) на сетке вдвое грубее. Возвращает карту меток и число областей."""
    m = mask[::2, ::2]
    h, w = m.shape
    lab = np.zeros((h, w), np.int32)
    n = 0
    for y in range(h):
        for x in range(w):
            if m[y, x] and not lab[y, x]:
                n += 1
                lab[y, x] = n
                st = [(y, x)]
                while st:
                    cy, cx = st.pop()
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < h and 0 <= nx < w and m[ny, nx] and not lab[ny, nx]:
                            lab[ny, nx] = n
                            st.append((ny, nx))
    big = np.repeat(np.repeat(lab, 2, 0), 2, 1)[:mask.shape[0], :mask.shape[1]]
    return np.where(mask, big, 0), n


def _erode(mask, k=3):
    im = Image.fromarray((mask * 255).astype(np.uint8), "L").filter(ImageFilter.MinFilter(k))
    return np.asarray(im) > 127


def _dilate(mask, k=3):
    im = Image.fromarray((mask * 255).astype(np.uint8), "L").filter(ImageFilter.MaxFilter(k))
    return np.asarray(im) > 127


def _is_corridor(ys, xs):
    if len(ys) < 300:
        return False
    c = np.cov(np.vstack([ys, xs]))
    ev = np.linalg.eigvalsh(c)
    return ev[1] > 7 * max(ev[0], 1e-6)


def _text(draw, r4, xy, s, fill):
    font = None
    for name in ("arial.ttf", "DejaVuSans.ttf"):
        try:
            font = ImageFont.truetype(name, r4.randint(10, 15))
            break
        except OSError:
            pass
    if font is None:
        font = ImageFont.load_default()
    draw.text(xy, s, fill=fill, font=font, anchor="mm")


def postprocess(r4, rgb, lbl, kind, will_photo):
    """Возвращает (rgb, lbl, jpeg_q, tags). Размеры не меняются."""
    tags = []
    if kind in ("photo", "scan") or will_photo:
        return rgb, lbl, None, tags
    do_color = r4.random() < RATES["color"]
    do_hall = r4.random() < RATES["hall"]
    if not (do_color or do_hall):
        return rgb, lbl, None, tags
    H, W = lbl.shape
    room = lbl == 3
    wall = lbl == 1
    opening = lbl == 2
    inside = room | wall | opening
    comp, n = components(room)
    paper = np.array(rgb.getpixel((0, 0)), np.float32) if not do_color else np.array((255, 255, 255), np.float32)
    orig = np.asarray(rgb).astype(np.float32)
    gray = orig.mean(axis=2)
    text_mask = (gray < 120) & ~wall & (comp > 0)

    if not do_color:
        out = orig.copy()
    else:
        out = np.empty_like(orig)
        out[:] = paper
    rfill = np.array(r4.choice(ROOM_FILLS), np.float32)
    fills = np.zeros((H, W, 3), np.float32)
    fills[:] = paper
    corridor_ids = []
    hall_ids = []
    big_area = 0.022 * H * W
    for i in range(1, n + 1):
        ys, xs = np.nonzero(comp == i)
        if len(ys) < 30:
            continue
        if _is_corridor(ys.astype(np.float64), xs.astype(np.float64)):
            corridor_ids.append(i)
            col = np.array(r4.choice(CORR_FILLS), np.float32)
        else:
            col = rfill + r4.uniform(-6, 6)
            if len(ys) > big_area:
                hall_ids.append(i)
        fills[comp == i] = col
    pale_tags = []
    if do_hall and hall_ids:
        k = r4.randint(1, min(3, len(hall_ids)))
        for i in r4.sample(hall_ids, k):
            m = comp == i
            if r4.random() < 0.5:
                fills[m] = paper * r4.uniform(0.85, 0.95)
            else:
                fills[m] = rfill
            if not do_color:
                sel = m & (gray > 150)
                out[sel] = fills[sel]
            ys, xs = np.nonzero(m)
            tags.append("v4-hall")
            pale_tags.append((i, int(ys.mean()), int(xs.mean()), int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())))
    if do_hall and r4.random() < RATES["pale_wing"] / RATES["hall"] * 0.5 and n >= 4:
        cx, cy = r4.randint(W // 4, 3 * W // 4), r4.randint(H // 4, 3 * H // 4)
        vert = r4.random() < 0.5
        pal = paper * r4.uniform(0.85, 0.95)
        for i in range(1, n + 1):
            ys, xs = np.nonzero(comp == i)
            if len(ys) < 30:
                continue
            side = (xs.mean() > cx) if vert else (ys.mean() > cy)
            if side:
                fills[comp == i] = pal
        tags.append("v4-pale-wing")

    if do_color:
        tags.append("v4-color")
        # Заливка под стенами: размытие по весам без стен, чтобы цвет шёл до линии.
        wt = (comp > 0).astype(np.float32)
        sig = 2.0
        num = np.stack([np.asarray(Image.fromarray(np.clip(fills[..., c] * wt, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(sig)), np.float32) for c in range(3)], -1)
        den = np.asarray(Image.fromarray((wt * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(sig)), np.float32)[..., None] / 255.0
        wallfill = np.where(den > 0.05, num / np.maximum(den, 0.05), paper)
        base = fills.copy()
        base[wall | opening] = wallfill[wall | opening]
        out = np.where(inside[..., None], base, paper)
        wcol = r4.randint(90, 150)
        draw_wall = wall.copy()
        # Тонкие стены: сужаем толстые линии.
        er = _erode(draw_wall)
        if er.sum() > 0.4 * draw_wall.sum():
            draw_wall = er
        label_wall = wall
        if r4.random() < RATES["color_only"] and corridor_ids:
            cm = np.isin(comp, corridor_ids)
            nearc = _dilate(cm, 7)
            nearr = _dilate((comp > 0) & ~cm, 7)
            bnd = wall & nearc & nearr
            if bnd.sum() > 20:
                draw_wall = draw_wall & ~bnd
                thin = _erode(bnd)
                keep = thin if thin.sum() > 0.3 * bnd.sum() else bnd
                lbl = lbl.copy()
                lbl[bnd & ~keep] = 3
                label_wall = (lbl == 1)
                tags.append("v4-color-only")
        out[draw_wall] = wcol
        out[text_mask] = np.minimum(out[text_mask], 80)
    else:
        for i in range(1, n + 1):
            pass
    im = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB")
    # Подписи и линии в залах.
    d = ImageDraw.Draw(im)
    for (i, my, mx, y0, y1, x0, x1) in pale_tags:
        if r4.random() < 0.6:
            g = r4.randint(110, 160)
            if r4.random() < 0.5:
                x = r4.randint(x0 + 5, max(x0 + 6, x1 - 5))
                ys = np.nonzero(comp[:, x] == i)[0]
                if len(ys) > 10:
                    d.line([(x, ys.min()), (x, ys.max())], fill=(g, g, g), width=1)
            else:
                y = r4.randint(y0 + 5, max(y0 + 6, y1 - 5))
                xs = np.nonzero(comp[y, :] == i)[0]
                if len(xs) > 10:
                    d.line([(xs.min(), y), (xs.max(), y)], fill=(g, g, g), width=1)
        _text(d, r4, (mx, my), r4.choice(HALL_NAMES), (60, 60, 60))
    jq = None
    if do_color:
        s = r4.randint(350, 512)
        sc = s / max(W, H)
        small = im.resize((max(8, int(W * sc)), max(8, int(H * sc))), Image.BILINEAR)
        if r4.random() < 0.7:
            small = small.filter(ImageFilter.GaussianBlur(r4.uniform(0.4, 0.9)))
        im = small.resize((W, H), r4.choice([Image.BILINEAR, Image.BICUBIC]))
        if r4.random() < 0.5:
            im = im.filter(ImageFilter.GaussianBlur(r4.uniform(0.3, 0.8)))
        jq = r4.randint(40, 80)
    return im, lbl, jq, tags
