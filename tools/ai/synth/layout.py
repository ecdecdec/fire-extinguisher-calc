# Процедурный генератор геометрии зданий в метрах для синтетических планов.

from dataclasses import dataclass, field
import math
from collections import defaultdict, deque

from . import fonts


@dataclass
class Room:
    id: int
    poly: list  # список (x, y) в метрах, обход против часовой стрелки
    kind: str   # office, corridor, lobby, hall, stair, toilet, cubicle, lift, storage
    area_m2: float
    name: str = ""
    number: str = ""
    zone_id: int = 0
    label_pt: tuple = (0.0, 0.0)
    inscribed_r: float = 1.0
    building_id: int = 0
    is_curved: bool = False


@dataclass
class Wall:
    p1: tuple
    p2: tuple
    thick: float
    is_ext: bool
    room_a: int
    room_b: int  # 0 для наружной стены
    is_curved: bool = False
    thin: float = 0.0  # если больше 0: перегородка одной линией такой ширины в px листа
    dashed: bool = False  # тонкая перегородка рисуется пунктиром (разметка остаётся сплошной)


@dataclass
class Opening:
    p1: tuple
    p2: tuple
    thick: float
    nx: float
    ny: float
    kind: str  # single, double, sliding, arch, wide, exit
    width_m: float
    swing_dir: int = 1
    swing_side: int = 1
    is_ext: bool = False
    room_a: int = 0
    room_b: int = 0


@dataclass
class Window:
    p1: tuple
    p2: tuple
    thick: float
    nx: float
    ny: float
    width_m: float
    style: str = "triple"  # triple, double, gap


@dataclass
class Column:
    cx: float
    cy: float
    w: float
    h: float
    shape: str = "rect"  # rect, circle
    angle: float = 0.0
    room_id: int = 0


@dataclass
class Stair:
    room_id: int
    poly: list
    cx: float
    cy: float
    w: float
    h: float
    angle: float = 0.0
    flights: int = 2
    treads: int = 10
    direction: int = 1


@dataclass
class FireSign:
    kind: str  # ext, hydrant, button, phone, elec, exit, here, aid
    x: float
    y: float
    angle: float = 0.0
    room_id: int = 0


@dataclass
class FloorPlan:
    rooms: list = field(default_factory=list)
    walls: list = field(default_factory=list)
    openings: list = field(default_factory=list)
    windows: list = field(default_factory=list)
    columns: list = field(default_factory=list)
    stairs: list = field(default_factory=list)
    evac_paths: list = field(default_factory=list)
    signs: list = field(default_factory=list)
    bbox: tuple = (0.0, 0.0, 10.0, 10.0)
    layout_type: str = "bsp"
    tags: list = field(default_factory=list)
    t_ext: float = 0.35
    t_int: float = 0.16
    building_count: int = 1
    building_bboxes: list = field(default_factory=list)


# --- Геометрические примитивы ---

def poly_signed_area(poly):
    n = len(poly)
    if n < 3:
        return 0.0
    s = 0.0
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return 0.5 * s


def ensure_ccw(poly):
    if poly_signed_area(poly) < 0:
        return list(reversed(poly))
    return list(poly)


def poly_bbox(poly):
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    return (min(xs), min(ys), max(xs), max(ys))


def point_in_poly(px, py, poly):
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > py) != (yj > py)):
            xint = (xj - xi) * (py - yi) / (yj - yi + 1e-18) + xi
            if px < xint:
                inside = not inside
        j = i
    return inside


def dist_point_to_seg(px, py, ax, ay, bx, by):
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def min_dist_to_poly_edges(px, py, poly):
    best = 1e9
    n = len(poly)
    for i in range(n):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % n]
        d = dist_point_to_seg(px, py, ax, ay, bx, by)
        if d < best:
            best = d
    return best


def compute_label_point(poly):
    """Точка внутри полигона с наибольшим отступом от границ."""
    x0, y0, x1, y1 = poly_bbox(poly)
    w = x1 - x0
    h = y1 - y0
    if w < 1e-4 or h < 1e-4:
        return (0.5 * (x0 + x1), 0.5 * (y0 + y1)), 0.0

    # Сначала проверяем центр тяжести полигона.
    cx = sum(p[0] for p in poly) / len(poly)
    cy = sum(p[1] for p in poly) / len(poly)
    best_pt = (0.5 * (x0 + x1), 0.5 * (y0 + y1))
    best_d = -1.0

    candidates = [(cx, cy), best_pt]
    steps = 7
    for iy in range(steps):
        py = y0 + (iy + 0.5) * h / steps
        for ix in range(steps):
            px = x0 + (ix + 0.5) * w / steps
            candidates.append((px, py))

    for px, py in candidates:
        if point_in_poly(px, py, poly):
            d = min_dist_to_poly_edges(px, py, poly)
            if d > best_d:
                best_d = d
                best_pt = (px, py)

    if best_d < 0:
        best_d = 0.1 * min(w, h)
    return best_pt, max(0.0, best_d)


def rect_poly(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def clean_poly(poly, eps=1e-4):
    """Удаляет дубликаты подряд и коллинеарные вершины."""
    pts = []
    for p in poly:
        if not pts or math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) > eps:
            pts.append((float(p[0]), float(p[1])))
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= eps:
        pts.pop()
    if len(pts) < 3:
        return pts
    out = []
    n = len(pts)
    for i in range(n):
        a = pts[(i - 1) % n]
        b = pts[i]
        c = pts[(i + 1) % n]
        abx, aby = b[0] - a[0], b[1] - a[1]
        bcx, bcy = c[0] - b[0], c[1] - b[1]
        lab = math.hypot(abx, aby)
        lbc = math.hypot(bcx, bcy)
        if lab < eps or lbc < eps:
            continue
        cross = abs(abx * bcy - aby * bcx) / (lab * lbc)
        dot = (abx * bcx + aby * bcy) / (lab * lbc)
        if cross < 1e-4 and dot > 0:
            continue
        out.append(b)
    return ensure_ccw(out) if len(out) >= 3 else ensure_ccw(pts)


def arc_points(cx, cy, r, a0, a1, n_seg):
    pts = []
    for i in range(n_seg + 1):
        a = a0 + (a1 - a0) * i / n_seg
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def sector_ring_poly(cx, cy, r_in, r_out, a0, a1, n_seg=10):
    """Полигон кольцевого сектора (r_in..r_out, a0..a1) против часовой стрелки."""
    outer = arc_points(cx, cy, r_out, a0, a1, n_seg)
    if r_in <= 1e-4:
        return ensure_ccw([(cx, cy)] + outer)
    inner = list(reversed(arc_points(cx, cy, r_in, a0, a1, n_seg)))
    return ensure_ccw(outer + inner)


def transform_poly(poly, angle_rad=0.0, tx=0.0, ty=0.0, flip_x=False, flip_y=False):
    ca = math.cos(angle_rad)
    sa = math.sin(angle_rad)
    out = []
    for x, y in poly:
        if flip_x:
            x = -x
        if flip_y:
            y = -y
        rx = x * ca - y * sa + tx
        ry = x * sa + y * ca + ty
        out.append((rx, ry))
    return ensure_ccw(out)


def _merge_rects_to_poly(r1, r2):
    """Объединяет два примыкающих прямоугольника в простой полигон (L/T-форма)."""
    ax0, ay0, ax1, ay1 = r1
    bx0, by0, bx1, by1 = r2
    xs = sorted(set([ax0, ax1, bx0, bx1]))
    ys = sorted(set([ay0, ay1, by0, by1]))
    nx = len(xs) - 1
    ny = len(ys) - 1
    grid = [[False] * nx for _ in range(ny)]
    for iy in range(ny):
        ym = 0.5 * (ys[iy] + ys[iy + 1])
        for ix in range(nx):
            xm = 0.5 * (xs[ix] + xs[ix + 1])
            in1 = (ax0 <= xm <= ax1 and ay0 <= ym <= ay1)
            in2 = (bx0 <= xm <= bx1 and by0 <= ym <= by1)
            grid[iy][ix] = in1 or in2
    # Собираем направленные граничные ребра (CCW).
    edges = {}
    for iy in range(ny):
        for ix in range(nx):
            if not grid[iy][ix]:
                continue
            if iy == 0 or not grid[iy - 1][ix]:
                edges[(ix, iy)] = (ix + 1, iy)
            if ix == nx - 1 or not grid[iy][ix + 1]:
                edges[(ix + 1, iy)] = (ix + 1, iy + 1)
            if iy == ny - 1 or not grid[iy + 1][ix]:
                edges[(ix + 1, iy + 1)] = (ix, iy + 1)
            if ix == 0 or not grid[iy][ix - 1]:
                edges[(ix, iy + 1)] = (ix, iy)
    if not edges:
        return rect_poly(*r1)
    # Восстанавливаем внешний контур.
    start = min(edges.keys())
    cur = start
    pts = []
    for _ in range(len(edges) + 2):
        pts.append((xs[cur[0]], ys[cur[1]]))
        nxt = edges.get(cur)
        if nxt is None or nxt == start:
            break
        cur = nxt
    return clean_poly(pts)


# --- Построение графа стен из набора полигонов помещений ---

def build_walls_from_rooms(rooms, t_ext, t_int, snap_eps=1e-3):
    """Строит общие внутренние и наружные стены по непересекающимся полигонам."""
    # Собираем все уникальные вершины со склейкой близких точек.
    verts = []

    def get_vid(px, py):
        for idx, (vx, vy) in enumerate(verts):
            if abs(px - vx) <= snap_eps and abs(py - vy) <= snap_eps:
                return idx
        verts.append((px, py))
        return len(verts) - 1

    room_vids = []
    for r in rooms:
        vids = [get_vid(p[0], p[1]) for p in r.poly]
        # Убираем подряд идущие одинаковые вершины.
        dedup = []
        for v in vids:
            if not dedup or dedup[-1] != v:
                dedup.append(v)
        if len(dedup) >= 2 and dedup[0] == dedup[-1]:
            dedup.pop()
        room_vids.append((r, dedup))

    # Разбиваем ребра в местах T-стыков (вершины других помещений на ребре).
    tol = 2e-3
    directed = defaultdict(list)  # (u, v) -> [room]

    for r, vids in room_vids:
        n = len(vids)
        for i in range(n):
            u = vids[i]
            v = vids[(i + 1) % n]
            if u == v:
                continue
            ax, ay = verts[u]
            bx, by = verts[v]
            dx = bx - ax
            dy = by - ay
            l2 = dx * dx + dy * dy
            if l2 < 1e-8:
                continue
            seg_len = math.sqrt(l2)
            splits = []
            minx = min(ax, bx) - tol
            maxx = max(ax, bx) + tol
            miny = min(ay, by) - tol
            maxy = max(ay, by) + tol
            for vid, (px, py) in enumerate(verts):
                if vid == u or vid == v:
                    continue
                if px < minx or px > maxx or py < miny or py > maxy:
                    continue
                t = ((px - ax) * dx + (py - ay) * dy) / l2
                if t <= tol / seg_len or t >= 1.0 - tol / seg_len:
                    continue
                proj_x = ax + t * dx
                proj_y = ay + t * dy
                if math.hypot(px - proj_x, py - proj_y) <= tol:
                    splits.append((t, vid))
            if splits:
                splits.sort()
                chain = [u] + [vid for _, vid in splits] + [v]
                for k in range(len(chain) - 1):
                    if chain[k] != chain[k + 1]:
                        directed[(chain[k], chain[k + 1])].append(r)
            else:
                directed[(u, v)].append(r)

    # Классифицируем ребра: пара (u, v) + (v, u) -> внутренняя стена; одиночное -> наружная.
    walls = []
    seen = set()
    for (u, v), rlist in directed.items():
        if (u, v) in seen:
            continue
        ra = rlist[0]
        if (v, u) in directed:
            rb = directed[(v, u)][0]
            seen.add((u, v))
            seen.add((v, u))
            if ra.id == rb.id:
                continue
            curved = ra.is_curved or rb.is_curved
            thick = t_int
            if ra.kind == "cubicle" or rb.kind == "cubicle":
                thick = max(0.08, t_int * 0.65)
            walls.append(Wall(
                p1=verts[u], p2=verts[v], thick=thick,
                is_ext=False, room_a=ra.id, room_b=rb.id, is_curved=curved,
            ))
        else:
            seen.add((u, v))
            walls.append(Wall(
                p1=verts[u], p2=verts[v], thick=t_ext,
                is_ext=True, room_a=ra.id, room_b=0, is_curved=ra.is_curved,
            ))

    # Склеиваем коллинеарные смежные участки стен одной пары помещений.
    walls = _merge_collinear_walls(walls)
    return walls


