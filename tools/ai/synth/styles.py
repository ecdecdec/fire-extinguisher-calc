# Отрисовка синтетических планов в разных стилях (evacuation, bti, colored, cad, scan, sketch).

import math
import numpy as np
from PIL import Image, ImageDraw

from . import fonts
from .v2 import STRONG_FILLS
from . import labels as lbl_mod

# Суперсэмплинг 2x дает четкие тонкие линии, дуги, штриховку и мелкий текст при уменьшении до 512 px.
SS = 2

PASTEL_ZONES = [
    [(255, 244, 214), (218, 244, 218), (222, 236, 255), (242, 224, 248), (236, 236, 236), (224, 242, 236)],
    [(252, 232, 214), (206, 242, 206), (255, 248, 198), (220, 236, 252), (240, 235, 228), (230, 238, 246)],
    [(248, 240, 224), (230, 246, 224), (252, 226, 226), (224, 244, 250), (235, 232, 222), (238, 242, 226)],
    [(216, 204, 180), (224, 212, 190), (210, 198, 174), (202, 190, 168), (212, 200, 178), (218, 206, 184)],
]


def _pt(x, y, pl, ss=SS):
    return ((pl.ox + x * pl.px_per_m) * ss, (pl.oy + y * pl.px_per_m) * ss)


def _wall_quad(p1, p2, half_t):
    x1, y1 = p1
    x2, y2 = p2
    dx = x2 - x1
    dy = y2 - y1
    l = math.hypot(dx, dy)
    if l < 1e-6:
        return None
    nx = -dy / l * half_t
    ny = dx / l * half_t
    return [(x1 + nx, y1 + ny), (x2 + nx, y2 + ny), (x2 - nx, y2 - ny), (x1 - nx, y1 - ny)]


def _draw_dashed_line(dr, p1, p2, fill, width=1, dash=10.0, gap=6.0):
    x1, y1 = p1
    x2, y2 = p2
    dx, dy = x2 - x1, y2 - y1
    dist = math.hypot(dx, dy)
    if dist < 1e-3:
        return
    ux, uy = dx / dist, dy / dist
    pos = 0.0
    while pos < dist:
        end = min(dist, pos + dash)
        dr.line(
            [(x1 + ux * pos, y1 + uy * pos), (x1 + ux * end, y1 + uy * end)],
            fill=fill, width=max(1, int(round(width))),
        )
        pos += dash + gap


def _draw_wobbly_line(rng, dr, p1, p2, fill, width=2, amp=1.6, step=14.0):
    x1, y1 = p1
    x2, y2 = p2
    dx, dy = x2 - x1, y2 - y1
    dist = math.hypot(dx, dy)
    if dist < 2.0:
        dr.line([p1, p2], fill=fill, width=max(1, int(round(width))))
        return
    n_seg = max(2, int(dist / step))
    nx, ny = -dy / dist, dx / dist
    pts = [p1]
    for i in range(1, n_seg):
        t = i / n_seg
        off = rng.uniform(-amp, amp)
        pts.append((x1 + dx * t + nx * off, y1 + dy * t + ny * off))
    pts.append(p2)
    for i in range(len(pts) - 1):
        w_cur = max(1, int(round(width + rng.uniform(-0.5, 0.7))))
        dr.line([pts[i], pts[i + 1]], fill=fill, width=w_cur)


def _draw_arrow_head(dr, p_from, p_to, fill, size=10.0):
    dx = p_to[0] - p_from[0]
    dy = p_to[1] - p_from[1]
    l = math.hypot(dx, dy)
    if l < 1e-3:
        return
    ux, uy = dx / l, dy / l
    nx, ny = -uy, ux
    tip = p_to
    left = (tip[0] - ux * size + nx * size * 0.48, tip[1] - uy * size + ny * size * 0.48)
    right = (tip[0] - ux * size - nx * size * 0.48, tip[1] - uy * size - ny * size * 0.48)
    dr.polygon([tip, left, right], fill=fill)


def _text_fit(dr, text, font_path, max_w, max_h, base_size):
    """Подбирает размер шрифта, чтобы текст поместился в (max_w, max_h)."""
    sz = int(round(base_size))
    while sz >= 9:
        f = fonts.load_font(font_path, sz)
        bbox = dr.textbbox((0, 0), text, font=f)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        if tw <= max_w and th <= max_h:
            return f, tw, th, bbox[0], bbox[1]
        sz -= 2
    f = fonts.load_font(font_path, 8)
    bbox = dr.textbbox((0, 0), text, font=f)
    return f, bbox[2] - bbox[0], bbox[3] - bbox[1], bbox[0], bbox[1]


def _draw_text_centered(dr, cx, y_top, text, fill, font):
    bb = dr.textbbox((0, 0), text, font=font)
    tw = bb[2] - bb[0]
    th = bb[3] - bb[1]
    dr.text((cx - 0.5 * tw - bb[0], y_top - bb[1]), text, fill=fill, font=font)
    return tw, th


def _room_clear_span_x(poly, cx, cy):
    """Горизонтальная ширина полигона на высоте cy (чтобы подписи не выходили на стены)."""
    xs = []
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 <= cy < y2) or (y2 <= cy < y1):
            t = (cy - y1) / (y2 - y1 + 1e-12)
            xs.append(x1 + t * (x2 - x1))
    lefts = [x for x in xs if x <= cx]
    rights = [x for x in xs if x >= cx]
    if not lefts or not rights:
        return 0.0
    return 2.0 * min(cx - max(lefts), min(rights) - cx)


# --- Заливки и рисунок пола (v2): цвет всей зоны, плитка, паркет ---

def _darker(col, d):
    return (max(0, col[0] - d), max(0, col[1] - d), max(0, col[2] - d))


def _paint_floor_pattern(img, pts, pattern, base, pl, rng, step_m, d_line, d_alt):
    """Рисует плитку или паркет внутри многоугольника. Сетка общая для листа, поэтому швы идут сквозь помещения."""
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    bx0, by0 = max(0, int(min(xs)) - 1), max(0, int(min(ys)) - 1)
    bx1, by1 = min(img.size[0], int(max(xs)) + 2), min(img.size[1], int(max(ys)) + 2)
    w, h = bx1 - bx0, by1 - by0
    if w < 4 or h < 4:
        return
    patch = Image.new("RGB", (w, h), base)
    d = ImageDraw.Draw(patch)
    line_col = _darker(base, d_line)
    alt_col = _darker(base, d_alt)
    gx = pl.ox * SS - bx0
    gy = pl.oy * SS - by0
    if pattern == "tile":
        st = max(5.0 * SS, step_m * pl.px_per_m * SS)
        checker = d_alt > 0
        i0 = int(math.floor(-gx / st)) - 1
        j0 = int(math.floor(-gy / st)) - 1
        ni = int(w / st) + 3
        nj = int(h / st) + 3
        for j in range(j0, j0 + nj):
            for i in range(i0, i0 + ni):
                x0 = gx + i * st
                y0 = gy + j * st
                if checker and (i + j) % 2 == 0:
                    d.rectangle((x0, y0, x0 + st, y0 + st), fill=alt_col)
        for i in range(i0, i0 + ni):
            d.line([(gx + i * st, 0), (gx + i * st, h)], fill=line_col, width=1)
        for j in range(j0, j0 + nj):
            d.line([(0, gy + j * st), (w, gy + j * st)], fill=line_col, width=1)
    else:
        ph = max(4.0 * SS, step_m * pl.px_per_m * SS)
        plen = ph * rng.uniform(4.0, 7.0)
        j0 = int(math.floor(-gy / ph)) - 1
        for j in range(j0, j0 + int(h / ph) + 3):
            y0 = gy + j * ph
            d.line([(0, y0), (w, y0)], fill=line_col, width=1)
            off = (j * 0.37 * plen) % plen
            k0 = int(math.floor((-gx - off) / plen)) - 1
            for k in range(k0, k0 + int(w / plen) + 3):
                x0 = gx + off + k * plen
                d.line([(x0, y0), (x0, y0 + ph)], fill=line_col, width=1)
                if d_alt > 0 and (j + k) % 3 == 0:
                    d.rectangle((x0 + 1, y0 + 1, x0 + plen - 1, y0 + ph - 1), fill=alt_col)
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).polygon([(p[0] - bx0, p[1] - by0) for p in pts], fill=255)
    img.paste(patch, (bx0, by0), mask)


def _v2_fill_plan(rng, plan, mode, paper):
    """Для каждого помещения: (цвет, рисунок или None). Режимы v2: single, zones, partial, tile, parquet, floors."""
    strong = list(STRONG_FILLS)
    res = {}
    if mode == "single":
        col = rng.choice(strong)
        for r in plan.rooms:
            res[r.id] = (col, None)
    elif mode == "zones":
        pal = rng.sample(strong, 5)
        for r in plan.rooms:
            res[r.id] = (pal[r.zone_id % len(pal)], None)
    elif mode == "partial":
        share = rng.uniform(0.35, 0.75)
        pal = rng.sample(strong, 4)
        for r in plan.rooms:
            if rng.random() < share:
                res[r.id] = (rng.choice(pal), None)
            else:
                res[r.id] = (paper, None)
    elif mode in ("tile", "parquet"):
        if mode == "tile":
            base = rng.choice([paper, (226, 230, 232), (214, 222, 226), (236, 232, 222), (204, 210, 214)])
        else:
            base = rng.choice([(222, 190, 142), (206, 168, 120), (236, 212, 170), (188, 150, 104)])
        for r in plan.rooms:
            res[r.id] = (base, mode)
    else:
        tbase = rng.choice([(226, 230, 232), (214, 222, 226), (236, 232, 222)])
        pbase = rng.choice([(222, 190, 142), (206, 168, 120), (236, 212, 170)])
        for r in plan.rooms:
            if r.kind in ("toilet", "cubicle", "corridor", "lobby", "stair", "lift"):
                res[r.id] = (tbase, "tile")
            elif r.kind in ("office", "hall"):
                res[r.id] = (pbase, "parquet")
            else:
                res[r.id] = (paper, None)
    return res


# --- Отрисовка стен, проемов, окон, колонн, лестниц, мебели ---

def _draw_thin_walls(rng, dr, plan, pl, color, wobbly=False):
    """Перегородки одной линией (v2): сплошные, пунктирные или от руки. Ширина как в разметке."""
    sc = pl.px_per_m
    for w in plan.walls:
        thin = getattr(w, "thin", 0.0)
        if not thin > 0.0:
            continue
        t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
        p1 = _pt(w.p1[0], w.p1[1], pl)
        p2 = _pt(w.p2[0], w.p2[1], pl)
        lw = max(1, int(round(t_px)))
        if getattr(w, "dashed", False):
            _draw_dashed_line(dr, p1, p2, color, width=lw, dash=rng.uniform(6.0, 12.0) * SS, gap=rng.uniform(1.5, 3.0) * SS)
        elif wobbly:
            _draw_wobbly_line(rng, dr, p1, p2, color, width=lw, amp=1.0, step=14.0)
        else:
            dr.line([p1, p2], fill=color, width=lw)


