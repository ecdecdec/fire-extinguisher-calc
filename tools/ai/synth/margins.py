# Надписи на полях листа (признак v3 «margins»): «Выход» у выходов, линейка масштаба, стрелка севера,
# короткие заметки. Рисуются только по чистой бумаге вне плана (метка 0), разметку не меняют:
# сеть учится, что такие надписи у наружной стены не помещения.

import math
import numpy as np
from PIL import ImageDraw

from . import fonts

EXIT_WORDS = {
    "ru": ["Выход", "ВЫХОД", "Выход 1", "Выход 2", "Запасный выход", "Эвакуационный выход", "Вход"],
    "kz": ["Шығу", "ШЫҒУ", "Шығу 1", "Эвакуациялық шығу", "Кіру"],
    "lat": ["Exit", "EXIT", "Exit 1", "Emergency exit", "Entrance"],
}
NOTES = {
    "ru": ["Масштаб 1:{s}", "Лист {n}", "Дата: {d:02d}.{m:02d}.20{y}", "Этаж {n}", "М 1:{s}", "Изм. {n}"],
    "kz": ["Масштаб 1:{s}", "Парақ {n}", "Күні: {d:02d}.{m:02d}.20{y}", "{n} қабат", "М 1:{s}"],
    "lat": ["Scale 1:{s}", "Sheet {n}", "Date: {d:02d}.{m:02d}.20{y}", "Floor {n}", "Rev. {n}"],
}
NORTH = {"ru": "С", "kz": "С", "lat": "N"}
ITEM_COLORS = [(20, 120, 50), (24, 24, 24), (24, 24, 24), (190, 30, 30), (30, 60, 140), (90, 90, 90)]


def _words(table, lang):
    return table.get(lang) or table["ru"]