def _merge_collinear_walls(walls):
    """Объединяет смежные коллинеарные отрезки стен с одинаковыми соседями."""
    groups = defaultdict(list)
    for w in walls:
        pair = (w.is_ext, min(w.room_a, w.room_b), max(w.room_a, w.room_b), round(w.thick, 3))
        groups[pair].append(w)

    merged = []
    for _, wlist in groups.items():
        if len(wlist) == 1:
            merged.append(wlist[0])
            continue
        # Итеративное слияние пар с общей вершиной и почти одинаковым углом.
        pool = list(wlist)
        changed = True
        while changed:
            changed = False
            i = 0
            while i < len(pool):
                wa = pool[i]
                ax1, ay1 = wa.p1
                ax2, ay2 = wa.p2
                la = math.hypot(ax2 - ax1, ay2 - ay1)
                if la < 1e-5:
                    pool.pop(i)
                    continue
                dax, day = (ax2 - ax1) / la, (ay2 - ay1) / la
                found_j = -1
                new_seg = None
                for j in range(i + 1, len(pool)):
                    wb = pool[j]
                    bx1, by1 = wb.p1
                    bx2, by2 = wb.p2
                    lb = math.hypot(bx2 - bx1, by2 - by1)
                    if lb < 1e-5:
                        continue
                    dbx, dby = (bx2 - bx1) / lb, (by2 - by1) / lb
                    # Угол между отрезками < 1 градуса.
                    if abs(dax * dby - day * dbx) > 0.015:
                        continue
                    # Проверяем совпадение концов.
                    eps = 2e-3
                    if math.hypot(ax2 - bx1, ay2 - by1) < eps and (dax * dbx + day * dby) > 0.99:
                        new_seg = (wa.p1, wb.p2)
                    elif math.hypot(bx2 - ax1, by2 - ay1) < eps and (dax * dbx + day * dby) > 0.99:
                        new_seg = (wb.p1, wa.p2)
                    elif math.hypot(ax2 - bx2, ay2 - by2) < eps and (dax * dbx + day * dby) < -0.99:
                        new_seg = (wa.p1, wb.p1)
                    elif math.hypot(ax1 - bx1, ay1 - by1) < eps and (dax * dbx + day * dby) < -0.99:
                        new_seg = (wa.p2, wb.p2)
                    if new_seg is not None:
                        found_j = j
                        break
                if found_j >= 0:
                    wa.p1, wa.p2 = new_seg
                    pool.pop(found_j)
                    changed = True
                else:
                    i += 1
        merged.extend(pool)
    return merged


# --- Расстановка дверей, окон, колонн, лестниц, маршрутов эвакуации ---

def _wall_length(w):
    return math.hypot(w.p2[0] - w.p1[0], w.p2[1] - w.p1[1])


def _wall_normal(w):
    dx = w.p2[0] - w.p1[0]
    dy = w.p2[1] - w.p1[1]
    l = math.hypot(dx, dy) + 1e-12
    # Для CCW полигона room_a слева, значит (-dy/l, dx/l) смотрит внутрь room_a.
    return (-dy / l, dx / l)


def _make_opening_on_wall(rng, w, rooms_by_id, t_pos, width_m, op_kind):
    ax, ay = w.p1
    bx, by = w.p2
    l = math.hypot(bx - ax, by - ay) + 1e-12
    tx, ty = (bx - ax) / l, (by - ay) / l
    nx, ny = -ty, tx
    cx = ax + t_pos * (bx - ax)
    cy = ay + t_pos * (by - ay)
    hw = 0.5 * width_m
    p1 = (cx - tx * hw, cy - ty * hw)
    p2 = (cx + tx * hw, cy + ty * hw)

    # Выбираем сторону открывания внутрь более крупного (или не коридорного) помещения.
    ra = rooms_by_id.get(w.room_a)
    rb = rooms_by_id.get(w.room_b)
    if w.is_ext:
        # Наружная эвакуационная дверь чаще открывается наружу (от room_a).
        swing_side = -1 if rng.random() < 0.7 else 1
    elif ra and rb:
        if ra.kind == "corridor" and rb.kind != "corridor":
            swing_side = -1 if rng.random() < 0.75 else 1
        elif rb.kind == "corridor" and ra.kind != "corridor":
            swing_side = 1 if rng.random() < 0.75 else -1
        else:
            swing_side = 1 if rng.random() < 0.5 else -1
    else:
        swing_side = 1
    swing_dir = 1 if rng.random() < 0.5 else -1
    return Opening(
        p1=p1, p2=p2, thick=w.thick, nx=nx, ny=ny,
        kind=op_kind, width_m=width_m,
        swing_dir=swing_dir, swing_side=swing_side,
        is_ext=w.is_ext, room_a=w.room_a, room_b=w.room_b,
    )


def place_openings_and_windows(rng, rooms, walls, t_ext, t_int):
    """Расставляет двери, проемы и окна, гарантируя связность графа помещений."""
    rooms_by_id = {r.id: r for r in rooms}
    openings = []
    windows = []
    used_intervals = defaultdict(list)  # wall_idx -> [(s0, s1)] в метрах от p1

    def can_fit(wi, center_s, width_m, margin):
        l = _wall_length(walls[wi])
        s0 = center_s - 0.5 * width_m
        s1 = center_s + 0.5 * width_m
        if s0 < margin or s1 > l - margin:
            return False
        for u0, u1 in used_intervals[wi]:
            if s0 < u1 + 0.25 and s1 > u0 - 0.25:
                return False
        return True

    def try_place_opening(wi, op_kind, width_m, prefer_center=False):
        w = walls[wi]
        l = _wall_length(w)
        margin = max(0.24, 0.75 * max(w.thick, t_int))
        max_w = l - 2.0 * margin
        if max_w < 0.55:
            return False
        w_actual = min(width_m, max_w)
        if w_actual < 0.55:
            return False
        if prefer_center or max_w - w_actual < 0.4:
            candidates = [0.5 * l]
        else:
            lo = margin + 0.5 * w_actual
            hi = l - margin - 0.5 * w_actual
            candidates = [
                rng.uniform(lo, hi),
                0.5 * l,
                lo + 0.2 * (hi - lo),
                hi - 0.2 * (hi - lo),
            ]
        for cs in candidates:
            if can_fit(wi, cs, w_actual, margin):
                t_pos = cs / l
                op = _make_opening_on_wall(rng, w, rooms_by_id, t_pos, w_actual, op_kind)
                openings.append(op)
                used_intervals[wi].append((cs - 0.5 * w_actual, cs + 0.5 * w_actual))
                return True
        return False

    # Карта смежности: (id_a, id_b) -> список индексов стен (сортируем по длине убыв.).
    pair_walls = defaultdict(list)
    ext_walls_by_room = defaultdict(list)
    for wi, w in enumerate(walls):
        if w.is_ext:
            ext_walls_by_room[w.room_a].append(wi)
        else:
            key = (min(w.room_a, w.room_b), max(w.room_a, w.room_b))
            pair_walls[key].append(wi)

    for key in pair_walls:
        pair_walls[key].sort(key=lambda idx: -_wall_length(walls[idx]))

    # Приоритет ребер для связного дерева: сначала коридор-коридор, коридор-зал,
    # коридор-комната, санузел-кабинка, потом комната-комната.
    def edge_priority(ra, rb, max_len):
        ka, kb = ra.kind, rb.kind
        pair_k = {ka, kb}
        if ka == "corridor" and kb == "corridor":
            return 0
        if "corridor" in pair_k and ("lobby" in pair_k or "hall" in pair_k):
            return 1
        if "lobby" in pair_k and "hall" in pair_k:
            return 2
        if "corridor" in pair_k or "lobby" in pair_k:
            return 3
        if pair_k == {"toilet", "cubicle"}:
            return 4
        if "hall" in pair_k:
            return 5
        if "cubicle" in pair_k or "lift" in pair_k:
            return 9
        return 6

    def pick_door_spec(ra, rb, max_len):
        ka, kb = ra.kind, rb.kind
        pair_k = {ka, kb}
        if ka == "corridor" and kb == "corridor":
            # Разделение коридора широким проемом, аркой или двойной дверью.
            choice = rng.random()
            if choice < 0.45:
                return "wide", min(max_len - 0.5, rng.uniform(1.6, 2.8)), True
            if choice < 0.75:
                return "arch", min(max_len - 0.5, rng.uniform(1.4, 2.4)), True
            return "double", rng.uniform(1.3, 1.7), True
        if "hall" in pair_k and ("corridor" in pair_k or "lobby" in pair_k):
            choice = rng.random()
            if choice < 0.35:
                return "wide", rng.uniform(2.0, 3.6), True
            if choice < 0.65:
                return "double", rng.uniform(1.4, 1.8), False
            return "arch", rng.uniform(1.6, 2.6), True
        if "cubicle" in pair_k:
            return "single", rng.uniform(0.65, 0.78), True
        if "lift" in pair_k:
            return "sliding", rng.uniform(0.85, 1.15), True
        if "stair" in pair_k:
            if rng.random() < 0.35 and max_len > 2.2:
                return "double", rng.uniform(1.25, 1.5), False
            return "single", rng.uniform(0.9, 1.15), False
        # Обычные комнаты.
        r = rng.random()
        if r < 0.68:
            return "single", rng.uniform(0.8, 1.0), False
        if r < 0.80:
            return "double", rng.uniform(1.25, 1.55), False
        if r < 0.90:
            return "sliding", rng.uniform(0.9, 1.35), False
        return "arch", rng.uniform(1.0, 1.6), False

    # Сортируем все ребра графа и строим остовное дерево (Kruskal) для каждого корпуса.
    parent = {r.id: r.id for r in rooms}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        pa, pb = find(a), find(b)
        if pa != pb:
            parent[pa] = pb
            return True
        return False

    all_edges = []
    for (ida, idb), wlist in pair_walls.items():
        ra, rb = rooms_by_id[ida], rooms_by_id[idb]
        max_l = _wall_length(walls[wlist[0]])
        prio = edge_priority(ra, rb, max_l)
        all_edges.append((prio, rng.random(), ida, idb, wlist))
    all_edges.sort()

    connected_pairs = set()
    # Сначала обязательно соединяем смежные участки одного коридора (кольцо / L / T).
    for prio, _, ida, idb, wlist in all_edges:
        if prio == 0:
            ra, rb = rooms_by_id[ida], rooms_by_id[idb]
            kind, w_m, center = pick_door_spec(ra, rb, _wall_length(walls[wlist[0]]))
            for wi in wlist:
                if try_place_opening(wi, kind, w_m, prefer_center=center):
                    union(ida, idb)
                    connected_pairs.add((ida, idb))
                    break

    # Основное остовное дерево.
    for prio, _, ida, idb, wlist in all_edges:
        if (ida, idb) in connected_pairs:
            continue
        if find(ida) == find(idb):
            continue
        ra, rb = rooms_by_id[ida], rooms_by_id[idb]
        kind, w_m, center = pick_door_spec(ra, rb, _wall_length(walls[wlist[0]]))
        placed = False
        for wi in wlist:
            if try_place_opening(wi, kind, w_m, prefer_center=center):
                placed = True
                break
        if not placed:
            # Пробуем узкую дверь как запасной вариант.
            for wi in wlist:
                if try_place_opening(wi, "single", 0.72, prefer_center=True):
                    placed = True
                    break
        if placed:
            union(ida, idb)
            connected_pairs.add((ida, idb))

    # Дополнительные проемы (второй выход из зала, сквозные проходы, лишние двери).
    for prio, _, ida, idb, wlist in all_edges:
        if (ida, idb) in connected_pairs:
            continue
        ra, rb = rooms_by_id[ida], rooms_by_id[idb]
        if "cubicle" in (ra.kind, rb.kind) or "lift" in (ra.kind, rb.kind):
            continue
        prob = 0.0
        if "hall" in (ra.kind, rb.kind) and ("corridor" in (ra.kind, rb.kind) or "lobby" in (ra.kind, rb.kind)):
            prob = 0.55
        elif "stair" in (ra.kind, rb.kind) and "corridor" in (ra.kind, rb.kind):
            prob = 0.50
        elif "corridor" in (ra.kind, rb.kind) or "lobby" in (ra.kind, rb.kind):
            prob = 0.14
        elif ra.area_m2 > 25 and rb.area_m2 > 25:
            prob = 0.15
        if rng.random() < prob:
            kind, w_m, center = pick_door_spec(ra, rb, _wall_length(walls[wlist[0]]))
            for wi in wlist:
                if try_place_opening(wi, kind, w_m, prefer_center=center):
                    connected_pairs.add((ida, idb))
                    break

    # Наружные входы / эвакуационные выходы (1-4 на здание).
    exit_candidates = []
    for r in rooms:
        wlist = ext_walls_by_room.get(r.id, [])
        if not wlist:
            continue
        wlist_sorted = sorted(wlist, key=lambda idx: -_wall_length(walls[idx]))
        if r.kind in ("lobby", "corridor", "stair", "hall"):
            prio = {"lobby": 0, "corridor": 1, "stair": 2, "hall": 3}[r.kind]
            exit_candidates.append((prio, rng.random(), r, wlist_sorted))
        elif r.kind == "office" and r.area_m2 > 14:
            exit_candidates.append((5, rng.random(), r, wlist_sorted))
    exit_candidates.sort()

    target_exits = min(len(exit_candidates), rng.randint(1, 3))
    if len(rooms) > 20:
        target_exits = min(len(exit_candidates), rng.randint(2, 4))
    placed_exits = 0
    for _, _, r, wlist_sorted in exit_candidates:
        if placed_exits >= target_exits:
            break
        w_m = rng.uniform(1.3, 1.9) if r.kind in ("lobby", "hall") else rng.uniform(0.95, 1.35)
        for wi in wlist_sorted:
            if try_place_opening(wi, "exit", w_m, prefer_center=True):
                placed_exits += 1
                break

    # Окна по наружным стенам (класс 1 в разметке).
    win_style = rng.choice(["triple", "double", "gap"])
    for r in rooms:
        if r.kind in ("lift", "cubicle"):
            continue
        if r.kind == "storage" and rng.random() < 0.65:
            continue
        if r.kind == "toilet" and rng.random() < 0.55:
            continue
        for wi in ext_walls_by_room.get(r.id, []):
            w = walls[wi]
            l = _wall_length(w)
            margin = max(0.55, 1.2 * t_ext)
            if l < 1.8:
                continue
            # Количество окон зависит от длины стены.
            win_w = rng.uniform(1.1, 2.0) if l > 3.2 else min(1.3, l - 2.0 * margin)
            if win_w < 0.65:
                continue
            pitch = win_w + rng.uniform(1.0, 2.2)
            count = max(1, int((l - 2.0 * margin + 0.5) / pitch))
            count = min(count, 6)
            step = (l - 2.0 * margin) / count
            for k in range(count):
                cs = margin + (k + 0.5) * step
                if not can_fit(wi, cs, win_w, margin * 0.7):
                    continue
                if rng.random() < 0.15:
                    continue
                ax, ay = w.p1
                bx, by = w.p2
                tx, ty = (bx - ax) / l, (by - ay) / l
                nx, ny = -ty, tx
                cx = ax + tx * cs
                cy = ay + ty * cs
                hw = 0.5 * win_w
                windows.append(Window(
                    p1=(cx - tx * hw, cy - ty * hw),
                    p2=(cx + tx * hw, cy + ty * hw),
                    thick=w.thick, nx=nx, ny=ny,
                    width_m=win_w, style=win_style,
                ))
                used_intervals[wi].append((cs - hw, cs + hw))

    return openings, windows