def _draw_walls(rng, dr, plan, pl, wall_mode, wall_fill, wall_outline, paper_color):
    sc = pl.px_per_m
    thick_walls = [w for w in plan.walls if not getattr(w, "thin", 0.0) > 0.0]
    _draw_thin_walls(rng, dr, plan, pl, wall_outline, wobbly=(wall_mode == "wobbly"))
    if wall_mode == "wobbly":
        # Эскиз: сначала легкая заливка/штриховка (опционально), потом неровные ручные штрихи.
        has_wash = rng.random() < 0.55
        for w in thick_walls:
            t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
            p1 = _pt(w.p1[0], w.p1[1], pl)
            p2 = _pt(w.p2[0], w.p2[1], pl)
            if has_wash:
                quad = _wall_quad(p1, p2, 0.5 * t_px)
                if quad:
                    dr.polygon(quad, fill=wall_fill)
                _draw_wobbly_line(rng, dr, p1, p2, wall_outline, width=max(2, t_px * 0.35), amp=1.8)
            else:
                # Две чуть смещенные линии от руки.
                _draw_wobbly_line(rng, dr, p1, p2, wall_outline, width=max(2, t_px * 0.65), amp=2.0)
                if t_px > 5:
                    _draw_wobbly_line(rng, dr, (p1[0] + 1, p1[1] + 1), (p2[0] + 1, p2[1] + 1), wall_outline, width=max(1, t_px * 0.35), amp=2.4)
        return

    if wall_mode == "solid":
        for w in thick_walls:
            t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
            half_t = 0.5 * t_px
            p1 = _pt(w.p1[0], w.p1[1], pl)
            p2 = _pt(w.p2[0], w.p2[1], pl)
            quad = _wall_quad(p1, p2, half_t)
            if quad:
                dr.polygon(quad, fill=wall_fill)
            for px, py in (p1, p2):
                dr.ellipse((px - half_t, py - half_t, px + half_t, py + half_t), fill=wall_fill)
        return

    # Двойные линии (hollow или hatched): сначала обводка наружным контуром, затем внутренняя заливка.
    line_w = max(2, int(round(1.4 * SS)))
    inner_fill = paper_color if wall_mode == "double_hollow" else (
        max(0, paper_color[0] - 28), max(0, paper_color[1] - 28), max(0, paper_color[2] - 28)
    )
    if wall_mode == "double_gray":
        inner_fill = (182, 186, 188)

    # Проход 1: темная основа на полную толщину.
    for w in thick_walls:
        t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
        half_t = 0.5 * t_px
        p1 = _pt(w.p1[0], w.p1[1], pl)
        p2 = _pt(w.p2[0], w.p2[1], pl)
        quad = _wall_quad(p1, p2, half_t)
        if quad:
            dr.polygon(quad, fill=wall_outline)
        for px, py in (p1, p2):
            dr.ellipse((px - half_t, py - half_t, px + half_t, py + half_t), fill=wall_outline)

    # Проход 2: вырезаем сердцевину, оставляя двойные линии стенок.
    for w in thick_walls:
        t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
        inner_half = max(0.0, 0.5 * t_px - line_w)
        if inner_half < 0.7:
            continue
        p1 = _pt(w.p1[0], w.p1[1], pl)
        p2 = _pt(w.p2[0], w.p2[1], pl)
        quad = _wall_quad(p1, p2, inner_half)
        if quad:
            dr.polygon(quad, fill=inner_fill)
        for px, py in (p1, p2):
            dr.ellipse((px - inner_half, py - inner_half, px + inner_half, py + inner_half), fill=inner_fill)

    # Проход 3: штриховка внутри стен (45 градусов) для режима double_hatched.
    if wall_mode == "double_hatched":
        hatch_step = max(6.0, 3.6 * SS)
        for w in thick_walls:
            t_px = lbl_mod.wall_px_thickness(w, sc, pl.min_ext_px, pl.min_int_px) * SS
            inner_half = 0.5 * t_px - line_w * 0.7
            if inner_half < 1.2:
                continue
            p1 = _pt(w.p1[0], w.p1[1], pl)
            p2 = _pt(w.p2[0], w.p2[1], pl)
            dx, dy = p2[0] - p1[0], p2[1] - p1[1]
            l = math.hypot(dx, dy)
            if l < hatch_step:
                continue
            tx, ty = dx / l, dy / l
            nx, ny = -ty, tx
            n_h = int(l / hatch_step)
            for k in range(1, n_h):
                s = k * hatch_step
                cx = p1[0] + tx * s
                cy = p1[1] + ty * s
                # Косая риска под 45 градусов поперек толщины стены.
                a = (cx - nx * inner_half - tx * inner_half * 0.6, cy - ny * inner_half - ty * inner_half * 0.6)
                b = (cx + nx * inner_half + tx * inner_half * 0.6, cy + ny * inner_half + ty * inner_half * 0.6)
                dr.line([a, b], fill=wall_outline, width=1)


def _draw_windows(dr, plan, pl, line_color, paper_color):
    sc = pl.px_per_m
    lw = max(1, int(round(1.1 * SS)))
    for win in plan.windows:
        t_px = max(pl.min_ext_px, min(14.0, win.thick * sc)) * SS
        half_t = 0.5 * t_px
        p1 = _pt(win.p1[0], win.p1[1], pl)
        p2 = _pt(win.p2[0], win.p2[1], pl)
        dx, dy = p2[0] - p1[0], p2[1] - p1[1]
        l = math.hypot(dx, dy)
        if l < 3.0:
            continue
        nx, ny = -dy / l, dx / l
        if win.style.startswith("v5_"):
            tick_ext = max(2.2 * SS, 0.50 * half_t)
            t_lw = max(2, lw + 1)
            if win.style == "v5_ticks":
                # Перпендикулярные засечки поперёк сплошной стены на обоих концах окна.
                for wp in (p1, p2):
                    dr.line(
                        [(wp[0] - nx * (half_t + tick_ext), wp[1] - ny * (half_t + tick_ext)),
                         (wp[0] + nx * (half_t + tick_ext), wp[1] + ny * (half_t + tick_ext))],
                        fill=line_color, width=t_lw,
                    )
            elif win.style == "v5_ticks_thin":
                # Светлый разрыв стены, заметные засечки и одна тонкая линия стекла.
                quad = _wall_quad(p1, p2, half_t * 1.05)
                if quad:
                    dr.polygon(quad, fill=paper_color)
                for wp in (p1, p2):
                    dr.line(
                        [(wp[0] - nx * (half_t + tick_ext), wp[1] - ny * (half_t + tick_ext)),
                         (wp[0] + nx * (half_t + tick_ext), wp[1] + ny * (half_t + tick_ext))],
                        fill=line_color, width=t_lw,
                    )
                dr.line([p1, p2], fill=line_color, width=max(1, int(round(0.85 * SS))))
            elif win.style == "v5_thin_gap":
                # Разрыв с одной или двумя тонкими линиями внутри проёма окна.
                quad = _wall_quad(p1, p2, half_t * 1.05)
                if quad:
                    dr.polygon(quad, fill=paper_color)
                for wp in (p1, p2):
                    dr.line(
                        [(wp[0] - nx * (half_t + 0.9 * SS), wp[1] - ny * (half_t + 0.9 * SS)),
                         (wp[0] + nx * (half_t + 0.9 * SS), wp[1] + ny * (half_t + 0.9 * SS))],
                        fill=line_color, width=t_lw,
                    )
                thin_lw = max(1, int(round(0.8 * SS)))
                if int(round(p1[0] + p2[1])) % 2 == 0:
                    dr.line([p1, p2], fill=line_color, width=thin_lw)
                else:
                    for off in (-half_t * 0.25, half_t * 0.25):
                        dr.line([(p1[0] + nx * off, p1[1] + ny * off), (p2[0] + nx * off, p2[1] + ny * off)], fill=line_color, width=thin_lw)
            else:
                # Небольшой разрыв линии стены с короткими засечками торцов (как на старых чертежах).
                quad = _wall_quad(p1, p2, half_t * 1.15)
                if quad:
                    dr.polygon(quad, fill=paper_color)
                stub_ext = max(1.4 * SS, 0.35 * half_t)
                for wp in (p1, p2):
                    dr.line(
                        [(wp[0] - nx * (half_t + stub_ext), wp[1] - ny * (half_t + stub_ext)),
                         (wp[0] + nx * (half_t + stub_ext), wp[1] + ny * (half_t + stub_ext))],
                        fill=line_color, width=t_lw,
                    )
            continue
        # Заливаем оконный проем светлым цветом, затем рисуем линии остекления.
        quad = _wall_quad(p1, p2, half_t * 0.92)
        if quad:
            dr.polygon(quad, fill=paper_color)
        # Торцы (откосы) окна.
        dr.line([(p1[0] - nx * half_t, p1[1] - ny * half_t), (p1[0] + nx * half_t, p1[1] + ny * half_t)], fill=line_color, width=lw + 1)
        dr.line([(p2[0] - nx * half_t, p2[1] - ny * half_t), (p2[0] + nx * half_t, p2[1] + ny * half_t)], fill=line_color, width=lw + 1)
        if win.style == "triple":
            for off in (-half_t * 0.82, 0.0, half_t * 0.82):
                dr.line([(p1[0] + nx * off, p1[1] + ny * off), (p2[0] + nx * off, p2[1] + ny * off)], fill=line_color, width=lw)
        elif win.style == "double":
            for off in (-half_t * 0.45, half_t * 0.45):
                dr.line([(p1[0] + nx * off, p1[1] + ny * off), (p2[0] + nx * off, p2[1] + ny * off)], fill=line_color, width=lw)
        else:
            # Светлый прямоугольник с тонкой окантовкой (как на цветных схемах).
            for off in (-half_t * 0.85, half_t * 0.85):
                dr.line([(p1[0] + nx * off, p1[1] + ny * off), (p2[0] + nx * off, p2[1] + ny * off)], fill=line_color, width=lw)


def _draw_openings(rng, dr, plan, pl, line_color, floor_colors, paper_color, draw_arcs=True, wobbly=False):
    sc = pl.px_per_m
    lw_leaf = max(2, int(round(1.4 * SS)))
    lw_arc = max(1, int(round(0.95 * SS)))

    for op in plan.openings:
        t_px = lbl_mod.opening_px_thickness(op, sc, pl.min_ext_px, pl.min_int_px) * SS
        half_t = 0.5 * t_px
        p1 = _pt(op.p1[0], op.p1[1], pl)
        p2 = _pt(op.p2[0], op.p2[1], pl)
        dx, dy = p2[0] - p1[0], p2[1] - p1[1]
        l = math.hypot(dx, dy)
        if l < 3.0:
            continue
        tx, ty = dx / l, dy / l
        nx, ny = -ty, tx

        # Вырезаем проем в стене цветом пола (или бумаги для наружных выходов).
        clear_col = paper_color if op.is_ext else floor_colors.get(op.room_a, paper_color)
        clear_extra = 0.6 * SS if op.is_ext else 1.2 * SS
        quad = _wall_quad(p1, p2, half_t + clear_extra)
        if quad:
            dr.polygon(quad, fill=clear_col)

        # Заглушки торцов стены по краям проема.
        dr.line([(p1[0] - nx * half_t, p1[1] - ny * half_t), (p1[0] + nx * half_t, p1[1] + ny * half_t)], fill=line_color, width=lw_leaf)
        dr.line([(p2[0] - nx * half_t, p2[1] - ny * half_t), (p2[0] + nx * half_t, p2[1] + ny * half_t)], fill=line_color, width=lw_leaf)

        if op.kind in ("arch", "wide"):
            # Арка / широкий проем: иногда тонкая пунктирная линия порога.
            if rng.random() < 0.45:
                _draw_dashed_line(dr, p1, p2, line_color, width=lw_arc, dash=5.0 * SS, gap=4.0 * SS)
            continue

        if not draw_arcs:
            continue

        if op.kind == "sliding":
            # Раздвижная дверь: две смещенные параллельные створки.
            mid = (0.5 * (p1[0] + p2[0]), 0.5 * (p1[1] + p2[1]))
            off = 0.25 * half_t + 1.2
            s1a = (p1[0] + nx * off, p1[1] + ny * off)
            s1b = (mid[0] + tx * l * 0.1 + nx * off, mid[1] + ty * l * 0.1 + ny * off)
            s2a = (mid[0] - tx * l * 0.1 - nx * off, mid[1] - ty * l * 0.1 - ny * off)
            s2b = (p2[0] - nx * off, p2[1] - ny * off)
            dr.line([s1a, s1b], fill=line_color, width=lw_leaf)
            dr.line([s2a, s2b], fill=line_color, width=lw_leaf)
            continue

        def _draw_swing_leaf(hinge, toward, radius, side_sign):
            # Угол от петли к противоположному косяку и угол открытого полотна (~85-90 град).
            ang_closed = math.atan2(toward[1] - hinge[1], toward[0] - hinge[0])
            ang_open = ang_closed + side_sign * math.radians(88.0)
            tip = (hinge[0] + radius * math.cos(ang_open), hinge[1] + radius * math.sin(ang_open))
            if wobbly:
                _draw_wobbly_line(rng, dr, hinge, tip, line_color, width=lw_leaf, amp=1.1, step=10.0)
            else:
                dr.line([hinge, tip], fill=line_color, width=lw_leaf)
            # Дуга открывания ломаной из 10 отрезков (надежнее Pillow arc при любых углах).
            arc_pts = []
            for k in range(11):
                a = ang_closed + (ang_open - ang_closed) * (k / 10.0)
                arc_pts.append((hinge[0] + radius * math.cos(a), hinge[1] + radius * math.sin(a)))
            dr.line(arc_pts, fill=line_color, width=lw_arc)

        if op.kind in ("double", "exit") and l >= 9.0 * SS:
            mid = (0.5 * (p1[0] + p2[0]), 0.5 * (p1[1] + p2[1]))
            r = 0.5 * l
            _draw_swing_leaf(p1, mid, r, op.swing_side)
            _draw_swing_leaf(p2, mid, r, -op.swing_side)
        else:
            if op.swing_dir > 0:
                _draw_swing_leaf(p1, p2, l, op.swing_side)
            else:
                _draw_swing_leaf(p2, p1, l, -op.swing_side)


def _draw_columns(dr, plan, pl, col_fill, col_outline):
    sc = pl.px_per_m
    lw = max(1, int(round(1.0 * SS)))
    for c in plan.columns:
        cx, cy = _pt(c.cx, c.cy, pl)
        hw = max(1.5, 0.5 * c.w * sc) * SS
        hh = max(1.5, 0.5 * c.h * sc) * SS
        if c.shape == "circle":
            dr.ellipse((cx - hw, cy - hh, cx + hw, cy + hh), fill=col_fill, outline=col_outline, width=lw)
        else:
            dr.rectangle((cx - hw, cy - hh, cx + hw, cy + hh), fill=col_fill, outline=col_outline, width=lw)