class _Free:
    """Чистая бумага вне плана: метка 0 и цвет близок к цвету бумаги. Проверка рамки за O(1)."""

    def __init__(self, arr, lbl):
        self.h, self.w = lbl.shape
        out = lbl == 0
        self.ok = False
        if out.sum() < 50:
            self.mask = out
            return
        px = arr[out]
        step = max(1, len(px) // 6000)
        paper = np.median(px[::step], axis=0)
        diff = np.abs(arr.astype(np.int16) - paper.astype(np.int16)).max(axis=2)
        self.mask = out & (diff < 28)
        self.paper = tuple(int(v) for v in paper)
        self.ok = True
        self._ii()

    def _ii(self):
        ii = np.zeros((self.h + 1, self.w + 1), dtype=np.int32)
        ii[1:, 1:] = self.mask.astype(np.int32).cumsum(0).cumsum(1)
        self.ii = ii

    def fits(self, x0, y0, x1, y1, pad=2):
        x0, y0 = int(math.floor(x0)) - pad, int(math.floor(y0)) - pad
        x1, y1 = int(math.ceil(x1)) + pad, int(math.ceil(y1)) + pad
        if x0 < 0 or y0 < 0 or x1 > self.w or y1 > self.h or x1 <= x0 or y1 <= y0:
            return False
        s = self.ii[y1, x1] - self.ii[y0, x1] - self.ii[y1, x0] + self.ii[y0, x0]
        return s == (x1 - x0) * (y1 - y0)

    def take(self, x0, y0, x1, y1, pad=3):
        x0, y0 = max(0, int(x0) - pad), max(0, int(y0) - pad)
        x1, y1 = min(self.w, int(math.ceil(x1)) + pad), min(self.h, int(math.ceil(y1)) + pad)
        self.mask[y0:y1, x0:x1] = False
        self._ii()


def _font(r, size, bold=None):
    if bold is None:
        bold = r.random() < 0.45
    return fonts.load_font(fonts.pick_font_path(r, "sans_bold" if bold else "sans"), max(7, int(round(size))))


def _text_box(dr, text, font):
    bx0, by0, bx1, by1 = dr.textbbox((0, 0), text, font=font)
    return bx0, by0, bx1 - bx0, by1 - by0


def _arrow(dr, a, b, col, width, head):
    dr.line([a, b], fill=col, width=width)
    ang = math.atan2(b[1] - a[1], b[0] - a[0])
    left = (b[0] - head * math.cos(ang - 0.45), b[1] - head * math.sin(ang - 0.45))
    right = (b[0] - head * math.cos(ang + 0.45), b[1] - head * math.sin(ang + 0.45))
    dr.polygon([b, left, right], fill=col)


def _exit_anchors(plan, pl, lbl):
    """Середины выходов на наружных стенах и направление наружу (в пикселях листа)."""
    h, w = lbl.shape
    out = []
    for op in getattr(plan, "openings", []):
        if op.kind != "exit" and not op.is_ext:
            continue
        mx = pl.ox + 0.5 * (op.p1[0] + op.p2[0]) * pl.px_per_m
        my = pl.oy + 0.5 * (op.p1[1] + op.p2[1]) * pl.px_per_m
        nx, ny = op.nx, op.ny
        nl = math.hypot(nx, ny) or 1.0
        nx, ny = nx / nl, ny / nl
        probe = max(4.0, 1.2 * pl.px_per_m)
        for sgn in (1, -1):
            qx, qy = int(round(mx + sgn * nx * probe)), int(round(my + sgn * ny * probe))
            if 0 <= qx < w and 0 <= qy < h and lbl[qy, qx] == 0:
                out.append((mx, my, sgn * nx, sgn * ny, op.kind == "exit"))
                break
    out.sort(key=lambda t: not t[4])
    return out


def _boundary_anchors(r, lbl, n):
    """Запасной вариант без выходов: точки на наружном контуре здания и направление от центра."""
    inside = lbl != 0
    ys, xs = np.nonzero(inside)
    if len(xs) == 0:
        return []
    cx, cy = xs.mean(), ys.mean()
    edge = inside & ~np.roll(inside, 1, 0) | inside & ~np.roll(inside, -1, 0) | inside & ~np.roll(inside, 1, 1) | inside & ~np.roll(inside, -1, 1)
    ey, ex = np.nonzero(edge)
    if len(ex) == 0:
        return []
    out = []
    for _ in range(n):
        k = r.randrange(len(ex))
        dx, dy = ex[k] - cx, ey[k] - cy
        dl = math.hypot(dx, dy) or 1.0
        out.append((float(ex[k]), float(ey[k]), dx / dl, dy / dl, False))
    return out


def _draw_exit_labels(r, dr, free, plan, pl, lbl, lang):
    anchors = _exit_anchors(plan, pl, lbl)
    if not anchors or r.random() < 0.15:
        anchors = anchors + _boundary_anchors(r, lbl, 4)
    if not anchors:
        return 0
    ppm = pl.px_per_m
    col = r.choice(ITEM_COLORS)
    size = r.uniform(7.5, 13.0)
    want = min(len(anchors), r.randint(1, 3))
    placed = 0
    for mx, my, nx, ny, _ in anchors:
        if placed >= want:
            break
        word = r.choice(_words(EXIT_WORDS, lang))
        font = _font(r, size)
        bx0, by0, tw, th = _text_box(dr, word, font)
        with_arrow = r.random() < 0.55
        for _try in range(6):
            d = max(3.0, r.uniform(0.4, 2.0) * ppm)
            ax = 0.0
            if with_arrow:
                ax = max(8.0, r.uniform(0.8, 2.2) * ppm)
            # центр надписи за выходом по нормали, с учётом размера надписи
            reach = d + ax + 0.5 * (abs(nx) * tw + abs(ny) * th)
            cx, cy = mx + nx * reach, my + ny * reach
            x0, y0 = cx - 0.5 * tw, cy - 0.5 * th
            box = (x0, y0, x0 + tw, y0 + th)
            if with_arrow:
                a = (mx + nx * d, my + ny * d)
                b = (mx + nx * (d + ax), my + ny * (d + ax))
                if r.random() < 0.3:
                    a, b = b, a  # стрелка к выходу
                hm = 0.5 * max(4.0, 0.35 * ax) + 2.0  # наконечник и толщина линии
                box = (min(box[0], a[0] - hm, b[0] - hm), min(box[1], a[1] - hm, b[1] - hm),
                       max(box[2], a[0] + hm, b[0] + hm), max(box[3], a[1] + hm, b[1] + hm))
            if not free.fits(*box):
                continue
            if with_arrow:
                _arrow(dr, a, b, col, max(1, int(round(r.uniform(1.0, 2.2)))), max(4.0, 0.35 * ax))
            dr.text((x0 - bx0, y0 - by0), word, fill=col, font=font)
            free.take(*box)
            placed += 1
            break
    return placed


def _draw_scale_bar(r, dr, free, pl, lang):
    ppm = pl.px_per_m
    lens = [m for m in (2, 5, 10, 20, 25, 50) if 35 <= m * ppm <= 170]
    if not lens:
        return 0
    L = r.choice(lens)
    Lpx = L * ppm
    col = r.choice([(24, 24, 24), (24, 24, 24), (70, 70, 70), (190, 30, 30)])
    font = _font(r, r.uniform(7.0, 11.0), bold=False)
    unit = "m" if lang == "lat" else "м"
    style = r.choice(["ticks", "blocks", "line"])
    nseg = r.choice([2, 4, 5]) if L % 5 == 0 or L == 2 else 2
    th = r.uniform(3.0, 6.0)
    _, _, tw0, th0 = _text_box(dr, f"{L} {unit}", font)
    _, _, twz, _ = _text_box(dr, "0", font)
    lpad, rpad = 0.5 * twz + 2, 0.5 * tw0 + 2  # подписи «0» и «10 м» по центру концов линейки
    bw, bh = lpad + Lpx + rpad, th + th0 + 6
    x0b, y0b, x1b, y1b = pl.plan_box
    for _try in range(40):
        if _try < 20:
            # под или над планом, на 0,5–4 м от него
            gap = r.uniform(0.5, 4.0) * ppm
            x = r.uniform(x0b, max(x0b + 1, x1b - bw))
            y = y1b + gap if r.random() < 0.7 else y0b - gap - bh
        else:
            x = r.uniform(0, max(1, free.w - bw))
            y = r.uniform(0, max(1, free.h - bh))
        if not free.fits(x, y, x + bw, y + bh):
            continue
        box = (x, y, x + bw, y + bh)
        x = x + lpad
        yb = y + th0 + 3
        lw = max(1, int(round(r.uniform(1.0, 1.8))))
        if style == "blocks":
            sw = Lpx / nseg
            for k in range(nseg):
                box = (x + k * sw, yb, x + (k + 1) * sw, yb + th)
                dr.rectangle(box, outline=col, width=1, fill=col if k % 2 == 0 else None)
        elif style == "ticks":
            dr.line([(x, yb + th), (x + Lpx, yb + th)], fill=col, width=lw)
            for k in range(nseg + 1):
                tx = x + k * Lpx / nseg
                dr.line([(tx, yb + (0 if k in (0, nseg) else th * 0.4)), (tx, yb + th)], fill=col, width=lw)
        else:
            dr.line([(x, yb + th * 0.5), (x + Lpx, yb + th * 0.5)], fill=col, width=lw + 1)
            dr.line([(x, yb), (x, yb + th)], fill=col, width=lw)
            dr.line([(x + Lpx, yb), (x + Lpx, yb + th)], fill=col, width=lw)
        labels = [("0", x), (f"{L} {unit}", x + Lpx)]
        if style != "line" and nseg in (2, 4) and r.random() < 0.6:
            labels.insert(1, (f"{L // 2 if L % 2 == 0 else L / 2:g}", x + Lpx / 2))
        for s, cx in labels:
            bx0, by0, tw, tth = _text_box(dr, s, font)
            dr.text((cx - 0.5 * tw - bx0, y - by0), s, fill=col, font=font)
        free.take(*box)
        return 1
    return 0


def _draw_north(r, dr, free, lang):
    sz = r.uniform(14.0, 28.0)
    col = r.choice([(24, 24, 24), (24, 24, 24), (30, 60, 140), (190, 30, 30)])
    font = _font(r, sz * 0.45, bold=True)
    letter = NORTH.get(lang, "N") if r.random() < 0.8 else "N"
    bx0, by0, tw, th = _text_box(dr, letter, font)
    bw, bh = max(sz * 1.2, tw) + 2, sz * 1.1 + th + 4
    for _try in range(30):
        x = r.uniform(0, max(1, free.w - bw))
        y = r.uniform(0, max(1, free.h - bh))
        if not free.fits(x, y, x + bw, y + bh):
            continue
        cx = x + 0.5 * bw
        ty = y + th + 2
        tri = [(cx, ty), (cx - sz * 0.3, ty + sz), (cx, ty + sz * 0.72), (cx + sz * 0.3, ty + sz)]
        if r.random() < 0.5:
            dr.polygon(tri, fill=col)
        else:
            dr.polygon(tri, outline=col)
            dr.polygon([tri[0], tri[2], tri[3]], fill=col)
        if r.random() < 0.4:
            dr.ellipse((cx - sz * 0.55, ty + sz * 0.5 - sz * 0.55, cx + sz * 0.55, ty + sz * 0.5 + sz * 0.55), outline=col, width=1)
        dr.text((cx - 0.5 * tw - bx0, y - by0), letter, fill=col, font=font)
        free.take(x, y, x + bw, y + bh)
        return 1
    return 0


def _draw_notes(r, dr, free, pl, lang):
    n = r.randint(1, 2)
    done = 0
    x0b, y0b, x1b, y1b = pl.plan_box
    for _ in range(n):
        tpl = r.choice(_words(NOTES, lang))
        s = tpl.format(s=r.choice([50, 100, 200, 250, 500]), n=r.randint(1, 9), d=r.randint(1, 28), m=r.randint(1, 12), y=r.randint(10, 26))
        font = _font(r, r.uniform(7.0, 11.0), bold=False)
        bx0, by0, tw, th = _text_box(dr, s, font)
        col = r.choice([(24, 24, 24), (70, 70, 70), (24, 24, 24)])
        for _try in range(25):
            if _try < 12:
                gap = r.uniform(0.3, 3.0) * pl.px_per_m
                x = r.uniform(x0b, max(x0b + 1, x1b - tw))
                y = y1b + gap if r.random() < 0.6 else y0b - gap - th
            else:
                x = r.uniform(0, max(1, free.w - tw))
                y = r.uniform(0, max(1, free.h - th))
            if free.fits(x, y, x + tw, y + th):
                dr.text((x - bx0, y - by0), s, fill=col, font=font)
                free.take(x, y, x + tw, y + th)
                done += 1
                break
    return done


def draw_margins(r, rgb, lbl, pl, plan, kind, lang):
    """Рисует надписи на полях по чистой бумаге (метка 0). Возвращает (rgb, теги); разметка не меняется."""
    arr = np.asarray(rgb.convert("RGB"))
    free = _Free(arr, np.asarray(lbl))
    if not free.ok:
        return rgb, []
    rgb = rgb.copy()
    dr = ImageDraw.Draw(rgb)
    tags = []
    p_exit = 0.85 if kind == "evacuation" else 0.45
    if r.random() < p_exit and _draw_exit_labels(r, dr, free, plan, pl, np.asarray(lbl), lang):
        tags.append("v3-margin-exit")
    if r.random() < 0.6 and _draw_scale_bar(r, dr, free, pl, lang):
        tags.append("v3-margin-scale")
    if r.random() < 0.35 and _draw_north(r, dr, free, lang):
        tags.append("v3-margin-north")
    if r.random() < 0.4 and _draw_notes(r, dr, free, pl, lang):
        tags.append("v3-margin-note")
    if not tags and _draw_scale_bar(r, dr, free, pl, lang):
        tags.append("v3-margin-scale")
    return rgb, tags
