# Дополнения набора v3: маршруты эвакуации по центру коридоров, выбор признаков v3, баланс пунктирных перегородок.

import math
import numpy as np
from PIL import Image, ImageDraw

from . import fonts

SS = 2

# Вероятности признаков v3 (corridor_route: ~60% эвакуационных и ~8% остальных с учетом наличия коридоров;
# margins: 50% эвакуационных и 15% остальных; thin_dashed: доля пунктирных перегородок-стен).
FEATURE_RATES = {
    "corridor_route": {"evacuation": 0.68, "other": 0.095},
    "margins": {"evacuation": 0.50, "other": 0.15},
    "thin_dashed": {
        "evacuation": 0.08,
        "bti": 0.08,
        "cad": 0.08,
        "scan": 0.07,
        "colored": 0.06,
        "sketch": 0.06,
    },
}

# Цвета линий коридорных маршрутов: в основном оттенки зелёного, также красный, тёмно-синий и чёрный.
ROUTE_COLORS_GREEN = [
    (18, 132, 52),
    (24, 152, 62),
    (14, 118, 48),
    (0, 148, 68),
    (36, 138, 42),
    (16, 102, 44),
    (46, 168, 72),
    (10, 124, 62),
]
ROUTE_COLORS_RED = [
    (196, 32, 32),
    (176, 24, 28),
    (214, 48, 38),
    (158, 22, 32),
]
ROUTE_COLORS_BLUE = [
    (20, 52, 138),
    (26, 72, 156),
    (18, 42, 108),
    (32, 84, 148),
]
ROUTE_COLORS_BLACK = [
    (18, 18, 20),
    (34, 36, 40),
    (54, 56, 60),
]

CORRIDOR_LABELS = {
    "ru": {
        "corridor": ["Коридор", "Коридор", "Холл", "Вестибюль"],
        "hall": ["Холл", "Вестибюль", "Коридор"],
        "lobby": ["Вестибюль", "Холл", "Коридор"],
    },
    "kz": {
        "corridor": ["Дәліз", "Дәліз", "Холл", "Вестибюль"],
        "hall": ["Холл", "Дәліз", "Вестибюль"],
        "lobby": ["Вестибюль", "Холл", "Дәліз"],
    },
    "lat": {
        "corridor": ["Corridor", "Hall", "Lobby"],
        "hall": ["Hall", "Lobby", "Corridor"],
        "lobby": ["Lobby", "Hall", "Corridor"],
    },
}


def pick_features(r3, base_style, will_photo=False):
    """Выбирает признаки v3 отдельным генератором, не затрагивая потоки v1 и v2."""
    is_evac = (base_style == "evacuation")
    cr_rate = FEATURE_RATES["corridor_route"]["evacuation" if is_evac else "other"]
    mg_rate = FEATURE_RATES["margins"]["evacuation" if is_evac else "other"]
    td_rate = FEATURE_RATES["thin_dashed"].get(base_style, 0.07)

    corridor_route = r3.random() < cr_rate
    route_only = corridor_route and is_evac and (r3.random() < 0.42)
    return {
        "corridor_route": corridor_route,
        "route_only": route_only,
        "margins": r3.random() < mg_rate,
        "thin_dashed": r3.random() < td_rate,
    }


def apply_dashed_thin_partitions(r3, plan, hard_to_warp=False):
    """Обеспечивает долю пунктирных тонких перегородок (класс 1) в v3, не трогая поток r2."""
    if any(getattr(w, "dashed", False) for w in plan.walls):
        return []
    elig = []
    for w in plan.walls:
        if w.is_ext or w.is_curved or w.room_a <= 0 or w.room_b <= 0:
            continue
        dx = abs(w.p2[0] - w.p1[0])
        dy = abs(w.p2[1] - w.p1[1])
        if min(dx, dy) > 1e-4 or max(dx, dy) <= 1.5:
            continue
        elig.append(w)
    if not elig:
        return []

    widths = [1.5, 1.8, 2.0] if hard_to_warp else [1.0, 1.3, 1.6, 2.0]
    base = r3.choice(widths)
    share = r3.uniform(0.45, 0.85)
    picked = [w for w in elig if r3.random() <= share]
    if not picked:
        picked = [r3.choice(elig)]

    for w in picked:
        if getattr(w, "thin", 0.0) <= 0.0:
            w.thin = base if r3.random() < 0.7 else r3.choice(widths)
        w.dashed = True

    return ["v3-thin-dashed", "thin-dashed"]