def _draw_stairs(dr, plan, pl, line_color, wobbly=False, rng=None):
    sc = pl.px_per_m
    lw = max(1, int(round(0.95 * SS)))
    for st in plan.stairs:
        x0, y0, x1, y1 = lbl_mod.poly_bbox_from_pts([_pt(p[0], p[1], pl) for p in st.poly]) if hasattr(lbl_mod, "poly_bbox_from_pts") else (
            min(_pt(p[0], p[1], pl)[0] for p in st.poly),
            min(_pt(p[0], p[1], pl)[1] for p in st.poly),
            max(_pt(p[0], p[1], pl)[0] for p in st.poly),
            max(_pt(p[0], p[1], pl)[1] for p in st.poly),
        )
        pad = max(4.0, pl.min_ext_px * 0.7 * SS)
        x0 += pad
        y0 += pad
        x1 -= pad
        y1 -= pad
        rw, rh = x1 - x0, y1 - y0
        if rw < 10 or rh < 10:
            continue

        horiz = rw >= rh
        if horiz:
            # Площадки по краям, марш по центру.
            land = rw * 0.20
            mx0, mx1 = x0 + land, x1 - land
            n_tr = max(5, min(14, int((mx1 - mx0) / max(3.5, 0.28 * sc * SS))))
            if st.flights == 2 and rh >= 18:
                ym = 0.5 * (y0 + y1)
                gap = max(2.0, rh * 0.08)
                # Верхний и нижний марши.
                dr.line([(mx0, ym - gap), (mx1, ym - gap)], fill=line_color, width=lw)
                dr.line([(mx0, ym + gap), (mx1, ym + gap)], fill=line_color, width=lw)
                for k in range(n_tr + 1):
                    tx = mx0 + (mx1 - mx0) * k / n_tr
                    dr.line([(tx, y0 + 2), (tx, ym - gap)], fill=line_color, width=lw)
                    dr.line([(tx, ym + gap), (tx, y1 - 2)], fill=line_color, width=lw)
                # Стрелка направления подъема.
                ay = 0.5 * (y0 + ym - gap)
                dr.line([(mx0 + 3, ay), (mx1 - 3, ay)], fill=line_color, width=lw)
                _draw_arrow_head(dr, (mx0, ay), (mx1 - 2, ay), line_color, size=min(8.0, rh * 0.22))
            else:
                for k in range(n_tr + 1):
                    tx = mx0 + (mx1 - mx0) * k / n_tr
                    dr.line([(tx, y0 + 2), (tx, y1 - 2)], fill=line_color, width=lw)
                ay = 0.5 * (y0 + y1)
                dr.line([(mx0 + 3, ay), (mx1 - 3, ay)], fill=line_color, width=lw)
                _draw_arrow_head(dr, (mx0, ay), (mx1 - 2, ay), line_color, size=min(8.0, rh * 0.28))
        else:
            land = rh * 0.20
            my0, my1 = y0 + land, y1 - land
            n_tr = max(5, min(14, int((my1 - my0) / max(3.5, 0.28 * sc * SS))))
            if st.flights == 2 and rw >= 18:
                xm = 0.5 * (x0 + x1)
                gap = max(2.0, rw * 0.08)
                dr.line([(xm - gap, my0), (xm - gap, my1)], fill=line_color, width=lw)
                dr.line([(xm + gap, my0), (xm + gap, my1)], fill=line_color, width=lw)
                for k in range(n_tr + 1):
                    ty = my0 + (my1 - my0) * k / n_tr
                    dr.line([(x0 + 2, ty), (xm - gap, ty)], fill=line_color, width=lw)
                    dr.line([(xm + gap, ty), (x1 - 2, ty)], fill=line_color, width=lw)
                ax = 0.5 * (x0 + xm - gap)
                dr.line([(ax, my0 + 3), (ax, my1 - 3)], fill=line_color, width=lw)
                _draw_arrow_head(dr, (ax, my0), (ax, my1 - 2), line_color, size=min(8.0, rw * 0.22))
            else:
                for k in range(n_tr + 1):
                    ty = my0 + (my1 - my0) * k / n_tr
                    dr.line([(x0 + 2, ty), (x1 - 2, ty)], fill=line_color, width=lw)
                ax = 0.5 * (x0 + x1)
                dr.line([(ax, my0 + 3), (ax, my1 - 3)], fill=line_color, width=lw)
                _draw_arrow_head(dr, (ax, my0), (ax, my1 - 2), line_color, size=min(8.0, rw * 0.28))


def _draw_furniture(rng, dr, plan, pl, line_color, accent_fill, density=0.6, skip_hall_ids=None):
    """Рисует мебель, сантехнику, лифты и ряды мест внутри помещений (класс 3)."""
    sc = pl.px_per_m
    lw = max(1, int(round(0.85 * SS)))

    for r in plan.rooms:
        # Всегда рисуем крест шахты лифта.
        pts = [_pt(p[0], p[1], pl) for p in r.poly]
        x0 = min(p[0] for p in pts)
        y0 = min(p[1] for p in pts)
        x1 = max(p[0] for p in pts)
        y1 = max(p[1] for p in pts)
        pad = max(5.0, pl.min_ext_px * 0.75 * SS)
        ix0, iy0, ix1, iy1 = x0 + pad, y0 + pad, x1 - pad, y1 - pad
        rw, rh = ix1 - ix0, iy1 - iy0

        if r.kind == "lift" and rw >= 8 and rh >= 8:
            dr.rectangle((ix0, iy0, ix1, iy1), outline=line_color, width=lw)
            dr.line([(ix0, iy0), (ix1, iy1)], fill=line_color, width=lw)
            dr.line([(ix1, iy0), (ix0, iy1)], fill=line_color, width=lw)
            continue

        if r.kind in ("corridor", "stair"):
            continue
        if rng.random() > density:
            continue
        if r.inscribed_r * sc * SS < 10.0:
            continue

        cx, cy = _pt(r.label_pt[0], r.label_pt[1], pl)
        rad = r.inscribed_r * sc * SS * 0.72

        if r.kind == "cubicle":
            # Унитаз внутри кабинки.
            bw = min(rad * 0.9, 0.45 * sc * SS)
            bh = min(rad * 1.1, 0.65 * sc * SS)
            if bw >= 3 and bh >= 4:
                dr.rectangle((cx - bw * 0.6, cy - bh * 0.7, cx + bw * 0.6, cy - bh * 0.3), fill=accent_fill, outline=line_color, width=lw)
                dr.ellipse((cx - bw * 0.55, cy - bh * 0.35, cx + bw * 0.55, cy + bh * 0.65), fill=accent_fill, outline=line_color, width=lw)
        elif r.kind == "toilet":
            # Раковины и унитазы (или ванна).
            unit = max(4.0, 0.55 * sc * SS)
            if rw > unit * 2.5 and rh > unit * 2.0 and not r.is_curved:
                n_sinks = min(4, max(1, int(rw / (unit * 1.8))))
                for k in range(n_sinks):
                    sx = ix0 + (k + 0.5) * rw / n_sinks
                    dr.ellipse((sx - unit * 0.45, iy0 + 2, sx + unit * 0.45, iy0 + unit * 0.85), fill=accent_fill, outline=line_color, width=lw)
                # Если кабин нет, рисуем перегородки-условности сантехники.
                if rh > unit * 3.0 and rng.random() < 0.5:
                    bx0 = ix0 + 3
                    bx1 = min(ix1 - 3, bx0 + unit * 2.4)
                    by0 = iy1 - unit * 1.25
                    by1 = iy1 - 2
                    if bx1 - bx0 >= 4 and by1 - by0 >= 4:
                        dr.rectangle((bx0, by0, bx1, by1), fill=accent_fill, outline=line_color, width=lw)
                        if bx1 - bx0 >= 8 and by1 - by0 >= 8:
                            r_in = max(1, min(int(unit * 0.3), int(min(bx1 - bx0, by1 - by0) * 0.35)))
                            dr.rounded_rectangle((bx0 + 2, by0 + 2, bx1 - 2, by1 - 2), radius=r_in, outline=line_color, width=lw)
        elif r.kind == "office":
            # Размещаем мебель чуть в стороне от центра, чтобы не закрывать подпись комнаты.
            style_f = rng.randrange(3)
            off_y = rad * rng.choice([-0.42, 0.42])
            if style_f == 0:
                dw = min(rad * 0.95, 1.45 * sc * SS)
                dh = min(rad * 0.48, 0.72 * sc * SS)
                if dw >= 6 and dh >= 4:
                    ox_f = cx + rng.uniform(-0.22, 0.22) * rad
                    oy_f = cy + off_y * 0.75
                    dr.rectangle((ox_f - 0.5 * dw, oy_f - 0.5 * dh, ox_f + 0.5 * dw, oy_f + 0.5 * dh), fill=accent_fill, outline=line_color, width=lw)
                    cr = max(2.2, min(dh * 0.38, 0.25 * sc * SS))
                    dr.ellipse((ox_f - cr, oy_f + 0.5 * dh + 1, ox_f + cr, oy_f + 0.5 * dh + 1 + 2 * cr), outline=line_color, width=lw)
            elif style_f == 1:
                bw = min(rad * 0.95, 1.65 * sc * SS)
                bh = min(rad * 0.75, 1.35 * sc * SS)
                if bw >= 7 and bh >= 6:
                    ox_f = cx + rad * rng.choice([-0.25, 0.25])
                    oy_f = cy + off_y * 0.55
                    dr.rectangle((ox_f - 0.5 * bw, oy_f - 0.5 * bh, ox_f + 0.5 * bw, oy_f + 0.5 * bh), fill=accent_fill, outline=line_color, width=lw)
                    pw = bw * 0.36
                    ph = bh * 0.24
                    dr.rectangle((ox_f - 0.44 * bw, oy_f - 0.44 * bh, ox_f - 0.44 * bw + pw, oy_f - 0.44 * bh + ph), outline=line_color, width=lw)
                    dr.rectangle((ox_f + 0.44 * bw - pw, oy_f - 0.44 * bh, ox_f + 0.44 * bw, oy_f - 0.44 * bh + ph), outline=line_color, width=lw)
            else:
                dw = min(rad * 0.62, 1.05 * sc * SS)
                dh = min(rad * 0.32, 0.50 * sc * SS)
                if dw >= 5 and dh >= 3 and rad >= 16:
                    for row in (-1, 1):
                        ry = cy + row * rad * 0.50
                        dr.rectangle((cx - 0.62 * dw, ry - 0.5 * dh, cx + 0.62 * dw, ry + 0.5 * dh), fill=accent_fill, outline=line_color, width=lw)
        elif r.kind == "hall":
            # Ряды кресел / конференц-стол в большом зале (легкие тонкие штрихи).
            if skip_hall_ids and r.id in skip_hall_ids:
                continue
            if rad >= 24 and not r.is_curved:
                sub_w = rad * 1.1
                sub_h = rad * 0.9
                n_rows = min(7, max(3, int(sub_h / max(6.0, 1.2 * sc * SS))))
                for k in range(n_rows):
                    ry = cy - 0.5 * sub_h + (k + 0.5) * sub_h / n_rows
                    dr.line([(cx - 0.5 * sub_w, ry), (cx + 0.5 * sub_w, ry)], fill=line_color, width=lw)
                    dr.line([(cx - 0.5 * sub_w, ry + 3), (cx + 0.5 * sub_w, ry + 3)], fill=line_color, width=lw)
        elif r.kind == "storage":
            # Стеллаж или кухонная плита.
            dw = min(rad * 1.1, 1.4 * sc * SS)
            dh = min(rad * 0.55, 0.65 * sc * SS)
            if dw >= 6 and dh >= 4:
                dr.rectangle((cx - 0.5 * dw, cy - 0.5 * dh, cx + 0.5 * dw, cy + 0.5 * dh), fill=accent_fill, outline=line_color, width=lw)
                dr.line([(cx - 0.5 * dw, cy), (cx + 0.5 * dw, cy)], fill=line_color, width=lw)


# --- Пожарные знаки и стрелки эвакуации ---