def place_columns_and_stairs(rng, rooms, openings, t_ext, t_int):
    """Создает лестничные марши в лестничных клетках и колонны в больших залах."""
    stairs = []
    columns = []

    for r in rooms:
        if r.kind == "stair":
            x0, y0, x1, y1 = poly_bbox(r.poly)
            w = max(0.5, (x1 - x0) - t_ext)
            h = max(0.5, (y1 - y0) - t_ext)
            cx, cy = r.label_pt
            angle = 0.0 if w >= h else math.pi * 0.5
            flights = 2 if min(w, h) >= 2.0 else 1
            treads = max(6, min(16, int(max(w, h) / 0.32)))
            stairs.append(Stair(
                room_id=r.id, poly=r.poly, cx=cx, cy=cy,
                w=w, h=h, angle=angle, flights=flights,
                treads=treads, direction=rng.choice([-1, 1]),
            ))

        elif r.kind in ("hall", "lobby") and r.area_m2 >= 75.0:
            # Колонны в больших залах и вестибюлях (суммарная площадь < 3% зала).
            if r.area_m2 < 140.0 and rng.random() < 0.45:
                continue
            x0, y0, x1, y1 = poly_bbox(r.poly)
            rw = x1 - x0
            rh = y1 - y0
            if rw < 7.0 or rh < 7.0:
                continue
            col_sz = rng.uniform(0.45, 0.70)
            shape = "circle" if rng.random() < 0.25 else "rect"
            pitch_x = rng.uniform(5.2, 7.5)
            pitch_y = rng.uniform(5.2, 7.5)
            nx = max(1, min(5, int((rw - 4.0) / pitch_x)))
            ny = max(1, min(4, int((rh - 4.0) / pitch_y)))
            if nx == 1 and ny == 1 and rw < 9.0:
                continue
            margin = max(2.3, col_sz * 2.5 + t_ext)
            xs = [x0 + margin + (rw - 2 * margin) * (i / max(1, nx - 1)) if nx > 1 else 0.5 * (x0 + x1) for i in range(nx)]
            ys = [y0 + margin + (rh - 2 * margin) * (j / max(1, ny - 1)) if ny > 1 else 0.5 * (y0 + y1) for j in range(ny)]

            room_cols = []
            max_col_area = 0.03 * r.area_m2
            col_area_each = col_sz * col_sz
            for cy in ys:
                for cx in xs:
                    if len(room_cols) * col_area_each + col_area_each > max_col_area:
                        break
                    if not point_in_poly(cx, cy, r.poly):
                        continue
                    if min_dist_to_poly_edges(cx, cy, r.poly) < 1.8:
                        continue
                    # Отступ от всех проемов.
                    ok_op = True
                    for op in openings:
                        if op.room_a == r.id or op.room_b == r.id:
                            mx = 0.5 * (op.p1[0] + op.p2[0])
                            my = 0.5 * (op.p1[1] + op.p2[1])
                            if math.hypot(cx - mx, cy - my) < 1.8:
                                ok_op = False
                                break
                    if ok_op:
                        room_cols.append(Column(
                            cx=cx, cy=cy, w=col_sz, h=col_sz,
                            shape=shape, angle=0.0, room_id=r.id,
                        ))
            columns.extend(room_cols)

    return columns, stairs