def _pick_route_color(r3, floor_rgb):
    """Выбирает цвет линии маршрута с достаточным контрастом к цвету пола."""
    roll = r3.random()
    if roll < 0.62:
        pool = ROUTE_COLORS_GREEN
    elif roll < 0.76:
        pool = ROUTE_COLORS_RED
    elif roll < 0.88:
        pool = ROUTE_COLORS_BLUE
    else:
        pool = ROUTE_COLORS_BLACK
    col = r3.choice(pool)
    if floor_rgb is not None:
        dist = abs(col[0] - floor_rgb[0]) + abs(col[1] - floor_rgb[1]) + abs(col[2] - floor_rgb[2])
        if dist < 95:
            # Если пол близок по цвету (например, тёмная заливка), берём контрастный цвет.
            candidates = ROUTE_COLORS_BLACK + ROUTE_COLORS_RED + ROUTE_COLORS_GREEN + ROUTE_COLORS_BLUE
            col = max(candidates, key=lambda c: abs(c[0] - floor_rgb[0]) + abs(c[1] - floor_rgb[1]) + abs(c[2] - floor_rgb[2]))
    return col


def _longest_true_run(vec):
    """Возвращает (start, end) самого длинного непрерывного отрезка True в 1D-массиве."""
    n = len(vec)
    if n == 0 or not np.any(vec):
        return 0, 0
    padded = np.zeros(n + 2, dtype=np.int8)
    padded[1:n + 1] = vec
    diff = np.diff(padded)
    starts = np.nonzero(diff == 1)[0]
    ends = np.nonzero(diff == -1)[0]
    if len(starts) == 0:
        return 0, 0
    lengths = ends - starts
    best = int(np.argmax(lengths))
    return int(starts[best]), int(ends[best])


def _extract_axis_arms(sub_mask, min_len=26, min_thick=5):
    """Находит горизонтальные коридорные рукава в булевой подмаске (bh, bw).

    Возвращает список (y_center, x_start, x_end, clear_hw) в локальных координатах подмаски.
    """
    bh, bw = sub_mask.shape
    if bw < min_len or bh < min_thick:
        return []

    row_runs = []
    for y in range(bh):
        s, e = _longest_true_run(sub_mask[y])
        row_runs.append((s, e, e - s))

    # Группируем смежные строки с похожим длинным пролётом в рукава.
    arms = []
    y = 0
    while y < bh:
        s0, e0, l0 = row_runs[y]
        if l0 < min_len:
            y += 1
            continue
        y_start = y
        s_acc = s0
        e_acc = e0
        y += 1
        while y < bh:
            s1, e1, l1 = row_runs[y]
            if l1 < min_len:
                break
            ov = min(e_acc, e1) - max(s_acc, s1)
            mx = max(e_acc - s_acc, l1)
            if ov < 0.72 * mx or abs(l1 - (e_acc - s_acc)) > max(10, 0.25 * mx):
                break
            s_acc = max(s_acc, s1)
            e_acc = min(e_acc, e1)
            y += 1
        y_end = y  # исключительно
        thick = y_end - y_start
        span = e_acc - s_acc
        if thick >= min_thick and span >= min_len:
            yc = 0.5 * (y_start + y_end - 1)
            clear_hw = 0.5 * thick
            arms.append((yc, s_acc, e_acc, clear_hw, y_start, y_end))

    # Проверяем реальную чистоту вдоль осевой линии (защита от колонн и выступов).
    clean_arms = []
    for yc, xs, xe, clear_hw, y_start, y_end in arms:
        best_line = None
        # Пробуем центр рукава и небольшие сдвиги, чтобы обойти колонны.
        offsets = [0, -2, 2, -4, 4, -6, 6]
        for dy in offsets:
            yi = int(round(yc)) + dy
            if yi < y_start + 2 or yi > y_end - 3:
                continue
            # Требуем чистую полосу высотой минимум 3 px (yi-1..yi+1).
            band = sub_mask[yi - 1:yi + 2, xs:xe].all(axis=0)
            rs, re = _longest_true_run(band)
            rlen = re - rs
            if rlen < min_len:
                continue
            gx0 = xs + rs
            gx1 = xs + re
            # Считаем фактический запас вверх и вниз вдоль отрезка.
            up = 0
            while yi - (up + 1) >= 0 and sub_mask[yi - (up + 1), gx0:gx1].all():
                up += 1
            dn = 0
            while yi + (dn + 1) < bh and sub_mask[yi + (dn + 1), gx0:gx1].all():
                dn += 1
            eff_hw = float(min(up, dn)) + 0.5
            if eff_hw < 2.0:
                continue
            score = rlen * (1.0 - 0.03 * abs(dy))
            if best_line is None or score > best_line[0]:
                best_line = (score, float(yi), gx0, gx1, eff_hw)
        if best_line is not None:
            _, fy, gx0, gx1, eff_hw = best_line
            clean_arms.append((fy, gx0, gx1, eff_hw))
    return clean_arms