def _draw_fire_icon(dr, kind, cx, cy, sz, font_bold_path=None):
    """Рисует пиктограмму пожарного или эвакуационного знака (в плане и в легенде)."""
    h = 0.5 * sz
    x0, y0, x1, y1 = cx - h, cy - h, cx + h, cy + h
    lw = max(1, int(round(sz * 0.09)))

    if kind == "ext":
        dr.rectangle((x0, y0, x1, y1), fill=(205, 32, 32), outline=(140, 18, 18), width=lw)
        # Белый баллон огнетушителя.
        dr.rectangle((cx - h * 0.30, cy - h * 0.25, cx + h * 0.30, cy + h * 0.62), fill=(255, 255, 255))
        dr.ellipse((cx - h * 0.30, cy - h * 0.50, cx + h * 0.30, cy), fill=(255, 255, 255))
        dr.line([(cx, cy - h * 0.55), (cx + h * 0.42, cy - h * 0.62)], fill=(255, 255, 255), width=max(1, lw))
    elif kind == "hydrant":
        dr.rectangle((x0, y0, x1, y1), fill=(205, 32, 32), outline=(140, 18, 18), width=lw)
        dr.ellipse((cx - h * 0.52, cy - h * 0.52, cx + h * 0.52, cy + h * 0.52), outline=(255, 255, 255), width=max(1, lw))
        dr.line([(cx - h * 0.45, cy + h * 0.55), (cx + h * 0.55, cy + h * 0.55)], fill=(255, 255, 255), width=max(1, lw))
    elif kind == "button":
        dr.rectangle((x0, y0, x1, y1), fill=(205, 32, 32), outline=(140, 18, 18), width=lw)
        dr.rectangle((cx - h * 0.58, cy - h * 0.58, cx + h * 0.58, cy + h * 0.58), outline=(255, 255, 255), width=max(1, lw))
        dr.ellipse((cx - h * 0.26, cy - h * 0.26, cx + h * 0.26, cy + h * 0.26), fill=(255, 255, 255))
    elif kind == "phone":
        dr.rectangle((x0, y0, x1, y1), fill=(205, 32, 32), outline=(140, 18, 18), width=lw)
        dr.arc((cx - h * 0.55, cy - h * 0.55, cx + h * 0.55, cy + h * 0.55), start=200, end=340, fill=(255, 255, 255), width=max(2, lw + 1))
        dr.rectangle((cx - h * 0.55, cy - h * 0.15, cx - h * 0.2, cy + h * 0.35), fill=(255, 255, 255))
        dr.rectangle((cx + h * 0.2, cy - h * 0.15, cx + h * 0.55, cy + h * 0.35), fill=(255, 255, 255))
    elif kind == "elec":
        # Желтый треугольник или синий квадрат с молнией.
        tri = [(cx, y0), (x1, y1), (x0, y1)]
        dr.polygon(tri, fill=(245, 212, 36), outline=(25, 25, 25))
        dr.line([(cx + h * 0.1, cy - h * 0.4), (cx - h * 0.18, cy + h * 0.08), (cx + h * 0.15, cy + h * 0.08), (cx - h * 0.1, cy + h * 0.6)], fill=(20, 20, 20), width=max(1, lw))
    elif kind == "exit":
        dr.rectangle((x0 - h * 0.2, y0, x1 + h * 0.2, y1), fill=(22, 138, 64), outline=(14, 92, 42), width=lw)
        # Бегущий человечек + дверной проем.
        dr.rectangle((x1 - h * 0.35, y0 + h * 0.2, x1 + h * 0.05, y1 - h * 0.15), fill=(255, 255, 255))
        dr.ellipse((cx - h * 0.45, cy - h * 0.55, cx - h * 0.15, cy - h * 0.25), fill=(255, 255, 255))
        dr.line([(cx - h * 0.3, cy - h * 0.25), (cx - h * 0.2, cy + h * 0.2), (cx - h * 0.55, cy + h * 0.6)], fill=(255, 255, 255), width=max(1, lw))
        dr.line([(cx - h * 0.2, cy + h * 0.2), (cx + h * 0.15, cy + h * 0.55)], fill=(255, 255, 255), width=max(1, lw))
    elif kind == "aid":
        dr.rectangle((x0, y0, x1, y1), fill=(22, 138, 64), outline=(14, 92, 42), width=lw)
        dr.rectangle((cx - h * 0.18, cy - h * 0.58, cx + h * 0.18, cy + h * 0.58), fill=(255, 255, 255))
        dr.rectangle((cx - h * 0.58, cy - h * 0.18, cx + h * 0.58, cy + h * 0.18), fill=(255, 255, 255))
    elif kind == "here":
        # Круглая точка "Вы находитесь здесь" (темно-синяя, красная или черная с ободком).
        dr.ellipse((x0, y0, x1, y1), fill=(28, 52, 132), outline=(255, 255, 255), width=max(1, lw))
        dr.ellipse((cx - h * 0.42, cy - h * 0.42, cx + h * 0.42, cy + h * 0.42), fill=(220, 38, 38))
    elif kind == "arrow":
        dr.line([(x0 - h * 0.2, cy), (x1 + h * 0.1, cy)], fill=(18, 136, 54), width=max(2, lw + 1))
        _draw_arrow_head(dr, (x0, cy), (x1 + h * 0.25, cy), (18, 136, 54), size=sz * 0.48)
    elif kind == "dash_arrow":
        _draw_dashed_line(dr, (x0 - h * 0.2, cy), (x1 + h * 0.1, cy), (18, 136, 54), width=max(2, lw + 1), dash=sz * 0.28, gap=sz * 0.16)
        _draw_arrow_head(dr, (x0, cy), (x1 + h * 0.25, cy), (18, 136, 54), size=sz * 0.48)


def _draw_evac_routes_and_signs(rng, dr, plan, pl, draw_paths=True):
    if draw_paths:
        route_col = rng.choice([(18, 132, 52), (24, 152, 62), (16, 112, 46)])
        lw = max(2, int(round(1.65 * SS)))
        arrow_sz = max(7.0, min(14.0, 0.65 * pl.px_per_m * SS))

        for idx, path in enumerate(plan.evac_paths):
            pts = [_pt(p[0], p[1], pl) for p in path]
            dashed = (idx % 4 == 3)
            for k in range(len(pts) - 1):
                a, b = pts[k], pts[k + 1]
                if dashed:
                    _draw_dashed_line(dr, a, b, route_col, width=lw, dash=7.0 * SS, gap=4.5 * SS)
                else:
                    dr.line([a, b], fill=route_col, width=lw)
                # Стрелка посередине длинного сегмента или в конце пути.
                seg_l = math.hypot(b[0] - a[0], b[1] - a[1])
                if seg_l >= arrow_sz * 2.2:
                    mid = (0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]))
                    _draw_arrow_head(dr, a, mid, route_col, size=arrow_sz)
                if k == len(pts) - 2 and seg_l >= arrow_sz * 1.1:
                    _draw_arrow_head(dr, a, b, route_col, size=arrow_sz)

    sign_sz = max(10.0, min(20.0, 0.95 * pl.px_per_m * SS))
    for sg in plan.signs:
        sx, sy = _pt(sg.x, sg.y, pl)
        _draw_fire_icon(dr, sg.kind, sx, sy, sign_sz)


# --- Подписи помещений (внутри класса 3) ---