def build_evac_paths_and_signs(rng, rooms, openings):
    """Строит маршруты эвакуации к выходам и расставляет знаки пожарной безопасности."""
    rooms_by_id = {r.id: r for r in rooms}
    adj = defaultdict(list)
    exit_ops = []
    for op in openings:
        mid = (0.5 * (op.p1[0] + op.p2[0]), 0.5 * (op.p1[1] + op.p2[1]))
        if op.is_ext:
            exit_ops.append((op.room_a, mid, op))
        elif op.room_a and op.room_b:
            adj[op.room_a].append((op.room_b, mid, op))
            adj[op.room_b].append((op.room_a, mid, op))

    # BFS от эвакуационных выходов и лестничных клеток.
    dist = {}
    nxt_step = {}  # room_id -> (next_room_id_or_0, door_mid)
    q = deque()

    for rid, mid, _ in exit_ops:
        if rid not in dist:
            dist[rid] = 0
            nxt_step[rid] = (0, mid)
            q.append(rid)
    for r in rooms:
        if r.kind == "stair" and r.id not in dist:
            dist[r.id] = 0
            nxt_step[r.id] = (0, r.label_pt)
            q.append(r.id)
    if not q and rooms:
        r0 = rooms[0]
        dist[r0.id] = 0
        nxt_step[r0.id] = (0, r0.label_pt)
        q.append(r0.id)

    while q:
        u = q.popleft()
        for v, mid, _ in adj[u]:
            if v not in dist:
                dist[v] = dist[u] + 1
                nxt_step[v] = (u, mid)
                q.append(v)

    # Строим пути эвакуации из коридоров, залов и части кабинетов.
    paths = []
    start_rooms = [r for r in rooms if r.kind in ("corridor", "hall", "lobby")]
    other_rooms = [r for r in rooms if r.kind == "office" and r.area_m2 >= 10.0]
    rng.shuffle(other_rooms)
    start_rooms.extend(other_rooms[:max(2, min(6, len(other_rooms) // 3))])

    for r in start_rooms:
        if r.id not in nxt_step:
            continue
        pts = [r.label_pt]
        cur = r.id
        visited = {cur}
        for _ in range(12):
            step = nxt_step.get(cur)
            if step is None:
                break
            nxt_r, mid = step
            # Ортогональный излом внутри коридора/зала для аккуратной траектории.
            prev = pts[-1]
            cur_room = rooms_by_id[cur]
            if cur_room.kind in ("corridor", "hall", "lobby") and not cur_room.is_curved:
                elbow = (mid[0], prev[1])
                if point_in_poly(elbow[0], elbow[1], cur_room.poly):
                    pts.append(elbow)
                else:
                    elbow2 = (prev[0], mid[1])
                    if point_in_poly(elbow2[0], elbow2[1], cur_room.poly):
                        pts.append(elbow2)
            pts.append(mid)
            if nxt_r == 0 or nxt_r in visited:
                break
            visited.add(nxt_r)
            cur = nxt_r
            pts.append(rooms_by_id[cur].label_pt)
        if len(pts) >= 2:
            paths.append(pts)

    # Знаки пожарной безопасности: огнетушители, ПК, кнопки, телефоны, выходы, "Вы здесь".
    signs = []
    sign_spots = []
    for r in rooms:
        if r.kind in ("corridor", "lobby", "hall"):
            sign_spots.append((r, r.label_pt))
    for op in openings:
        ra = rooms_by_id.get(op.room_a)
        rb = rooms_by_id.get(op.room_b)
        mid = (0.5 * (op.p1[0] + op.p2[0]), 0.5 * (op.p1[1] + op.p2[1]))
        if op.is_ext and ra:
            # Сдвигаем знак чуть внутрь помещения.
            sx = mid[0] + op.nx * (op.thick + 0.55)
            sy = mid[1] + op.ny * (op.thick + 0.55)
            if not point_in_poly(sx, sy, ra.poly):
                sx = mid[0] - op.nx * (op.thick + 0.55)
                sy = mid[1] - op.ny * (op.thick + 0.55)
            if point_in_poly(sx, sy, ra.poly):
                signs.append(FireSign("exit", sx, sy, 0.0, ra.id))
        elif ra and rb and ("corridor" in (ra.kind, rb.kind) or "lobby" in (ra.kind, rb.kind)):
            host = ra if ra.kind in ("corridor", "lobby") else rb
            # Ставим знак рядом с дверью внутри коридора.
            for side in (1, -1):
                sx = mid[0] + side * op.nx * (op.thick + 0.45)
                sy = mid[1] + side * op.ny * (op.thick + 0.45)
                if point_in_poly(sx, sy, host.poly) and min_dist_to_poly_edges(sx, sy, host.poly) > 0.25:
                    sign_spots.append((host, (sx, sy)))
                    break

    rng.shuffle(sign_spots)
    # Один маркер "Вы находитесь здесь".
    if sign_spots:
        host, (sx, sy) = sign_spots.pop()
        signs.append(FireSign("here", sx, sy, 0.0, host.id))

    sign_types = ["ext", "ext", "ext", "hydrant", "button", "phone", "elec", "aid"]
    max_signs = min(len(sign_spots), max(4, min(14, len(rooms) // 2 + 2)))
    for host, (sx, sy) in sign_spots[:max_signs]:
        # Не ставим два знака слишком близко.
        if any(math.hypot(sx - s.x, sy - s.y) < 1.2 for s in signs):
            continue
        signs.append(FireSign(rng.choice(sign_types), sx, sy, 0.0, host.id))

    return paths, signs


def assign_room_metadata(rng, rooms, lang="ru"):
    """Назначает названия, номера и зоны помещениям."""
    zone_map = {
        "office": 0, "corridor": 1, "lobby": 1, "hall": 2,
        "toilet": 3, "cubicle": 3, "storage": 4, "stair": 5, "lift": 5,
    }
    floor_base = rng.choice([1, 100, 200, 300, 1])
    num_idx = 1
    for r in rooms:
        r.zone_id = zone_map.get(r.kind, 0)
        r.name = fonts.pick_room_name(rng, r.kind, lang=lang)
        if r.kind == "cubicle":
            r.number = ""
        elif floor_base >= 100:
            r.number = str(floor_base + num_idx)
            num_idx += 1
        else:
            r.number = str(num_idx)
            num_idx += 1


# --- Помощники разбиения прямоугольных областей ---

def _add_toilet_block(rng, rect, rooms_out, allow_cubicles=True):
    """Разбивает прямоугольник санузла на предбанник и кабинки (если масштаб позволяет)."""
    x0, y0, x1, y1 = rect
    w = x1 - x0
    h = y1 - y0
    if not allow_cubicles or min(w, h) < 2.8 or max(w, h) < 3.4:
        rooms_out.append((rect_poly(x0, y0, x1, y1), "toilet", False))
        return
    # Разделяем вдоль длинной стороны: предбанник ~45%, кабинки ~55%.
    if w >= h:
        split_y = y0 + h * rng.uniform(0.42, 0.52)
        if rng.random() < 0.5:
            # Предбанник сверху, кабинки снизу.
            rooms_out.append((rect_poly(x0, y0, x1, split_y), "toilet", False))
            cy0, cy1 = split_y, y1
        else:
            rooms_out.append((rect_poly(x0, split_y, x1, y1), "toilet", False))
            cy0, cy1 = y0, split_y
        n_cub = max(2, min(4, int(w / rng.uniform(1.15, 1.45))))
        cw = w / n_cub
        if cw < 1.05 or (cy1 - cy0) < 1.3:
            rooms_out.pop()
            rooms_out.append((rect_poly(x0, y0, x1, y1), "toilet", False))
            return
        for i in range(n_cub):
            rooms_out.append((rect_poly(x0 + i * cw, cy0, x0 + (i + 1) * cw, cy1), "cubicle", False))
    else:
        split_x = x0 + w * rng.uniform(0.42, 0.52)
        if rng.random() < 0.5:
            rooms_out.append((rect_poly(x0, y0, split_x, y1), "toilet", False))
            cx0, cx1 = split_x, x1
        else:
            rooms_out.append((rect_poly(split_x, y0, x1, y1), "toilet", False))
            cx0, cx1 = x0, split_x
        n_cub = max(2, min(4, int(h / rng.uniform(1.15, 1.45))))
        ch = h / n_cub
        if ch < 1.05 or (cx1 - cx0) < 1.3:
            rooms_out.pop()
            rooms_out.append((rect_poly(x0, y0, x1, y1), "toilet", False))
            return
        for i in range(n_cub):
            rooms_out.append((rect_poly(cx0, y0 + i * ch, cx1, y0 + (i + 1) * ch), "cubicle", False))


def _subdivide_strip(rng, x0, y0, x1, y1, horizontal, min_len, max_len, rooms_out,
                     special_pool=None, allow_cubicles=True, allow_tiny=True):
    """Режет полосу вдоль коридора на комнаты (кабинеты, лестницы, санузлы, кладовые)."""
    w = x1 - x0
    h = y1 - y0
    span = w if horizontal else h
    depth = h if horizontal else w
    if span <= 0.1 or depth <= 0.1:
        return

    # Выбираем точки разреза вдоль полосы.
    cuts = [0.0]
    pos = 0.0
    while span - pos > max_len:
        step = rng.uniform(min_len, max_len)
        if span - (pos + step) < min_len * 0.85:
            step = 0.5 * (span - pos)
        pos += step
        cuts.append(pos)
    cuts.append(span)

    for i in range(len(cuts) - 1):
        a, b = cuts[i], cuts[i + 1]
        if horizontal:
            rx0, ry0, rx1, ry1 = x0 + a, y0, x0 + b, y1
        else:
            rx0, ry0, rx1, ry1 = x0, y0 + a, x1, y0 + b
        rw, rh = rx1 - rx0, ry1 - ry0
        area = rw * rh

        # Пробуем назначить спецпомещение из пула.
        assigned = None
        if special_pool:
            for idx, sp in enumerate(special_pool):
                if sp == "stair" and rw >= 2.3 and rh >= 2.6 and area <= 36.0:
                    assigned = special_pool.pop(idx)
                    break
                if sp == "toilet" and min(rw, rh) >= 2.2 and area <= 35.0:
                    assigned = special_pool.pop(idx)
                    break
                if sp == "lift" and min(rw, rh) >= 1.8 and max(rw, rh) >= 2.0:
                    assigned = special_pool.pop(idx)
                    break
                if sp == "lobby" and area >= 12.0:
                    assigned = special_pool.pop(idx)
                    break

        if assigned == "toilet":
            _add_toilet_block(rng, (rx0, ry0, rx1, ry1), rooms_out, allow_cubicles=allow_cubicles)
        elif assigned == "lift" and max(rw, rh) > 3.6:
            # Откусываем шахту лифта и маленькую подсобку рядом.
            if rw >= rh:
                lx = rx0 + min(2.4, rw * 0.5)
                rooms_out.append((rect_poly(rx0, ry0, lx, ry1), "lift", False))
                rooms_out.append((rect_poly(lx, ry0, rx1, ry1), "storage", False))
            else:
                ly = ry0 + min(2.4, rh * 0.5)
                rooms_out.append((rect_poly(rx0, ry0, rx1, ly), "lift", False))
                rooms_out.append((rect_poly(rx0, ly, rx1, ry1), "storage", False))
        elif assigned is not None:
            rooms_out.append((rect_poly(rx0, ry0, rx1, ry1), assigned, False))
        elif allow_tiny and area < 10.0 and min(rw, rh) >= 2.5 and rng.random() < 0.25:
            # Делим небольшую комнату на два крошечных помещения (1.5-3.5 м2).
            if rw >= rh and rw >= 2.6:
                mx = rx0 + rw * rng.uniform(0.42, 0.58)
                rooms_out.append((rect_poly(rx0, ry0, mx, ry1), "storage", False))
                rooms_out.append((rect_poly(mx, ry0, rx1, ry1), "storage", False))
            elif rh >= 2.6:
                my = ry0 + rh * rng.uniform(0.42, 0.58)
                rooms_out.append((rect_poly(rx0, ry0, rx1, my), "storage", False))
                rooms_out.append((rect_poly(rx0, my, rx1, ry1), "storage", False))
            else:
                rooms_out.append((rect_poly(rx0, ry0, rx1, ry1), "storage", False))
        else:
            kind = "storage" if area < 7.5 else ("hall" if area >= 75.0 else "office")
            rooms_out.append((rect_poly(rx0, ry0, rx1, ry1), kind, False))


# --- 1. Рекурсивное разбиение прямоугольника (BSP) + опциональный коридор ---

def _gen_bsp_rect(rng, scale_tier="medium"):
    if scale_tier == "small":
        bw = rng.uniform(10.0, 17.0)
        bh = rng.uniform(8.0, 14.0)
        min_cell = 2.0
        allow_tiny = True
        allow_cubicles = True
    elif scale_tier == "large":
        bw = rng.uniform(32.0, 56.0)
        bh = rng.uniform(18.0, 34.0)
        min_cell = 3.8
        allow_tiny = False
        allow_cubicles = False
    else:
        bw = rng.uniform(16.0, 32.0)
        bh = rng.uniform(12.0, 22.0)
        min_cell = 2.6
        allow_tiny = True
        allow_cubicles = True

    raw = []  # (poly, kind, is_curved)
    tags = ["rect"]

    use_corridor = rng.random() < 0.65 and max(bw, bh) >= 13.0
    if use_corridor:
        tags.append("corridor")
        horiz = bw >= bh
        if not horiz:
            bw, bh = bh, bw
        # Прямой коридор по центру или сбоку.
        cw = rng.uniform(1.8, 3.0) if bw < 28 else rng.uniform(2.4, 3.8)
        both_sides = bh >= 9.5 and rng.random() < 0.78
        special = ["stair", "toilet", "lobby"]
        if bw > 22:
            special.extend(["stair", "lift"])

        if both_sides:
            cy0 = bh * rng.uniform(0.36, 0.52) - 0.5 * cw
            cy0 = max(2.8, min(bh - cw - 2.8, cy0))
            cy1 = cy0 + cw
            # Делим длинный коридор на 1-2 секции или оставляем целиком.
            if bw > 26 and rng.random() < 0.45:
                mx = bw * rng.uniform(0.4, 0.6)
                raw.append((rect_poly(0.0, cy0, mx, cy1), "corridor", False))
                raw.append((rect_poly(mx, cy0, bw, cy1), "corridor", False))
            else:
                raw.append((rect_poly(0.0, cy0, bw, cy1), "corridor", False))
            min_w = max(min_cell, bw / rng.uniform(6.0, 12.0))
            max_w = max(min_w * 1.6, bw / rng.uniform(3.2, 6.0))
            _subdivide_strip(rng, 0.0, 0.0, bw, cy0, True, min_w, max_w, raw, special, allow_cubicles, allow_tiny)
            _subdivide_strip(rng, 0.0, cy1, bw, bh, True, min_w, max_w, raw, special, allow_cubicles, allow_tiny)
        else:
            # Односторонний коридор вдоль стены.
            cy0 = 0.0 if rng.random() < 0.5 else bh - cw
            cy1 = cy0 + cw
            raw.append((rect_poly(0.0, cy0, bw, cy1), "corridor", False))
            ry0, ry1 = (cy1, bh) if cy0 == 0.0 else (0.0, cy0)
            min_w = max(min_cell, bw / rng.uniform(5.0, 9.0))
            max_w = max(min_w * 1.6, bw / rng.uniform(2.8, 5.0))
            _subdivide_strip(rng, 0.0, ry0, bw, ry1, True, min_w, max_w, raw, special, allow_cubicles, allow_tiny)
    else:
        # Чистое рекурсивное разбиение (BSP) прямоугольника на помещения.
        tags.append("bsp")
        max_depth = 3 if scale_tier == "small" else (5 if scale_tier == "large" else 4)
        rects = [(0.0, 0.0, bw, bh, 0)]
        leaves = []
        while rects:
            x0, y0, x1, y1, d = rects.pop()
            w, h = x1 - x0, y1 - y0
            area = w * h
            stop_area = 28.0 if scale_tier == "small" else (110.0 if scale_tier == "large" else 45.0)
            if d >= max_depth or (d >= 2 and area < stop_area and rng.random() < 0.55):
                leaves.append((x0, y0, x1, y1))
                continue
            can_v = w >= 2.1 * min_cell
            can_h = h >= 2.1 * min_cell
            if not can_v and not can_h:
                leaves.append((x0, y0, x1, y1))
                continue
            if can_v and can_h:
                split_v = (w > h * 1.15) or (not (h > w * 1.15) and rng.random() < 0.5)
            else:
                split_v = can_v
            if split_v:
                lo = x0 + min_cell
                hi = x1 - min_cell
                sx = rng.uniform(lo + 0.15 * (hi - lo), hi - 0.15 * (hi - lo))
                rects.append((x0, y0, sx, y1, d + 1))
                rects.append((sx, y0, x1, y1, d + 1))
            else:
                lo = y0 + min_cell
                hi = y1 - min_cell
                sy = rng.uniform(lo + 0.15 * (hi - lo), hi - 0.15 * (hi - lo))
                rects.append((x0, y0, x1, sy, d + 1))
                rects.append((x0, sy, x1, y1, d + 1))

        # Назначаем роли листьям BSP.
        leaves.sort(key=lambda rc: (rc[2] - rc[0]) * (rc[3] - rc[1]))
        has_stair = False
        has_toilet = False
        for idx, (x0, y0, x1, y1) in enumerate(leaves):
            rw, rh = x1 - x0, y1 - y0
            area = rw * rh
            if not has_toilet and min(rw, rh) >= 2.2 and area <= 26.0 and idx < len(leaves) // 2 + 2:
                _add_toilet_block(rng, (x0, y0, x1, y1), raw, allow_cubicles=allow_cubicles)
                has_toilet = True
            elif not has_stair and min(rw, rh) >= 2.3 and area <= 32.0 and rng.random() < 0.6:
                raw.append((rect_poly(x0, y0, x1, y1), "stair", False))
                has_stair = True
            elif area <= 4.5:
                raw.append((rect_poly(x0, y0, x1, y1), "storage", False))
            elif idx == len(leaves) - 1 and area >= 65.0:
                raw.append((rect_poly(x0, y0, x1, y1), "hall", False))
            elif idx == len(leaves) - 2 and area >= 15.0 and rng.random() < 0.5:
                raw.append((rect_poly(x0, y0, x1, y1), "lobby", False))
            else:
                raw.append((rect_poly(x0, y0, x1, y1), "office", False))

    return raw, tags, "bsp_rect"


# --- 2. Здания сложной формы: L, T, U, П, Z с коридорами ---

def _gen_wing_shape(rng, scale_tier="medium"):
    shape = rng.choice(["L", "T", "U", "P", "Z"])
    raw = []
    tags = [f"shape-{shape.lower()}", "corridor"]

    if scale_tier == "large":
        wing_d = rng.uniform(12.0, 16.5)
        cw = rng.uniform(2.5, 3.6)
        main_len = rng.uniform(34.0, 58.0)
        arm_len = rng.uniform(16.0, 30.0)
        min_r = 3.2
        max_r = 7.5
        allow_cub = False
        allow_tiny = False
    elif scale_tier == "small":
        wing_d = rng.uniform(8.5, 11.5)
        cw = rng.uniform(1.8, 2.5)
        main_len = rng.uniform(14.0, 22.0)
        arm_len = rng.uniform(7.0, 13.0)
        min_r = 2.4
        max_r = 5.0
        allow_cub = True
        allow_tiny = True
    else:
        wing_d = rng.uniform(10.5, 14.5)
        cw = rng.uniform(2.2, 3.2)
        main_len = rng.uniform(22.0, 38.0)
        arm_len = rng.uniform(11.0, 20.0)
        min_r = 2.8
        max_r = 6.2
        allow_cub = True
        allow_tiny = True

    d_side = 0.5 * (wing_d - cw)
    special = ["stair", "stair", "toilet", "lobby", "lift"]

    if shape == "L":
        # Горизонтальное крыло: x in [0, main_len], y in [0, wing_d]
        # Вертикальное крыло справа или слева: x in [0, wing_d], y in [wing_d, wing_d + arm_len]
        cx0, cx1 = d_side, d_side + cw
        cy0, cy1 = d_side, d_side + cw
        # L-коридор как единый L-полигон ИЛИ два стыкующихся коридора.
        if rng.random() < 0.55:
            l_corr = _merge_rects_to_poly((cx0, cy0, main_len, cy1), (cx0, cy0, cx1, wing_d + arm_len))
            raw.append((l_corr, "corridor", False))
        else:
            raw.append((rect_poly(cx0, cy0, main_len, cy1), "corridor", False))
            raw.append((rect_poly(cx0, cy1, cx1, wing_d + arm_len), "corridor", False))

        # Угловые и боковые полосы помещений.
        raw.append((rect_poly(0.0, 0.0, cx0, cy1), "lobby" if rng.random() < 0.5 else "stair", False))
        _subdivide_strip(rng, cx0, 0.0, main_len, cy0, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, cx1, cy1, main_len, wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, 0.0, cy1, cx0, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, cx1, wing_d, wing_d, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)

    elif shape == "T":
        # Верхняя перекладина: x in [0, main_len], y in [0, wing_d]
        # Нижняя ножка по центру: x in [mx0, mx1], y in [wing_d, wing_d + arm_len]
        mx0 = max(wing_d * 0.6, 0.5 * (main_len - wing_d) + rng.uniform(-2.0, 2.0))
        mx0 = min(main_len - wing_d * 1.4, mx0)
        mx1 = mx0 + wing_d
        cy0, cy1 = d_side, d_side + cw
        vx0, vx1 = mx0 + d_side, mx0 + d_side + cw

        # Коридор: горизонтальный + вертикальный (разделены дверью/проемом).
        raw.append((rect_poly(0.0, cy0, main_len, cy1), "corridor", False))
        raw.append((rect_poly(vx0, cy1, vx1, wing_d + arm_len), "corridor", False))

        _subdivide_strip(rng, 0.0, 0.0, main_len, cy0, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, 0.0, cy1, vx0, wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, vx1, cy1, main_len, wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, mx0, wing_d, vx0, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, vx1, wing_d, mx1, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)

    elif shape in ("U", "P"):
        # П-образное / U-образное здание: центральный корпус + два боковых крыла.
        main_len = max(main_len, 2.0 * wing_d + 6.0)
        cy0, cy1 = d_side, d_side + cw
        lx0, lx1 = d_side, d_side + cw
        rx0, rx1 = main_len - wing_d + d_side, main_len - wing_d + d_side + cw

        # Центральный коридор + левый и правый коридоры крыльев.
        raw.append((rect_poly(lx0, cy0, rx1, cy1), "corridor", False))
        raw.append((rect_poly(lx0, cy1, lx1, wing_d + arm_len), "corridor", False))
        raw.append((rect_poly(rx0, cy1, rx1, wing_d + arm_len), "corridor", False))

        # Углы и полосы.
        raw.append((rect_poly(0.0, 0.0, lx0, cy1), "stair", False))
        raw.append((rect_poly(rx1, 0.0, main_len, cy1), "stair", False))
        _subdivide_strip(rng, lx0, 0.0, rx1, cy0, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, lx1, cy1, rx0, wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, 0.0, cy1, lx0, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, lx1, wing_d, wing_d, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, main_len - wing_d, wing_d, rx0, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, rx1, cy1, main_len, wing_d + arm_len, False, min_r, max_r, raw, special, allow_cub, allow_tiny)

    else:
        # Z-образное здание (как в evac-hotel-angle): 3 стыкующихся крыла.
        w1 = max(16.0, main_len * 0.65)
        w2 = max(14.0, main_len * 0.55)
        mid_h = max(10.0, arm_len * 0.85)
        cy0, cy1 = d_side, d_side + cw
        # Нижнее крыло: x in [0, w1], y in [0, wing_d]
        # Среднее вертикальное: x in [w1 - wing_d, w1], y in [wing_d, wing_d + mid_h]
        # Верхнее крыло: x in [w1 - wing_d, w1 - wing_d + w2], y in [wing_d + mid_h, 2*wing_d + mid_h]
        vx0 = w1 - wing_d + d_side
        vx1 = vx0 + cw
        top_y0 = wing_d + mid_h
        top_cy0 = top_y0 + d_side
        top_cy1 = top_cy0 + cw
        top_x1 = w1 - wing_d + w2

        raw.append((rect_poly(0.0, cy0, vx1, cy1), "corridor", False))
        raw.append((rect_poly(vx0, cy1, vx1, top_cy0), "corridor", False))
        raw.append((rect_poly(vx0, top_cy0, top_x1, top_cy1), "corridor", False))

        _subdivide_strip(rng, 0.0, 0.0, w1, cy0, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, 0.0, cy1, vx0, wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        raw.append((rect_poly(vx1, cy1, w1, wing_d), "stair", False))
        _subdivide_strip(rng, w1 - wing_d, wing_d, vx0, top_cy0, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, vx1, wing_d, w1, top_cy0, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
        raw.append((rect_poly(w1 - wing_d, top_cy0, vx0, top_y0 + wing_d), "stair", False))
        _subdivide_strip(rng, vx0, top_cy1, top_x1, top_y0 + wing_d, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
        _subdivide_strip(rng, w1, top_y0, top_x1, top_cy0, True, min_r, max_r, raw, special, allow_cub, allow_tiny)

    return raw, tags, f"wing_{shape.lower()}"


# --- 3. Здание с внутренним двором и кольцевым коридором ---

def _gen_courtyard(rng, scale_tier="medium"):
    if scale_tier == "large":
        bw = rng.uniform(36.0, 56.0)
        bh = rng.uniform(28.0, 44.0)
        depth = rng.uniform(5.0, 7.5)
        cw = rng.uniform(2.5, 3.5)
        min_r, max_r = 3.5, 7.5
        allow_cub, allow_tiny = False, False
    else:
        bw = rng.uniform(24.0, 38.0)
        bh = rng.uniform(20.0, 32.0)
        depth = rng.uniform(4.0, 5.8)
        cw = rng.uniform(2.0, 3.0)
        min_r, max_r = 2.8, 5.8
        allow_cub, allow_tiny = True, True

    raw = []
    tags = ["courtyard", "ring-corridor"]
    special = ["stair", "stair", "toilet", "lobby", "lift"]

    # Кольцевой коридор вокруг двора (разрезан на 4 секции, чтобы не было полигонов с дырками).
    # Внешняя полоса комнат: толщина depth со всех 4 сторон.
    # Коридор: x in [depth, bw-depth], y in [depth, bh-depth] толщиной cw по периметру двора.
    ix0, iy0 = depth, depth
    ix1, iy1 = bw - depth, bh - depth
    cx0, cy0 = ix0 + cw, iy0 + cw
    cx1, cy1 = ix1 - cw, iy1 - cw

    # 4 секции кольцевого коридора (соединятся широкими проемами/дверями).
    raw.append((rect_poly(ix0, iy0, ix1, cy0), "corridor", False))  # нижняя
    raw.append((rect_poly(ix0, cy1, ix1, iy1), "corridor", False))  # верхняя
    raw.append((rect_poly(ix0, cy0, cx0, cy1), "corridor", False))  # левая
    raw.append((rect_poly(cx1, cy0, ix1, cy1), "corridor", False))  # правая

    # 4 угловых помещения + 4 внешние полосы помещений.
    raw.append((rect_poly(0.0, 0.0, depth, depth), "stair", False))
    raw.append((rect_poly(bw - depth, 0.0, bw, depth), "lobby", False))
    raw.append((rect_poly(0.0, bh - depth, depth, bh), "office", False))
    raw.append((rect_poly(bw - depth, bh - depth, bw, bh), "stair", False))

    _subdivide_strip(rng, depth, 0.0, bw - depth, depth, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
    _subdivide_strip(rng, depth, bh - depth, bw - depth, bh, True, min_r, max_r, raw, special, allow_cub, allow_tiny)
    _subdivide_strip(rng, 0.0, depth, depth, bh - depth, False, min_r, max_r, raw, special, allow_cub, allow_tiny)
    _subdivide_strip(rng, bw - depth, depth, bw, bh - depth, False, min_r, max_r, raw, special, allow_cub, allow_tiny)

    # Центр (cx0..cx1, cy0..cy1) остается пустым - это внутренний двор (класс 0)!
    return raw, tags, "courtyard"


# --- 4. Крупный общественный корпус с огромным залом (300+ м2) и колоннами ---

def _gen_open_hall_complex(rng, scale_tier="large"):
    # Большой зал от 300 до 650 м2 + фойе/коридор + служебные крылья.
    hall_w = rng.uniform(18.0, 28.0)
    hall_h = rng.uniform(16.0, 24.0)
    if hall_w * hall_h < 310.0:
        hall_w = max(hall_w, 320.0 / hall_h)

    raw = []
    tags = ["huge-hall", "columns"]
    special = ["stair", "stair", "toilet", "lift", "lobby"]

    side_w = rng.uniform(5.5, 9.0)
    corr_w = rng.uniform(2.6, 4.0)
    foyer_h = rng.uniform(5.5, 9.0)

    # Сам огромный зал.
    hx0 = side_w + corr_w
    hy0 = foyer_h
    hx1 = hx0 + hall_w
    hy1 = hy0 + hall_h
    raw.append((rect_poly(hx0, hy0, hx1, hy1), "hall", False))

    # Нижнее фойе / вестибюль + боковые комнаты.
    raw.append((rect_poly(hx0, 0.0, hx1, foyer_h), "lobby", False))
    _subdivide_strip(rng, 0.0, 0.0, hx0, foyer_h, True, 3.2, 6.0, raw, special, False, False)

    # Левый коридор и левое крыло служебных помещений.
    raw.append((rect_poly(side_w, foyer_h, hx0, hy1), "corridor", False))
    _subdivide_strip(rng, 0.0, foyer_h, side_w, hy1, False, 3.0, 6.5, raw, special, False, False)

    # Опционально правое крыло (как в ДК evac-ru-kdc-1).
    if rng.random() < 0.75:
        right_w = rng.uniform(6.0, 10.5)
        raw.append((rect_poly(hx1, foyer_h, hx1 + corr_w, hy1), "corridor", False))
        _subdivide_strip(rng, hx1 + corr_w, foyer_h, hx1 + corr_w + right_w, hy1, False, 3.0, 6.2, raw, special, False, False)
        _subdivide_strip(rng, hx1, 0.0, hx1 + corr_w + right_w, foyer_h, True, 3.5, 6.5, raw, special, False, False)

    return raw, tags, "open_hall"


# --- 5. Изогнутый корпус: дуговое крыло с криволинейным коридором ---

def _gen_arc_wing(rng, scale_tier="medium"):
    raw = []
    tags = ["curved", "arc-wing"]

    r_inner = rng.uniform(8.0, 18.0)
    both_sides = rng.random() < 0.65
    d_in = rng.uniform(3.8, 5.5) if both_sides else 0.0
    cw = rng.uniform(2.2, 3.2)
    d_out = rng.uniform(4.2, 6.2)

    r0 = r_inner
    r1 = r0 + d_in
    r2 = r1 + cw
    r3 = r2 + d_out

    span_deg = rng.uniform(75.0, 175.0)
    start_deg = rng.uniform(0.0, 360.0)
    a0 = math.radians(start_deg)
    a1 = math.radians(start_deg + span_deg)

    # Число секторов по внешней дуге.
    arc_len_out = r3 * (a1 - a0)
    n_rooms_out = max(4, min(11, int(arc_len_out / rng.uniform(4.2, 6.0))))
    da_out = (a1 - a0) / n_rooms_out

    # Делим коридор на 1-2 секции, синхронизируя углы с комнатами для идеальных стыков.
    seg_per_room = 4
    mid_idx = n_rooms_out // 2 if n_rooms_out >= 6 else n_rooms_out

    def _build_arc_corridor(ia, ib):
        outer = []
        inner = []
        for k in range(ia, ib):
            ka0 = a0 + k * da_out
            ka1 = a0 + (k + 1) * da_out
            pts_o = arc_points(0.0, 0.0, r2, ka0, ka1, seg_per_room)
            pts_i = arc_points(0.0, 0.0, r1, ka0, ka1, seg_per_room)
            if k > ia:
                pts_o = pts_o[1:]
                pts_i = pts_i[1:]
            outer.extend(pts_o)
            inner.extend(pts_i)
        return ensure_ccw(outer + list(reversed(inner)))

    if mid_idx < n_rooms_out:
        raw.append((_build_arc_corridor(0, mid_idx), "corridor", True))
        raw.append((_build_arc_corridor(mid_idx, n_rooms_out), "corridor", True))
    else:
        raw.append((_build_arc_corridor(0, n_rooms_out), "corridor", True))

    # Внешний ряд помещений вдоль дуги.
    for k in range(n_rooms_out):
        ka0 = a0 + k * da_out
        ka1 = a0 + (k + 1) * da_out
        poly = sector_ring_poly(0.0, 0.0, r2, r3, ka0, ka1, n_seg=seg_per_room)
        if k == 0 or k == n_rooms_out - 1:
            kind = "stair" if rng.random() < 0.65 else "office"
        elif k == n_rooms_out // 2 and rng.random() < 0.5:
            kind = "hall" if poly_signed_area(poly) > 40 else "lobby"
        else:
            kind = "office"
        raw.append((poly, kind, True))

    # Внутренний ряд помещений (если двусторонний дуговой корпус).
    if both_sides:
        # Объединяем по 1 или 2 угловых шага, чтобы внутренние комнаты не были слишком узкими.
        step = 2 if (r0 * da_out) < 2.6 and n_rooms_out >= 4 else 1
        k = 0
        while k < n_rooms_out:
            k2 = min(n_rooms_out, k + step)
            outer = []
            inner = []
            for m in range(k, k2):
                ma0 = a0 + m * da_out
                ma1 = a0 + (m + 1) * da_out
                po = arc_points(0.0, 0.0, r1, ma0, ma1, seg_per_room)
                pi = arc_points(0.0, 0.0, r0, ma0, ma1, seg_per_room)
                if m > k:
                    po = po[1:]
                    pi = pi[1:]
                outer.extend(po)
                inner.extend(pi)
            poly = ensure_ccw(outer + list(reversed(inner)))
            kind = "toilet" if k == 0 else ("storage" if poly_signed_area(poly) < 10 else "office")
            raw.append((poly, kind, True))
            k = k2

    return raw, tags, "arc_wing"


# --- 6. Полукруглый / круглый блок с радиальными крыльями ---

def _gen_rotunda_wings(rng, scale_tier="medium"):
    raw = []
    tags = ["curved", "rotunda"]

    variant = rng.choice(["round_house", "semi_pavilion", "radial_wings"])
    if variant == "round_house":
        # Круглое здание с центральным холлом и радиальными комнатами (как round-house-areas).
        r_out = rng.uniform(7.5, 13.5)
        r_hub = r_out * rng.uniform(0.28, 0.38)
        n_wedges = rng.randint(5, 8)
        a_start = rng.uniform(0.0, math.tau)
        # Неравномерные сектора для реализма.
        weights = [rng.uniform(0.7, 1.5) for _ in range(n_wedges)]
        wsum = sum(weights)
        angles = [a_start]
        for wt in weights:
            angles.append(angles[-1] + math.tau * wt / wsum)
        angles[-1] = a_start + math.tau

        # Центральный холл-многоугольник (вершины совпадают с внутренними вершинами секторов).
        hub_pts = []
        seg_n = 3
        for k in range(n_wedges):
            pts = arc_points(0.0, 0.0, r_hub, angles[k], angles[k + 1], seg_n)
            hub_pts.extend(pts[:-1])
        raw.append((ensure_ccw(hub_pts), "lobby", True))

        kinds_pool = ["hall", "office", "office", "toilet", "stair", "storage", "office", "office"]
        for k in range(n_wedges):
            poly = sector_ring_poly(0.0, 0.0, r_hub, r_out, angles[k], angles[k + 1], n_seg=seg_n)
            kind = kinds_pool[k % len(kinds_pool)]
            if kind == "hall" and poly_signed_area(poly) < 35:
                kind = "office"
            raw.append((poly, kind, True))

    elif variant == "semi_pavilion":
        # Полукруглый павильон/зал, пристыкованный к прямоугольному корпусу (как evac-de-1).
        rad = rng.uniform(5.5, 9.5)
        body_w = rng.uniform(14.0, 26.0)
        body_h = 2.0 * rad
        cw = rng.uniform(2.4, 3.6)
        cy0 = rad - 0.5 * cw
        cy1 = rad + 0.5 * cw

        # Полукруглый зал слева (x <= 0), пристыкован к границе x = 0 в точках y = 0, cy0, cy1, 2*rad.
        arc_pts = arc_points(0.0, rad, rad, math.pi * 0.5, math.pi * 1.5, 16)
        semi_poly = ensure_ccw(arc_pts + [(0.0, cy0), (0.0, cy1)])
        raw.append((semi_poly, "hall", True))

        # Коридор и комнаты в прямоугольном корпусе.
        raw.append((rect_poly(0.0, cy0, body_w, cy1), "corridor", False))
        special = ["stair", "toilet", "lobby", "lift"]
        _subdivide_strip(rng, 0.0, 0.0, body_w, cy0, True, 3.0, 6.2, raw, special, True, True)
        _subdivide_strip(rng, 0.0, cy1, body_w, body_h, True, 3.0, 6.2, raw, special, True, True)

        # Опционально второе полукруглое завершение справа.
        if rng.random() < 0.4:
            arc_r = arc_points(body_w, rad, rad, -math.pi * 0.5, math.pi * 0.5, 16)
            semi_r = ensure_ccw(arc_r + [(body_w, cy1), (body_w, cy0)])
            raw.append((semi_r, "hall", True))

    else:
        # Полукруглая или круглая ротонда с 2-3 радиальными крыльями.
        wing_len = rng.uniform(10.0, 17.0)
        wing_w = rng.uniform(7.2, 10.0)
        cw = rng.uniform(2.0, 2.8)
        n_wings = rng.choice([2, 3])
        if n_wings == 3:
            if rng.random() < 0.5:
                wing_angles = [0.0, math.tau / 3.0, 2.0 * math.tau / 3.0]
            else:
                wing_angles = [0.0, math.pi * 0.5, math.pi]
        else:
            wing_angles = [0.0, math.radians(rng.uniform(85.0, 145.0))]
        wing_angles.sort()

        # Минимальный угловой зазор между соседними крыльями (включая замыкание 2*pi).
        gaps = [wing_angles[i + 1] - wing_angles[i] for i in range(len(wing_angles) - 1)]
        gaps.append(wing_angles[0] + math.tau - wing_angles[-1])
        min_gap = min(gaps)

        # Радиус ротонды подбираем так, чтобы крылья не пересекались и между ними оставалась дуга.
        max_half_ang = min(0.65, 0.36 * min_gap)
        r_min = (0.5 * wing_w) / math.sin(max_half_ang)
        r_hub = rng.uniform(r_min * 1.05, r_min * 1.32)
        half_ang = math.asin((0.5 * wing_w) / r_hub)
        r_face = r_hub * math.cos(half_ang)

        hub_poly = []
        for idx, wa in enumerate(wing_angles):
            a_lo = wa - half_ang
            prev_hi = wing_angles[idx - 1] + half_ang - (math.tau if idx == 0 else 0.0)
            arc_span = a_lo - prev_hi
            if arc_span > 0.06:
                n_s = max(2, int(arc_span / 0.22))
                pts = arc_points(0.0, 0.0, r_hub, prev_hi, a_lo, n_s)
                hub_poly.extend(pts[:-1])
            ca, sa = math.cos(wa), math.sin(wa)
            nx, ny = -sa, ca
            for off in (-0.5 * wing_w, -0.5 * cw, 0.5 * cw, 0.5 * wing_w):
                hub_poly.append((r_face * ca + off * nx, r_face * sa + off * ny))
        raw.append((clean_poly(hub_poly), "lobby", True))

        # Строим каждое радиальное крыло в локальных координатах и поворачиваем на угол wa.
        for wa in wing_angles:
            w_raw = []
            w_raw.append((rect_poly(r_face, -0.5 * cw, r_face + wing_len, 0.5 * cw), "corridor", False))
            _subdivide_strip(rng, r_face, -0.5 * wing_w, r_face + wing_len, -0.5 * cw, True, 2.8, 5.5, w_raw, ["stair"], False, False)
            _subdivide_strip(rng, r_face, 0.5 * cw, r_face + wing_len, 0.5 * wing_w, True, 2.8, 5.5, w_raw, ["toilet"], False, False)
            for poly, kind, is_c in w_raw:
                raw.append((transform_poly(poly, angle_rad=wa), kind, is_c))

    return raw, tags, f"rotunda_{variant}"


# --- 7. Коридор вдоль ломаной или изогнутой наружной стены ---

def _gen_broken_corridor(rng, scale_tier="medium"):
    raw = []
    tags = ["broken-wall", "corridor"]

    variant = rng.choice(["bent_wings", "curved_outer"])
    if variant == "bent_wings":
        # Два или три крыла под непрямым углом (как cad-sheet-titleblock).
        wing_w = rng.uniform(9.5, 13.0)
        cw = rng.uniform(2.2, 3.0)
        half_w = 0.5 * wing_w
        half_c = 0.5 * cw
        bend = math.radians(rng.uniform(25.0, 50.0))
        l_mid = rng.uniform(14.0, 22.0)
        l_arm = rng.uniform(11.0, 18.0)

        # Центральная часть: x in [0, l_mid], y in [-half_w, half_w].
        raw.append((rect_poly(0.0, -half_c, l_mid, half_c), "corridor", False))
        _subdivide_strip(rng, 0.0, -half_w, l_mid, -half_c, True, 3.0, 5.8, raw, ["toilet"], False, False)
        _subdivide_strip(rng, 0.0, half_c, l_mid, half_w, True, 3.0, 5.8, raw, ["lobby"], False, False)

        # Угловые клиновидные вестибюли на левом и правом стыке (связывают наклонные крылья).
        # Правое крыло повернуто на +bend от (l_mid, 0) с небольшим смещением, чтобы не было самопересечения.
        def attach_angled_wing(px, py, base_angle, sign_dir):
            # Трапеция-переход между торцом x=px и началом повернутого крыла.
            dx_off = half_w * math.tan(0.5 * abs(bend)) + 1.4
            ca, sa = math.cos(base_angle), math.sin(base_angle)
            nx, ny = -sa, ca
            # Начало повернутого крыла.
            sx = px + sign_dir * dx_off + dx_off * ca
            sy = py + dx_off * sa
            # Лицевая грань основного крыла на x=px.
            p_m_lo = (px, -half_w)
            p_m_c0 = (px, -half_c)
            p_m_c1 = (px, half_c)
            p_m_hi = (px, half_w)
            # Лицевая грань наклонного крыла.
            p_w_lo = (sx - half_w * nx, sy - half_w * ny)
            p_w_c0 = (sx - half_c * nx, sy - half_c * ny)
            p_w_c1 = (sx + half_c * nx, sy + half_c * ny)
            p_w_hi = (sx + half_w * nx, sy + half_w * ny)

            if sign_dir > 0:
                hub = clean_poly([p_m_lo, p_w_lo, p_w_c0, p_w_c1, p_w_hi, p_m_hi, p_m_c1, p_m_c0])
            else:
                hub = clean_poly([p_m_hi, p_w_lo, p_w_c0, p_w_c1, p_w_hi, p_m_lo, p_m_c0, p_m_c1])
            raw.append((hub, "lobby", False))

            w_raw = []
            w_raw.append((rect_poly(0.0, -half_c, l_arm, half_c), "corridor", False))
            _subdivide_strip(rng, 0.0, -half_w, l_arm, -half_c, True, 2.8, 5.5, w_raw, ["stair"], False, False)
            _subdivide_strip(rng, 0.0, half_c, l_arm, half_w, True, 2.8, 5.5, w_raw, ["storage"], False, False)
            for poly, kind, is_c in w_raw:
                raw.append((transform_poly(poly, angle_rad=base_angle, tx=sx, ty=sy), kind, is_c))

        attach_angled_wing(l_mid, 0.0, bend, +1)
        if rng.random() < 0.7:
            attach_angled_wing(0.0, 0.0, math.pi - bend, -1)

    else:
        # Коридор вдоль плавно изогнутой или ломаной фасадной стены с комнатами с другой стороны.
        tags.append("curved")
        bw = rng.uniform(18.0, 32.0)
        depth_rooms = rng.uniform(5.0, 8.0)
        cw = rng.uniform(2.4, 3.6)
        bulge = rng.uniform(2.5, 5.5) * rng.choice([-1, 1])
        n_pts = rng.randint(5, 9)
        xs = [bw * i / n_pts for i in range(n_pts + 1)]
        # Изогнутая (синус/дуга) или ломаная линия коридора.
        smooth = rng.random() < 0.65
        ys = []
        for x in xs:
            t = x / bw
            if smooth:
                ys.append(bulge * math.sin(math.pi * t))
            else:
                ys.append(bulge * (1.0 - abs(2.0 * t - 1.0)))

        # Коридор: между кривой (xs, ys) и смещенной (xs, ys + cw).
        corr_top = [(xs[i], ys[i] + cw) for i in range(n_pts + 1)]
        corr_bot = [(xs[i], ys[i]) for i in range(n_pts + 1)]
        raw.append((ensure_ccw(corr_bot + list(reversed(corr_top))), "corridor", smooth))

        # Помещения вдоль внутренней стороны коридора (между ys + cw и ровной или смещенной стеной).
        flat_back = rng.random() < 0.5
        y_back = max(ys) + cw + depth_rooms
        special = ["stair", "toilet", "lobby"]
        k = 0
        while k < n_pts:
            k2 = min(n_pts, k + (2 if n_pts >= 8 and rng.random() < 0.45 else 1))
            bot = [(xs[m], ys[m] + cw) for m in range(k, k2 + 1)]
            if flat_back:
                top = [(xs[k2], y_back), (xs[k], y_back)]
            else:
                top = [(xs[m], ys[m] + cw + depth_rooms) for m in range(k2, k - 1, -1)]
            poly = ensure_ccw(bot + top)
            kind = special.pop(0) if special and rng.random() < 0.45 else "office"
            raw.append((poly, kind, smooth))
            k = k2

    return raw, tags, f"broken_{variant}"


# --- Сборка одного здания (FloorPlan) ---

# --- 8. Новое в v2: крупные помещения и длинные коридоры с малым числом дверей ---

def _gen_big_rooms(rng, scale_tier="large"):
    """Здание из нескольких крупных помещений: зал, склад, открытый офис, храм."""
    variant = rng.choice(["hall", "hall", "warehouse", "open_office", "church", "hall_wing"])
    raw = []
    tags = ["big-room"]
    special = ["toilet", "lobby", "stair"]
    if variant == "hall":
        bw = rng.uniform(26.0, 58.0)
        bh = rng.uniform(16.0, 34.0)
        strip = rng.uniform(3.6, 6.0)
        hh = bh - strip
        raw.append((rect_poly(0.0, 0.0, bw, hh), "hall", False))
        _subdivide_strip(rng, 0.0, hh, bw, bh, True, 4.0, 11.0, raw, special, False, False)
    elif variant == "warehouse":
        n = rng.choice([2, 2, 3])
        bw = rng.uniform(30.0, 60.0)
        bh = rng.uniform(16.0, 30.0)
        office_h = rng.uniform(3.6, 5.5) if rng.random() < 0.6 else 0.0
        cuts = [0.0]
        for i in range(1, n):
            cuts.append(bw * (i + rng.uniform(-0.12, 0.12)) / n)
        cuts.append(bw)
        for i in range(n):
            raw.append((rect_poly(cuts[i], office_h, cuts[i + 1], bh), "hall", False))
        if office_h > 0.0:
            _subdivide_strip(rng, 0.0, 0.0, bw, office_h, True, 4.0, 9.0, raw, special, False, False)
    elif variant == "open_office":
        bw = rng.uniform(24.0, 44.0)
        bh = rng.uniform(16.0, 28.0)
        cw = rng.uniform(2.2, 3.2)
        raw.append((rect_poly(0.0, 0.0, bw, bh - cw - 4.5), "office", False))
        raw.append((rect_poly(0.0, bh - cw - 4.5, bw, bh - 4.5), "corridor", False))
        _subdivide_strip(rng, 0.0, bh - 4.5, bw, bh, True, 4.0, 10.0, raw, special, False, False)
    elif variant == "church":
        bw = rng.uniform(13.0, 20.0)
        bh = rng.uniform(26.0, 40.0)
        nar = rng.uniform(3.5, 5.5)
        apse = rng.uniform(4.5, 7.0)
        ax0 = bw * rng.uniform(0.22, 0.32)
        raw.append((rect_poly(0.0, 0.0, bw, nar), "lobby", False))
        raw.append((rect_poly(0.0, nar, bw, bh - apse), "hall", False))
        raw.append((rect_poly(ax0, bh - apse, bw - ax0, bh), "hall", False))
    else:
        # Зал с боковым крылом из мелких кабинетов вдоль коридора.
        hw = rng.uniform(18.0, 34.0)
        bh = rng.uniform(16.0, 26.0)
        cw = rng.uniform(2.2, 3.0)
        wing = rng.uniform(5.5, 8.0)
        raw.append((rect_poly(0.0, 0.0, hw, bh), "hall", False))
        raw.append((rect_poly(hw, 0.0, hw + cw, bh), "corridor", False))
        _subdivide_strip(rng, hw + cw, 0.0, hw + cw + wing, bh, False, 3.5, 7.0, raw, special, False, False)
    return raw, tags, "big_rooms"


def _gen_long_corridor(rng, scale_tier="large"):
    """Длинный коридор с несколькими большими помещениями по одной стороне, мало дверей."""
    length = rng.uniform(34.0, 64.0)
    cw = rng.uniform(1.9, 3.2)
    depth = rng.uniform(5.5, 10.0)
    n = rng.randint(2, 5)
    raw = []
    tags = ["long-corridor", "corridor"]
    raw.append((rect_poly(0.0, 0.0, length, cw), "corridor", False))
    cuts = [0.0]
    for i in range(1, n):
        cuts.append(length * (i + rng.uniform(-0.15, 0.15)) / n)
    cuts.append(length)
    for i in range(n):
        w = cuts[i + 1] - cuts[i]
        kind = "hall" if (w * depth >= 75.0 and rng.random() < 0.5) else "office"
        raw.append((rect_poly(cuts[i], cw, cuts[i + 1], cw + depth), kind, False))
    return raw, tags, "long_corridor"


def _finalize_building(rng, raw_rooms, layout_type, tags, lang="ru", building_id=0, id_offset=1):
    """Нормализует координаты, поворачивает, строит стены, проемы, окна, колонны и лестницы."""
    # Случайный поворот на 0/90/180/270 и отражение.
    rot = rng.choice([0.0, 0.5 * math.pi, math.pi, 1.5 * math.pi])
    fx = rng.random() < 0.5
    fy = rng.random() < 0.5

    transformed = []
    for poly, kind, is_c in raw_rooms:
        tp = clean_poly(transform_poly(poly, angle_rad=rot, flip_x=fx, flip_y=fy))
        if len(tp) >= 3 and abs(poly_signed_area(tp)) >= 0.8:
            transformed.append((tp, kind, is_c))

    # Сдвигаем в положительную четверть (0, 0).
    all_x = [p[0] for poly, _, _ in transformed for p in poly]
    all_y = [p[1] for poly, _, _ in transformed for p in poly]
    min_x, min_y = min(all_x), min(all_y)

    rooms = []
    for idx, (poly, kind, is_c) in enumerate(transformed):
        shifted = [(p[0] - min_x, p[1] - min_y) for p in poly]
        area = abs(poly_signed_area(shifted))
        lpt, rad = compute_label_point(shifted)
        rooms.append(Room(
            id=id_offset + idx,
            poly=shifted,
            kind=kind,
            area_m2=area,
            label_pt=lpt,
            inscribed_r=rad,
            building_id=building_id,
            is_curved=is_c,
        ))

    assign_room_metadata(rng, rooms, lang=lang)

    # Толщины стен в метрах (наружные толще внутренних).
    t_ext = rng.uniform(0.28, 0.52)
    t_int = rng.uniform(0.12, 0.24)
    walls = build_walls_from_rooms(rooms, t_ext=t_ext, t_int=t_int)
    openings, windows = place_openings_and_windows(rng, rooms, walls, t_ext=t_ext, t_int=t_int)
    columns, stairs = place_columns_and_stairs(rng, rooms, openings, t_ext=t_ext, t_int=t_int)
    evac_paths, signs = build_evac_paths_and_signs(rng, rooms, openings)

    xs = [p[0] for r in rooms for p in r.poly]
    ys = [p[1] for r in rooms for p in r.poly]
    bbox = (min(xs), min(ys), max(xs), max(ys))

    if any(r.area_m2 >= 300.0 for r in rooms) and "huge-hall" not in tags:
        tags.append("huge-hall")
    if any(r.area_m2 <= 3.5 for r in rooms) and "tiny-rooms" not in tags:
        tags.append("tiny-rooms")
    if any(r.kind == "cubicle" for r in rooms) and "cubicles" not in tags:
        tags.append("cubicles")
    if columns and "columns" not in tags:
        tags.append("columns")

    return FloorPlan(
        rooms=rooms, walls=walls, openings=openings, windows=windows,
        columns=columns, stairs=stairs, evac_paths=evac_paths, signs=signs,
        bbox=bbox, layout_type=layout_type, tags=list(dict.fromkeys(tags)),
        t_ext=t_ext, t_int=t_int, building_count=1, building_bboxes=[bbox],
    )


def _generate_single_building(rng, layout_family=None, scale_tier=None, lang="ru", building_id=0, id_offset=1):
    if layout_family is None:
        r = rng.random()
        if r < 0.28:
            layout_family = "bsp_rect"
        elif r < 0.54:
            layout_family = "wing_shape"
        elif r < 0.66:
            layout_family = "courtyard"
        elif r < 0.77:
            layout_family = "open_hall"
        elif r < 0.86:
            layout_family = "arc_wing"
        elif r < 0.94:
            layout_family = "rotunda"
        else:
            layout_family = "broken"

    if scale_tier is None:
        st_r = rng.random()
        scale_tier = "small" if st_r < 0.25 else ("medium" if st_r < 0.78 else "large")

    if layout_family == "bsp_rect":
        raw, tags, ltype = _gen_bsp_rect(rng, scale_tier)
    elif layout_family == "wing_shape":
        raw, tags, ltype = _gen_wing_shape(rng, scale_tier)
    elif layout_family == "courtyard":
        raw, tags, ltype = _gen_courtyard(rng, scale_tier)
    elif layout_family == "open_hall":
        raw, tags, ltype = _gen_open_hall_complex(rng, "large")
    elif layout_family == "big_rooms":
        raw, tags, ltype = _gen_big_rooms(rng, scale_tier)
    elif layout_family == "long_corridor":
        raw, tags, ltype = _gen_long_corridor(rng, scale_tier)
    elif layout_family == "arc_wing":
        raw, tags, ltype = _gen_arc_wing(rng, scale_tier)
    elif layout_family == "rotunda":
        raw, tags, ltype = _gen_rotunda_wings(rng, scale_tier)
    else:
        raw, tags, ltype = _gen_broken_corridor(rng, scale_tier)

    return _finalize_building(rng, raw, ltype, tags, lang=lang, building_id=building_id, id_offset=id_offset)


def _shift_plan(plan, dx, dy):
    """Сдвигает все координаты плана на (dx, dy)."""
    for r in plan.rooms:
        r.poly = [(p[0] + dx, p[1] + dy) for p in r.poly]
        r.label_pt = (r.label_pt[0] + dx, r.label_pt[1] + dy)
    for w in plan.walls:
        w.p1 = (w.p1[0] + dx, w.p1[1] + dy)
        w.p2 = (w.p2[0] + dx, w.p2[1] + dy)
    for op in plan.openings:
        op.p1 = (op.p1[0] + dx, op.p1[1] + dy)
        op.p2 = (op.p2[0] + dx, op.p2[1] + dy)
    for win in plan.windows:
        win.p1 = (win.p1[0] + dx, win.p1[1] + dy)
        win.p2 = (win.p2[0] + dx, win.p2[1] + dy)
    for c in plan.columns:
        c.cx += dx
        c.cy += dy
    for s in plan.stairs:
        s.poly = [(p[0] + dx, p[1] + dy) for p in s.poly]
        s.cx += dx
        s.cy += dy
    for path in plan.evac_paths:
        for i in range(len(path)):
            path[i] = (path[i][0] + dx, path[i][1] + dy)
    for sg in plan.signs:
        sg.x += dx
        sg.y += dy
    x0, y0, x1, y1 = plan.bbox
    plan.bbox = (x0 + dx, y0 + dy, x1 + dx, y1 + dy)
    plan.building_bboxes = [(b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy) for b in plan.building_bboxes]


def generate_plan(rng, lang="ru", layout_family=None, multi_building=None):
    """Генерирует готовый план: одно здание или 2-3 отдельных корпуса на листе."""
    if multi_building is None:
        multi_building = (layout_family is None) and (rng.random() < 0.14)

    if not multi_building:
        return _generate_single_building(rng, layout_family=layout_family, lang=lang)

    # 2 или 3 отдельных здания на одном листе.
    n_b = 2 if rng.random() < 0.72 else 3
    plans = []
    next_id = 1
    for b_idx in range(n_b):
        fam = rng.choice(["bsp_rect", "wing_shape", "bsp_rect", "rotunda"])
        sub = _generate_single_building(
            rng, layout_family=fam, scale_tier="small",
            lang=lang, building_id=b_idx, id_offset=next_id,
        )
        next_id += len(sub.rooms)
        plans.append(sub)

    # Располагаем корпуса рядом (горизонтально или вертикально) с зазором.
    horiz = rng.random() < 0.65
    gap = rng.uniform(3.5, 7.0)
    cursor = 0.0
    combined = FloorPlan(
        layout_type=f"multi_{n_b}",
        tags=["multi-building"],
        t_ext=plans[0].t_ext,
        t_int=plans[0].t_int,
        building_count=n_b,
    )
    for sub in plans:
        bw = sub.bbox[2] - sub.bbox[0]
        bh = sub.bbox[3] - sub.bbox[1]
        if horiz:
            _shift_plan(sub, cursor, rng.uniform(0.0, 2.5))
            cursor += bw + gap
        else:
            _shift_plan(sub, rng.uniform(0.0, 2.5), cursor)
            cursor += bh + gap
        combined.rooms.extend(sub.rooms)
        combined.walls.extend(sub.walls)
        combined.openings.extend(sub.openings)
        combined.windows.extend(sub.windows)
        combined.columns.extend(sub.columns)
        combined.stairs.extend(sub.stairs)
        combined.evac_paths.extend(sub.evac_paths)
        combined.signs.extend(sub.signs)
        combined.building_bboxes.extend(sub.building_bboxes)
        for t in sub.tags:
            if t not in combined.tags:
                combined.tags.append(t)

    xs = [p[0] for r in combined.rooms for p in r.poly]
    ys = [p[1] for r in combined.rooms for p in r.poly]
    combined.bbox = (min(xs), min(ys), max(xs), max(ys))
    return combined