def _find_tilted_rect_segment(room, rmask, pl):
    """Для наклонного 4-угольного коридора находит осевую линию вдоль длинной стороны."""
    if len(room.poly) != 4:
        return None
    pts = [(pl.ox + p[0] * pl.px_per_m, pl.oy + p[1] * pl.px_per_m) for p in room.poly]
    e0 = math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
    e1 = math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1])
    e2 = math.hypot(pts[3][0] - pts[2][0], pts[3][1] - pts[2][1])
    e3 = math.hypot(pts[0][0] - pts[3][0], pts[0][1] - pts[3][1])

    if e0 + e2 >= e1 + e3:
        dx, dy = pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]
        p_start = (0.5 * (pts[0][0] + pts[3][0]), 0.5 * (pts[0][1] + pts[3][1]))
        p_end = (0.5 * (pts[1][0] + pts[2][0]), 0.5 * (pts[1][1] + pts[2][1]))
        width_px = 0.5 * (e1 + e3)
    else:
        dx, dy = pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]
        p_start = (0.5 * (pts[0][0] + pts[1][0]), 0.5 * (pts[0][1] + pts[1][1]))
        p_end = (0.5 * (pts[2][0] + pts[3][0]), 0.5 * (pts[2][1] + pts[3][1]))
        width_px = 0.5 * (e0 + e2)

    ang = abs(math.atan2(dy, dx)) % (0.5 * math.pi)
    if ang < math.radians(6.0) or ang > math.radians(84.0):
        return None  # почти осевой, лучше обработает масочный поиск

    dist = math.hypot(p_end[0] - p_start[0], p_end[1] - p_start[1])
    if dist < 28.0 or width_px < 6.0:
        return None

    H, W = rmask.shape
    ux, uy = (p_end[0] - p_start[0]) / dist, (p_end[1] - p_start[1]) / dist
    n_steps = int(dist)
    inside = np.zeros(n_steps + 1, dtype=bool)
    for k in range(n_steps + 1):
        px = int(round(p_start[0] + ux * k))
        py = int(round(p_start[1] + uy * k))
        if 2 <= px < W - 2 and 2 <= py < H - 2:
            if rmask[py - 1:py + 2, px - 1:px + 2].all():
                inside[k] = True
    rs, re = _longest_true_run(inside)
    if re - rs < 24:
        return None
    clear_hw = max(2.0, 0.5 * width_px - 2.0)
    a = (p_start[0] + ux * rs, p_start[1] + uy * rs)
    b = (p_start[0] + ux * (re - 1), p_start[1] + uy * (re - 1))
    return (a, b, clear_hw, "tilted")