def _draw_room_labels(rng, dr, plan, pl, kind, lang, text_color, font_path, font_bold_path, skip_room_ids=None):
    sc = pl.px_per_m
    label_mode = rng.choice(["name_area", "num_area", "name", "num"])
    if kind == "bti":
        label_mode = rng.choice(["num_area", "bti_frac", "name_area"])
    elif kind == "evacuation":
        label_mode = rng.choice(["num", "name", "num_name"])
    elif kind == "colored":
        label_mode = rng.choice(["name_area", "name", "area_only"])
    elif kind == "sketch":
        label_mode = rng.choice(["name", "name_area"])

    for r in plan.rooms:
        if r.kind in ("cubicle", "lift"):
            continue
        if skip_room_ids and r.id in skip_room_ids:
            continue
        rad_px = r.inscribed_r * sc * SS
        if rad_px < 12.0:
            continue
        cx, cy = _pt(r.label_pt[0], r.label_pt[1], pl)
        span_x = _room_clear_span_x(r.poly, r.label_pt[0], r.label_pt[1]) * sc * SS
        wall_pad = pl.min_ext_px * 1.4 * SS
        max_w = max(14.0, min(rad_px * 1.65, span_x - wall_pad) if span_x > wall_pad + 14.0 else rad_px * 1.35)
        max_h = rad_px * 1.15
        area_str = fonts.format_area(rng, r.area_m2, lang=lang)

        # Для лестничных клеток подписываем коротко ("ЛК" или номер), чтобы не мешать ступеням.
        if r.kind == "stair":
            short_st = r.number if (label_mode in ("num", "bti_frac") and r.number) else "ЛК"
            if rad_px >= 16:
                f, tw, th, bx0, by0 = _text_fit(dr, short_st, font_bold_path, max_w * 0.7, max_h * 0.45, 14)
                # Легкая светлая подложка под короткой подписью на лестнице.
                dr.rectangle((cx - 0.5 * tw - 2, cy - 0.5 * th - 1, cx + 0.5 * tw + 2, cy + 0.5 * th + 1), fill=(252, 252, 250))
                dr.text((cx - 0.5 * tw - bx0, cy - 0.5 * th - by0), short_st, fill=text_color, font=f)
            continue

        lines = []
        if label_mode == "num":
            lines = [r.number] if r.number else []
        elif label_mode == "name":
            lines = [r.name] if r.name else []
        elif label_mode == "area_only":
            lines = [area_str]
        elif label_mode == "num_name":
            if rad_px >= 22 and r.name:
                lines = [f"{r.number}. {r.name}" if r.number else r.name]
            elif r.number:
                lines = [r.number]
        elif label_mode == "num_area":
            if r.number:
                lines.append(r.number)
            lines.append(area_str)
        elif label_mode == "bti_frac":
            f_sz = max(9, min(17, int(rad_px * 0.38)))
            f = fonts.load_font(font_path, f_sz)
            if r.number and rad_px >= 18:
                bb = dr.textbbox((0, 0), r.number, font=f)
                tw, th = bb[2] - bb[0], bb[3] - bb[1]
                cr = max(tw, th) * 0.62 + 2
                dr.ellipse((cx - cr, cy - cr - th * 0.55, cx + cr, cy + cr - th * 0.55), fill=(254, 254, 252), outline=text_color, width=max(1, SS // 2))
                dr.text((cx - 0.5 * tw - bb[0], cy - cr - th * 0.55 + (cr - 0.5 * th) - bb[1]), r.number, fill=text_color, font=f)
                bb2 = dr.textbbox((0, 0), area_str, font=f)
                dr.text((cx - 0.5 * (bb2[2] - bb2[0]) - bb2[0], cy + cr * 0.45 - bb2[1]), area_str, fill=text_color, font=f)
            else:
                bb2 = dr.textbbox((0, 0), area_str, font=f)
                dr.text((cx - 0.5 * (bb2[2] - bb2[0]) - bb2[0], cy - 0.5 * (bb2[3] - bb2[1]) - bb2[1]), area_str, fill=text_color, font=f)
            continue
        else:
            if r.name and rad_px >= 18:
                lines.append(r.name)
            lines.append(area_str)

        if not lines:
            continue
        base_sz = max(10, min(22, int(rad_px * 0.42)))
        rendered = []
        tot_h = 0
        for idx_l, txt in enumerate(lines):
            fp = font_bold_path if (idx_l == 0 and kind == "colored") else font_path
            f, tw, th, bx0, by0 = _text_fit(dr, txt, fp, max_w, max_h / len(lines), base_sz)
            if tw <= max_w * 1.05:
                rendered.append((txt, f, tw, th, bx0, by0))
                tot_h += th + 3
        if not rendered:
            continue
        cur_y = cy - 0.5 * tot_h
        for txt, f, tw, th, bx0, by0 in rendered:
            dr.text((cx - 0.5 * tw - bx0, cur_y - by0), txt, fill=text_color, font=f)
            cur_y += th + 3


# --- Размерные цепочки и координатные оси (в основном вне здания, класс 0) ---

def _draw_dimension_chains(rng, dr, plan, pl, dim_color, font_path, mm_mode=False):
    px0, py0, px1, py1 = [v * SS for v in pl.plan_box]
    sc = pl.px_per_m
    lw = max(1, int(round(0.8 * SS)))
    f = fonts.load_font(font_path, max(10, int(6.5 * SS)))

    # Собираем уникальные X и Y координаты стен для реалистичных засечек.
    xs = sorted(set(round(w.p1[0], 1) for w in plan.walls if abs(w.p1[0] - w.p2[0]) < 0.05))
    ys = sorted(set(round(w.p1[1], 1) for w in plan.walls if abs(w.p1[1] - w.p2[1]) < 0.05))
    # Прореживаем близкие линии, чтобы подписи не слипались.
    def thin_coords(vals, min_gap_m):
        if len(vals) <= 2:
            return vals
        out = [vals[0]]
        for v in vals[1:-1]:
            if v - out[-1] >= min_gap_m and vals[-1] - v >= min_gap_m:
                out.append(v)
        out.append(vals[-1])
        return out

    min_gap = max(2.2, 26.0 / max(1.0, sc))
    xs = thin_coords(xs, min_gap)
    ys = thin_coords(ys, min_gap)
    if len(xs) < 2:
        xs = [plan.bbox[0], plan.bbox[2]]
    if len(ys) < 2:
        ys = [plan.bbox[1], plan.bbox[3]]

    off1 = 10.0 * SS
    off2 = 20.0 * SS
    tick = 3.2 * SS

    def fmt_len(dm):
        if mm_mode:
            return str(int(round(dm * 1000 / 10.0) * 10))
        return f"{dm:.2f}".replace(".", ",")

    # Верхняя или нижняя горизонтальная цепочка.
    side_y = py0 - off1 if py0 > off2 + 8 else py1 + off1
    sgn_y = -1 if side_y < py0 else 1
    if 6 < side_y < pl.H * SS - 6:
        x_pts = [(pl.ox + x * sc) * SS for x in xs]
        dr.line([(x_pts[0] - 4, side_y), (x_pts[-1] + 4, side_y)], fill=dim_color, width=lw)
        for xp in x_pts:
            edge_y = py0 if sgn_y < 0 else py1
            dr.line([(xp, edge_y + sgn_y * 2), (xp, side_y + sgn_y * 4)], fill=dim_color, width=lw)
            dr.line([(xp - tick, side_y + tick), (xp + tick, side_y - tick)], fill=dim_color, width=lw + 1)
        for i in range(len(xs) - 1):
            txt = fmt_len(xs[i + 1] - xs[i])
            bb = dr.textbbox((0, 0), txt, font=f)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
            xm = 0.5 * (x_pts[i] + x_pts[i + 1])
            if x_pts[i + 1] - x_pts[i] > tw + 4:
                dr.text((xm - 0.5 * tw, side_y - th - 2), txt, fill=dim_color, font=f)
        # Общий габарит второй линией.
        side_y2 = side_y + sgn_y * 10.0 * SS
        if 8 < side_y2 < pl.H * SS - 8 and len(xs) > 2:
            dr.line([(x_pts[0] - 4, side_y2), (x_pts[-1] + 4, side_y2)], fill=dim_color, width=lw)
            for xp in (x_pts[0], x_pts[-1]):
                dr.line([(xp, side_y), (xp, side_y2 + sgn_y * 3)], fill=dim_color, width=lw)
                dr.line([(xp - tick, side_y2 + tick), (xp + tick, side_y2 - tick)], fill=dim_color, width=lw + 1)
            txt = fmt_len(xs[-1] - xs[0])
            bb = dr.textbbox((0, 0), txt, font=f)
            dr.text((0.5 * (x_pts[0] + x_pts[-1]) - 0.5 * (bb[2] - bb[0]), side_y2 - (bb[3] - bb[1]) - 2), txt, fill=dim_color, font=f)

    # Левая или правая вертикальная цепочка.
    side_x = px0 - off1 if px0 > off2 + 8 else px1 + off1
    sgn_x = -1 if side_x < px0 else 1
    if 6 < side_x < pl.W * SS - 6:
        y_pts = [(pl.oy + y * sc) * SS for y in ys]
        dr.line([(side_x, y_pts[0] - 4), (side_x, y_pts[-1] + 4)], fill=dim_color, width=lw)
        for yp in y_pts:
            edge_x = px0 if sgn_x < 0 else px1
            dr.line([(edge_x + sgn_x * 2, yp), (side_x + sgn_x * 4, yp)], fill=dim_color, width=lw)
            dr.line([(side_x - tick, yp + tick), (side_x + tick, yp - tick)], fill=dim_color, width=lw + 1)
        for i in range(len(ys) - 1):
            txt = fmt_len(ys[i + 1] - ys[i])
            bb = dr.textbbox((0, 0), txt, font=f)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
            ym = 0.5 * (y_pts[i] + y_pts[i + 1])
            if y_pts[i + 1] - y_pts[i] > th + 4:
                tx = side_x - tw - 3 if sgn_x < 0 else side_x + 3
                if 2 < tx < pl.W * SS - tw - 2:
                    dr.text((tx, ym - 0.5 * th), txt, fill=dim_color, font=f)


def _draw_cad_grid_axes(dr, plan, pl, axis_color, font_path):
    """Координатные оси с кружками (1, 2, 3... и А, Б, В...) вокруг здания для стиля CAD."""
    px0, py0, px1, py1 = [v * SS for v in pl.plan_box]
    sc = pl.px_per_m
    lw = max(1, int(round(0.75 * SS)))
    r_bub = 7.0 * SS
    f = fonts.load_font(font_path, max(10, int(7.5 * SS)))

    bw = plan.bbox[2] - plan.bbox[0]
    bh = plan.bbox[3] - plan.bbox[1]
    nx = max(2, min(7, int(round(bw / 6.0)) + 1))
    ny = max(2, min(6, int(round(bh / 6.0)) + 1))
    xs = [plan.bbox[0] + bw * i / (nx - 1) for i in range(nx)]
    ys = [plan.bbox[1] + bh * j / (ny - 1) for j in range(ny)]

    letters = ["А", "Б", "В", "Г", "Д", "Е", "Ж", "И"]

    # Вертикальные оси (цифры сверху/снизу).
    y_top = max(r_bub + 4, py0 - 16.0 * SS)
    y_bot = min(pl.H * SS - r_bub - 4, py1 + 16.0 * SS)
    for i, x in enumerate(xs):
        xp = (pl.ox + x * sc) * SS
        _draw_dashed_line(dr, (xp, y_top + r_bub), (xp, y_bot - r_bub), axis_color, width=lw, dash=10.0 * SS, gap=5.0 * SS)
        # Кружок оси сверху или снизу.
        cy_b = y_top if py0 > 24 * SS else y_bot
        dr.ellipse((xp - r_bub, cy_b - r_bub, xp + r_bub, cy_b + r_bub), fill=(255, 255, 255), outline=axis_color, width=lw + 1)
        lbl = str(i + 1)
        bb = dr.textbbox((0, 0), lbl, font=f)
        dr.text((xp - 0.5 * (bb[2] - bb[0]), cy_b - 0.55 * (bb[3] - bb[1])), lbl, fill=axis_color, font=f)

    # Горизонтальные оси (буквы слева/справа).
    x_left = max(r_bub + 4, px0 - 16.0 * SS)
    x_right = min(pl.W * SS - r_bub - 4, px1 + 16.0 * SS)
    for j, y in enumerate(ys):
        yp = (pl.oy + y * sc) * SS
        _draw_dashed_line(dr, (x_left + r_bub, yp), (x_right - r_bub, yp), axis_color, width=lw, dash=10.0 * SS, gap=5.0 * SS)
        cx_b = x_left if px0 > 24 * SS else x_right
        dr.ellipse((cx_b - r_bub, yp - r_bub, cx_b + r_bub, yp + r_bub), fill=(255, 255, 255), outline=axis_color, width=lw + 1)
        lbl = letters[j % len(letters)]
        bb = dr.textbbox((0, 0), lbl, font=f)
        dr.text((cx_b - 0.5 * (bb[2] - bb[0]), yp - 0.55 * (bb[3] - bb[1])), lbl, fill=axis_color, font=f)


# --- Элементы класса 0 (заголовки, легенды, инструкции, таблицы экспликации, штамп, схема-ориентир) ---

def _draw_title_header(rng, dr, box, kind, lang, paper_color, font_path, font_bold_path):
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 80 or bh < 24:
        return

    if kind == "evacuation":
        title = rng.choice(fonts.EVAC_TITLES_KZ if lang == "kz" else fonts.EVAC_TITLES_RU)
        floor_txt = rng.choice(fonts.FLOOR_LABELS_KZ if lang == "kz" else fonts.FLOOR_LABELS_RU)
        sub_kz = [
            "Астана қ., Достық даңғ., 18",
            "Алматы қ., Абай даңғ., 105",
            "Қарағанды қ., Бұқар Жырау даңғ., 54",
        ]
        sub = rng.choice(sub_kz if lang == "kz" else fonts.EVAC_SUBTITLES_RU)
        style_hdr = rng.randrange(3)
        if style_hdr == 0:
            bar_h = bh * 0.58
            dr.rectangle((x0, y0, x1, y0 + bar_h), fill=(28, 118, 62))
            f, tw, th, bx0, by0 = _text_fit(dr, title, font_bold_path, bw - 20, bar_h * 0.72, bar_h * 0.70)
            dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + 0.5 * (bar_h - th) - by0), title, fill=(255, 255, 255), font=f)
            f2, tw2, th2, bx2, by2 = _text_fit(dr, f"{sub}  ({floor_txt})", font_path, bw - 20, bh * 0.30, bh * 0.24)
            dr.text((x0 + 0.5 * (bw - tw2) - bx2, y0 + bar_h + 4 - by2), f"{sub}  ({floor_txt})", fill=(35, 35, 35), font=f2)
        else:
            t_col = (192, 28, 28) if style_hdr == 1 else (22, 22, 22)
            has_callbox = bw > 310 * SS and rng.random() < 0.65
            if has_callbox:
                cbx0 = x1 - bw * 0.24
                main_x0 = x0 + 8
                main_w = max(80.0, cbx0 - main_x0 - 12)
            else:
                main_x0 = x0 + 8
                main_w = bw - 16
            cx_m = main_x0 + 0.5 * main_w
            f, tw, th, _, _ = _text_fit(dr, title, font_bold_path, main_w, bh * 0.38, bh * 0.38)
            _, h1 = _draw_text_centered(dr, cx_m, y0 + 2, title, t_col, f)
            f2, _, _, _, _ = _text_fit(dr, sub, font_path, main_w, bh * 0.22, bh * 0.20)
            _, h2 = _draw_text_centered(dr, cx_m, y0 + h1 + 6, sub, (35, 35, 35), f2)
            f3, _, _, _, _ = _text_fit(dr, floor_txt, font_bold_path, main_w, bh * 0.24, bh * 0.22)
            _draw_text_centered(dr, cx_m, y0 + h1 + h2 + 10, floor_txt, t_col, f3)
            if has_callbox:
                cb_cx = 0.5 * (cbx0 + x1 - 4)
                dr.rectangle((cbx0, y0 + 4, x1 - 4, y1 - 4), outline=(30, 30, 30), width=max(1, SS))
                fc1, _, _, _, _ = _text_fit(dr, "ПРИ ПОЖАРЕ ЗВОНИТЕ", font_bold_path, x1 - cbx0 - 12, bh * 0.28, 13)
                _, hc1 = _draw_text_centered(dr, cb_cx, y0 + 8, "ПРИ ПОЖАРЕ ЗВОНИТЕ", (25, 25, 25), fc1)
                tel = rng.choice(["101", "101 / 112", "01"])
                fc2, _, _, _, _ = _text_fit(dr, tel, font_bold_path, x1 - cbx0 - 12, bh * 0.44, 26)
                _draw_text_centered(dr, cb_cx, y0 + hc1 + 14, tel, (195, 26, 26), fc2)
    else:
        if kind == "bti":
            title = rng.choice(fonts.BTI_TITLES)
        elif kind == "colored":
            title = rng.choice(["ПЛАН ЭТАЖА", "СХЕМА ФУНКЦИОНАЛЬНОГО ЗОНИРОВАНИЯ", "ПЛАН ПОМЕЩЕНИЙ", "1 ЭТАЖ"])
        elif kind == "cad":
            title = rng.choice(["ПЛАН 1-ГО ЭТАЖА (М 1:100)", "АРХИТЕКТУРНЫЙ ПЛАН. ЭТАЖ 1", "ПЛАН ПОМЕЩЕНИЙ"])
        else:
            title = rng.choice(["ПОЭТАЖНЫЙ ПЛАН", "ПЛАН ЭТАЖА", "1 ЭТАЖ", "2 ЭТАЖ"])
        f, tw, th, bx0, by0 = _text_fit(dr, title, font_bold_path, bw - 20, bh * 0.68, bh * 0.52)
        dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + 0.5 * (bh - th) - by0), title, fill=(25, 25, 25), font=f)


def _draw_evac_legend(rng, dr, box, lang, font_path, font_bold_path, border_col=(40, 40, 40)):
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 60 or bh < 60:
        return
    dr.rectangle((x0, y0, x1, y1), fill=(252, 252, 250), outline=border_col, width=max(1, SS))
    hdr = "Шартты белгілер" if lang == "kz" else "Условные обозначения"
    fh, tw, th, bx0, by0 = _text_fit(dr, hdr, font_bold_path, bw - 12, 22, 16)
    dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + 5 - by0), hdr, fill=(25, 25, 25), font=fh)
    dr.line([(x0 + 4, y0 + th + 10), (x1 - 4, y0 + th + 10)], fill=border_col, width=1)

    items = list(fonts.LEGEND_ITEMS_KZ if lang == "kz" else fonts.LEGEND_ITEMS_RU)
    rng.shuffle(items)
    cur_y = y0 + th + 15
    avail_h = y1 - cur_y - 6
    row_h = max(16.0, min(26.0, avail_h / max(1, min(7, len(items)))))
    n_rows = max(2, min(len(items), int(avail_h / row_h)))
    icon_sz = min(row_h * 0.72, 17.0)
    fi = fonts.load_font(font_path, max(9, min(14, int(row_h * 0.56))))

    for icon_k, label_txt in items[:n_rows]:
        cy = cur_y + 0.5 * row_h
        _draw_fire_icon(dr, icon_k, x0 + 8 + 0.5 * icon_sz, cy, icon_sz)
        tx = x0 + 14 + icon_sz
        txt_show = label_txt
        while len(txt_show) > 4:
            bb = dr.textbbox((0, 0), txt_show, font=fi)
            if bb[2] - bb[0] <= x1 - tx - 5:
                break
            txt_show = txt_show[:-2] + "."
        bb = dr.textbbox((0, 0), txt_show, font=fi)
        dr.text((tx - bb[0], cy - 0.5 * (bb[3] - bb[1]) - bb[1]), txt_show, fill=(30, 30, 30), font=fi)
        cur_y += row_h


