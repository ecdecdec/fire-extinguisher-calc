# Рендер точной попиксельной разметки (классы 0, 1, 2, 3), привязка к листу и извлечение полигонов помещений.

from dataclasses import dataclass, field
import math
import numpy as np
from PIL import Image, ImageDraw


@dataclass
class SheetPlacement:
    W: int
    H: int
    ox: float
    oy: float
    px_per_m: float
    plan_box: tuple  # (x0, y0, x1, y1) на листе
    min_ext_px: float
    min_int_px: float
    edge_touch: bool = False
    zones: dict = field(default_factory=dict)  # зоны вне плана (класс 0) под заголовки, легенду, таблицы


def wall_px_thickness(wall, px_per_m, min_ext_px, min_int_px):
    """Точная ширина стены в пикселях листа, общая для RGB-рендера и маски разметки."""
    thin = getattr(wall, "thin", 0.0)
    if thin > 0.0:
        # Перегородка одной линией: настоящая ширина линии, не меньше 1 px.
        return max(1.1, thin)
    base = wall.thick * px_per_m
    if wall.is_ext:
        return max(min_ext_px, min(14.0, base))
    return max(min_int_px, min(10.0, base))


def opening_px_thickness(opening, px_per_m, min_ext_px, min_int_px):
    base = opening.thick * px_per_m
    if opening.is_ext:
        return max(min_ext_px, min(14.0, base))
    return max(min_int_px, min(10.0, base))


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
    return [
        (x1 + nx, y1 + ny),
        (x2 + nx, y2 + ny),
        (x2 - nx, y2 - ny),
        (x1 - nx, y1 - ny),
    ]