def _find_room_route_segments(room, rmask, pl, plan):
    """Возвращает список кандидатов-отрезков (p0, p1, clear_hw, axis, room) для одного помещения."""
    if room.kind not in ("corridor", "hall", "lobby"):
        return []
    if int(rmask.sum()) < 120:
        return []

    # Сначала пробуем наклонный прямоугольный коридор (ломаные крылья).
    if not room.is_curved and len(room.poly) == 4:
        tilted = _find_tilted_rect_segment(room, rmask, pl)
        if tilted is not None:
            a, b, chw, ax = tilted
            return [(a, b, chw, ax, room)]

    ys, xs = np.nonzero(rmask)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw = x1 - x0 + 1
    bh = y1 - y0 + 1
    if max(bw, bh) < 28:
        return []
    if room.kind in ("hall", "lobby"):
        if max(bw, bh) < 42:
            return []
        aspect = max(bw, bh) / max(1.0, float(min(bw, bh)))
        if aspect < 1.35 and max(bw, bh) < 75:
            return []

    sub = rmask[y0:y1 + 1, x0:x1 + 1]
    h_arms = _extract_axis_arms(sub, min_len=26, min_thick=5)
    v_arms = _extract_axis_arms(sub.T, min_len=26, min_thick=5)

    cands = []
    for fy, gx0, gx1, chw in h_arms:
        seg_len = gx1 - gx0
        if seg_len >= max(26.0, chw * 2.2):
            cands.append(((x0 + gx0, y0 + fy), (x0 + gx1 - 1, y0 + fy), chw, "h", room))
    for fx, gy0, gy1, chw in v_arms:
        seg_len = gy1 - gy0
        if seg_len >= max(26.0, chw * 2.2):
            cands.append(((x0 + fx, y0 + gy0), (x0 + fx, y0 + gy1 - 1), chw, "v", room))

    if not cands:
        return []

    # Сортируем по длине (самый длинный пролет первый).
    cands.sort(key=lambda c: math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]), reverse=True)

    if len(room.poly) <= 4:
        # Для простого прямоугольника оставляем один осевой маршрут вдоль длинной стороны.
        return [cands[0]]

    # Для Г/Т-образных коридоров можно взять до двух перпендикулярных рукавов.
    out = [cands[0]]
    first_ax = cands[0][3]
    for c in cands[1:]:
        if c[3] != first_ax:
            l = math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1])
            if l >= 32.0:
                out.append(c)
                break
    return out


def _trim_segment_to_exits_or_ends(r3, seg, pl, plan):
    """Уточняет концы отрезка (от края до края или между выходами) и приоритетное направление к выходу."""
    p0, p1, clear_hw, axis, room = seg
    dx = p1[0] - p0[0]
    dy = p1[1] - p0[1]
    dist = math.hypot(dx, dy)
    if dist < 24.0:
        return None
    ux, uy = dx / dist, dy / dist

    end_pad = max(3.5, min(9.0, clear_hw * 0.45))
    if dist <= 2.0 * end_pad + 16.0:
        end_pad = max(2.5, (dist - 16.0) * 0.5)
    s_min = end_pad
    s_max = dist - end_pad
    if s_max - s_min < 16.0:
        return None

    # Ищем проекции проемов (особенно наружных выходов и лестниц) этого помещения на ось отрезка.
    exit_projs = []
    other_projs = []
    for op in plan.openings:
        if op.room_a != room.id and op.room_b != room.id:
            continue
        mx = pl.ox + 0.5 * (op.p1[0] + op.p2[0]) * pl.px_per_m
        my = pl.oy + 0.5 * (op.p1[1] + op.p2[1]) * pl.px_per_m
        t = (mx - p0[0]) * ux + (my - p0[1]) * uy
        if op.is_ext:
            exit_projs.append(t)
        else:
            other_projs.append(t)

    use_exits = False
    proj_pool = exit_projs if len(exit_projs) >= 2 else (exit_projs + other_projs)
    if len(proj_pool) >= 2 and r3.random() < 0.45:
        lo = max(s_min, min(proj_pool))
        hi = min(s_max, max(proj_pool))
        if hi - lo >= max(24.0, 0.48 * (s_max - s_min)):
            s0, s1 = lo, hi
            use_exits = True
    if not use_exits:
        # От края до края коридора с минимальным случайным отступом.
        span = s_max - s_min
        s0 = s_min + r3.uniform(0.0, 0.06) * span
        s1 = s_max - r3.uniform(0.0, 0.06) * span

    if s1 - s0 < 18.0:
        return None

    # Определяем, к какому концу ближе наружный выход (для односторонних стрелок).
    exit_dir = 0
    if exit_projs:
        d0 = min(abs(t - s0) for t in exit_projs)
        d1 = min(abs(t - s1) for t in exit_projs)
        if d1 + 4.0 < d0:
            exit_dir = 1
        elif d0 + 4.0 < d1:
            exit_dir = -1

    a = (p0[0] + ux * s0, p0[1] + uy * s0)
    b = (p0[0] + ux * s1, p0[1] + uy * s1)
    return (a, b, clear_hw, axis, room, exit_dir)