def _draw_action_block(rng, dr, box, font_path, font_bold_path, dark_plaque=False):
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 70 or bh < 50:
        return
    hdr, lines = rng.choice(fonts.ACTION_BLOCKS_RU)

    if dark_plaque:
        # Темная табличка с скругленными светлыми карточками (как evac-wall-panel).
        dr.rectangle((x0, y0, x1, y1), fill=(26, 26, 28))
        pad = 8.0
        hdr_h = min(28.0, bh * 0.22)
        dr.rounded_rectangle((x0 + pad, y0 + pad, x1 - pad, y0 + pad + hdr_h), radius=8, fill=(216, 206, 188))
        fh, tw, th, bx0, by0 = _text_fit(dr, hdr, font_bold_path, bw - 2 * pad - 10, hdr_h - 4, 14)
        dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + pad + 0.5 * (hdr_h - th) - by0), hdr, fill=(22, 22, 22), font=fh)
        card_y0 = y0 + pad + hdr_h + 8
        if y1 - pad <= card_y0 + 12 or x1 - pad <= x0 + pad + 12:
            return
        dr.rounded_rectangle((x0 + pad, card_y0, x1 - pad, y1 - pad), radius=8, fill=(216, 206, 188))
        cur_y = card_y0 + 8
        step = max(11.0, min(19.0, (y1 - pad - cur_y - 4) / max(1, len(lines))))
        fl = fonts.load_font(font_path, max(8, min(12, int(step * 0.72))))
        for ln in lines:
            if cur_y + 8 > y1 - pad:
                break
            txt = ln
            while len(txt) > 5 and dr.textbbox((0, 0), txt, font=fl)[2] > bw - 2 * pad - 12:
                txt = txt[:-2] + "."
            dr.text((x0 + pad + 6, cur_y), txt, fill=(24, 24, 24), font=fl)
            cur_y += step
        return

    table_mode = (bw >= 135 * SS and bh >= 80 * SS and rng.random() < 0.35)
    accent = rng.choice([(188, 32, 32), (26, 118, 60), (45, 45, 45)])
    dr.rectangle((x0, y0, x1, y1), fill=(252, 252, 248), outline=accent, width=max(2, SS))
    fh, tw, th, bx0, by0 = _text_fit(dr, hdr, font_bold_path, bw - 12, 20, 15)
    dr.rectangle((x0, y0, x1, y0 + th + 9), fill=accent)
    dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + 4 - by0), hdr, fill=(255, 255, 255), font=fh)

    cur_y = y0 + th + 13
    if table_mode:
        # Табличная инструкция с двумя колонками и сеткой строк (как evac-ru-kdc-2 / evac-angle-green).
        col_x = x0 + bw * 0.28
        dr.line([(col_x, y0 + th + 9), (col_x, y1)], fill=(120, 120, 120), width=1)
        rows = [
            ("1. Вызов 101", "Сообщить адрес, место, ФИО"),
            ("2. Эвакуация", "Вывести людей по указателям"),
            ("3. Тушение", "Использовать огнетушитель и ПК"),
            ("4. Встреча", "Обесточить, встретить пожарных"),
        ]
        row_h = max(16.0, (y1 - cur_y - 2) / len(rows))
        fl = fonts.load_font(font_path, max(8, min(11, int(row_h * 0.42))))
        for left_t, right_t in rows:
            if cur_y + 10 > y1:
                break
            dr.text((x0 + 5, cur_y + 3), left_t, fill=(25, 25, 25), font=fl)
            txt = right_t
            while len(txt) > 5 and dr.textbbox((0, 0), txt, font=fl)[2] > (x1 - col_x - 8):
                txt = txt[:-2] + "."
            dr.text((col_x + 5, cur_y + 3), txt, fill=(32, 32, 32), font=fl)
            cur_y += row_h
            dr.line([(x0, cur_y), (x1, cur_y)], fill=(150, 150, 150), width=1)
    else:
        step = max(11.0, min(20.0, (y1 - cur_y - 4) / max(1, len(lines))))
        fl = fonts.load_font(font_path, max(8, min(13, int(step * 0.78))))
        for ln in lines:
            if cur_y + 8 > y1:
                break
            txt = ln
            while len(txt) > 5 and dr.textbbox((0, 0), txt, font=fl)[2] > bw - 12:
                txt = txt[:-2] + "."
            dr.text((x0 + 6, cur_y), txt, fill=(28, 28, 28), font=fl)
            cur_y += step