def compute_sheet_placement(rng, plan, kind, will_photo=False, edge_touch=None, long_side=512):
    """Выбирает размер листа (длинная сторона 512, короткая 256..512), масштаб и зоны вне плана."""
    bx0, by0, bx1, by1 = plan.bbox
    bw = max(1.0, bx1 - bx0)
    bh = max(1.0, by1 - by0)
    aspect = bw / bh

    if edge_touch is None:
        edge_touch = (not will_photo) and (kind in ("colored", "evacuation", "bti", "cad")) and (rng.random() < 0.11)

    # Определяем композицию листа и формат сторон.
    # Для evacuation, bti, cad обычно оставляем поля под заголовок, легенду, экспликацию или штамп.
    has_side_panel = False
    has_bottom_panel = False
    has_top_header = False
    side_pos = "right"

    if not edge_touch:
        if kind == "evacuation":
            has_top_header = True
            # Подбираем расположение панелей под пропорции здания, чтобы план не сжимался в угол.
            if aspect < 0.78:
                has_side_panel = True
                side_pos = "right" if rng.random() < 0.72 else "left"
            elif aspect > 1.35:
                has_bottom_panel = True
            else:
                mode = rng.random()
                if mode < 0.50:
                    has_side_panel = True
                    side_pos = "right" if rng.random() < 0.75 else "left"
                elif mode < 0.85:
                    has_bottom_panel = True
                else:
                    has_side_panel = True
                    has_bottom_panel = True
        elif kind == "bti":
            has_top_header = rng.random() < 0.7
            if aspect < 0.85:
                has_side_panel = True
                side_pos = "right"
            elif aspect > 1.30:
                has_bottom_panel = True
            elif rng.random() < 0.55:
                has_side_panel = True
                side_pos = "right"
            else:
                has_bottom_panel = True
        elif kind == "cad":
            has_top_header = rng.random() < 0.4
            if aspect < 0.90:
                has_side_panel = True
            elif aspect > 1.25:
                has_bottom_panel = True
            else:
                has_bottom_panel = rng.random() < 0.55
                has_side_panel = (not has_bottom_panel) and (rng.random() < 0.6)
        elif kind == "colored":
            has_top_header = rng.random() < 0.5
            has_side_panel = (aspect < 1.35) and (rng.random() < 0.45)
        elif kind == "scan":
            has_top_header = rng.random() < 0.6
            has_bottom_panel = (aspect > 0.80) and (rng.random() < 0.42)
        elif kind == "sketch":
            has_top_header = rng.random() < 0.35

    # Желаемое соотношение сторон листа с учетом панелей.
    target_w_ratio = bw * (1.42 if has_side_panel else 1.15)
    target_h_ratio = bh * (1.38 if has_bottom_panel else 1.15) * (1.14 if has_top_header else 1.0)
    sheet_aspect = target_w_ratio / max(1e-3, target_h_ratio)
    # Небольшая случайность пропорций (обычные листы А4/А3 ~ 1.3..1.55 или квадрат).
    sheet_aspect *= rng.uniform(0.86, 1.18)
    sheet_aspect = max(0.55, min(1.88, sheet_aspect))

    # Для листа меньше 512 (поля letterbox в v2) короткая сторона уменьшается пропорционально.
    min_side = 256 if long_side >= 512 else max(160, int(256 * long_side / 512))
    if sheet_aspect >= 1.0:
        W = long_side
        H = max(min_side, min(long_side, int(round(long_side / sheet_aspect))))
    else:
        H = long_side
        W = max(min_side, min(long_side, int(round(long_side * sheet_aspect))))
    # Выравниваем до четного.
    W = (W // 2) * 2
    H = (H // 2) * 2

    # Резервируем область под здание и зоны вне здания (класс 0).
    zones = {}
    if edge_touch:
        # Здание касается одной или нескольких границ листа.
        touch_mode = rng.choice(["all", "lr", "tb", "corner"])
        m_left = 0 if touch_mode in ("all", "lr", "corner") else rng.randint(12, 48)
        m_right = 0 if touch_mode in ("all", "lr") else rng.randint(12, 60)
        m_top = 0 if touch_mode in ("all", "tb", "corner") else rng.randint(12, 48)
        m_bot = 0 if touch_mode in ("all", "tb") else rng.randint(12, 48)
        if m_left == 0:
            m_left = rng.randint(0, 4)
        if m_right == 0:
            m_right = rng.randint(0, 4)
        if m_top == 0:
            m_top = rng.randint(0, 4)
        if m_bot == 0:
            m_bot = rng.randint(0, 4)
        avail_x0, avail_y0 = m_left, m_top
        avail_x1, avail_y1 = W - m_right, H - m_bot
    else:
        pad = rng.randint(12, 26)
        avail_x0, avail_y0 = pad, pad
        avail_x1, avail_y1 = W - pad, H - pad

        if has_top_header:
            hdr_h = int(H * rng.uniform(0.10, 0.16))
            zones["title"] = (pad, pad, W - pad, pad + hdr_h)
            avail_y0 = pad + hdr_h + 6

        if has_side_panel:
            side_w = int(W * rng.uniform(0.22, 0.32))
            if side_pos == "right":
                zones["side"] = (W - pad - side_w, avail_y0, W - pad, avail_y1)
                avail_x1 = W - pad - side_w - 8
            else:
                zones["side"] = (pad, avail_y0, pad + side_w, avail_y1)
                avail_x0 = pad + side_w + 8

        if has_bottom_panel:
            bot_h = int(H * rng.uniform(0.17, 0.25))
            zones["bottom"] = (pad, H - pad - bot_h, W - pad, H - pad)
            avail_y1 = H - pad - bot_h - 8
            if "side" in zones:
                sx0, sy0, sx1, sy1 = zones["side"]
                zones["side"] = (sx0, sy0, sx1, min(sy1, avail_y1))

        # Резерв под оси/размерные линии вокруг здания в БТИ и CAD.
        if kind in ("bti", "cad"):
            dim_pad = rng.randint(16, 26)
            avail_x0 += dim_pad
            avail_y0 += dim_pad
            avail_x1 -= dim_pad
            avail_y1 -= dim_pad

    aw = max(96, avail_x1 - avail_x0)
    ah = max(96, avail_y1 - avail_y0)

    # Масштаб px_per_m: вписываем здание в доступную область, ограничивая диапазон дверей 4..30 px.
    fit_scale = min(aw / bw, ah / bh)
    if will_photo:
        # После рамки и перспективы лист сожмется примерно в 0.72..0.88 раза;
        # на самом листе держим масштаб повыше, чтобы в итоге двери были 4..30 px.
        max_sc = 34.0
        min_sc = 5.5
    else:
        max_sc = 30.0
        min_sc = 4.6

    # Иногда немного уменьшаем план внутри доступной зоны (как на реальных листах с полями).
    shrink = 1.0 if edge_touch else rng.uniform(0.84, 0.99)
    px_per_m = fit_scale * shrink
    px_per_m = min(px_per_m, max_sc)
    if px_per_m < min_sc and fit_scale >= min_sc:
        px_per_m = min_sc

    draw_w = bw * px_per_m
    draw_h = bh * px_per_m

    if edge_touch:
        # Сдвигаем к краю, если касаемся границы.
        ox = avail_x0 + 0.5 * (aw - draw_w) - bx0 * px_per_m
        oy = avail_y0 + 0.5 * (ah - draw_h) - by0 * px_per_m
    else:
        jx = rng.uniform(0.25, 0.75)
        jy = rng.uniform(0.25, 0.75)
        ox = avail_x0 + jx * (aw - draw_w) - bx0 * px_per_m
        oy = avail_y0 + jy * (ah - draw_h) - by0 * px_per_m

    plan_box = (
        ox + bx0 * px_per_m,
        oy + by0 * px_per_m,
        ox + bx1 * px_per_m,
        oy + by1 * px_per_m,
    )

    # Минимальные толщины стен в пикселях листа, чтобы они не рвались при ближайшем соседе.
    if will_photo:
        min_ext_px = rng.uniform(3.4, 5.2)
        min_int_px = rng.uniform(2.8, 3.8)
    elif kind == "evacuation":
        min_ext_px = rng.uniform(3.2, 6.0)
        min_int_px = rng.uniform(2.4, 4.2)
    elif kind in ("bti", "cad"):
        min_ext_px = rng.uniform(2.8, 4.4)
        min_int_px = rng.uniform(2.2, 3.0)
    elif kind == "colored":
        min_ext_px = rng.uniform(3.2, 5.5)
        min_int_px = rng.uniform(2.4, 4.0)
    else:
        min_ext_px = rng.uniform(3.0, 4.8)
        min_int_px = rng.uniform(2.3, 3.4)

    return SheetPlacement(
        W=W, H=H, ox=ox, oy=oy, px_per_m=px_per_m,
        plan_box=plan_box, min_ext_px=min_ext_px, min_int_px=min_int_px,
        edge_touch=edge_touch, zones=zones,
    )


def render_labels(plan, placement):
    """Рисует точную разметку (0, 1, 2, 3) и карту идентификаторов помещений без сглаживания."""
    W, H = placement.W, placement.H
    ox, oy = placement.ox, placement.oy
    sc = placement.px_per_m

    # 1. Заполняем помещения их id на целочисленном холсте без сглаживания.
    rid_img = Image.new("I", (W, H), 0)
    rid_dr = ImageDraw.Draw(rid_img)
    for r in plan.rooms:
        pts = [(ox + p[0] * sc, oy + p[1] * sc) for p in r.poly]
        rid_dr.polygon(pts, fill=int(r.id))
    room_ids = np.asarray(rid_img, dtype=np.int32).copy()

    label = np.zeros((H, W), dtype=np.uint8)
    label[room_ids > 0] = 3

    # 2. Рисуем стены (класс 1): точные прямоугольники вдоль каждого сегмента + стыки на вершинах.
    wall_img = Image.new("L", (W, H), 0)
    w_dr = ImageDraw.Draw(wall_img)
    for w in plan.walls:
        t_px = wall_px_thickness(w, sc, placement.min_ext_px, placement.min_int_px)
        half_t = 0.5 * t_px
        p1 = (ox + w.p1[0] * sc, oy + w.p1[1] * sc)
        p2 = (ox + w.p2[0] * sc, oy + w.p2[1] * sc)
        quad = _wall_quad(p1, p2, half_t)
        if quad is not None:
            w_dr.polygon(quad, fill=1)
        # Круглые стыки на концах стен исключают микрощели в углах и на дугах.
        r_cap = half_t
        for px, py in (p1, p2):
            w_dr.ellipse((px - r_cap, py - r_cap, px + r_cap, py + r_cap), fill=1)

    wall_mask = np.asarray(wall_img, dtype=np.uint8) > 0
    label[wall_mask] = 1
    room_ids[wall_mask] = 0

    # 3. Колонны (класс 1) строго внутри помещений, если не дробят комнату и не съедают > 4% площади.
    if plan.columns:
        col_img = Image.new("L", (W, H), 0)
        c_dr = ImageDraw.Draw(col_img)
        room_px_counts = {}
        for c in plan.columns:
            rid = c.room_id
            if rid not in room_px_counts:
                room_px_counts[rid] = int((room_ids == rid).sum())
            r_area = room_px_counts[rid]
            if r_area < 400:
                continue
            cx = ox + c.cx * sc
            cy = oy + c.cy * sc
            hw = max(1.5, 0.5 * c.w * sc)
            hh = max(1.5, 0.5 * c.h * sc)
            # Проверяем отступ от стен и границ (минимум 3 px внутри своего помещения).
            ix0, iy0 = int(math.floor(cx - hw - 3)), int(math.floor(cy - hh - 3))
            ix1, iy1 = int(math.ceil(cx + hw + 3)), int(math.ceil(cy + hh + 3))
            if ix0 < 1 or iy0 < 1 or ix1 >= W - 1 or iy1 >= H - 1:
                continue
            patch = room_ids[iy0:iy1 + 1, ix0:ix1 + 1]
            if not np.all(patch == rid):
                continue
            if c.shape == "circle":
                c_dr.ellipse((cx - hw, cy - hh, cx + hw, cy + hh), fill=1)
            else:
                c_dr.rectangle((cx - hw, cy - hh, cx + hw, cy + hh), fill=1)
        col_mask = np.asarray(col_img, dtype=np.uint8) > 0
        label[col_mask] = 1
        room_ids[col_mask] = 0

    # 4. Проемы / двери (класс 2): заменяем стену (класс 1) по всей ее толщине.
    if plan.openings:
        op_img = Image.new("L", (W, H), 0)
        o_dr = ImageDraw.Draw(op_img)
        for op in plan.openings:
            t_px = opening_px_thickness(op, sc, placement.min_ext_px, placement.min_int_px)
            # Делаем глубину чуть больше толщины стены (+2 px), а маску ограничиваем классом 1.
            half_d = 0.5 * t_px + 1.5
            p1 = (ox + op.p1[0] * sc, oy + op.p1[1] * sc)
            p2 = (ox + op.p2[0] * sc, oy + op.p2[1] * sc)
            quad = _wall_quad(p1, p2, half_d)
            if quad is not None:
                o_dr.polygon(quad, fill=1)
        op_mask = (np.asarray(op_img, dtype=np.uint8) > 0) & (label == 1)
        label[op_mask] = 2
        room_ids[op_mask] = 0

    return label, room_ids


def warp_with_labels(rgb_img, label_u8, room_ids_i32, out_size, transform_mode, coeffs, bg_rgb=(255, 255, 255)):
    """Применяет одинаковое геометрическое преобразование к RGB (BICUBIC) и разметке (NEAREST)."""
    rgb_out = rgb_img.transform(
        out_size, transform_mode, coeffs,
        resample=Image.Resampling.BICUBIC, fillcolor=bg_rgb,
    )
    lbl_pil = Image.fromarray(label_u8, mode="L")
    lbl_out = lbl_pil.transform(
        out_size, transform_mode, coeffs,
        resample=Image.Resampling.NEAREST, fillcolor=0,
    )
    rid_pil = Image.fromarray(room_ids_i32.astype(np.int32), mode="I")
    rid_out = rid_pil.transform(
        out_size, transform_mode, coeffs,
        resample=Image.Resampling.NEAREST, fillcolor=0,
    )
    return rgb_out, np.asarray(lbl_out, dtype=np.uint8).copy(), np.asarray(rid_out, dtype=np.int32).copy()


def _repair_post_warp_leaks(label, room_ids):
    """Устраняет редкие 1-пиксельные утечки после перспективного NEAREST-искажения."""
    # Синхронизация: room_ids > 0 только там, где label == 3.
    room_ids[label != 3] = 0
    label[(label == 3) & (room_ids == 0)] = 1

    # 1. Ни один пиксель помещения (3) не должен касаться фона (0) по 8-связности.
    pad_lbl = np.pad(label, 1, mode="edge")
    touches_zero = np.zeros_like(label, dtype=bool)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            touches_zero |= (pad_lbl[1 + dy:1 + dy + label.shape[0], 1 + dx:1 + dx + label.shape[1]] == 0)
    leak0 = (label == 3) & touches_zero
    if np.any(leak0):
        label[leak0] = 1
        room_ids[leak0] = 0

    # 2. Два разных помещения (разные room_id > 0) не должны касаться по 8-связности.
    pad_rid = np.pad(room_ids, 1, mode="constant", constant_values=0)
    H, W = room_ids.shape
    touches_other = np.zeros((H, W), dtype=bool)
    cur_pos = room_ids > 0
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            nbr = pad_rid[1 + dy:1 + dy + H, 1 + dx:1 + dx + W]
            # Отмечаем пиксели с большим id, чтобы стена в 1 px разделяла две комнаты.
            touches_other |= cur_pos & (nbr > 0) & (nbr != room_ids) & (room_ids > nbr)
    if np.any(touches_other):
        label[touches_other] = 1
        room_ids[touches_other] = 0

    return label, room_ids


def _scanline_runs_components(mask_bool, connectivity=4):
    """Быстрый поиск связных компонент через интервалы строк (в ~15 раз быстрее BFS)."""
    h, w = mask_bool.shape
    if not np.any(mask_bool):
        return [], np.zeros((h, w), dtype=np.int32)

    # Находим начала и концы всех горизонтальных отрезков единиц за один проход NumPy.
    padded = np.zeros((h, w + 2), dtype=np.int8)
    padded[:, 1:w + 1] = mask_bool
    diff = np.diff(padded, axis=1)
    starts_y, starts_x = np.nonzero(diff == 1)
    _, ends_x = np.nonzero(diff == -1)

    n_runs = len(starts_y)
    if n_runs == 0:
        return [], np.zeros((h, w), dtype=np.int32)

    sy_list = starts_y.tolist()
    sx_list = starts_x.tolist()
    ex_list = ends_x.tolist()

    # Группируем индексы отрезков по строкам.
    row_runs = [[] for _ in range(h)]
    for idx in range(n_runs):
        row_runs[sy_list[idx]].append(idx)

    parent = list(range(n_runs))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    pad_conn = 1 if connectivity == 8 else 0
    for y in range(1, h):
        cur = row_runs[y]
        prv = row_runs[y - 1]
        if not cur or not prv:
            continue
        i = 0
        j = 0
        nc = len(cur)
        npv = len(prv)
        while i < nc and j < npv:
            rc = cur[i]
            rp = prv[j]
            c0, c1 = sx_list[rc], ex_list[rc]
            p0, p1 = sx_list[rp], ex_list[rp]
            if c0 < p1 + pad_conn and p0 < c1 + pad_conn:
                union(rc, rp)
            if c1 < p1:
                i += 1
            else:
                j += 1

    # Собираем компоненты: root -> [(y, x0, x1), ...] и площадь.
    groups = {}
    for idx in range(n_runs):
        r = find(idx)
        g = groups.get(r)
        if g is None:
            groups[r] = [idx]
        else:
            g.append(idx)

    comp_map = np.zeros((h, w), dtype=np.int32)
    comps = []
    for cid, idxs in enumerate(groups.values(), start=1):
        area = 0
        for idx in idxs:
            y = sy_list[idx]
            x0 = sx_list[idx]
            x1 = ex_list[idx]
            comp_map[y, x0:x1] = cid
            area += x1 - x0
        comps.append((cid, area))
    return comps, comp_map


def connected_components_class3(label_u8, connectivity=8):
    """Выделяет все связные области класса 3 на всей маске разметки."""
    comps, comp_map = _scanline_runs_components(label_u8 == 3, connectivity=connectivity)
    return comp_map, len(comps)


def _trace_outer_contour(mask_bool, ox, oy):
    """Обходит точный внешний контур связной области по граням пикселей (crack-code)."""
    h, w = mask_bool.shape
    # Дополняем нулями по 1 px вокруг, чтобы не проверять границы.
    m = np.zeros((h + 2, w + 2), dtype=bool)
    m[1:h + 1, 1:w + 1] = mask_bool

    # Находим самую верхнюю-левую точку области; ее верхняя грань точно на внешнем контуре.
    ys, xs = np.nonzero(m)
    if len(ys) == 0:
        return []
    sy, sx = int(ys[0]), int(xs[0])

    # Направления движения по сетке вершин пикселей (координаты углов в m: 0..w+2, 0..h+2):
    # 0: вправо (+1, 0), 1: вниз (0, +1), 2: влево (-1, 0), 3: вверх (0, -1)
    # Внутренность (пиксель m==True) всегда СПРАВА по ходу движения.
    DIRS = ((1, 0), (0, 1), (-1, 0), (0, -1))

    def cell_filled(vx, vy, d):
        # Пиксель, примыкающий СПРАВА к ребру из (vx, vy) в направлении d.
        if d == 0:
            return m[vy, vx]
        if d == 1:
            return m[vy, vx - 1]
        if d == 2:
            return m[vy - 1, vx - 1]
        return m[vy - 1, vx]

    def cell_left(vx, vy, d):
        # Пиксель, примыкающий СЛЕВА к ребру из (vx, vy) в направлении d.
        if d == 0:
            return m[vy - 1, vx]
        if d == 1:
            return m[vy, vx]
        if d == 2:
            return m[vy, vx - 1]
        return m[vy - 1, vx - 1]

    start_v = (sx, sy)
    start_d = 0
    vx, vy = start_v
    d = start_d

    # Копим только углы (точки смены направления) + направление ребра для микросдвига внутрь.
    raw_verts = []
    max_steps = 4 * int(m.sum()) + 16
    for _ in range(max_steps):
        dx, dy = DIRS[d]
        nx, ny = vx + dx, vy + dy
        # В новой вершине выбираем поворот: сначала налево (обход выпуклого угла),
        # затем прямо, затем направо (вогнутый угол), затем назад.
        # Так как внутренность справа, проверяем доступные грани с m справа и ~m слева.
        chosen_d = None
        for turn in (-1, 0, 1, 2):
            nd = (d + turn) & 3
            if cell_filled(nx, ny, nd) and not cell_left(nx, ny, nd):
                chosen_d = nd
                break
        if chosen_d is None:
            break
        if chosen_d != d:
            # Микросдвиг внутрь на 0.08 px: нижние/правые границы становятся x-0.08,
            # чтобы и Pillow ImageDraw.polygon, и тест центров пикселей (x+0.5, y+0.5)
            # давали IoU ~ 0.99-1.00 даже на маленьких комнатах.
            # Внутренние нормали для d (до поворота) и chosen_d (после поворота):
            n_in = ((0, 1), (-1, 0), (0, -1), (1, 0))
            ix = n_in[d][0] + n_in[chosen_d][0]
            iy = n_in[d][1] + n_in[chosen_d][1]
            # В координатах исходной картинки (вычитаем 1 из-за pad).
            px = (nx - 1) + ox + 0.08 * ix
            py = (ny - 1) + oy + 0.08 * iy
            raw_verts.append((px, py))
        vx, vy = nx, ny
        d = chosen_d
        if (vx, vy) == start_v and d == start_d:
            break

    return raw_verts


def _rdp_simplify_closed(pts, eps):
    """Упрощение замкнутого полигона алгоритмом Дугласа-Пекера."""
    if len(pts) <= 4:
        return pts

    def rdp_open(arr):
        if len(arr) <= 2:
            return arr
        ax, ay = arr[0]
        bx, by = arr[-1]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        max_d = -1.0
        idx = 0
        for i in range(1, len(arr) - 1):
            px, py = arr[i]
            if l2 < 1e-12:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > max_d:
                max_d = d
                idx = i
        if max_d > eps:
            left = rdp_open(arr[:idx + 1])
            right = rdp_open(arr[idx:])
            return left[:-1] + right
        return [arr[0], arr[-1]]

    # Ищем самую дальнюю от pts[0] вершину, чтобы разрезать цикл в двух крайних точках.
    x0, y0 = pts[0]
    far_i = max(range(1, len(pts)), key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2)
    h1 = rdp_open(pts[:far_i + 1])
    h2 = rdp_open(pts[far_i:] + [pts[0]])
    res = h1[:-1] + h2[:-1]
    if len(res) < 3:
        return pts[:3]
    return res


def rasterize_poly(poly, W, H):
    """Растеризует полигон через Pillow в булеву маску (H, W) для проверки IoU."""
    im = Image.new("L", (W, H), 0)
    if len(poly) >= 3:
        ImageDraw.Draw(im).polygon([(p[0], p[1]) for p in poly], fill=1)
    return np.asarray(im, dtype=np.uint8) > 0


def _bboxes_for_ids(room_ids):
    """Вычисляет ограничивающие прямоугольники для всех положительных room_id за один проход."""
    H, W = room_ids.shape
    max_id = int(room_ids.max())
    if max_id <= 0:
        return {}
    # Строим bbox по осям X и Y через быстрые проекции.
    ys, xs = np.nonzero(room_ids > 0)
    vals = room_ids[ys, xs]
    # np.minimum.at / maximum.at работают в C.
    y0 = np.full(max_id + 1, H, dtype=np.int32)
    y1 = np.full(max_id + 1, -1, dtype=np.int32)
    x0 = np.full(max_id + 1, W, dtype=np.int32)
    x1 = np.full(max_id + 1, -1, dtype=np.int32)
    np.minimum.at(y0, vals, ys)
    np.maximum.at(y1, vals, ys)
    np.minimum.at(x0, vals, xs)
    np.maximum.at(x1, vals, xs)
    out = {}
    for rid in np.nonzero(y1 >= 0)[0].tolist():
        out[rid] = (int(x0[rid]), int(y0[rid]), int(x1[rid]) + 1, int(y1[rid]) + 1)
    return out


def finalize_and_extract_rooms(plan, label_u8, room_ids_i32, effective_px_per_m, pre_warp_counts=None):
    """Чистит артефакты искажения и извлекает точные полигоны помещений (IoU >= 0.9)."""
    label, room_ids = _repair_post_warp_leaks(label_u8, room_ids_i32)
    H, W = label.shape
    rooms_by_id = {r.id: r for r in plan.rooms}

    bboxes = _bboxes_for_ids(room_ids)
    rooms_json = []

    for rid, (x0, y0, x1, y1) in bboxes.items():
        sub_mask = (room_ids[y0:y1, x0:x1] == rid)
        comps, comp_map = _scanline_runs_components(sub_mask, connectivity=4)

        # Если 4-компонент больше одной, разрываем возможные диагональные касания (чтобы c4 == c8).
        if len(comps) > 1:
            sh, sw = comp_map.shape
            pad_c = np.pad(comp_map, 1, mode="constant", constant_values=0)
            diag_touch = np.zeros((sh, sw), dtype=bool)
            pos_c = comp_map > 0
            for dy, dx in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
                nbr = pad_c[1 + dy:1 + dy + sh, 1 + dx:1 + dx + sw]
                diag_touch |= pos_c & (nbr > 0) & (nbr != comp_map) & (comp_map > nbr)
            if np.any(diag_touch):
                label[y0:y1, x0:x1][diag_touch] = 1
                room_ids[y0:y1, x0:x1][diag_touch] = 0
                sub_mask = (room_ids[y0:y1, x0:x1] == rid)
                comps, comp_map = _scanline_runs_components(sub_mask, connectivity=4)

        for cid, n_px in comps:
            cmask = sub_mask if len(comps) == 1 else (comp_map == cid)
            if n_px < 18:
                label[y0:y1, x0:x1][cmask] = 1
                room_ids[y0:y1, x0:x1][cmask] = 0
                continue

            raw_poly = _trace_outer_contour(cmask, x0, y0)
            if len(raw_poly) < 3:
                label[y0:y1, x0:x1][cmask] = 1
                room_ids[y0:y1, x0:x1][cmask] = 0
                continue

            best_poly = None
            bw_sub = x1 - x0
            bh_sub = y1 - y0
            for eps in (0.75, 0.35, 0.0):
                cand = _rdp_simplify_closed(raw_poly, eps) if eps > 0 else raw_poly
                cand_round = [
                    [round(max(0.0, min(W - 0.05, p[0])), 1), round(max(0.0, min(H - 0.05, p[1])), 1)]
                    for p in cand
                ]
                if len(cand_round) < 3:
                    continue
                local_poly = [(p[0] - x0, p[1] - y0) for p in cand_round]
                rmask = rasterize_poly(local_poly, bw_sub, bh_sub)
                inter = int(np.logical_and(cmask, rmask).sum())
                union = int(np.logical_or(cmask, rmask).sum())
                iou = inter / max(1, union)
                if iou >= 0.93 or eps == 0.0:
                    best_poly = cand_round
                    break

            if best_poly is None:
                label[y0:y1, x0:x1][cmask] = 1
                room_ids[y0:y1, x0:x1][cmask] = 0
                continue

            r_obj = rooms_by_id.get(rid)
            if r_obj is not None and pre_warp_counts and pre_warp_counts.get(rid, 0) > 0:
                frac = min(1.0, n_px / float(pre_warp_counts[rid]))
                area_m2 = r_obj.area_m2 * frac if len(comps) > 1 or frac < 0.85 else r_obj.area_m2
            else:
                area_m2 = n_px / max(1.0, effective_px_per_m * effective_px_per_m)

            rooms_json.append({
                "poly": best_poly,
                "areaM2": round(float(area_m2), 2),
            })

    label, room_ids = _repair_post_warp_leaks(label, room_ids)
    return label, rooms_json