def _draw_arrowhead(dr, tip, ux, uy, size_ss, col, chevron=False, lw_ss=2):
    """Рисует наконечник стрелки (закрашенный треугольник или открытый шеврон) в 2x-координатах."""
    nx, ny = -uy, ux
    w = size_ss * 0.50
    left = (tip[0] - ux * size_ss + nx * w, tip[1] - uy * size_ss + ny * w)
    right = (tip[0] - ux * size_ss - nx * w, tip[1] - uy * size_ss - ny * w)
    if chevron:
        dr.line([left, tip, right], fill=col, width=max(2, lw_ss), joint="curve")
    else:
        dr.polygon([tip, left, right], fill=col)


def _draw_dashed_segment(dr, a, b, col, lw_ss, dash_ss, gap_ss):
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    dist = math.hypot(dx, dy)
    if dist < 1.0:
        return
    ux, uy = dx / dist, dy / dist
    pos = 0.0
    while pos < dist:
        end = min(dist, pos + dash_ss)
        dr.line(
            [(a[0] + ux * pos, a[1] + uy * pos), (a[0] + ux * end, a[1] + uy * end)],
            fill=col, width=lw_ss,
        )
        pos += dash_ss + gap_ss


def _draw_corridor_text(r3, overlay, seg_a, seg_b, clear_hw, axis, room_kind, lang, route_col, floor_rgb):
    """Рисует название коридора поверх линии маршрута (горизонтально или вертикально)."""
    dx = seg_b[0] - seg_a[0]
    dy = seg_b[1] - seg_a[1]
    seg_len = math.hypot(dx, dy)
    if seg_len < 48.0 or clear_hw < 4.5:
        return False

    lang_tbl = CORRIDOR_LABELS.get(lang) or CORRIDOR_LABELS["ru"]
    pool = lang_tbl.get(room_kind) or lang_tbl["corridor"]
    txt = r3.choice(pool)

    grp = "kz_sans" if lang == "kz" else ("sans_bold" if r3.random() < 0.35 else "sans")
    fp = fonts.pick_font_path(r3, grp)

    max_h_512 = min(14.0, max(7.5, clear_hw * 1.45))
    max_w_512 = seg_len * 0.55

    dr = ImageDraw.Draw(overlay)
    sz = max(12, int(round(max_h_512 * SS)))
    chosen_font = None
    tw = th = bx0 = by0 = 0
    while sz >= 11:
        f = fonts.load_font(fp, sz)
        bb = dr.textbbox((0, 0), txt, font=f)
        tw_c, th_c = bb[2] - bb[0], bb[3] - bb[1]
        if tw_c <= max_w_512 * SS and th_c <= max_h_512 * SS:
            chosen_font = f
            tw, th, bx0, by0 = tw_c, th_c, bb[0], bb[1]
            break
        sz -= 2
    if chosen_font is None:
        return False

    # Выбираем цвет текста: чаще тёмный/чёрный, реже в цвет маршрута.
    if r3.random() < 0.72:
        t_col = (20, 22, 26, 255)
    else:
        t_col = (route_col[0], route_col[1], route_col[2], 255)

    with_pad = (r3.random() < 0.55)
    pad_col = (int(floor_rgb[0]), int(floor_rgb[1]), int(floor_rgb[2]), 255) if (with_pad and floor_rgb is not None) else None

    mx = 0.5 * (seg_a[0] + seg_b[0]) * SS
    my = 0.5 * (seg_a[1] + seg_b[1]) * SS

    # Вертикальный коридор: если горизонтальный текст не влезает по ширине коридора, поворачиваем на 90 град.
    rotate_v = (axis == "v") and (tw > clear_hw * 1.65 * SS)
    if rotate_v:
        pad_x = 4 * SS
        pad_y = 2 * SS
        pw = int(math.ceil(tw + 2 * pad_x))
        ph = int(math.ceil(th + 2 * pad_y))
        patch = Image.new("RGBA", (pw, ph), pad_col if pad_col is not None else (0, 0, 0, 0))
        pdr = ImageDraw.Draw(patch)
        pdr.text((pad_x - bx0, pad_y - by0), txt, fill=t_col, font=chosen_font)
        rot_patch = patch.rotate(90, expand=True)
        rw, rh = rot_patch.size
        px = int(round(mx - 0.5 * rw))
        py = int(round(my - 0.5 * rh))
        overlay.alpha_composite(rot_patch, (px, py))
        return True

    if axis == "tilted":
        ang_deg = -math.degrees(math.atan2(dy, dx))
        if ang_deg > 90.0:
            ang_deg -= 180.0
        elif ang_deg < -90.0:
            ang_deg += 180.0
        pad_x = 4 * SS
        pad_y = 2 * SS
        pw = int(math.ceil(tw + 2 * pad_x))
        ph = int(math.ceil(th + 2 * pad_y))
        patch = Image.new("RGBA", (pw, ph), pad_col if pad_col is not None else (0, 0, 0, 0))
        pdr = ImageDraw.Draw(patch)
        pdr.text((pad_x - bx0, pad_y - by0), txt, fill=t_col, font=chosen_font)
        rot_patch = patch.rotate(ang_deg, expand=True, resample=Image.Resampling.BICUBIC)
        rw, rh = rot_patch.size
        px = int(round(mx - 0.5 * rw))
        py = int(round(my - 0.5 * rh))
        overlay.alpha_composite(rot_patch, (px, py))
        return True

    # Горизонтальный текст по центру линии.
    if pad_col is not None:
        px_pad = 3 * SS
        py_pad = 1.5 * SS
        dr.rectangle(
            (mx - 0.5 * tw - px_pad, my - 0.5 * th - py_pad, mx + 0.5 * tw + px_pad, my + 0.5 * th + py_pad),
            fill=pad_col,
        )
    dr.text((mx - 0.5 * tw - bx0, my - 0.5 * th - by0), txt, fill=t_col, font=chosen_font)
    return True