def _draw_approval_and_stamp(rng, dr, box, font_path, font_bold_path):
    """Блок 'Утверждаю / Согласовано' с синей печатью и росписью (как на реальных планах ДК)."""
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 60 or bh < 50:
        return
    f_b = fonts.load_font(font_bold_path, max(9, min(14, int(bh * 0.14))))
    f_r = fonts.load_font(font_path, max(8, min(12, int(bh * 0.11))))
    dr.text((x0 + 6, y0 + 4), "УТВЕРЖДАЮ", fill=(30, 30, 30), font=f_b)
    dr.text((x0 + 6, y0 + bh * 0.22), "Директор объекта", fill=(45, 45, 45), font=f_r)
    dr.line([(x0 + 6, y0 + bh * 0.45), (x1 - 8, y0 + bh * 0.45)], fill=(60, 60, 60), width=1)
    dr.text((x0 + 6, y0 + bh * 0.54), "СОГЛАСОВАНО", fill=(30, 30, 30), font=f_b)
    dr.line([(x0 + 6, y0 + bh * 0.80), (x1 - 8, y0 + bh * 0.80)], fill=(60, 60, 60), width=1)
    # Имитация росписи волнистой линией.
    sig_pts = []
    for k in range(9):
        sx = x0 + 14 + k * (bw * 0.06)
        sy = y0 + bh * 0.40 + math.sin(k * 1.9) * (bh * 0.06)
        sig_pts.append((sx, sy))
    dr.line(sig_pts, fill=(35, 58, 138), width=max(1, SS // 2 + 1))
    # Круглая бледно-синяя печать.
    sr = min(bw * 0.22, bh * 0.22, 22.0)
    scx, scy = x0 + bw * 0.68, y0 + bh * 0.42
    dr.ellipse((scx - sr, scy - sr, scx + sr, scy + sr), outline=(92, 128, 198), width=2)
    dr.ellipse((scx - sr * 0.72, scy - sr * 0.72, scx + sr * 0.72, scy + sr * 0.72), outline=(112, 146, 210), width=1)


def _draw_key_map(rng, dr, box, font_path):
    """Маленькая схема-ориентир комплекса зданий в углу (строго класс 0)."""
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 50 or bh < 40:
        return
    dr.rectangle((x0, y0, x1, y1), fill=(246, 246, 242), outline=(55, 55, 55), width=max(1, SS))
    pad = 8.0
    ix0, iy0, ix1, iy1 = x0 + pad, y0 + pad + 10, x1 - pad, y1 - pad
    if ix1 - ix0 < 14 or iy1 - iy0 < 14:
        return
    iw, ih = ix1 - ix0, iy1 - iy0
    f = fonts.load_font(font_path, 9)
    dr.text((x0 + 5, y0 + 2), rng.choice(fonts.STREETS_RU), fill=(60, 60, 60), font=f)
    variant = rng.randrange(3)
    hi_fill = rng.choice([(195, 228, 198), (242, 196, 196), (244, 226, 178)])
    hi_out = rng.choice([(28, 118, 56), (185, 36, 36), (165, 110, 20)])
    if variant == 0:
        dr.rectangle((ix0, iy0, ix0 + iw * 0.42, iy0 + ih * 0.55), fill=(190, 194, 198), outline=(50, 50, 50), width=1)
        dr.rectangle((ix0 + iw * 0.48, iy0 + ih * 0.15, ix1, iy0 + ih * 0.75), fill=hi_fill, outline=hi_out, width=2)
        dr.rectangle((ix0 + iw * 0.10, iy0 + ih * 0.65, ix0 + iw * 0.60, iy1), fill=(205, 205, 205), outline=(50, 50, 50), width=1)
    elif variant == 1:
        # Г-образный корпус с дорогами вокруг.
        dr.line([(ix0, iy1 - 4), (ix1, iy1 - 4)], fill=(150, 150, 150), width=3)
        l_pts = [
            (ix0 + iw * 0.12, iy0 + ih * 0.10),
            (ix1 - iw * 0.12, iy0 + ih * 0.10),
            (ix1 - iw * 0.12, iy0 + ih * 0.42),
            (ix0 + iw * 0.45, iy0 + ih * 0.42),
            (ix0 + iw * 0.45, iy1 - ih * 0.18),
            (ix0 + iw * 0.12, iy1 - ih * 0.18),
        ]
        dr.polygon(l_pts, fill=(198, 200, 204), outline=(50, 50, 50))
        dr.rectangle((ix0 + iw * 0.12, iy0 + ih * 0.10, ix0 + iw * 0.45, iy0 + ih * 0.42), fill=hi_fill, outline=hi_out, width=2)
    else:
        # Схема участка с двором и красной точкой.
        dr.rectangle((ix0 + iw * 0.08, iy0 + ih * 0.08, ix1 - iw * 0.08, iy1 - ih * 0.08), fill=(200, 202, 204), outline=(50, 50, 50), width=1)
        dr.rectangle((ix0 + iw * 0.28, iy0 + ih * 0.28, ix1 - iw * 0.28, iy1 - ih * 0.28), fill=(246, 246, 242), outline=(70, 70, 70), width=1)
        dr.ellipse((ix0 + iw * 0.12, iy0 + ih * 0.14, ix0 + iw * 0.26, iy0 + ih * 0.28), fill=(210, 35, 35))


def _draw_interior_nonwall_details(rng, dr, plan, pl, style_kind, line_color, font_path):
    """Внутренние нестенные линии внутри помещений (класс 3): плитка, балки, внутренние размеры."""
    sc = pl.px_per_m
    soft = (
        min(255, line_color[0] + 115),
        min(255, line_color[1] + 115),
        min(255, line_color[2] + 120),
    )
    lw = max(1, SS // 2)
    want_grid = (style_kind in ("cad", "bti", "colored", "scan")) and (rng.random() < 0.22)
    want_beams = (style_kind in ("cad", "bti", "scan", "evacuation")) and (rng.random() < 0.35)
    want_int_dims = (style_kind in ("bti", "cad", "scan")) and (rng.random() < 0.45)

    f_dim = fonts.load_font(font_path, max(8, int(5.0 * SS))) if want_int_dims else None

    for r in plan.rooms:
        if r.is_curved or r.kind in ("cubicle", "lift", "stair"):
            continue
        pts = [_pt(p[0], p[1], pl) for p in r.poly]
        x0 = min(p[0] for p in pts)
        y0 = min(p[1] for p in pts)
        x1 = max(p[0] for p in pts)
        y1 = max(p[1] for p in pts)
        pad = max(6.0, pl.min_ext_px * 0.9 * SS)
        ix0, iy0, ix1, iy1 = x0 + pad, y0 + pad, x1 - pad, y1 - pad
        rw, rh = ix1 - ix0, iy1 - iy0
        if rw < 24 or rh < 24:
            continue

        # Тонкая сетка напольной плитки в санузлах и вестибюлях (как в arch-modern-grid).
        if want_grid and r.kind in ("lobby", "toilet", "corridor") and len(r.poly) == 4:
            step = max(8.0, min(16.0, 0.75 * sc * SS))
            gx = ix0 + step
            while gx < ix1 - 2:
                dr.line([(gx, iy0), (gx, iy1)], fill=soft, width=1)
                gx += step
            gy = iy0 + step
            while gy < iy1 - 2:
                dr.line([(ix0, gy), (ix1, gy)], fill=soft, width=1)
                gy += step

        # Пунктирные линии потолочных балок или сцены в больших залах (как в evac-ru-kdc-1 / arch-dims-lines).
        if want_beams and r.kind in ("hall", "lobby") and r.area_m2 >= 70.0 and len(r.poly) == 4:
            n_b = rng.randint(2, 4)
            if rw >= rh:
                for k in range(1, n_b + 1):
                    bx = ix0 + rw * k / (n_b + 1)
                    _draw_dashed_line(dr, (bx, iy0 + 2), (bx, iy1 - 2), soft, width=lw, dash=6.0 * SS, gap=5.0 * SS)
            else:
                for k in range(1, n_b + 1):
                    by = iy0 + rh * k / (n_b + 1)
                    _draw_dashed_line(dr, (ix0 + 2, by), (ix1 - 2, by), soft, width=lw, dash=6.0 * SS, gap=5.0 * SS)

        # Внутренние габаритные размеры комнаты в БТИ/CAD (как в arch-dims-lines).
        if want_int_dims and len(r.poly) == 4 and rw >= 44 and rh >= 36 and rng.random() < 0.45:
            bw_m = (x1 - x0) / (sc * SS)
            bh_m = (y1 - y0) / (sc * SS)
            dy_line = iy0 + 9
            dr.line([(ix0 + 2, dy_line), (ix1 - 2, dy_line)], fill=soft, width=1)
            txt = f"{bw_m:.2f}".replace(".", ",")
            bb = dr.textbbox((0, 0), txt, font=f_dim)
            if bb[2] - bb[0] < rw - 10:
                dr.text((0.5 * (ix0 + ix1) - 0.5 * (bb[2] - bb[0]), dy_line - (bb[3] - bb[1]) - 1), txt, fill=soft, font=f_dim)


def _draw_explication_table(rng, dr, box, plan, font_path, font_bold_path, line_col=(30, 30, 30)):
    """Таблица экспликации помещений (№ | Наименование | Площадь) - класс 0."""
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 70 or bh < 60:
        return
    dr.rectangle((x0, y0, x1, y1), fill=(254, 254, 252), outline=line_col, width=max(1, SS))
    fh, tw, th, bx0, by0 = _text_fit(dr, "ЭКСПЛИКАЦИЯ ПОМЕЩЕНИЙ", font_bold_path, bw - 10, 18, 13)
    dr.text((x0 + 0.5 * (bw - tw) - bx0, y0 + 4 - by0), "ЭКСПЛИКАЦИЯ ПОМЕЩЕНИЙ", fill=line_col, font=fh)
    hy = y0 + th + 9
    dr.line([(x0, hy), (x1, hy)], fill=line_col, width=1)

    c1 = x0 + bw * 0.18
    c2 = x0 + bw * 0.74
    dr.line([(c1, hy), (c1, y1)], fill=line_col, width=1)
    dr.line([(c2, hy), (c2, y1)], fill=line_col, width=1)

    f_cell = fonts.load_font(font_path, max(8, min(11, int(bw * 0.065))))
    # Заголовок колонок.
    row_h = max(13.0, min(19.0, (y1 - hy) / max(5, min(14, len(plan.rooms) + 1))))
    dr.text((x0 + 4, hy + 2), "№", fill=line_col, font=f_cell)
    dr.text((c1 + 4, hy + 2), "Наименование", fill=line_col, font=f_cell)
    dr.text((c2 + 3, hy + 2), "S, м²", fill=line_col, font=f_cell)
    cur_y = hy + row_h
    dr.line([(x0, cur_y), (x1, cur_y)], fill=line_col, width=1)

    for r in plan.rooms:
        if cur_y + row_h > y1:
            break
        if not r.name and not r.number:
            continue
        dr.text((x0 + 4, cur_y + 2), r.number[:4], fill=line_col, font=f_cell)
        nm = r.name
        while len(nm) > 4 and dr.textbbox((0, 0), nm, font=f_cell)[2] > (c2 - c1 - 6):
            nm = nm[:-2] + "."
        dr.text((c1 + 4, cur_y + 2), nm, fill=line_col, font=f_cell)
        dr.text((c2 + 3, cur_y + 2), f"{r.area_m2:.1f}".replace(".", ","), fill=line_col, font=f_cell)
        cur_y += row_h
        dr.line([(x0, cur_y), (x1, cur_y)], fill=(170, 170, 170), width=1)


def _draw_gost_stamp(rng, dr, box, font_path, font_bold_path, line_col=(25, 25, 25)):
    """Чертежный штамп ГОСТ в углу листа (строго класс 0)."""
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 75 or bh < 36:
        return
    dr.rectangle((x0, y0, x1, y1), fill=(255, 255, 255), outline=line_col, width=max(2, SS))
    # Вертикальные и горизонтальные перегородки штампа.
    vx1 = x0 + bw * 0.32
    vx2 = x0 + bw * 0.74
    hy1 = y0 + bh * 0.34
    hy2 = y0 + bh * 0.67
    dr.line([(vx1, y0), (vx1, y1)], fill=line_col, width=1)
    dr.line([(vx2, y0), (vx2, y1)], fill=line_col, width=1)
    dr.line([(x0, hy1), (x1, hy1)], fill=line_col, width=1)
    dr.line([(x0, hy2), (x1, hy2)], fill=line_col, width=1)

    f = fonts.load_font(font_path, max(8, min(11, int(bh * 0.22))))
    fb = fonts.load_font(font_bold_path, max(9, min(13, int(bh * 0.26))))
    dr.text((x0 + 4, y0 + 3), "Изм. Лист", fill=line_col, font=f)
    dr.text((x0 + 4, hy1 + 3), "Разраб.", fill=line_col, font=f)
    dr.text((x0 + 4, hy2 + 3), "Проверил", fill=line_col, font=f)
    dr.text((vx1 + 5, y0 + 3), rng.choice(["АР-01", "ПБ-12", "БТИ-04"]), fill=line_col, font=fb)
    dr.text((vx1 + 5, hy1 + 3), "План этажа", fill=line_col, font=fb)
    dr.text((vx1 + 5, hy2 + 3), rng.choice(["М 1:100", "М 1:200", "М 1:150"]), fill=line_col, font=f)
    dr.text((vx2 + 5, y0 + 3), "Стадия", fill=line_col, font=f)
    dr.text((vx2 + 8, hy1 + 3), "РП", fill=line_col, font=fb)
    dr.text((vx2 + 5, hy2 + 3), "Лист 1", fill=line_col, font=f)


def _draw_colored_zone_legend(rng, dr, box, palette, font_path, font_bold_path):
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 65 or bh < 60:
        return
    fh, tw, th, bx0, by0 = _text_fit(dr, "ЭКСПЛИКАЦИЯ ЗОН", font_bold_path, bw - 8, 20, 14)
    dr.text((x0 + 4 - bx0, y0 + 4 - by0), "ЭКСПЛИКАЦИЯ ЗОН", fill=(30, 30, 30), font=fh)
    cur_y = y0 + th + 12
    row_h = max(16.0, min(24.0, (y1 - cur_y) / max(1, len(palette))))
    f = fonts.load_font(font_path, max(8, min(12, int(row_h * 0.56))))
    for idx, col in enumerate(palette):
        if cur_y + row_h > y1:
            break
        sw = min(22.0, bw * 0.20)
        sh = row_h * 0.62
        dr.rectangle((x0 + 4, cur_y + 2, x0 + 4 + sw, cur_y + 2 + sh), fill=col, outline=(90, 90, 90), width=1)
        lbl = fonts.COLORED_ZONE_LABELS[idx % len(fonts.COLORED_ZONE_LABELS)]
        while len(lbl) > 4 and dr.textbbox((0, 0), lbl, font=f)[2] > bw - sw - 14:
            lbl = lbl[:-2] + "."
        dr.text((x0 + 10 + sw, cur_y + 2), lbl, fill=(35, 35, 35), font=f)
        cur_y += row_h


def _draw_cad_notes(dr, box, font_path, line_col=(35, 35, 35)):
    x0, y0, x1, y1 = [v * SS for v in box]
    bw, bh = x1 - x0, y1 - y0
    if bw < 80 or bh < 45:
        return
    step = max(11.0, min(18.0, (bh - 8) / max(1, len(fonts.CAD_NOTES))))
    f = fonts.load_font(font_path, max(8, min(12, int(step * 0.72))))
    cur_y = y0 + 4
    for ln in fonts.CAD_NOTES:
        if cur_y + 8 > y1:
            break
        txt = ln
        while len(txt) > 5 and dr.textbbox((0, 0), txt, font=f)[2] > bw - 8:
            txt = txt[:-2] + "."
        dr.text((x0 + 4, cur_y), txt, fill=line_col, font=f)
        cur_y += step


def _draw_scale_bar_and_north(dr, x0, y0, line_col, font_path):
    """Графическая шкала масштаба и стрелка севера в свободном углу (класс 0)."""
    lw = max(1, SS // 2 + 1)
    bar_w = 48.0 * SS
    bar_h = 4.0 * SS
    n_seg = 4
    for i in range(n_seg):
        sx0 = x0 + i * (bar_w / n_seg)
        sx1 = x0 + (i + 1) * (bar_w / n_seg)
        fill = line_col if i % 2 == 0 else (255, 255, 255)
        dr.rectangle((sx0, y0, sx1, y0 + bar_h), fill=fill, outline=line_col, width=1)
    f = fonts.load_font(font_path, max(8, int(5.5 * SS)))
    dr.text((x0, y0 - 8 * SS), "0       5       10 м", fill=line_col, font=f)
    # Маленькая стрелка севера рядом.
    nx = x0 + bar_w + 14 * SS
    ny = y0 + 2 * SS
    r = 7.0 * SS
    dr.ellipse((nx - r, ny - r, nx + r, ny + r), outline=line_col, width=1)
    dr.polygon([(nx, ny - r), (nx - r * 0.45, ny + r * 0.4), (nx, ny + r * 0.1)], fill=line_col)
    dr.polygon([(nx, ny - r), (nx + r * 0.45, ny + r * 0.4), (nx, ny + r * 0.1)], outline=line_col)


def _draw_building_captions(rng, dr, plan, pl, font_bold_path, text_col, b0_min_y1=None):
    """Подписи под отдельными корпусами, если на листе 2-3 здания (класс 0)."""
    if plan.building_count <= 1:
        return
    labels_2 = [("1 ЭТАЖ", "2 ЭТАЖ"), ("Корпус А", "Корпус Б"), ("План 1 этажа", "План 2 этажа")]
    labels_3 = [("Корпус А", "Корпус Б", "Корпус В"), ("Подвал", "1 этаж", "2 этаж")]
    chosen = rng.choice(labels_3 if plan.building_count >= 3 else labels_2)
    f = fonts.load_font(font_bold_path, max(11, int(7.5 * SS)))
    for idx, bb in enumerate(plan.building_bboxes):
        cx = (pl.ox + 0.5 * (bb[0] + bb[2]) * pl.px_per_m) * SS
        y_bot = max(bb[3], b0_min_y1) if (idx == 0 and b0_min_y1 is not None) else bb[3]
        by = (pl.oy + y_bot * pl.px_per_m) * SS + 8 * SS
        if by < pl.H * SS - 14:
            txt = chosen[idx % len(chosen)]
            tbb = dr.textbbox((0, 0), txt, font=f)
            dr.text((cx - 0.5 * (tbb[2] - tbb[0]), by), txt, fill=text_col, font=f)


# --- Главная функция отрисовки листа ---

def render_sheet(rng, plan, pl, style_kind, lang="ru", v2=None):
    """Рисует лист плана этажа в заданном стиле и возвращает PIL RGB размера (pl.W, pl.H)."""
    W2, H2 = pl.W * SS, pl.H * SS
    tags = []

    # Выбор шрифтов для стиля.
    if style_kind == "sketch":
        font_path = fonts.pick_font_path(rng, "hand")
        font_bold_path = font_path
    elif style_kind == "bti":
        font_path = fonts.pick_font_path(rng, "sans" if rng.random() < 0.7 else "mono")
        font_bold_path = fonts.pick_font_path(rng, "sans_bold")
    elif style_kind == "cad":
        font_path = fonts.pick_font_path(rng, "mono" if rng.random() < 0.5 else "sans")
        font_bold_path = fonts.pick_font_path(rng, "sans_bold")
    else:
        grp = "kz_sans" if lang == "kz" else ("serif" if rng.random() < 0.15 else "sans")
        grp_b = "kz_bold" if lang == "kz" else ("serif_bold" if grp == "serif" else "sans_bold")
        font_path = fonts.pick_font_path(rng, grp)
        font_bold_path = fonts.pick_font_path(rng, grp_b)

    # Палитра фона листа, полов и стен по стилю.
    outdoor_lawn = False
    if style_kind == "evacuation":
        paper = rng.choice([(252, 252, 250), (248, 250, 246), (255, 255, 255), (244, 244, 240)])
        wall_mode = rng.choice(["solid", "solid", "double_gray", "double_hollow"])
        wall_fill = rng.choice([(32, 34, 38), (58, 66, 74), (82, 64, 58), (22, 22, 24), (48, 56, 62)])
        wall_outline = (24, 24, 26)
        line_color = (30, 30, 32)
        text_color = (22, 24, 28)
        accent_fill = (242, 242, 240)
        furn_density = rng.uniform(0.12, 0.40)
        draw_arcs = rng.random() < 0.72
    elif style_kind == "bti":
        paper = rng.choice([(255, 255, 255), (250, 249, 245), (246, 246, 244)])
        wall_mode = rng.choice(["double_hollow", "double_hatched", "solid", "double_gray"])
        wall_fill = (24, 24, 26)
        wall_outline = (22, 22, 24)
        line_color = (24, 24, 26)
        text_color = (20, 20, 22)
        accent_fill = paper
        furn_density = rng.uniform(0.20, 0.50)
        draw_arcs = True
    elif style_kind == "colored":
        outdoor_lawn = (not pl.edge_touch) and (rng.random() < 0.18)
        if outdoor_lawn:
            paper = rng.choice([(74, 162, 52), (108, 176, 84)])
            tags.append("outdoor-lawn")
        else:
            paper = rng.choice([(255, 255, 255), (242, 246, 252), (250, 247, 238), (246, 246, 244)])
        wall_mode = rng.choice(["solid", "solid", "double_gray"])
        wall_fill = rng.choice([(96, 98, 102), (112, 92, 68), (64, 66, 70), (126, 48, 42), (42, 42, 46)])
        wall_outline = (38, 38, 42)
        line_color = (42, 42, 46)
        text_color = (28, 28, 32)
        accent_fill = (252, 252, 252)
        furn_density = rng.uniform(0.45, 0.85)
        draw_arcs = rng.random() < 0.85
    elif style_kind == "cad":
        paper = rng.choice([(255, 255, 255), (252, 253, 255)])
        wall_mode = rng.choice(["double_hollow", "double_hatched", "double_gray"])
        wall_fill = (22, 22, 24)
        wall_outline = (20, 22, 28)
        line_color = (34, 42, 56) if rng.random() < 0.35 else (26, 26, 28)
        text_color = (20, 24, 30)
        accent_fill = paper
        furn_density = rng.uniform(0.65, 0.92)
        draw_arcs = True
    elif style_kind == "sketch":
        paper = rng.choice([(248, 244, 234), (240, 238, 230), (252, 250, 244), (232, 230, 222)])
        wall_mode = "wobbly"
        wall_fill = rng.choice([(148, 72, 62), (112, 98, 86), (130, 128, 122), (82, 82, 86)])
        wall_outline = rng.choice([(48, 44, 40), (35, 38, 48), (74, 52, 46)])
        line_color = wall_outline
        text_color = wall_outline
        accent_fill = paper
        furn_density = rng.uniform(0.25, 0.55)
        draw_arcs = rng.random() < 0.80
    else:
        # scan (базовый чертеж до сканерного состаривания)
        paper = (252, 250, 244)
        wall_mode = rng.choice(["solid", "double_hollow", "double_hatched"])
        wall_fill = (24, 24, 24)
        wall_outline = (22, 22, 22)
        line_color = (28, 28, 28)
        text_color = (22, 22, 22)
        accent_fill = paper
        furn_density = rng.uniform(0.35, 0.70)
        draw_arcs = True

    if "big-room" in plan.tags and rng.random() < 0.6:
        furn_density *= rng.uniform(0.0, 0.25)
    img = Image.new("RGB", (W2, H2), paper)
    dr = ImageDraw.Draw(img)

    # Легкая миллиметровая/клетчатая сетка на бумаге для части эскизов (класс 0 и пол).
    if style_kind == "sketch" and rng.random() < 0.42:
        grid_step = rng.choice([14, 18, 24]) * SS
        grid_col = (max(0, paper[0] - 18), max(0, paper[1] - 14), max(0, paper[2] - 8))
        for gx in range(0, W2, grid_step):
            dr.line([(gx, 0), (gx, H2)], fill=grid_col, width=1)
        for gy in range(0, H2, grid_step):
            dr.line([(0, gy), (W2, gy)], fill=grid_col, width=1)
        tags.append("grid-paper")

    # Мощеная терраса снаружи на цветных планах с газоном (класс 0, как round-house-areas).
    if outdoor_lawn:
        px0, py0, px1, py1 = [v * SS for v in pl.plan_box]
        tx0, ty0 = max(10, px0 - 30), max(10, py0 - 35)
        tx1, ty1 = min(W2 - 10, px0 + 0.55 * (px1 - px0)), min(H2 - 10, py0 + 0.45 * (py1 - py0))
        if tx1 - tx0 >= 16 and ty1 - ty0 >= 16:
            dr.rectangle((tx0, ty0, tx1, ty1), fill=(204, 206, 208), outline=(120, 120, 120), width=1)
            tile_s = 12 * SS
            for gx in range(int(tx0), int(tx1), int(tile_s)):
                dr.line([(gx, ty0), (gx, ty1)], fill=(150, 152, 154), width=1)
            for gy in range(int(ty0), int(ty1), int(tile_s)):
                dr.line([(tx0, gy), (tx1, gy)], fill=(150, 152, 154), width=1)

    v2 = v2 or {}
    if isinstance(v2.get("_v5_style_meta"), dict):
        v2["_v5_style_meta"].update({
            "paper": paper,
            "wall_fill": wall_fill,
            "wall_outline": wall_outline,
            "line_color": line_color,
            "text_color": text_color,
            "wall_mode": wall_mode,
            "font_path": font_path,
            "font_bold_path": font_bold_path,
        })
    is_v5_panel = bool(v2.get("_v5_panel"))

    # Рамка чертежа/стенда на листе (если не касаемся края и не режим v5-panel).
    if not is_v5_panel and not pl.edge_touch and style_kind in ("evacuation", "bti", "cad", "scan") and rng.random() < 0.82:
        m = 6 * SS
        border_c = (24, 118, 58) if (style_kind == "evacuation" and rng.random() < 0.35) else (36, 36, 38)
        dr.rectangle((m, m, W2 - m, H2 - m), outline=border_c, width=max(2, SS))
        if style_kind in ("bti", "cad"):
            dr.rectangle((m + 4, m + 4, W2 - m - 4, H2 - m - 4), outline=border_c, width=1)

    # 1. Заливка полов помещений.
    palette = rng.choice(PASTEL_ZONES)
    floor_colors = {}
    evac_corr_tint = (style_kind == "evacuation") and (rng.random() < 0.38)
    evac_pastel = (style_kind == "evacuation") and (not evac_corr_tint) and (rng.random() < 0.25)

    fill_mode = v2.get("fill")
    fill_plan = _v2_fill_plan(rng, plan, fill_mode, paper) if fill_mode else None
    if fill_mode:
        tags.append("fill-" + fill_mode)
    pat_params = {}
    for r in plan.rooms:
        pts = [_pt(p[0], p[1], pl) for p in r.poly]
        if fill_plan is not None:
            col, pat = fill_plan[r.id]
            floor_colors[r.id] = col
            dr.polygon(pts, fill=col)
            if pat:
                if pat not in pat_params:
                    pat_params[pat] = (rng.choice([0.3, 0.4, 0.6, 0.8]) if pat == "tile" else rng.choice([0.12, 0.16, 0.2]),
                                       rng.randint(14, 40), rng.choice([0, 0, 10, 18]))
                st, dl, da = pat_params[pat]
                _paint_floor_pattern(img, pts, pat, col, pl, rng, st, dl, da)
                dr = ImageDraw.Draw(img)
            continue
        if style_kind == "colored":
            col = palette[r.zone_id % len(palette)]
        elif evac_corr_tint and r.kind in ("corridor", "lobby"):
            col = rng.choice([(206, 232, 202), (218, 240, 214), (242, 238, 198)])
        elif evac_pastel:
            col = palette[r.zone_id % len(palette)]
        elif outdoor_lawn:
            col = (246, 242, 232)
        else:
            col = paper
        floor_colors[r.id] = col
        dr.polygon(pts, fill=col)

    # 2. Координатные оси (CAD) и размерные цепочки (BTI / CAD / scan).
    if style_kind == "cad":
        axis_col = (145, 70, 70) if rng.random() < 0.35 else (90, 96, 108)
        if not v2.get("_v5_multi"):
            _draw_cad_grid_axes(dr, plan, pl, axis_col, font_path)
        _draw_dimension_chains(rng, dr, plan, pl, (70, 76, 86), font_path, mm_mode=True)
    elif style_kind == "bti" or (style_kind == "scan" and rng.random() < 0.6):
        _draw_dimension_chains(rng, dr, plan, pl, (55, 55, 58), font_path, mm_mode=(rng.random() < 0.5))

    # 3. Внутренние нестенные элементы (плитка, балки, внутренние размеры), лестницы и мебель.
    _draw_interior_nonwall_details(rng, dr, plan, pl, style_kind, line_color, font_path)
    furn_line = (
        min(255, line_color[0] + 55),
        min(255, line_color[1] + 55),
        min(255, line_color[2] + 58),
    )
    _draw_stairs(dr, plan, pl, line_color, wobbly=(style_kind == "sketch"), rng=rng)
    _draw_furniture(rng, dr, plan, pl, furn_line, accent_fill, density=furn_density, skip_hall_ids=v2.get("_v5_pier_rooms"))

    # 4. Стены, окна, колонны и проемы/двери.
    _draw_walls(rng, dr, plan, pl, wall_mode, wall_fill, wall_outline, paper)
    _draw_windows(dr, plan, pl, wall_outline if wall_mode != "solid" else line_color, paper)
    _draw_columns(dr, plan, pl, wall_fill if wall_mode == "solid" else wall_outline, wall_outline)
    _draw_openings(rng, dr, plan, pl, line_color, floor_colors, paper, draw_arcs=draw_arcs, wobbly=(style_kind == "sketch"))

    # 5. Эвакуационные маршруты и знаки пожарной безопасности.
    if style_kind == "evacuation":
        _draw_evac_routes_and_signs(rng, dr, plan, pl, draw_paths=not bool(v2.get("route_only")))

    # 6. Текстовые подписи внутри помещений.
    _draw_room_labels(
        rng, dr, plan, pl, style_kind, lang, text_color, font_path, font_bold_path,
        skip_room_ids=v2.get("_v5_skip_labels"),
    )

    # 7. Зоны вне здания (класс 0): заголовок, легенда, инструкция, экспликация, штамп, схема-ориентир.
    if "title" in pl.zones:
        _draw_title_header(rng, dr, pl.zones["title"], style_kind, lang, paper, font_path, font_bold_path)

    if "side" in pl.zones:
        sx0, sy0, sx1, sy1 = pl.zones["side"]
        sh = sy1 - sy0
        if style_kind == "evacuation":
            use_dark_plaque = (rng.random() < 0.16)
            if use_dark_plaque:
                tags.append("dark-panel")
                _draw_action_block(rng, dr, (sx0, sy0, sx1, sy1), font_path, font_bold_path, dark_plaque=True)
            elif sh >= 220:
                y_a = sy0 + int(sh * 0.28)
                y_b = sy0 + int(sh * 0.62)
                if rng.random() < 0.55:
                    _draw_approval_and_stamp(rng, dr, (sx0, sy0, sx1, y_a - 4), font_path, font_bold_path)
                else:
                    _draw_key_map(rng, dr, (sx0, sy0, sx1, y_a - 4), font_path)
                if rng.random() < 0.5:
                    _draw_explication_table(rng, dr, (sx0, y_a, sx1, y_b - 4), plan, font_path, font_bold_path)
                else:
                    _draw_action_block(rng, dr, (sx0, y_a, sx1, y_b - 4), font_path, font_bold_path)
                _draw_evac_legend(rng, dr, (sx0, y_b, sx1, sy1), lang, font_path, font_bold_path)
            else:
                ym = sy0 + sh // 2
                _draw_action_block(rng, dr, (sx0, sy0, sx1, ym - 4), font_path, font_bold_path)
                _draw_evac_legend(rng, dr, (sx0, ym, sx1, sy1), lang, font_path, font_bold_path)
        elif style_kind == "bti":
            st_h = min(56, int(sh * 0.26))
            _draw_explication_table(rng, dr, (sx0, sy0, sx1, sy1 - st_h - 6), plan, font_path, font_bold_path)
            _draw_gost_stamp(rng, dr, (sx0, sy1 - st_h, sx1, sy1), font_path, font_bold_path)
        elif style_kind == "cad":
            st_h = min(58, int(sh * 0.28))
            _draw_cad_notes(dr, (sx0, sy0, sx1, sy1 - st_h - 6), font_path)
            _draw_gost_stamp(rng, dr, (sx0, sy1 - st_h, sx1, sy1), font_path, font_bold_path)
        elif style_kind == "colored":
            _draw_colored_zone_legend(rng, dr, (sx0, sy0, sx1, sy1), palette, font_path, font_bold_path)

    if "bottom" in pl.zones:
        bx0, by0, bx1, by1 = pl.zones["bottom"]
        bw = bx1 - bx0
        if style_kind == "evacuation":
            # Внизу: слева схема-ориентир, по центру легенда, справа действия при пожаре (как evac-de-1).
            x_a = bx0 + int(bw * 0.24)
            x_b = bx0 + int(bw * 0.60)
            _draw_key_map(rng, dr, (bx0, by0, x_a - 4, by1), font_path)
            _draw_evac_legend(rng, dr, (x_a, by0, x_b - 4, by1), lang, font_path, font_bold_path)
            _draw_action_block(rng, dr, (x_b, by0, bx1, by1), font_path, font_bold_path)
        elif style_kind == "bti":
            x_a = bx0 + int(bw * 0.62)
            _draw_explication_table(rng, dr, (bx0, by0, x_a - 6, by1), plan, font_path, font_bold_path)
            _draw_gost_stamp(rng, dr, (x_a, by0, bx1, by1), font_path, font_bold_path)
        elif style_kind == "cad":
            x_a = bx0 + int(bw * 0.56)
            _draw_cad_notes(dr, (bx0, by0, x_a - 6, by1), font_path)
            _draw_gost_stamp(rng, dr, (x_a, by0, bx1, by1), font_path, font_bold_path)
        elif style_kind == "scan":
            x_a = bx0 + int(bw * 0.60)
            _draw_explication_table(rng, dr, (bx0, by0, x_a - 6, by1), plan, font_path, font_bold_path)
            _draw_gost_stamp(rng, dr, (x_a, by0, bx1, by1), font_path, font_bold_path)

    # Масштабная линейка и стрелка севера в свободном нижнем левом углу (если нет нижней панели).
    if not is_v5_panel and not pl.edge_touch and "bottom" not in pl.zones and style_kind in ("bti", "cad", "colored", "scan"):
        if pl.H - pl.plan_box[3] >= 22:
            _draw_scale_bar_and_north(dr, 16 * SS, (pl.H - 14) * SS, line_color, font_path)

    # Подписи корпусов (если на листе 2-3 здания и не v5-multi).
    if not v2.get("_v5_multi"):
        _draw_building_captions(rng, dr, plan, pl, font_bold_path, text_color, b0_min_y1=v2.get("_v5_colonnade_b0_y1"))

    # Сглаживающее уменьшение с 2x до точного размера листа (pl.W, pl.H).
    out = img.resize((pl.W, pl.H), Image.Resampling.LANCZOS)
    return out, tags