def has_corridor_route_target(plan):
    """Быстрая предварительная проверка: есть ли на плане коридор или вытянутый зал."""
    for r in plan.rooms:
        if r.kind == "corridor" and not r.is_curved:
            return True
        if r.kind in ("hall", "lobby") and not r.is_curved:
            xs = [p[0] for p in r.poly]
            ys = [p[1] for p in r.poly]
            w = max(xs) - min(xs)
            h = max(ys) - min(ys)
            if max(w, h) >= 5.0 and (max(w, h) / max(0.1, min(w, h)) >= 1.35 or max(w, h) >= 8.0):
                return True
    return False


def draw_corridor_routes(r3, rgb, lbl, rids, pl, plan, style_kind, lang="ru"):
    """Рисует прямые маршруты эвакуации по центру коридоров и длинных залов.

    Рисует только поверх пикселей помещений (lbl == 3), разметку не меняет.
    Возвращает (rgb_pil, tags).
    """
    W, H = rgb.size
    all_segs = []

    # Приоритет: сначала коридоры, затем вытянутые холлы и залы.
    rooms_sorted = sorted(
        plan.rooms,
        key=lambda r: (0 if r.kind == "corridor" else 1, -r.area_m2),
    )
    for r in rooms_sorted:
        if r.kind not in ("corridor", "hall", "lobby"):
            continue
        rmask = (rids == r.id) & (lbl == 3)
        segs = _find_room_route_segments(r, rmask, pl, plan)
        for seg in segs:
            trimmed = _trim_segment_to_exits_or_ends(r3, seg, pl, plan)
            if trimmed is not None:
                all_segs.append(trimmed)
        if len(all_segs) >= 3:
            break

    if not all_segs:
        return rgb, []

    # Если найдено несколько отрезков, рисуем основной и (иногда) дополнительные.
    if len(all_segs) > 1 and r3.random() < 0.35:
        all_segs = all_segs[:1]

    base_arr = np.asarray(rgb, dtype=np.float32)

    # Оцениваем цвет пола в главном коридоре для выбора контрастного цвета линии.
    main_room = all_segs[0][4]
    main_mask = (rids == main_room.id) & (lbl == 3)
    if np.any(main_mask):
        floor_rgb = tuple(float(v) for v in np.median(base_arr[main_mask], axis=0))
    else:
        floor_rgb = (255.0, 255.0, 255.0)

    route_col = _pick_route_color(r3, floor_rgb)
    route_rgba = (route_col[0], route_col[1], route_col[2], 255)

    # Стилистика линии: тонкая (1-2 px) или толстая (3-5 px), сплошная или пунктир.
    is_thin = r3.random() < 0.50
    lw_512 = r3.uniform(1.0, 2.0) if is_thin else r3.uniform(3.0, 5.0)
    is_dashed = r3.random() < 0.60
    if is_dashed:
        dash_512 = r3.uniform(4.0, 9.0) if r3.random() < 0.50 else r3.uniform(10.0, 22.0)
        gap_512 = dash_512 * r3.uniform(0.3, 1.5)
    else:
        dash_512 = 0.0
        gap_512 = 0.0

    # Стрелки: на одном конце, на обоих концах, или повторяющиеся вдоль всей линии.
    a_roll = r3.random()
    if a_roll < 0.40:
        arrow_mode = "both_ends"
    elif a_roll < 0.75:
        arrow_mode = "one_end"
    else:
        arrow_mode = "repeated"
    chevron = r3.random() < 0.24
    want_text = r3.random() < 0.48

    overlay = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(overlay)

    allowed_mask = np.zeros((H, W), dtype=bool)
    drew_text = False

    for seg_idx, (a, b, clear_hw, axis, room, exit_dir) in enumerate(all_segs):
        allowed_mask |= ((rids == room.id) & (lbl == 3))

        dx = b[0] - a[0]
        dy = b[1] - a[1]
        seg_len = math.hypot(dx, dy)
        if seg_len < 16.0:
            continue
        ux, uy = dx / seg_len, dy / seg_len

        lw_eff = min(lw_512, max(1.0, clear_hw * 0.72))
        lw_ss = max(2, int(round(lw_eff * SS)))

        arrow_len = max(4.5, min(13.0, lw_eff * r3.uniform(2.0, 3.2) + 3.0))
        max_arrow_by_w = max(3.5, (clear_hw - 1.0) / 0.52)
        arrow_len = min(arrow_len, max_arrow_by_w, seg_len * 0.30)
        arrow_ss = arrow_len * SS

        # Направление для одностороннего маршрута.
        if exit_dir == 0:
            one_dir = 1 if r3.random() < 0.5 else -1
        else:
            one_dir = exit_dir

        has_head_start = (arrow_mode == "both_ends") or (arrow_mode == "one_end" and one_dir < 0) or (arrow_mode == "repeated" and (exit_dir == 0 or one_dir < 0))
        has_head_end = (arrow_mode == "both_ends") or (arrow_mode == "one_end" and one_dir > 0) or (arrow_mode == "repeated" and (exit_dir == 0 or one_dir > 0))

        # Слегка укорачиваем стержень линии под треугольным наконечником, чтобы не торчал кончик.
        trim_s = (arrow_len * 0.65) if (has_head_start and not chevron) else 0.0
        trim_e = (arrow_len * 0.65) if (has_head_end and not chevron) else 0.0
        la = ((a[0] + ux * trim_s) * SS, (a[1] + uy * trim_s) * SS)
        lb = ((b[0] - ux * trim_e) * SS, (b[1] - uy * trim_e) * SS)

        if is_dashed:
            d_eff = dash_512
            g_eff = gap_512
            if d_eff + g_eff > seg_len * 0.55:
                scale = (seg_len * 0.55) / max(1e-3, d_eff + g_eff)
                d_eff = max(2.5, d_eff * scale)
                g_eff = max(1.5, g_eff * scale)
            _draw_dashed_segment(dr, la, lb, route_rgba, lw_ss, d_eff * SS, g_eff * SS)
        else:
            dr.line([la, lb], fill=route_rgba, width=lw_ss)

        # Наконечники на концах.
        if has_head_start:
            _draw_arrowhead(dr, (a[0] * SS, a[1] * SS), -ux, -uy, arrow_ss, route_rgba, chevron=chevron, lw_ss=lw_ss)
        if has_head_end:
            _draw_arrowhead(dr, (b[0] * SS, b[1] * SS), ux, uy, arrow_ss, route_rgba, chevron=chevron, lw_ss=lw_ss)

        # Повторяющиеся стрелки вдоль линии (в режиме repeated или иногда на очень длинных коридорах).
        add_repeated = (arrow_mode == "repeated") or (seg_len >= 130.0 and r3.random() < 0.35)
        if add_repeated and seg_len >= max(46.0, arrow_len * 4.5):
            step = r3.uniform(28.0, 62.0)
            n_mid = max(1, min(6, int((seg_len - 2.4 * arrow_len) / step)))
            for k in range(1, n_mid + 1):
                frac = k / (n_mid + 1)
                # Если в центре будет текст, не ставим промежуточную стрелку прямо в середину.
                if want_text and seg_idx == 0 and abs(frac - 0.5) < 0.16:
                    continue
                px = (a[0] + dx * frac) * SS
                py = (a[1] + dy * frac) * SS
                if has_head_start and has_head_end:
                    # В двустороннем коридоре стрелки расходятся от середины к обоим концам.
                    sgn = -1.0 if frac < 0.5 else 1.0
                else:
                    sgn = 1.0 if has_head_end else -1.0
                _draw_arrowhead(dr, (px, py), sgn * ux, sgn * uy, arrow_ss * 0.92, route_rgba, chevron=chevron, lw_ss=lw_ss)

        # Подпись названия коридора поверх главной линии.
        if want_text and seg_idx == 0 and not drew_text:
            r_mask_cur = (rids == room.id) & (lbl == 3)
            r_floor = tuple(float(v) for v in np.median(base_arr[r_mask_cur], axis=0)) if np.any(r_mask_cur) else floor_rgb
            if _draw_corridor_text(r3, overlay, a, b, clear_hw, axis, room.kind, lang, route_col, r_floor):
                drew_text = True
                dr = ImageDraw.Draw(overlay)

    # Уменьшаем с 2x до (W, H) и накладываем СТРОГО по пикселям помещений (lbl == 3).
    ov_small = overlay.resize((W, H), Image.Resampling.LANCZOS)
    ov_arr = np.asarray(ov_small, dtype=np.float32)
    alpha = ov_arr[:, :, 3] / 255.0
    alpha[~allowed_mask] = 0.0

    if not np.any(alpha > 0.02):
        return rgb, []

    out_arr = base_arr * (1.0 - alpha[:, :, None]) + ov_arr[:, :, :3] * alpha[:, :, None]
    out_rgb = Image.fromarray(np.clip(out_arr, 0, 255).astype(np.uint8), mode="RGB")

    tags = ["v3-corridor-route", "v3-route-dashed" if is_dashed else "v3-route-solid"]
    if drew_text:
        tags.append("v3-route-text")
    return out_rgb, tags
