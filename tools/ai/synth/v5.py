# Дополнения набора v5: открытые веранды и колоннады, окна-засечки, простенки и стеллажи в залах,
# разреженные подписи помещений и кружки, план на инфопанели с текстом, несколько этажей на листе.

import math
import numpy as np
from PIL import Image, ImageDraw

from . import fonts, labels as lbl_mod, layout, styles

SS = 2

# Вероятности признаков v5 по виду плана.
FEATURE_RATES = {
    "colonnade": {
        "bti": 0.21,
        "scan": 0.21,
        "sketch": 0.21,
        "cad": 0.21,
        "other": 0.085,
    },
    "window_ticks": {
        "bti": 0.35,
        "scan": 0.35,
        "sketch": 0.35,
        "cad": 0.35,
    },
    "piers": 0.30,
    "spaced_names": {
        "bti": 0.25,
        "scan": 0.25,
        "cad": 0.25,
    },
    "panel": {
        "evacuation": 0.135,
        "photo": 0.025,
    },
    "multi": {
        "bti": 0.10,
        "scan": 0.10,
        "cad": 0.10,
    },
}

SPACED_WORDS = {
    "ru": [
        "ЧИТАЛЬНЫЙ ЗАЛ", "КНИГОХРАНИЛИЩЕ", "ГЛАВНЫЙ ЗАЛ", "ВЕСТИБЮЛЬ",
        "ГАЛЕРЕЯ", "АКТОВЫЙ ЗАЛ", "ЭКСПОЗИЦИЯ", "БИБЛИОТЕКА",
        "ТОРГОВЫЙ ЗАЛ", "ЗАЛ ОЖИДАНИЯ", "СТОЛОВАЯ", "АРХИВ",
        "МАСТЕРСКАЯ", "КАНЦЕЛЯРИЯ", "КОРИДОР", "ПАВИЛЬОН",
    ],
    "kz": [
        "ОҚУ ЗАЛЫ", "КІТАПХАНА", "МӘЖІЛІС ЗАЛЫ", "ВЕСТИБЮЛЬ",
        "ГАЛЕРЕЯ", "МҰРАҒАТ", "ДӘЛІЗ", "АСХАНА",
        "КӨРМЕ ЗАЛЫ", "КҮТУ ЗАЛЫ", "САУДА ЗАЛЫ", "КЕҢСЕ",
    ],
    "lat": [
        "READING ROOM", "BOOK STACKS", "MAIN HALL", "GALLERY",
        "VESTIBULE", "LIBRARY", "ARCHIVE", "CORRIDOR",
        "CONCOURSE", "EXHIBITION", "MAGAZIN", "AUDITORIUM",
        "BÜCHER-MAGAZIN", "LESESAAL", "OFFICE HALL",
    ],
}

OUTSIDE_SPACED = {
    "ru": ["ПЕРВЫЙ ЭТАЖ", "ВТОРОЙ ЭТАЖ", "ПЛАН ЭТАЖА", "ГЛАВНЫЙ КОРПУС", "ФАСАД"],
    "kz": ["БІРІНШІ ҚАБАТ", "ЕКІНШІ ҚАБАТ", "ҚАБАТ ЖОСПАРЫ"],
    "lat": ["FIRST FLOOR", "GROUND FLOOR", "ERDGESCHOSS", "MAIN FLOOR", "PLAN"],
}

MULTI_CAPTIONS = {
    "ru": [
        ("План 1-го этажа", "План 2-го этажа", "План 3-го этажа"),
        ("1 ЭТАЖ", "2 ЭТАЖ", "3 ЭТАЖ"),
        ("План подвала", "План 1 этажа", "План типового этажа"),
        ("План первого этажа", "План верхних этажей", "План мансарды"),
    ],
    "kz": [
        ("1-қабат жоспары", "2-қабат жоспары", "3-қабат жоспары"),
        ("1 ҚАБАТ", "2 ҚАБАТ", "ЖЕРТӨЛЕ"),
    ],
    "lat": [
        ("Ground Floor Plan", "First Floor Plan", "Second Floor Plan"),
        ("Plan of First Floor", "Plan of Upper Floors", "Plan of Attic"),
        ("Second Floor Plan", "Typical Office Floor", "Basement Plan"),
    ],
}

MULTI_TITLES = {
    "ru": ["ПОЭТАЖНЫЕ ПЛАНЫ ЗДАНИЯ", "ПЛАНЫ ЭТАЖЕЙ", "ЛИСТ 2. ПОЭТАЖНЫЙ ПЛАН", "АРХИТЕКТУРНЫЕ ПЛАНЫ"],
    "kz": ["ҒИМАРАТТЫҢ ҚАБАТ ЖОСПАРЛАРЫ", "ҚАБАТ ЖОСПАРЛАРЫ", "ПАРАҚ 2"],
    "lat": ["FLOOR PLANS", "TYPICAL FLOOR PLANS", "ELEVATOR APARTMENT HOUSE", "BUILDING PLANS"],
}

PANEL_CONTENT = {
    "ru": {
        "headings": ["ПРИ ПОЖАРЕ", "ДЕЙСТВИЯ ПРИ ПОЖАРЕ", "ПЛАН ЭВАКУАЦИИ", "ПОЖАРНАЯ БЕЗОПАСНОСТЬ"],
        "block1": [
            "При срабатывании пожарной сигнализации",
            "необходимо немедленно покинуть помещение",
            "по ближайшему эвакуационному выходу.",
            "Если вы обнаружили очаг возгорания,",
            "нажмите кнопку пожарной тревоги и",
            "сообщите по телефону 101 или 112.",
            "Следуйте указателям эвакуации к месту",
            "сбора на безопасном расстоянии от здания.",
        ],
        "band": [
            "НЕ ПОЛЬЗУЙТЕСЬ ЛИФТОМ! ИДИТЕ ПО ЛЕСТНИЦЕ",
            "ПРИ ПОЖАРЕ ЗВОНИТЕ 101 ИЛИ 112",
            "ЭВАКУАЦИЯ ТОЛЬКО ПО ЛЕСТНИЧНЫМ МАРШАМ",
        ],
        "block2_title": "ПРАВИЛА БЕЗОПАСНОСТИ",
        "block2": [
            "Закрывайте за собой двери для сдерживания",
            "распространения дыма. При задымлении",
            "передвигайтесь пригнувшись вдоль стен.",
            "Ознакомьтесь заранее с расположением",
            "огнетушителей и ближайших выходов.",
        ],
        "footer": [
            "Если вам нужна помощь при эвакуации, сообщите дежурному персоналу.",
            "Ответственный за пожарную безопасность: дежурный администратор, тел. 101 / 112.",
        ],
    },
    "kz": {
        "headings": ["ӨРТ КЕЗІНДЕГІ ӘРЕКЕТТЕР", "ЭВАКУАЦИЯ ЖОСПАРЫ", "ӨРТ ҚАУІПСІЗДІГІ"],
        "block1": [
            "Өрт дабылы іске қосылған кезде ғимараттан",
            "жақын маңдағы эвакуациялық шығу арқылы",
            "дереу шығыңыз. Өрт ошағын байқасаңыз,",
            "дабыл түймесін басып, 101 немесе 112",
            "нөміріне хабарласыңыз. Белгілер бойынша",
            "қауіпсіз жиналу орнына өтіңіз.",
        ],
        "band": [
            "ЛИФТІНІ ПАЙДАЛАНБАҢЫЗ! БАСПАЛДАҚПЕН ШЫҒЫҢЫЗ",
            "ӨРТ КЕЗІНДЕ 101 НЕМЕСЕ 112 НӨМІРІНЕ ҚОҢЫРАУ ШАЛЫҢЫЗ",
        ],
        "block2_title": "ҚАУІПСІЗДІК ЕРЕЖЕЛЕРІ",
        "block2": [
            "Түтін таралмауы үшін есіктерді жабыңыз.",
            "Өрт сөндіргіштер мен шығу есіктерінің",
            "орналасуын алдын ала қарап алыңыз.",
            "Дүрбелеңге түспей, кезекшінің нұсқауын",
            "орындаңыз.",
        ],
        "footer": [
            "Көмек қажет болса, кезекші қызметкерге хабарласыңыз. Тел.: 101 / 112.",
        ],
    },
    "lat": {
        "headings": ["IN CASE OF FIRE", "FIRE SAFETY PLAN", "EMERGENCY EVACUATION"],
        "block1": [
            "A continuous sounding of the fire alarm",
            "indicates an emergency. Leave the building",
            "immediately using the nearest available",
            "staircase or emergency exit.",
            "If you discover a fire, activate the",
            "nearest alarm call point and inform",
            "reception. Assemble outside at the",
            "designated assembly point.",
        ],
        "band": [
            "USE EMERGENCY STAIRS FOR EXIT, DO NOT USE LIFTS",
            "IN EMERGENCY CALL 112 / 101 IMMEDIATELY",
        ],
        "block2_title": "FOR YOUR SECURITY",
        "block2": [
            "Keep fire doors closed to prevent smoke",
            "spread. Check the location of the nearest",
            "exit and fire extinguisher on the plan.",
            "Follow green directional signs along the",
            "corridor to the nearest staircase.",
        ],
        "footer": [
            "If you require assistance in the event of a fire, please advise reception on arrival.",
        ],
    },
}

PANEL_LEGEND_LAT = [
    ("exit", "Fire exit"),
    ("arrow", "Escape route"),
    ("here", "You are here"),
    ("ext", "Fire extinguisher"),
    ("button", "Fire alarm"),
    ("hydrant", "Fire hydrant"),
]


def pick_features(rng, kind, will_photo=False):
    """Выбирает признаки v5 отдельным генератором, не затрагивая потоки v1-v4."""
    col_rate = FEATURE_RATES["colonnade"].get(kind, FEATURE_RATES["colonnade"]["other"])
    wt_rate = FEATURE_RATES["window_ticks"].get(kind, 0.0)
    sp_rate = FEATURE_RATES["spaced_names"].get(kind, 0.0)
    pn_rate = FEATURE_RATES["panel"].get(kind, 0.0)
    mu_rate = FEATURE_RATES["multi"].get(kind, 0.0)
    return {
        "colonnade": rng.random() < col_rate,
        "window_ticks": rng.random() < wt_rate,
        "piers": rng.random() < FEATURE_RATES["piers"],
        "spaced_names": rng.random() < sp_rate,
        "panel": rng.random() < pn_rate,
        "multi": rng.random() < mu_rate,
    }


def _pt(x, y, pl, ss=SS):
    return ((pl.ox + x * pl.px_per_m) * ss, (pl.oy + y * pl.px_per_m) * ss)


def _rect_intersects_any_room(rect, plan, pad=0.15):
    rx0, ry0, rx1, ry1 = rect
    rx0 -= pad
    ry0 -= pad
    rx1 += pad
    ry1 += pad
    for r in plan.rooms:
        bx0, by0, bx1, by1 = layout.poly_bbox(r.poly)
        if rx1 > bx0 and rx0 < bx1 and ry1 > by0 and ry0 < by1:
            return True
    return False


def _point_near_any_room(px, py, plan, margin=0.6):
    for r in plan.rooms:
        bx0, by0, bx1, by1 = layout.poly_bbox(r.poly)
        if bx0 - margin <= px <= bx1 + margin and by0 - margin <= py <= by1 + margin:
            if layout.point_in_poly(px, py, r.poly):
                return True
            if layout.min_dist_to_poly_edges(px, py, r.poly) < margin:
                return True
    return False


# --- 1. Окна-засечки, тонкие линии и разрывы наружных стен (v5-window-ticks) ---

def apply_window_ticks(r5, plan, state):
    """Переключает окна наружных стен на засечки, тонкий разрыв или просвет (метка остаётся 1)."""
    if not plan.windows:
        # Запасной путь: добавляем несколько окон на свободные наружные стены.
        for w in plan.walls:
            if not w.is_ext or w.is_curved:
                continue
            dx = w.p2[0] - w.p1[0]
            dy = w.p2[1] - w.p1[1]
            l = math.hypot(dx, dy)
            if l < 2.2:
                continue
            tx, ty = dx / l, dy / l
            nx, ny = -ty, tx
            mx = 0.5 * (w.p1[0] + w.p2[0])
            my = 0.5 * (w.p1[1] + w.p2[1])
            conflict = False
            for op in plan.openings:
                ox = 0.5 * (op.p1[0] + op.p2[0])
                oy = 0.5 * (op.p1[1] + op.p2[1])
                if math.hypot(mx - ox, my - oy) < 1.8:
                    conflict = True
                    break
            if conflict:
                continue
            hw = min(0.7, 0.25 * l)
            plan.windows.append(layout.Window(
                p1=(mx - tx * hw, my - ty * hw),
                p2=(mx + tx * hw, my + ty * hw),
                thick=w.thick, nx=nx, ny=ny, width_m=2.0 * hw, style="v5_ticks",
            ))
            if len(plan.windows) >= 4:
                break

    if not plan.windows:
        return False

    roll = r5.random()
    if roll < 0.32:
        mode = "v5_ticks"
    elif roll < 0.60:
        mode = "v5_ticks_thin"
    elif roll < 0.82:
        mode = "v5_thin_gap"
    else:
        mode = "v5_break"

    mix = r5.random() < 0.15
    for win in plan.windows:
        if mix and r5.random() < 0.35:
            win.style = r5.choice(["v5_ticks", "v5_ticks_thin", "v5_thin_gap"])
        else:
            win.style = mode

    state["window_ticks"] = mode
    return True


# --- 2. Веранда, крыльцо, галерея или аркада с колоннами (v5-colonnade) ---

def _merge_intervals(segs, max_gap=2.2):
    if not segs:
        return []
    segs = sorted(segs)
    out = [list(segs[0])]
    for a, b in segs[1:]:
        if a <= out[-1][1] + max_gap:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


def _find_outer_faces(plan):
    """Ищет пригодные наружные стороны первого корпуса (top, bottom, left, right)."""
    if not plan.building_bboxes:
        return {}
    bx0, by0, bx1, by1 = plan.building_bboxes[0]
    rooms_by_id = {r.id: r for r in plan.rooms}
    tol = 0.28

    raw = {"top": [], "bottom": [], "left": [], "right": []}
    for w in plan.walls:
        if not w.is_ext or w.is_curved:
            continue
        r_a = rooms_by_id.get(w.room_a)
        if r_a is not None and r_a.building_id != 0:
            continue
        x1, y1 = w.p1
        x2, y2 = w.p2
        if abs(y1 - y2) < 0.08:
            ym = 0.5 * (y1 + y2)
            u0, u1 = min(x1, x2), max(x1, x2)
            if u1 - u0 < 0.5:
                continue
            if abs(ym - by0) <= tol:
                raw["top"].append((u0, u1))
            elif abs(ym - by1) <= tol:
                raw["bottom"].append((u0, u1))
        elif abs(x1 - x2) < 0.08:
            xm = 0.5 * (x1 + x2)
            v0, v1 = min(y1, y2), max(y1, y2)
            if v1 - v0 < 0.5:
                continue
            if abs(xm - bx0) <= tol:
                raw["left"].append((v0, v1))
            elif abs(xm - bx1) <= tol:
                raw["right"].append((v0, v1))

    faces = {}
    for side, segs in raw.items():
        merged = _merge_intervals(segs, max_gap=2.5)
        if not merged:
            continue
        best = max(merged, key=lambda s: s[1] - s[0])
        if best[1] - best[0] >= 3.8:
            faces[side] = best
    return faces


def _space_cols_along(p_start, p_end, pitch):
    dx = p_end[0] - p_start[0]
    dy = p_end[1] - p_start[1]
    dist = math.hypot(dx, dy)
    if dist < 1e-3:
        return [p_start]
    n_seg = max(1, int(round(dist / pitch)))
    return [
        (p_start[0] + dx * i / n_seg, p_start[1] + dy * i / n_seg)
        for i in range(n_seg + 1)
    ]


def apply_colonnade(r5, plan, state):
    """Строит открытую веранду/галерею с рядом колонн вдоль 1 или 2 наружных сторон здания."""
    if not plan.building_bboxes:
        return False
    bx0, by0, bx1, by1 = plan.building_bboxes[0]
    faces = _find_outer_faces(plan)
    if not faces:
        # Запасной путь для изогнутых корпусов: берём продольную сторону габарита, если она свободна.
        if bx1 - bx0 >= 5.0:
            faces["bottom"] = (bx0 + 0.1 * (bx1 - bx0), bx1 - 0.1 * (bx1 - bx0))
        else:
            return False

    depth = r5.uniform(2.0, 4.0)
    col_sz = r5.uniform(0.30, 0.60)
    pitch = r5.uniform(2.0, 4.0)
    col_shape = "circle" if r5.random() < 0.52 else "rect"
    col_filled = r5.random() < 0.62

    rl = r5.random()
    rail_style = "solid" if rl < 0.50 else ("dashed" if rl < 0.78 else "none")
    want_steps = r5.random() < 0.50
    want_deck = r5.random() < 0.18

    # Пробуем 2 смежные стороны (Г-образная веранда), если они встречаются в углу корпуса.
    adj_pairs = [
        ("bottom", "right", (bx1, by1)),
        ("bottom", "left", (bx0, by1)),
        ("top", "right", (bx1, by0)),
        ("top", "left", (bx0, by0)),
    ]
    valid_pairs = []
    for s_h, s_v, (cx, cy) in adj_pairs:
        if s_h not in faces or s_v not in faces:
            continue
        uh0, uh1 = faces[s_h]
        vv0, vv1 = faces[s_v]
        near_h = (abs(uh1 - cx) < 1.5) if cx == bx1 else (abs(uh0 - cx) < 1.5)
        near_v = (abs(vv1 - cy) < 1.5) if cy == by1 else (abs(vv0 - cy) < 1.5)
        if near_h and near_v:
            valid_pairs.append((s_h, s_v, cx, cy))

    def _side_rect(side, span, d):
        a, b = span
        if side == "bottom":
            return (a, by1 + 0.05, b, by1 + d + 1.4)
        if side == "top":
            return (a, by0 - d - 1.4, b, by0 - 0.05)
        if side == "left":
            return (bx0 - d - 1.4, a, bx0 - 0.05, b)
        return (bx1 + 0.05, a, bx1 + d + 1.4, b)

    # Отфильтровываем стороны, где веранда задела бы другой корпус.
    ok_faces = {s: sp for s, sp in faces.items() if not _rect_intersects_any_room(_side_rect(s, sp, depth), plan, pad=0.0)}
    if not ok_faces:
        return False

    valid_pairs = [p for p in valid_pairs if p[0] in ok_faces and p[1] in ok_faces]
    use_two = bool(valid_pairs) and (r5.random() < 0.40)

    cols = []
    rail_polys = []
    floor_polys = []
    steps_info = None

    if use_two:
        s_h, s_v, cx, cy = r5.choice(valid_pairs)
        uh0, uh1 = ok_faces[s_h]
        vv0, vv1 = ok_faces[s_v]
        sx = 1.0 if cx == bx1 else -1.0
        sy = 1.0 if cy == by1 else -1.0
        y_outer = cy + sy * depth
        x_outer = cx + sx * depth
        u_far = uh0 if sx > 0 else uh1
        v_far = vv0 if sy > 0 else vv1

        # Колонны по горизонтальной и вертикальной веткам с общей угловой колонной.
        c_h = _space_cols_along((u_far, y_outer), (x_outer, y_outer), pitch)
        c_v = _space_cols_along((x_outer, v_far), (x_outer, y_outer), pitch)
        cols = c_h + c_v[:-1]
        if depth >= 3.1 and r5.random() < 0.45:
            cols.append((u_far, cy + 0.5 * sy * depth))
            cols.append((cx + 0.5 * sx * depth, v_far))

        rail_polys.append([(u_far, cy), (u_far, y_outer), (x_outer, y_outer), (x_outer, v_far), (cx, v_far)])
        # Два прямоугольника пола веранды (класс 0).
        floor_polys.append([(min(u_far, x_outer), min(cy, y_outer)), (max(u_far, x_outer), min(cy, y_outer)),
                            (max(u_far, x_outer), max(cy, y_outer)), (min(u_far, x_outer), max(cy, y_outer))])
        floor_polys.append([(min(cx, x_outer), min(v_far, y_outer)), (max(cx, x_outer), min(v_far, y_outer)),
                            (max(cx, x_outer), max(v_far, y_outer)), (min(cx, x_outer), max(v_far, y_outer))])
        if want_steps:
            # Ступени на более длинной стороне.
            if abs(x_outer - u_far) >= abs(y_outer - v_far):
                sm = 0.5 * (u_far + x_outer)
                sw = min(abs(x_outer - u_far) * 0.45, r5.uniform(1.8, 4.2))
                steps_info = ("h", sm - 0.5 * sw, sm + 0.5 * sw, y_outer, sy, r5.randint(2, 4))
            else:
                sm = 0.5 * (v_far + y_outer)
                sw = min(abs(y_outer - v_far) * 0.45, r5.uniform(1.8, 4.2))
                steps_info = ("v", sm - 0.5 * sw, sm + 0.5 * sw, x_outer, sx, r5.randint(2, 4))
    else:
        side = r5.choice(list(ok_faces.keys()))
        a, b = ok_faces[side]
        span = b - a
        # Полная веранда вдоль стены или частичное крыльцо.
        if span >= 7.5 and r5.random() < 0.35:
            sub_len = r5.uniform(max(4.0, 0.45 * span), 0.82 * span)
            off = r5.uniform(0.0, span - sub_len)
            a, b = a + off, a + off + sub_len

        if side in ("bottom", "top"):
            y_wall = by1 if side == "bottom" else by0
            sy = 1.0 if side == "bottom" else -1.0
            y_outer = y_wall + sy * depth
            cols = _space_cols_along((a, y_outer), (b, y_outer), pitch)
            if depth >= 3.1 and r5.random() < 0.45:
                cols.append((a, y_wall + 0.5 * sy * depth))
                cols.append((b, y_wall + 0.5 * sy * depth))
            if r5.random() < 0.72:
                rail_polys.append([(a, y_wall), (a, y_outer), (b, y_outer), (b, y_wall)])
            else:
                rail_polys.append([(a, y_outer), (b, y_outer)])
            floor_polys.append([(a, min(y_wall, y_outer)), (b, min(y_wall, y_outer)),
                                (b, max(y_wall, y_outer)), (a, max(y_wall, y_outer))])
            if want_steps:
                sm = a + (b - a) * r5.uniform(0.32, 0.68)
                sw = min((b - a) * 0.55, r5.uniform(1.6, 4.2))
                steps_info = ("h", max(a + 0.2, sm - 0.5 * sw), min(b - 0.2, sm + 0.5 * sw), y_outer, sy, r5.randint(2, 5))
        else:
            x_wall = bx0 if side == "left" else bx1
            sx = -1.0 if side == "left" else 1.0
            x_outer = x_wall + sx * depth
            cols = _space_cols_along((x_outer, a), (x_outer, b), pitch)
            if depth >= 3.1 and r5.random() < 0.45:
                cols.append((x_wall + 0.5 * sx * depth, a))
                cols.append((x_wall + 0.5 * sx * depth, b))
            if r5.random() < 0.72:
                rail_polys.append([(x_wall, a), (x_outer, a), (x_outer, b), (x_wall, b)])
            else:
                rail_polys.append([(x_outer, a), (x_outer, b)])
            floor_polys.append([(min(x_wall, x_outer), a), (max(x_wall, x_outer), a),
                                (max(x_wall, x_outer), b), (min(x_wall, x_outer), b)])
            if want_steps:
                sm = a + (b - a) * r5.uniform(0.32, 0.68)
                sw = min((b - a) * 0.55, r5.uniform(1.6, 4.2))
                steps_info = ("v", max(a + 0.2, sm - 0.5 * sw), min(b - 0.2, sm + 0.5 * sw), x_outer, sx, r5.randint(2, 5))

    # Отбрасываем колонны, случайно оказавшиеся слишком близко к стенам любого помещения.
    clean_cols = [c for c in cols if not _point_near_any_room(c[0], c[1], plan, margin=max(0.7, 0.5 * col_sz + 0.45))]
    if len(clean_cols) < 2:
        return False

    # Расширяем общий bbox плана, чтобы веранда и ступени не обрезались краем листа.
    xs = [plan.bbox[0], plan.bbox[2]] + [c[0] - 0.6 * col_sz for c in clean_cols] + [c[0] + 0.6 * col_sz for c in clean_cols]
    ys = [plan.bbox[1], plan.bbox[3]] + [c[1] - 0.6 * col_sz for c in clean_cols] + [c[1] + 0.6 * col_sz for c in clean_cols]
    if steps_info is not None:
        ori, sa, sb, base_c, sgn, n_st = steps_info
        st_reach = n_st * 0.34 + 0.3
        if ori == "h":
            xs.extend([sa, sb])
            ys.append(base_c + sgn * st_reach)
        else:
            ys.extend([sa, sb])
            xs.append(base_c + sgn * st_reach)
    plan.bbox = (min(xs), min(ys), max(xs), max(ys))

    state["colonnade"] = {
        "columns": clean_cols,
        "col_sz": col_sz,
        "col_shape": col_shape,
        "col_filled": col_filled,
        "rail_style": rail_style,
        "rail_polys": rail_polys,
        "floor_polys": floor_polys,
        "steps": steps_info,
        "want_deck": want_deck,
        "depth": depth,
    }
    return True


# --- 3. Простенки, стеллажи и осевой ряд мелких колонн в больших залах (v5-piers) ---

def find_pier_halls(plan):
    """Ищет прямоугольные залы площадью от 60 м2, пригодные для простенков и стеллажей."""
    cands = []
    for r in plan.rooms:
        if r.is_curved or r.area_m2 < 60.0 or len(r.poly) != 4:
            continue
        if r.kind not in ("hall", "lobby", "office"):
            continue
        x0, y0, x1, y1 = layout.poly_bbox(r.poly)
        rw = x1 - x0
        rh = y1 - y0
        if abs(rw * rh - r.area_m2) > 0.6:
            continue
        if min(rw, rh) < 4.5 or max(rw, rh) < 7.5:
            continue
        cands.append((0 if r.kind in ("hall", "lobby") else 1, -r.area_m2, r))
    cands.sort(key=lambda t: (t[0], t[1]))
    return [t[2] for t in cands]


def apply_piers(r5, plan, state):
    """Добавляет в крупные залы короткие простенки (класс 1), стеллажи (класс 3) и осевые колонны (класс 1)."""
    halls = find_pier_halls(plan)
    if not halls:
        return False

    n_pick = 2 if (len(halls) >= 2 and r5.random() < 0.30) else 1
    chosen = halls[:n_pick]
    hall_specs = []

    for r in chosen:
        x0, y0, x1, y1 = layout.poly_bbox(r.poly)
        rw, rh = x1 - x0, y1 - y0
        horiz = rw >= rh
        L = rw if horiz else rh
        W = rh if horiz else rw

        def to_world(u, v):
            return (x0 + u, y0 + v) if horiz else (x0 + v, y0 + u)

        def to_local(wx, wy):
            return (wx - x0, wy - y0) if horiz else (wy - y0, wx - x0)

        # Проекции проемов и окон на стороны зала в локальных координатах (u, v).
        op_side0 = []
        op_side1 = []
        op_ends = []
        for op in plan.openings:
            if op.room_a != r.id and op.room_b != r.id:
                continue
            u1, v1 = to_local(op.p1[0], op.p1[1])
            u2, v2 = to_local(op.p2[0], op.p2[1])
            um = 0.5 * (u1 + u2)
            vm = 0.5 * (v1 + v2)
            half_w = 0.5 * op.width_m
            if vm < 0.35:
                op_side0.append((um - half_w, um + half_w))
            elif vm > W - 0.35:
                op_side1.append((um - half_w, um + half_w))
            else:
                op_ends.append((um, vm, half_w))

        win_side0 = []
        win_side1 = []
        for win in plan.windows:
            u1, v1 = to_local(win.p1[0], win.p1[1])
            u2, v2 = to_local(win.p2[0], win.p2[1])
            um = 0.5 * (u1 + u2)
            vm = 0.5 * (v1 + v2)
            if -0.35 <= um <= L + 0.35:
                if abs(vm) < 0.35:
                    win_side0.append(um)
                elif abs(vm - W) < 0.35:
                    win_side1.append(um)
        win_side0.sort()
        win_side1.sort()

        both_sides = (W >= 5.5) and (r5.random() < 0.75)
        want_axial = (W >= 6.4) and (L >= 9.5) and (r5.random() < 0.55)
        col_sz = r5.uniform(0.30, 0.52)

        # Запас >= 1.25 м между концами простенков и колоннами / противоположной стеной.
        if want_axial:
            max_stub = min(1.5, 0.5 * W - 0.5 * col_sz - 1.35, 0.25 * W)
        elif both_sides:
            max_stub = min(1.5, 0.5 * (W - 2.2), 0.26 * W)
        else:
            max_stub = min(1.5, W - 2.2, 0.26 * W)

        if max_stub < 0.42:
            want_axial = False
            both_sides = False
            max_stub = min(1.5, W - 2.0, 0.26 * W)
        if max_stub < 0.40:
            continue

        stub_len = r5.uniform(0.42, max_stub)
        stub_thick = r5.uniform(0.28, 0.52)

        def pick_pier_us(win_us, op_iv):
            us = []
            if len(win_us) >= 2:
                # Ставим простенки строго между окнами, если шаги подходят.
                for i in range(len(win_us) - 1):
                    mid = 0.5 * (win_us[i] + win_us[i + 1])
                    if 1.1 <= mid <= L - 1.1:
                        us.append(mid)
            if len(us) < 2:
                pitch = r5.uniform(2.2, 4.2)
                n_bays = max(3, min(11, int(round(L / pitch))))
                us = [L * k / n_bays for k in range(1, n_bays)]
            # Отступ от дверей и углов.
            good = []
            for u in us:
                if u < 1.0 or u > L - 1.0:
                    continue
                if any(a - 0.75 <= u <= b + 0.75 for a, b in op_iv):
                    continue
                if good and u - good[-1] < 1.4:
                    continue
                good.append(u)
            return good

        sides_active = [0, 1] if both_sides else [0 if r5.random() < 0.5 else 1]
        stubs = []  # (wx0, wy0, wx1, wy1) в метрах
        stub_us_all = []
        for s_idx in sides_active:
            us = pick_pier_us(win_side0 if s_idx == 0 else win_side1, op_side0 if s_idx == 0 else op_side1)
            if not us:
                continue
            stub_us_all.extend(us)
            ht = 0.5 * stub_thick
            for u in us:
                va, vb = (0.0, stub_len) if s_idx == 0 else (W - stub_len, W)
                pa = to_world(u - ht, va)
                pb = to_world(u + ht, vb)
                stubs.append((min(pa[0], pb[0]), min(pa[1], pb[1]), max(pa[0], pb[0]), max(pa[1], pb[1])))

        if not stubs:
            continue

        # Осевой пунктирный ряд мелких колонн по центру зала.
        axial_cols = []
        axial_shape = "rect" if r5.random() < 0.60 else "circle"
        axial_line = None
        if want_axial:
            # Убираем случайную сетку обычных колонн в этом зале, чтобы не смешивать два ритма.
            plan.columns = [c for c in plan.columns if c.room_id != r.id]
            col_pitch = r5.uniform(1.8, 3.3)
            u_min = 1.6
            u_max = L - 1.6
            if u_max > u_min + 2.0:
                n_c = max(2, int((u_max - u_min) / col_pitch) + 1)
                # Контроль доли площади колонн (<= 2.6% зала) ради IoU внешнего полигона >= 0.93.
                max_n = max(2, int(0.026 * r.area_m2 / max(0.09, col_sz * col_sz)))
                n_c = min(n_c, max_n, 14)
                for k in range(n_c):
                    uc = u_min + (u_max - u_min) * (k / max(1, n_c - 1))
                    # Отступ от дверей в торцевых стенах.
                    if any(math.hypot(uc - ou, 0.5 * W - ov) < 1.5 for ou, ov, _ in op_ends):
                        continue
                    wc = to_world(uc, 0.5 * W)
                    axial_cols.append((wc[0], wc[1], col_sz, axial_shape))
                if len(axial_cols) >= 2 and r5.random() < 0.45:
                    axial_line = (axial_cols[0][:2], axial_cols[-1][:2])

        # Свободно стоящие ряды стеллажей (класс 3, проходы >= 1.0 м).
        shelves = []
        shelf_style = r5.choice(["outlined_divided", "outlined_divided", "outlined", "filled"])
        want_shelves = (W >= 5.2 and L >= 8.5) and (r5.random() < 0.80)
        if want_shelves:
            sh_thick = r5.uniform(0.36, 0.58)
            if r5.random() < 0.65:
                # Поперечные ряды стеллажей (как книжные стеллажи библиотеки).
                aisle = r5.uniform(1.15, 2.2)
                step_u = sh_thick + aisle
                u_start = 1.35
                u_end = L - 1.35
                # Выравниваем стеллажи по шагу простенков или своим шагом.
                sh_us = []
                cur_u = u_start
                while cur_u <= u_end:
                    sh_us.append(cur_u)
                    cur_u += step_u
                v_pad0 = (stub_len if 0 in sides_active else 0.0) + 0.65
                v_pad1 = (stub_len if 1 in sides_active else 0.0) + 0.65
                center_half = max(0.75, 0.5 * col_sz + 0.55) if axial_cols else r5.uniform(0.65, 1.05)
                # Две половины по обе стороны центрального прохода, если хватает длины.
                v_spans = []
                if 0.5 * W - center_half - v_pad0 >= 1.3:
                    v_spans.append((v_pad0, 0.5 * W - center_half))
                if (W - v_pad1) - (0.5 * W + center_half) >= 1.3:
                    v_spans.append((0.5 * W + center_half, W - v_pad1))
                for u in sh_us:
                    for va, vb in v_spans:
                        pa = to_world(u - 0.5 * sh_thick, va)
                        pb = to_world(u + 0.5 * sh_thick, vb)
                        shelves.append((min(pa[0], pb[0]), min(pa[1], pb[1]), max(pa[0], pb[0]), max(pa[1], pb[1]), not horiz))
            else:
                # Продольные ряды стеллажей вдоль длинной оси зала.
                v_pad0 = (stub_len if 0 in sides_active else 0.0) + 1.05
                v_pad1 = (stub_len if 1 in sides_active else 0.0) + 1.05
                aisle_v = r5.uniform(1.2, 2.0)
                step_v = sh_thick + aisle_v
                vs = []
                if axial_cols:
                    # По 1-2 ряда выше и ниже центральной оси колонн.
                    for va_lo, va_hi in ((v_pad0, 0.5 * W - 0.5 * col_sz - 0.9), (0.5 * W + 0.5 * col_sz + 0.9, W - v_pad1)):
                        cv = va_lo + 0.5 * sh_thick
                        while cv + 0.5 * sh_thick <= va_hi:
                            vs.append(cv)
                            cv += step_v
                else:
                    cv = v_pad0 + 0.5 * sh_thick
                    while cv + 0.5 * sh_thick <= W - v_pad1:
                        vs.append(cv)
                        cv += step_v
                # Разбиваем длинные ряды на 1-2 секции с поперечным проходом >= 1.3 м.
                u_segs = [(1.4, L - 1.4)]
                if L >= 15.0:
                    mid_gap = r5.uniform(1.3, 2.2)
                    u_segs = [(1.4, 0.5 * L - 0.5 * mid_gap), (0.5 * L + 0.5 * mid_gap, L - 1.4)]
                for cv in vs:
                    for ua, ub in u_segs:
                        if ub - ua < 2.2:
                            continue
                        pa = to_world(ua, cv - 0.5 * sh_thick)
                        pb = to_world(ub, cv + 0.5 * sh_thick)
                        shelves.append((min(pa[0], pb[0]), min(pa[1], pb[1]), max(pa[0], pb[0]), max(pa[1], pb[1]), horiz))

        hall_specs.append({
            "room_id": r.id,
            "horiz": horiz,
            "bbox": (x0, y0, x1, y1),
            "stubs": stubs,
            "axial_cols": axial_cols,
            "axial_line": axial_line,
            "shelves": shelves,
            "shelf_style": shelf_style,
            "stub_us": sorted(set(stub_us_all)),
        })

    if not hall_specs:
        return False

    state["piers"] = hall_specs
    return True


# --- 4. Разреженные подписи и кружки с буквами/цифрами (v5-spaced-names) ---

def apply_spaced_names_plan(r5, plan, state):
    """Выбирает помещения для крупных разреженных надписей и кружков, чтобы не дублировать обычную подпись."""
    pier_ids = {h["room_id"] for h in state.get("piers", [])}
    cands = []
    for r in plan.rooms:
        if r.is_curved or r.kind in ("cubicle", "lift", "stair", "toilet"):
            continue
        x0, y0, x1, y1 = layout.poly_bbox(r.poly)
        rw, rh = x1 - x0, y1 - y0
        if max(rw, rh) < 5.0 or min(rw, rh) < 2.2 or r.area_m2 < 14.0:
            continue
        prio = 0 if r.id in pier_ids else (1 if r.kind in ("hall", "lobby") else (2 if r.kind == "corridor" else 3))
        cands.append((prio, -r.area_m2, r.id))
    cands.sort()
    if not cands:
        return False
    n_sp = min(len(cands), r5.randint(1, 3))
    picked_ids = [t[2] for t in cands[:n_sp]]

    # Предварительно выбираем комнаты под кружки с цифрами/буквами, чтобы очистить их от обычной подписи.
    circ_cands = [r.id for r in plan.rooms if r.kind not in ("cubicle", "lift") and r.inscribed_r >= 0.9]
    r5.shuffle(circ_cands)
    n_circ = min(len(circ_cands), r5.randint(3, 8))
    circled_ids = circ_cands[:n_circ]

    state["spaced_names"] = {
        "spaced_room_ids": picked_ids,
        "circled_room_ids": circled_ids,
        "use_serif": r5.random() < 0.65,
    }
    return True


# --- 5. Несколько планов разных этажей на одном листе (v5-multi) ---

def generate_multi_plan(r5, lang="ru"):
    """Генерирует 2 или 3 малых плана разных этажей на одном листе с зазорами под подписи и масштаб."""
    n_plans = 2 if r5.random() < 0.68 else 3
    same_family = r5.random() < 0.52
    base_fam = r5.choice(["bsp_rect", "wing_shape", "bsp_rect"])
    plans = []
    next_id = 1
    for idx in range(n_plans):
        fam = base_fam if same_family else r5.choice(["bsp_rect", "wing_shape", "bsp_rect", "courtyard"])
        sub = layout._generate_single_building(
            r5, layout_family=fam, scale_tier="small",
            lang=lang, building_id=idx, id_offset=next_id,
        )
        next_id += len(sub.rooms)
        plans.append(sub)

    if n_plans == 2:
        arr = "horiz" if r5.random() < 0.52 else "vert"
    else:
        roll = r5.random()
        arr = "grid21" if roll < 0.58 else ("horiz" if roll < 0.80 else "vert")

    gap_x = r5.uniform(3.6, 6.2)
    gap_y = r5.uniform(5.2, 8.2)

    combined = layout.FloorPlan(
        layout_type=f"v5_multi_{n_plans}",
        tags=["multi-building"],
        t_ext=plans[0].t_ext,
        t_int=plans[0].t_int,
        building_count=n_plans,
    )

    if arr == "horiz":
        max_h = max(p.bbox[3] - p.bbox[1] for p in plans)
        cur_x = 0.0
        for sub in plans:
            bw = sub.bbox[2] - sub.bbox[0]
            bh = sub.bbox[3] - sub.bbox[1]
            layout._shift_plan(sub, cur_x - sub.bbox[0], 0.5 * (max_h - bh) - sub.bbox[1])
            cur_x += bw + gap_x
    elif arr == "vert":
        max_w = max(p.bbox[2] - p.bbox[0] for p in plans)
        cur_y = 0.0
        for sub in plans:
            bw = sub.bbox[2] - sub.bbox[0]
            bh = sub.bbox[3] - sub.bbox[1]
            layout._shift_plan(sub, 0.5 * (max_w - bw) - sub.bbox[0], cur_y - sub.bbox[1])
            cur_y += bh + gap_y
    else:
        # Сетка 2 сверху + 1 снизу по центру (или 1 сверху + 2 снизу).
        top_two = r5.random() < 0.65
        pair = plans[:2] if top_two else plans[1:]
        single = plans[2] if top_two else plans[0]
        pw0 = pair[0].bbox[2] - pair[0].bbox[0]
        ph0 = pair[0].bbox[3] - pair[0].bbox[1]
        pw1 = pair[1].bbox[2] - pair[1].bbox[0]
        ph1 = pair[1].bbox[3] - pair[1].bbox[1]
        row_w = pw0 + gap_x + pw1
        row_h = max(ph0, ph1)
        sw = single.bbox[2] - single.bbox[0]
        sh = single.bbox[3] - single.bbox[1]
        tot_w = max(row_w, sw)
        rx_off = 0.5 * (tot_w - row_w)
        sx_off = 0.5 * (tot_w - sw)
        if top_two:
            layout._shift_plan(pair[0], rx_off - pair[0].bbox[0], 0.5 * (row_h - ph0) - pair[0].bbox[1])
            layout._shift_plan(pair[1], rx_off + pw0 + gap_x - pair[1].bbox[0], 0.5 * (row_h - ph1) - pair[1].bbox[1])
            layout._shift_plan(single, sx_off - single.bbox[0], row_h + gap_y - single.bbox[1])
        else:
            layout._shift_plan(single, sx_off - single.bbox[0], -single.bbox[1])
            layout._shift_plan(pair[0], rx_off - pair[0].bbox[0], sh + gap_y + 0.5 * (row_h - ph0) - pair[0].bbox[1])
            layout._shift_plan(pair[1], rx_off + pw0 + gap_x - pair[1].bbox[0], sh + gap_y + 0.5 * (row_h - ph1) - pair[1].bbox[1])

    for sub in plans:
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
    # Запас снизу под подписи этажей и шкалу масштаба.
    bot_pad = 3.2 if arr == "horiz" else 2.2
    combined.bbox = (min(xs), min(ys), max(xs), max(ys) + bot_pad)

    multi_info = {
        "n_plans": n_plans,
        "arrangement": arr,
        "bboxes": list(combined.building_bboxes),
    }
    return combined, multi_info


# --- 6. План на информационной панели с текстом (v5-panel) ---

def compute_panel_placement(r5, plan, will_photo=False):
    """Размещает план на 15-45% площади кадра с одной стороны информационного стенда."""
    bx0, by0, bx1, by1 = plan.bbox
    bw = max(1.0, bx1 - bx0)
    bh = max(1.0, by1 - by0)
    b_aspect = bw / bh

    # Подбираем форму панели и сторону под пропорции здания, чтобы план плотно заполнял свою карточку.
    if b_aspect <= 1.15:
        landscape = True
        W = 512
        H = (r5.randint(320, 408) // 2) * 2
        side = "left" if r5.random() < 0.56 else "right"
    elif b_aspect >= 1.55:
        landscape = False
        H = 512
        W = (r5.randint(340, 444) // 2) * 2
        side = "top" if r5.random() < 0.62 else "bottom"
    else:
        if r5.random() < 0.65:
            landscape = True
            W = 512
            H = (r5.randint(304, 376) // 2) * 2
            side = "left" if r5.random() < 0.56 else "right"
        else:
            landscape = False
            H = 512
            W = (r5.randint(340, 440) // 2) * 2
            side = "top" if r5.random() < 0.60 else "bottom"

    theme = r5.choices(["dark_plaque", "white_board", "tinted_board"], weights=[44, 34, 22])[0]
    pad = r5.randint(7, 12)
    gap = r5.randint(7, 10)
    inner_w = W - 2 * pad
    inner_h = H - 2 * pad

    # Целевая доля площади самого прямоугольника плана (на листе чуть больше для photo-кадра).
    rooms_area = sum(r.area_m2 for r in plan.rooms)
    fill_ratio = max(0.50, min(1.0, rooms_area / max(1e-3, bw * bh)))
    target_plan_frac = r5.uniform(0.32, 0.44) if will_photo else r5.uniform(0.24, 0.38)
    target_box_area = min(0.47, target_plan_frac / max(0.75, math.sqrt(fill_ratio))) * W * H

    in_pad = 8
    if side in ("left", "right"):
        has_bottom_legend = r5.random() < 0.78
        leg_h = r5.randint(44, 62) if has_bottom_legend else 0
        avail_h = inner_h - (leg_h + gap if has_bottom_legend else 0)
        # Выбираем ширину карточки плана так, чтобы пропорции карточки были близки к b_aspect.
        ideal_w = math.sqrt(target_box_area * b_aspect) + 2 * in_pad
        plan_card_w = int(round(max(inner_w * 0.38, min(inner_w * 0.52, ideal_w))))
        # Если здание шире карточки, немного увеличиваем нижнюю легенду, подгоняя высоту карточки.
        ideal_h = (plan_card_w - 2 * in_pad) / max(0.35, b_aspect) + 2 * in_pad
        if has_bottom_legend and ideal_h < avail_h - 14 and ideal_h >= 120:
            new_avail_h = int(round(max(120.0, min(avail_h, ideal_h * 1.12))))
            leg_h = inner_h - new_avail_h - gap
            avail_h = new_avail_h
        info_w = inner_w - plan_card_w - gap
        if side == "left":
            plan_card = (pad, pad, pad + plan_card_w, pad + avail_h)
            info_box = (pad + plan_card_w + gap, pad, W - pad, H - pad)
            legend_box = (pad, pad + avail_h + gap, pad + plan_card_w, H - pad) if has_bottom_legend else None
        else:
            info_box = (pad, pad, pad + info_w, H - pad)
            plan_card = (pad + info_w + gap, pad, W - pad, pad + avail_h)
            legend_box = (pad + info_w + gap, pad + avail_h + gap, W - pad, H - pad) if has_bottom_legend else None
    else:
        has_bottom_legend = False
        ideal_h = math.sqrt(target_box_area / max(0.4, b_aspect)) + 2 * in_pad
        plan_card_h = int(round(max(inner_h * 0.32, min(inner_h * 0.48, ideal_h))))
        if side == "top":
            plan_card = (pad, pad, W - pad, pad + plan_card_h)
            info_box = (pad, pad + plan_card_h + gap, W - pad, H - pad)
        else:
            info_box = (pad, pad, W - pad, H - pad - plan_card_h - gap)
            plan_card = (pad, H - pad - plan_card_h, W - pad, H - pad)
        legend_box = None

    # Вписываем здание внутрь plan_card с минимальным отступом.
    ax0 = plan_card[0] + in_pad
    ay0 = plan_card[1] + in_pad
    ax1 = plan_card[2] - in_pad
    ay1 = plan_card[3] - in_pad
    aw = max(56, ax1 - ax0)
    ah = max(56, ay1 - ay0)

    fit_sc = min(aw / bw, ah / bh)
    max_area_px = (0.48 if will_photo else 0.42) * W * H
    area_sc = math.sqrt(max_area_px / max(1.0, bw * bh * fill_ratio))
    px_per_m = min(fit_sc * r5.uniform(0.92, 0.99), area_sc, 24.0)
    px_per_m = max(px_per_m, min(fit_sc * 0.96, 4.2))

    draw_w = bw * px_per_m
    draw_h = bh * px_per_m
    ox = ax0 + 0.5 * (aw - draw_w) - bx0 * px_per_m
    oy = ay0 + 0.5 * (ah - draw_h) - by0 * px_per_m
    plan_box = (
        ox + bx0 * px_per_m,
        oy + by0 * px_per_m,
        ox + bx1 * px_per_m,
        oy + by1 * px_per_m,
    )

    min_ext_px = r5.uniform(2.6, 3.6) if will_photo else r5.uniform(2.2, 3.2)
    min_int_px = r5.uniform(2.0, 2.7) if will_photo else r5.uniform(1.8, 2.4)

    pl = lbl_mod.SheetPlacement(
        W=W, H=H, ox=ox, oy=oy, px_per_m=px_per_m,
        plan_box=plan_box, min_ext_px=min_ext_px, min_int_px=min_int_px,
        edge_touch=False, zones={},
    )
    panel_info = {
        "theme": theme,
        "side": side,
        "plan_card": plan_card,
        "info_box": info_box,
        "legend_box": legend_box,
        "has_bottom_legend": has_bottom_legend,
    }
    return pl, panel_info


# --- Разметка (класс 1 для колонн веранды, простенков и осевых колонн в залах) ---

def apply_v5_labels(lbl, rids, plan, pl, state):
    """Добавляет в карту разметки класс 1 для колонн веранды, простенков и осевых колонн.

    Гарантирует: пол веранды остается 0, зал с простенками остается одной связной областью 3.
    """
    H, W = lbl.shape
    sc = pl.px_per_m

    # 1. Колонны веранды (класс 1 строго поверх класса 0).
    col_data = state.get("colonnade")
    if col_data is not None:
        c_img = Image.new("L", (W, H), 0)
        dr = ImageDraw.Draw(c_img)
        col_sz = col_data["col_sz"]
        shape = col_data["col_shape"]
        hw = max(1.5, min(7.5, 0.5 * col_sz * sc))
        drawn_cols = []
        for cx, cy in col_data["columns"]:
            px = pl.ox + cx * sc
            py = pl.oy + cy * sc
            if px - hw < 2 or py - hw < 2 or px + hw >= W - 2 or py + hw >= H - 2:
                continue
            ix0, iy0 = max(0, int(math.floor(px - hw - 1))), max(0, int(math.floor(py - hw - 1)))
            ix1, iy1 = min(W - 1, int(math.ceil(px + hw + 1))), min(H - 1, int(math.ceil(py + hw + 1)))
            # Колонна должна стоять на улице (класс 0), не касаясь помещений (класс 3).
            if np.any(lbl[iy0:iy1 + 1, ix0:ix1 + 1] == 3):
                continue
            if shape == "circle":
                dr.ellipse((px - hw, py - hw, px + hw, py + hw), fill=1)
            else:
                dr.rectangle((px - hw, py - hw, px + hw, py + hw), fill=1)
            drawn_cols.append((px, py, hw))
        cmask = (np.asarray(c_img, dtype=np.uint8) > 0) & (lbl == 0)
        if np.any(cmask):
            lbl[cmask] = 1
            col_data["px_columns"] = drawn_cols
            col_data["col_mask"] = cmask
        else:
            state.pop("colonnade", None)

    # 2. Простенки и осевые колонны в залах (класс 1, зал остается одной связной компонентой 3).
    piers_list = state.get("piers")
    if piers_list:
        committed = []
        for hspec in piers_list:
            rid = hspec["room_id"]
            rmask0 = (rids == rid) & (lbl == 3)
            area0 = int(rmask0.sum())
            if area0 < 180:
                continue
            comps0, _ = lbl_mod._scanline_runs_components(rmask0, connectivity=4)
            if len(comps0) != 1:
                continue

            # Рабочие копии для отката, если какой-то элемент нарушит связность зала.
            work_lbl = lbl.copy()
            work_rids = rids.copy()
            ok_stubs = []
            ok_cols = []

            # Ставим простенки по очереди, проверяя связность и зазор >= 6 px.
            hx0, hy0, hx1, hy1 = hspec["bbox"]
            hw_px = (hx1 - hx0) * sc
            hh_px = (hy1 - hy0) * sc
            short_px = min(hw_px, hh_px)
            if short_px < 22.0:
                continue

            for sx0, sy0, sx1, sy1 in hspec["stubs"]:
                px0 = pl.ox + sx0 * sc
                py0 = pl.oy + sy0 * sc
                px1 = pl.ox + sx1 * sc
                py1 = pl.oy + sy1 * sc
                # Минимальная ширина/длина в пикселях, чтобы стена не рвалась при искажении.
                if hspec["horiz"]:
                    w_s = max(2.2, px1 - px0)
                    cx_s = 0.5 * (px0 + px1)
                    px0, px1 = cx_s - 0.5 * w_s, cx_s + 0.5 * w_s
                    h_s = max(2.5, py1 - py0)
                    # Убеждаемся, что простенок не перегораживает зал (остается >= 6 px прохода).
                    max_h = max(2.5, 0.34 * hh_px)
                    if h_s > max_h:
                        if abs(sy0 - hy0) < abs(hy1 - sy1):
                            py1 = py0 + max_h
                        else:
                            py0 = py1 - max_h
                else:
                    h_s = max(2.2, py1 - py0)
                    cy_s = 0.5 * (py0 + py1)
                    py0, py1 = cy_s - 0.5 * h_s, cy_s + 0.5 * h_s
                    w_s = max(2.5, px1 - px0)
                    max_w = max(2.5, 0.34 * hw_px)
                    if w_s > max_w:
                        if abs(sx0 - hx0) < abs(hx1 - sx1):
                            px1 = px0 + max_w
                        else:
                            px0 = px1 - max_w

                s_img = Image.new("L", (W, H), 0)
                ImageDraw.Draw(s_img).rectangle((px0, py0, px1, py1), fill=1)
                # Простенок рисуем только внутри своего зала (или поверх примыкающей стены), не трогая проемы.
                sm = (np.asarray(s_img, dtype=np.uint8) > 0) & ((work_rids == rid) | (work_lbl == 1))
                if not np.any(sm & (work_rids == rid)):
                    continue
                cand_rids = work_rids.copy()
                cand_lbl = work_lbl.copy()
                cand_lbl[sm] = 1
                cand_rids[sm] = 0
                # Проверяем связность и зазор (4- и 8-связность = 1 компонента).
                rm_c = (cand_rids == rid) & (cand_lbl == 3)
                c4, _ = lbl_mod._scanline_runs_components(rm_c, connectivity=4)
                if len(c4) != 1:
                    continue
                work_lbl = cand_lbl
                work_rids = cand_rids
                ok_stubs.append((px0, py0, px1, py1))

            # Осевой ряд мелких колонн (класс 1) с контролем отступа >= 4 px и суммарной доли <= 3.5%.
            col_px_budget = int(0.035 * area0)
            col_px_used = 0
            for cx, cy, csz, csh in hspec["axial_cols"]:
                px = pl.ox + cx * sc
                py = pl.oy + cy * sc
                hw = max(1.4, min(5.5, 0.5 * csz * sc))
                ix0, iy0 = int(math.floor(px - hw - 4)), int(math.floor(py - hw - 4))
                ix1, iy1 = int(math.ceil(px + hw + 4)), int(math.ceil(py + hw + 4))
                if ix0 < 1 or iy0 < 1 or ix1 >= W - 1 or iy1 >= H - 1:
                    continue
                if not np.all(work_rids[iy0:iy1 + 1, ix0:ix1 + 1] == rid):
                    continue
                c_img = Image.new("L", (W, H), 0)
                cdr = ImageDraw.Draw(c_img)
                if csh == "circle":
                    cdr.ellipse((px - hw, py - hw, px + hw, py + hw), fill=1)
                else:
                    cdr.rectangle((px - hw, py - hw, px + hw, py + hw), fill=1)
                cm = (np.asarray(c_img, dtype=np.uint8) > 0) & (work_rids == rid)
                add_px = int(cm.sum())
                if add_px == 0 or col_px_used + add_px > col_px_budget:
                    continue
                cand_rids = work_rids.copy()
                cand_lbl = work_lbl.copy()
                cand_lbl[cm] = 1
                cand_rids[cm] = 0
                c4, _ = lbl_mod._scanline_runs_components((cand_rids == rid) & (cand_lbl == 3), connectivity=4)
                if len(c4) != 1:
                    continue
                work_lbl = cand_lbl
                work_rids = cand_rids
                col_px_used += add_px
                ok_cols.append((px, py, hw, csh))

            if ok_stubs or ok_cols:
                lbl[:] = work_lbl
                rids[:] = work_rids
                hspec["px_stubs"] = ok_stubs
                hspec["px_axial_cols"] = ok_cols
                committed.append(hspec)

        if committed:
            state["piers"] = committed
        else:
            state.pop("piers", None)


# --- Вспомогательный поиск свободного места в классе 0 (для подписей и масштаба) ---

class _FreeMask:
    def __init__(self, arr, lbl):
        self.h, self.w = lbl.shape
        out = lbl == 0
        if out.sum() < 40:
            self.mask = np.zeros_like(out)
            self._ii()
            return
        px = arr[out]
        step = max(1, len(px) // 4000)
        paper = np.median(px[::step], axis=0)
        diff = np.abs(arr.astype(np.int16) - paper.astype(np.int16)).max(axis=2)
        self.mask = out & (diff < 28)
        self._ii()

    def _ii(self):
        ii = np.zeros((self.h + 1, self.w + 1), dtype=np.int32)
        ii[1:, 1:] = self.mask.astype(np.int32).cumsum(0).cumsum(1)
        self.ii = ii

    def fits(self, x0, y0, x1, y1, pad=2):
        ix0, iy0 = int(math.floor(x0)) - pad, int(math.floor(y0)) - pad
        ix1, iy1 = int(math.ceil(x1)) + pad, int(math.ceil(y1)) + pad
        if ix0 < 1 or iy0 < 1 or ix1 >= self.w - 1 or iy1 >= self.h - 1 or ix1 <= ix0 or iy1 <= iy0:
            return False
        s = self.ii[iy1, ix1] - self.ii[iy0, ix1] - self.ii[iy1, ix0] + self.ii[iy0, ix0]
        return s == (ix1 - ix0) * (iy1 - iy0)

    def take(self, x0, y0, x1, y1, pad=2):
        ix0, iy0 = max(0, int(x0) - pad), max(0, int(y0) - pad)
        ix1, iy1 = min(self.w, int(math.ceil(x1)) + pad), min(self.h, int(math.ceil(y1)) + pad)
        self.mask[iy0:iy1, ix0:ix1] = False
        self._ii()


def _alpha_composite_masked(rgb_pil, overlay_ss, allow_mask):
    W, H = rgb_pil.size
    ov_small = overlay_ss.resize((W, H), Image.Resampling.LANCZOS)
    ov_arr = np.asarray(ov_small, dtype=np.float32)
    alpha = ov_arr[:, :, 3] / 255.0
    if allow_mask is not None:
        alpha[~allow_mask] = 0.0
    if not np.any(alpha > 0.01):
        return rgb_pil
    base = np.asarray(rgb_pil, dtype=np.float32)
    out = base * (1.0 - alpha[:, :, None]) + ov_arr[:, :, :3] * alpha[:, :, None]
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB")


def _rgba(col, a=255):
    return (int(col[0]), int(col[1]), int(col[2]), int(a))


# --- Отрисовка v5-элементов на RGB (при суперсэмплинге 2x) ---

def _render_colonnade_rgb(r5, rgb, lbl, pl, col_data, smeta):
    W, H = rgb.size
    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)

    paper = smeta.get("paper", (252, 252, 250))
    wall_fill = smeta.get("wall_fill", (24, 24, 26))
    wall_outline = smeta.get("wall_outline", (24, 24, 26))
    line_col = smeta.get("line_color", (32, 32, 36))
    wobbly = (smeta.get("wall_mode") == "wobbly")

    # 1. Опциональный легкий тон/штриховка пола веранды (остается классом 0).
    if col_data.get("want_deck"):
        deck_col = (max(0, paper[0] - 12), max(0, paper[1] - 12), max(0, paper[2] - 10), 175)
        for fp in col_data["floor_polys"]:
            pts = [_pt(p[0], p[1], pl) for p in fp]
            dr.polygon(pts, fill=deck_col)
            # Легкие параллельные линии настила.
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
            step = max(5.0 * SS, 0.55 * pl.px_per_m * SS)
            l_col = _rgba((max(0, paper[0] - 42), max(0, paper[1] - 42), max(0, paper[2] - 40)), 180)
            if (x1 - x0) >= (y1 - y0):
                y = y0 + step
                while y < y1 - 2:
                    dr.line([(x0 + 2, y), (x1 - 2, y)], fill=l_col, width=1)
                    y += step
            else:
                x = x0 + step
                while x < x1 - 2:
                    dr.line([(x, y0 + 2), (x, y1 - 2)], fill=l_col, width=1)
                    x += step

    # 2. Ступени у края веранды (класс 0).
    st = col_data.get("steps")
    if st is not None:
        ori, sa, sb, base_c, sgn, n_st = st
        st_d = 0.30
        lw_s = max(1, int(round(0.95 * SS)))
        s_col = _rgba(line_col, 235)
        if ori == "h":
            p_a = _pt(sa, base_c, pl)
            p_b = _pt(sb, base_c, pl)
            p_a2 = _pt(sa, base_c + sgn * n_st * st_d, pl)
            p_b2 = _pt(sb, base_c + sgn * n_st * st_d, pl)
            dr.line([p_a, p_a2], fill=s_col, width=lw_s)
            dr.line([p_b, p_b2], fill=s_col, width=lw_s)
            for k in range(1, n_st + 1):
                pa = _pt(sa, base_c + sgn * k * st_d, pl)
                pb = _pt(sb, base_c + sgn * k * st_d, pl)
                dr.line([pa, pb], fill=s_col, width=lw_s)
        else:
            p_a = _pt(base_c, sa, pl)
            p_b = _pt(base_c, sb, pl)
            p_a2 = _pt(base_c + sgn * n_st * st_d, sa, pl)
            p_b2 = _pt(base_c + sgn * n_st * st_d, sb, pl)
            dr.line([p_a, p_a2], fill=s_col, width=lw_s)
            dr.line([p_b, p_b2], fill=s_col, width=lw_s)
            for k in range(1, n_st + 1):
                pa = _pt(base_c + sgn * k * st_d, sa, pl)
                pb = _pt(base_c + sgn * k * st_d, sb, pl)
                dr.line([pa, pb], fill=s_col, width=lw_s)

    # 3. Тонкая сплошная или пунктирная линия перил / края навеса (класс 0).
    rail_style = col_data["rail_style"]
    if rail_style != "none":
        lw_r = max(1, int(round(r5.uniform(0.85, 1.35) * SS)))
        r_col = _rgba(line_col, 240)
        for poly in col_data["rail_polys"]:
            pts = [_pt(p[0], p[1], pl) for p in poly]
            for i in range(len(pts) - 1):
                if rail_style == "dashed":
                    styles._draw_dashed_line(dr, pts[i], pts[i + 1], r_col, width=lw_r, dash=6.0 * SS, gap=4.0 * SS)
                elif wobbly:
                    styles._draw_wobbly_line(r5, dr, pts[i], pts[i + 1], r_col, width=lw_r, amp=1.1, step=14.0)
                else:
                    dr.line([pts[i], pts[i + 1]], fill=r_col, width=lw_r)

    # 4. Колонны веранды (класс 1): точные координаты из apply_v5_labels.
    shape = col_data["col_shape"]
    filled = col_data["col_filled"]
    c_fill = _rgba(wall_fill if filled else paper, 255)
    c_out = _rgba(wall_outline, 255)
    lw_c = max(2, int(round(1.15 * SS)))
    for px, py, hw in col_data.get("px_columns", []):
        cx, cy = px * SS, py * SS
        h2 = hw * SS
        if shape == "circle":
            dr.ellipse((cx - h2, cy - h2, cx + h2, cy + h2), fill=c_fill, outline=c_out, width=lw_c)
        else:
            dr.rectangle((cx - h2, cy - h2, cx + h2, cy + h2), fill=c_fill, outline=c_out, width=lw_c)

    allow = (lbl == 0) | col_data.get("col_mask", np.zeros((H, W), dtype=bool))
    return _alpha_composite_masked(rgb, ov, allow)


def _render_piers_rgb(r5, rgb, lbl, rids, pl, piers_list, smeta):
    W, H = rgb.size
    ov_furn = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_f = ImageDraw.Draw(ov_furn)
    ov_wall = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_w = ImageDraw.Draw(ov_wall)

    paper = smeta.get("paper", (252, 252, 250))
    wall_fill = smeta.get("wall_fill", (24, 24, 26))
    wall_outline = smeta.get("wall_outline", (24, 24, 26))
    line_col = smeta.get("line_color", (34, 34, 38))
    wall_mode = smeta.get("wall_mode", "solid")

    furn_col = _rgba((min(255, line_col[0] + 40), min(255, line_col[1] + 40), min(255, line_col[2] + 44)), 230)
    furn_fill_light = _rgba((max(0, paper[0] - 26), max(0, paper[1] - 26), max(0, paper[2] - 24)), 220)
    furn_fill_dark = _rgba((min(255, line_col[0] + 85), min(255, line_col[1] + 85), min(255, line_col[2] + 90)), 225)

    hall_room_mask = np.zeros((H, W), dtype=bool)
    wall_allow_mask = np.zeros((H, W), dtype=bool)

    for hspec in piers_list:
        rid = hspec["room_id"]
        rm = (rids == rid) & (lbl == 3)
        hall_room_mask |= rm

        # 1. Пунктирная ось колонн (класс 3).
        if hspec.get("axial_line") is not None:
            pa = _pt(hspec["axial_line"][0][0], hspec["axial_line"][0][1], pl)
            pb = _pt(hspec["axial_line"][1][0], hspec["axial_line"][1][1], pl)
            styles._draw_dashed_line(dr_f, pa, pb, furn_col, width=max(1, SS // 2), dash=4.5 * SS, gap=3.5 * SS)

        # 2. Свободно стоящие ряды стеллажей (строго класс 3).
        sh_style = hspec["shelf_style"]
        lw_sh = max(1, int(round(0.85 * SS)))
        for sx0, sy0, sx1, sy1, is_h in hspec.get("shelves", []):
            p0 = _pt(sx0, sy0, pl)
            p1 = _pt(sx1, sy1, pl)
            if p1[0] - p0[0] < 2.0 or p1[1] - p0[1] < 2.0:
                continue
            if sh_style == "filled":
                dr_f.rectangle((p0[0], p0[1], p1[0], p1[1]), fill=furn_fill_dark, outline=furn_col, width=lw_sh)
            elif sh_style == "outlined":
                dr_f.rectangle((p0[0], p0[1], p1[0], p1[1]), fill=furn_fill_light, outline=furn_col, width=lw_sh)
            else:
                # Очерченный стеллаж с поперечными секциями (как книжные шкафы на плане библиотеки).
                dr_f.rectangle((p0[0], p0[1], p1[0], p1[1]), fill=_rgba(paper, 230), outline=furn_col, width=lw_sh)
                if is_h:
                    step = max(5.0, (p1[1] - p0[1]) * 1.15)
                    x = p0[0] + step
                    while x < p1[0] - 2.0:
                        dr_f.line([(x, p0[1]), (x, p1[1])], fill=furn_col, width=1)
                        x += step
                else:
                    step = max(5.0, (p1[0] - p0[0]) * 1.15)
                    y = p0[1] + step
                    while y < p1[1] - 2.0:
                        dr_f.line([(p0[0], y), (p1[0], y)], fill=furn_col, width=1)
                        y += step

        # 3. Простенки (класс 1) в стиле стен листа.
        w_fill = _rgba(wall_fill if wall_mode == "solid" else wall_outline, 255)
        w_out = _rgba(wall_outline, 255)
        in_fill = _rgba(paper if wall_mode == "double_hollow" else (182, 186, 188), 255)
        lw_w = max(2, int(round(1.2 * SS)))
        for px0, py0, px1, py1 in hspec.get("px_stubs", []):
            x0, y0, x1, y1 = px0 * SS, py0 * SS, px1 * SS, py1 * SS
            if wall_mode in ("double_hollow", "double_gray", "double_hatched") and min(x1 - x0, y1 - y0) >= 6.0:
                dr_w.rectangle((x0, y0, x1, y1), fill=in_fill, outline=w_out, width=lw_w)
            else:
                dr_w.rectangle((x0, y0, x1, y1), fill=w_fill, outline=w_out, width=1)
            ix0, iy0 = max(0, int(math.floor(px0)) - 1), max(0, int(math.floor(py0)) - 1)
            ix1, iy1 = min(W, int(math.ceil(px1)) + 2), min(H, int(math.ceil(py1)) + 2)
            wall_allow_mask[iy0:iy1, ix0:ix1] |= (lbl[iy0:iy1, ix0:ix1] == 1)

        # 4. Осевые мелкие колонны (класс 1).
        for px, py, hw, csh in hspec.get("px_axial_cols", []):
            cx, cy, h2 = px * SS, py * SS, hw * SS
            if csh == "circle":
                dr_w.ellipse((cx - h2, cy - h2, cx + h2, cy + h2), fill=w_fill, outline=w_out, width=1)
            else:
                dr_w.rectangle((cx - h2, cy - h2, cx + h2, cy + h2), fill=w_fill, outline=w_out, width=1)
            ix0, iy0 = max(0, int(math.floor(px - hw)) - 1), max(0, int(math.floor(py - hw)) - 1)
            ix1, iy1 = min(W, int(math.ceil(px + hw)) + 2), min(H, int(math.ceil(py + hw)) + 2)
            wall_allow_mask[iy0:iy1, ix0:ix1] |= (lbl[iy0:iy1, ix0:ix1] == 1)

    rgb = _alpha_composite_masked(rgb, ov_furn, hall_room_mask)
    rgb = _alpha_composite_masked(rgb, ov_wall, wall_allow_mask)
    return rgb


def _draw_spaced_word_in_box(dr, word, x0, y0, x1, y1, font_path, text_col, vertical=False):
    """Рисует слово вразрядку по ширине (или высоте) заданного прямоугольника."""
    chars = list(word)
    if len(chars) < 2:
        return False
    span = (y1 - y0) if vertical else (x1 - x0)
    cross = (x1 - x0) if vertical else (y1 - y0)
    if span < 36.0 * SS or cross < 12.0 * SS:
        return False

    f_sz = int(round(min(cross * 0.56, span / max(2.0, len(chars) * 0.95), 18.0 * SS)))
    f_sz = max(9 * SS, f_sz)
    font = fonts.load_font(font_path, f_sz)

    # Проверяем, чтобы суммарная ширина букв уместилась с разрядкой.
    widths = []
    heights = []
    for ch in chars:
        bb = dr.textbbox((0, 0), ch, font=font)
        widths.append(max(4.0, bb[2] - bb[0]))
        heights.append(max(4.0, bb[3] - bb[1]))
    tot_w = sum(widths)
    while tot_w > span * 0.78 and f_sz > 8 * SS:
        f_sz -= 2
        font = fonts.load_font(font_path, f_sz)
        widths = [max(4.0, dr.textbbox((0, 0), ch, font=font)[2] - dr.textbbox((0, 0), ch, font=font)[0]) for ch in chars]
        tot_w = sum(widths)
    if tot_w > span * 0.92:
        return False

    if not vertical:
        pad_u = span * 0.08
        usable = span - 2.0 * pad_u
        step = (usable - tot_w) / max(1, len(chars) - 1)
        cur_x = x0 + pad_u
        cy = 0.5 * (y0 + y1)
        for ch, cw in zip(chars, widths):
            bb = dr.textbbox((0, 0), ch, font=font)
            th = bb[3] - bb[1]
            dr.text((cur_x - bb[0], cy - 0.5 * th - bb[1]), ch, fill=text_col, font=font)
            cur_x += cw + step
    else:
        pad_u = span * 0.08
        usable = span - 2.0 * pad_u
        tot_h = sum(heights)
        if tot_h > usable:
            return False
        step = (usable - tot_h) / max(1, len(chars) - 1)
        cur_y = y0 + pad_u
        cx = 0.5 * (x0 + x1)
        for ch, ch_h in zip(chars, heights):
            bb = dr.textbbox((0, 0), ch, font=font)
            tw = bb[2] - bb[0]
            dr.text((cx - 0.5 * tw - bb[0], cur_y - bb[1]), ch, fill=text_col, font=font)
            cur_y += ch_h + step
    return True


def _draw_circled_tag(dr, cx, cy, rad_ss, text, font_path, text_col, fill_col):
    lw = max(1, int(round(0.95 * SS)))
    dr.ellipse((cx - rad_ss, cy - rad_ss, cx + rad_ss, cy + rad_ss), fill=fill_col, outline=text_col, width=lw)
    f_sz = max(8 * SS, int(round(rad_ss * 1.15)))
    f = fonts.load_font(font_path, f_sz)
    bb = dr.textbbox((0, 0), text, font=f)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    while (tw > rad_ss * 1.55 or th > rad_ss * 1.55) and f_sz > 6 * SS:
        f_sz -= 2
        f = fonts.load_font(font_path, f_sz)
        bb = dr.textbbox((0, 0), text, font=f)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
    dr.text((cx - 0.5 * tw - bb[0], cy - 0.5 * th - bb[1]), text, fill=text_col, font=f)


def _render_spaced_names_rgb(r5, rgb, lbl, rids, pl, plan, lang, sp_data, smeta):
    W, H = rgb.size
    ov_in = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_in = ImageDraw.Draw(ov_in)
    ov_out = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_out = ImageDraw.Draw(ov_out)

    paper = smeta.get("paper", (252, 252, 250))
    text_col = _rgba(smeta.get("text_color", (24, 24, 26)), 245)
    circ_fill = _rgba(paper, 235)

    grp = "kz_sans" if lang == "kz" else ("serif" if sp_data.get("use_serif") else "sans")
    fp = fonts.pick_font_path(r5, grp)
    words_pool = SPACED_WORDS.get(lang) or SPACED_WORDS["ru"]
    rooms_by_id = {r.id: r for r in plan.rooms}

    # 1. Крупные разреженные названия помещений (строго внутри класса 3).
    drew_any = False
    for rid in sp_data.get("spaced_room_ids", []):
        r = rooms_by_id.get(rid)
        if r is None:
            continue
        rm = (rids == rid) & (lbl == 3)
        if int(rm.sum()) < 220:
            continue
        ys, xs = np.nonzero(rm)
        x0, x1 = float(xs.min()) * SS, float(xs.max()) * SS
        y0, y1 = float(ys.min()) * SS, float(ys.max()) * SS
        bw, bh = x1 - x0, y1 - y0
        word = r5.choice(words_pool)
        parts = word.split() if (" " in word and len(word) >= 9) else [word]
        if bw >= bh:
            if len(parts) == 2 and bh >= 42.0 * SS:
                # Две строки в верхней и нижней полосах зала (как в библиотеке через ось колонн).
                ok1 = _draw_spaced_word_in_box(dr_in, parts[0], x0 + 6, y0 + 4, x1 - 6, y0 + 0.45 * bh, fp, text_col, vertical=False)
                ok2 = _draw_spaced_word_in_box(dr_in, parts[1], x0 + 6, y0 + 0.55 * bh, x1 - 6, y1 - 4, fp, text_col, vertical=False)
                drew_any |= (ok1 or ok2)
            else:
                ok = _draw_spaced_word_in_box(dr_in, word, x0 + 6, y0 + 4, x1 - 6, y1 - 4, fp, text_col, vertical=False)
                drew_any |= ok
        else:
            ok = _draw_spaced_word_in_box(dr_in, parts[0], x0 + 4, y0 + 6, x1 - 4, y1 - 6, fp, text_col, vertical=True)
            drew_any |= ok

    # 2. Цифры и буквы в кружках внутри помещений (класс 3).
    use_letters = r5.random() < 0.45
    let_pool = ["A", "B", "C", "D", "E", "F", "G", "H"] if lang == "lat" else ["А", "Б", "В", "Г", "Д", "Е", "Ж", "К"]
    roman_pool = ["I", "II", "III", "IV", "V", "VI"]
    pre_circ = sp_data.get("circled_room_ids")
    if pre_circ is not None:
        in_rooms = [rooms_by_id[rid] for rid in pre_circ if rid in rooms_by_id and rooms_by_id[rid].inscribed_r * pl.px_per_m >= 8.0]
    else:
        in_rooms = [r for r in plan.rooms if r.kind not in ("cubicle", "lift") and r.inscribed_r * pl.px_per_m >= 9.0]
        r5.shuffle(in_rooms)
        in_rooms = in_rooms[:r5.randint(3, 8)]
    for idx, r in enumerate(in_rooms):
        rm = (rids == r.id) & (lbl == 3)
        if int(rm.sum()) < 100:
            continue
        cx, cy = _pt(r.label_pt[0], r.label_pt[1], pl)
        # Если в комнате есть разреженная надпись, смещаем кружок немного в сторону.
        if r.id in sp_data.get("spaced_room_ids", []):
            ys, xs = np.nonzero(rm)
            cx = (float(xs.min()) + 0.18 * (xs.max() - xs.min())) * SS
            cy = (float(ys.min()) + 0.24 * (ys.max() - ys.min())) * SS
        rad = min(10.0 * SS, max(5.5 * SS, r.inscribed_r * pl.px_per_m * 0.34 * SS))
        if use_letters:
            tok = let_pool[idx % len(let_pool)] if r5.random() < 0.72 else roman_pool[idx % len(roman_pool)]
        else:
            tok = str(idx + 1)
        _draw_circled_tag(dr_in, cx, cy, rad, tok, fp, text_col, circ_fill)
        drew_any = True

    # 3. Кружки с буквами/цифрами и разреженная подпись снаружи здания (класс 0).
    arr = np.asarray(rgb)
    free = _FreeMask(arr, lbl)
    out_n = r5.randint(1, 3)
    px0, py0, px1, py1 = pl.plan_box
    for k in range(out_n):
        rad_px = r5.uniform(6.0, 9.5)
        tok = let_pool[k % len(let_pool)] if r5.random() < 0.6 else str(k + 1)
        for _ in range(25):
            side = r5.randrange(4)
            gap_px = r5.uniform(8.0, 26.0)
            if side == 0:
                cx = r5.uniform(px0, px1)
                cy = py0 - gap_px - rad_px
            elif side == 1:
                cx = r5.uniform(px0, px1)
                cy = py1 + gap_px + rad_px
            elif side == 2:
                cx = px0 - gap_px - rad_px
                cy = r5.uniform(py0, py1)
            else:
                cx = px1 + gap_px + rad_px
                cy = r5.uniform(py0, py1)
            if free.fits(cx - rad_px, cy - rad_px, cx + rad_px, cy + rad_px, pad=3):
                _draw_circled_tag(dr_out, cx * SS, cy * SS, rad_px * SS, tok, fp, text_col, circ_fill)
                free.take(cx - rad_px, cy - rad_px, cx + rad_px, cy + rad_px, pad=3)
                drew_any = True
                break

    # Опциональная разреженная внешняя подпись (класс 0).
    if r5.random() < 0.55:
        out_word = r5.choice(OUTSIDE_SPACED.get(lang) or OUTSIDE_SPACED["ru"])
        bw_c = min(W - 30, max(120, int(0.65 * (px1 - px0))))
        bh_c = 18
        for cand_y in (py1 + 10, py0 - bh_c - 10, H - bh_c - 12, 12):
            cx_m = 0.5 * (px0 + px1)
            x0_c = max(12.0, min(W - bw_c - 12.0, cx_m - 0.5 * bw_c))
            if free.fits(x0_c, cand_y, x0_c + bw_c, cand_y + bh_c, pad=2):
                if _draw_spaced_word_in_box(dr_out, out_word, x0_c * SS, cand_y * SS, (x0_c + bw_c) * SS, (cand_y + bh_c) * SS, fp, text_col):
                    free.take(x0_c, cand_y, x0_c + bw_c, cand_y + bh_c, pad=2)
                    drew_any = True
                break

    if not drew_any:
        return rgb, False
    rgb = _alpha_composite_masked(rgb, ov_in, lbl == 3)
    rgb = _alpha_composite_masked(rgb, ov_out, lbl == 0)
    return rgb, True


# --- Отрисовка подписей и шкалы масштаба между планами (v5-multi) ---

def _draw_multi_scale_bar(dr, x0, y0, bar_w, L_m, unit, line_col, font_path):
    """Рисует четкую масштабную линейку в координатах 2x (класс 0)."""
    bar_h = 4.2 * SS
    n_seg = 4 if L_m % 4 == 0 else (5 if L_m % 5 == 0 else 2)
    f = fonts.load_font(font_path, max(9, int(6.0 * SS)))
    yb = y0 + 8.5 * SS
    for i in range(n_seg):
        sx0 = x0 + i * (bar_w / n_seg)
        sx1 = x0 + (i + 1) * (bar_w / n_seg)
        fill = line_col if i % 2 == 0 else (255, 255, 255, 255)
        dr.rectangle((sx0, yb, sx1, yb + bar_h), fill=fill, outline=line_col, width=max(1, SS // 2))
    ticks = [("0", x0), (f"{L_m:g} {unit}", x0 + bar_w)]
    if n_seg in (2, 4):
        ticks.insert(1, (f"{L_m / 2:g}", x0 + 0.5 * bar_w))
    for s, cx in ticks:
        bb = dr.textbbox((0, 0), s, font=f)
        tw = bb[2] - bb[0]
        dr.text((cx - 0.5 * tw - bb[0], y0 - bb[1]), s, fill=line_col, font=f)


def _render_multi_rgb(r5, rgb, lbl, pl, plan, lang, multi_info, smeta, col_data=None):
    W, H = rgb.size
    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)

    # Маска свободного поля (класс 0 вне зон заголовка/таблиц/штампа): разрешает подписи даже рядом с выносными линиями.
    free_mask = (lbl == 0).copy()
    for (zx0, zy0, zx1, zy1) in (pl.zones or {}).values():
        free_mask[max(0, int(zy0) - 2):min(H, int(zy1) + 2), max(0, int(zx0) - 2):min(W, int(zx1) + 2)] = False
    ii = np.zeros((H + 1, W + 1), dtype=np.int32)
    ii[1:, 1:] = free_mask.astype(np.int32).cumsum(0).cumsum(1)

    def _fits(x0, y0, x1, y1, pad=2):
        ix0, iy0 = int(math.floor(x0)) - pad, int(math.floor(y0)) - pad
        ix1, iy1 = int(math.ceil(x1)) + pad, int(math.ceil(y1)) + pad
        if ix0 < 4 or iy0 < 4 or ix1 >= W - 4 or iy1 >= H - 4 or ix1 <= ix0 or iy1 <= iy0:
            return False
        s = ii[iy1, ix1] - ii[iy0, ix1] - ii[iy1, ix0] + ii[iy0, ix0]
        return s == (ix1 - ix0) * (iy1 - iy0)

    def _take(x0, y0, x1, y1, pad=2):
        nonlocal ii
        ix0, iy0 = max(0, int(x0) - pad), max(0, int(y0) - pad)
        ix1, iy1 = min(W, int(math.ceil(x1)) + pad), min(H, int(math.ceil(y1)) + pad)
        free_mask[iy0:iy1, ix0:ix1] = False
        ii = np.zeros((H + 1, W + 1), dtype=np.int32)
        ii[1:, 1:] = free_mask.astype(np.int32).cumsum(0).cumsum(1)

    paper_bg = _rgba(smeta.get("paper", (252, 252, 250)), 235)
    text_col = _rgba(smeta.get("text_color", (24, 24, 26)), 245)
    line_col = _rgba(smeta.get("line_color", (32, 32, 36)), 240)
    fp = smeta.get("font_path") or fonts.pick_font_path(r5, "serif")
    fp_b = smeta.get("font_bold_path") or fonts.pick_font_path(r5, "serif_bold")

    cap_set = r5.choice(MULTI_CAPTIONS.get(lang) or MULTI_CAPTIONS["ru"])
    bboxes = multi_info["bboxes"]
    n_b = len(bboxes)

    # Переводим габариты корпусов в пиксели 512-листа (с учетом возможной веранды у корпуса 0).
    px_boxes = [
        [pl.ox + b[0] * pl.px_per_m, pl.oy + b[1] * pl.px_per_m, pl.ox + b[2] * pl.px_per_m, pl.oy + b[3] * pl.px_per_m]
        for b in bboxes
    ]
    if col_data is not None and px_boxes:
        col_ys = [c[1] for c in col_data.get("columns", ())]
        if col_ys:
            px_boxes[0][3] = max(px_boxes[0][3], pl.oy + (max(col_ys) + 0.6) * pl.px_per_m)

    # 1. Подписи под (или над) каждым планом этажа (класс 0).
    f_cap = fonts.load_font(fp_b, max(12, int(8.0 * SS)))
    for idx, (bx0, by0, bx1, by1) in enumerate(px_boxes):
        txt = cap_set[idx % len(cap_set)]
        bb = dr.textbbox((0, 0), txt, font=f_cap)
        tw = (bb[2] - bb[0]) / SS
        th = (bb[3] - bb[1]) / SS
        cx = 0.5 * (bx0 + bx1)
        x_try = max(8.0, min(W - tw - 8.0, cx - 0.5 * tw))
        placed = False
        for y_try in (by1 + 5.0, by1 + 10.0, by0 - th - 5.0, by0 - th - 10.0):
            if _fits(x_try, y_try, x_try + tw, y_try + th, pad=2):
                dr.rectangle(((x_try - 2) * SS, (y_try - 1) * SS, (x_try + tw + 2) * SS, (y_try + th + 1) * SS), fill=paper_bg)
                dr.text((x_try * SS - bb[0], y_try * SS - bb[1]), txt, fill=text_col, font=f_cap)
                _take(x_try, y_try, x_try + tw, y_try + th, pad=2)
                placed = True
                break
        if not placed:
            f_sm = fonts.load_font(fp_b, max(10, int(6.5 * SS)))
            bb2 = dr.textbbox((0, 0), txt, font=f_sm)
            tw2, th2 = (bb2[2] - bb2[0]) / SS, (bb2[3] - bb2[1]) / SS
            x_try2 = max(8.0, min(W - tw2 - 8.0, cx - 0.5 * tw2))
            for y_try in (by1 + 3.0, by0 - th2 - 4.0):
                if _fits(x_try2, y_try, x_try2 + tw2, y_try + th2, pad=1):
                    dr.rectangle(((x_try2 - 2) * SS, (y_try - 1) * SS, (x_try2 + tw2 + 2) * SS, (y_try + th2 + 1) * SS), fill=paper_bg)
                    dr.text((x_try2 * SS - bb2[0], y_try * SS - bb2[1]), txt, fill=text_col, font=f_sm)
                    _take(x_try2, y_try, x_try2 + tw2, y_try + th2, pad=1)
                    break

    # 2. Масштабная линейка между планами (или прямо под зазором между ними, класс 0).
    ppm = pl.px_per_m
    unit = "m" if lang == "lat" else "м"
    cand_L = [m for m in (5, 10, 20, 2, 15) if 30.0 <= m * ppm <= 125.0]
    L_m = cand_L[0] if cand_L else 10
    bar_w_px = max(36.0, min(120.0, L_m * ppm))
    sb_w = bar_w_px + 26.0
    sb_h = 16.0

    sb_cands = []
    if n_b >= 2:
        b0, b1 = px_boxes[0], px_boxes[1]
        if multi_info["arrangement"] == "vert":
            gy = 0.5 * (b0[3] + b1[1]) - 0.5 * sb_h
            gx = 0.5 * (min(b0[0], b1[0]) + max(b0[2], b1[2])) - 0.5 * sb_w
            sb_cands.extend([(gx, gy), (gx, b0[3] + 15.0), (gx, b1[1] - sb_h - 4.0)])
        elif multi_info["arrangement"] == "grid21" and n_b >= 3:
            b2 = px_boxes[2]
            top_bot = max(b0[3], b1[3]) if b0[1] < b2[1] else b2[3]
            bot_top = b2[1] if b0[1] < b2[1] else min(b0[1], b1[1])
            gy = 0.5 * (top_bot + bot_top) - 0.5 * sb_h
            gx = 0.5 * (pl.plan_box[0] + pl.plan_box[2]) - 0.5 * sb_w
            sb_cands.extend([(gx, gy), (b2[2] + 12.0, 0.5 * (b2[1] + b2[3]) - 0.5 * sb_h), (b2[0] - sb_w - 12.0, 0.5 * (b2[1] + b2[3]) - 0.5 * sb_h)])
        else:
            # Горизонтальный ряд: в центре под зазором между планами, над зазором или между планами.
            gx = 0.5 * (b0[2] + b1[0]) - 0.5 * sb_w
            max_bot = max(b[3] for b in px_boxes)
            min_top = min(b[1] for b in px_boxes)
            mid_x = 0.5 * (pl.plan_box[0] + pl.plan_box[2]) - 0.5 * sb_w
            sb_cands.extend([
                (gx, 0.5 * (b0[1] + b0[3]) - 0.5 * sb_h),
                (gx, max_bot + 16.0),
                (mid_x, max_bot + 16.0),
                (mid_x, max_bot + 5.0),
                (gx, min_top - sb_h - 8.0),
                (mid_x, min_top - sb_h - 8.0),
            ])
    # Запасные позиции ниже плана, затем у краев.
    for fy in (pl.plan_box[3] + 4.0, H - sb_h - 10, pl.plan_box[1] - sb_h - 6.0):
        for fx in (0.5 * (W - sb_w), 16, W - sb_w - 16):
            sb_cands.append((fx, fy))

    for cx0, cy0 in sb_cands:
        cx0 = max(8.0, min(W - sb_w - 8.0, cx0))
        cy0 = max(6.0, min(H - sb_h - 6.0, cy0))
        if _fits(cx0, cy0, cx0 + sb_w, cy0 + sb_h, pad=2):
            dr.rectangle(((cx0 - 2) * SS, (cy0 - 1) * SS, (cx0 + sb_w + 2) * SS, (cy0 + sb_h + 1) * SS), fill=paper_bg)
            _draw_multi_scale_bar(dr, (cx0 + 8.0) * SS, cy0 * SS, bar_w_px * SS, L_m, unit, line_col, fp)
            _take(cx0, cy0, cx0 + sb_w, cy0 + sb_h, pad=2)
            break

    # 3. Опциональная тонкая разделительная линия между планами (класс 0).
    if n_b == 2 and r5.random() < 0.45:
        b0, b1 = px_boxes[0], px_boxes[1]
        div_col = _rgba((130, 130, 134), 200)
        if multi_info["arrangement"] == "horiz" and b1[0] - b0[2] >= 12.0:
            xm = 0.5 * (b0[2] + b1[0])
            y0_d = max(12.0, min(b0[1], b1[1]))
            y1_d = min(H - 12.0, max(b0[3], b1[3]))
            if _fits(xm - 2, y0_d, xm + 2, y1_d, pad=0):
                dr.line([(xm * SS, y0_d * SS), (xm * SS, y1_d * SS)], fill=div_col, width=max(1, SS // 2))
        elif multi_info["arrangement"] == "vert" and b1[1] - b0[3] >= 16.0:
            ym = 0.5 * (b0[3] + b1[1])
            x0_d = max(12.0, min(b0[0], b1[0]))
            x1_d = min(W - 12.0, max(b0[2], b1[2]))
            if _fits(x0_d, ym - 2, x1_d, ym + 2, pad=0):
                dr.line([(x0_d * SS, ym * SS), (x1_d * SS, ym * SS)], fill=div_col, width=max(1, SS // 2))

    # 4. Опциональный общий заголовок листа, если сверху нет стандартной шапки.
    if "title" not in pl.zones and r5.random() < 0.55:
        ttl = r5.choice(MULTI_TITLES.get(lang) or MULTI_TITLES["ru"])
        f_t = fonts.load_font(fp_b, max(12, int(8.5 * SS)))
        bb = dr.textbbox((0, 0), ttl, font=f_t)
        tw, th = (bb[2] - bb[0]) / SS, (bb[3] - bb[1]) / SS
        tx = 0.5 * (W - tw)
        ty = 8.0
        if _fits(tx, ty, tx + tw, ty + th, pad=2):
            dr.text((tx * SS - bb[0], ty * SS - bb[1]), ttl, fill=text_col, font=f_t)
            _take(tx, ty, tx + tw, ty + th, pad=2)

    return _alpha_composite_masked(rgb, ov, lbl == 0)


# --- Отрисовка информационной панели вокруг плана (v5-panel, строго класс 0) ---

def _draw_panel_badge_icon(dr, kind, cx, cy, sz):
    """Рисует пиктограмму безопасности на инфопанели (пожар/лестница, телефон, информация)."""
    if kind in ("ext", "hydrant", "button", "phone", "elec", "exit", "aid", "here", "arrow", "dash_arrow"):
        styles._draw_fire_icon(dr, kind, cx, cy, sz)
        return
    r = 0.5 * sz
    lw = max(2, int(round(sz * 0.08)))
    if kind == "stairs_fire":
        dr.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(185, 36, 28), outline=(245, 240, 232), width=lw)
        # Ступени лестницы.
        pts = [
            (cx - r * 0.55, cy + r * 0.45), (cx - r * 0.25, cy + r * 0.45),
            (cx - r * 0.25, cy + r * 0.18), (cx + r * 0.08, cy + r * 0.18),
            (cx + r * 0.08, cy - r * 0.10), (cx + r * 0.48, cy - r * 0.10),
        ]
        dr.line(pts, fill=(255, 255, 255), width=max(2, lw))
        # Силуэт человека.
        dr.ellipse((cx - r * 0.22, cy - r * 0.62, cx + r * 0.06, cy - r * 0.34), fill=(255, 255, 255))
        dr.line([(cx - r * 0.08, cy - r * 0.34), (cx - r * 0.16, cy + r * 0.10)], fill=(255, 255, 255), width=max(2, lw))
    else:
        # Информационный / вспомогательный знак (синий или темный квадрат с кружком).
        dr.rounded_rectangle((cx - r, cy - r, cx + r, cy + r), radius=max(2, int(r * 0.22)), fill=(46, 68, 118), outline=(230, 234, 242), width=max(1, lw // 2))
        dr.ellipse((cx - r * 0.42, cy - r * 0.42, cx + r * 0.42, cy + r * 0.42), outline=(255, 255, 255), width=max(2, lw))
        dr.ellipse((cx - r * 0.12, cy - r * 0.12, cx + r * 0.12, cy + r * 0.12), fill=(255, 255, 255))


def _draw_text_lines_in_box(dr, lines, x0, y0, x1, y1, font_path, fill, center=False, title=None, font_bold_path=None):
    bw = x1 - x0
    bh = y1 - y0
    if bw < 28 or bh < 16:
        return
    cur_y = y0 + 6
    if title:
        ft, tw, th, bx0, by0 = styles._text_fit(dr, title, font_bold_path or font_path, bw - 14, min(24.0, bh * 0.24), 16)
        tx = x0 + 0.5 * (bw - tw) - bx0 if center else (x0 + 8 - bx0)
        dr.text((tx, cur_y - by0), title, fill=fill, font=ft)
        cur_y += th + 7
    avail_h = y1 - cur_y - 6
    if avail_h < 10 or not lines:
        return
    step = max(10.0, min(20.0, avail_h / max(1, len(lines))))
    fsz = max(8, min(14, int(step * 0.72)))
    fl = fonts.load_font(font_path, fsz)
    for ln in lines:
        if cur_y + fsz * 0.8 > y1 - 4:
            break
        txt = ln
        while len(txt) > 5 and dr.textbbox((0, 0), txt, font=fl)[2] > bw - 14:
            txt = txt[:-2] + "."
        bb = dr.textbbox((0, 0), txt, font=fl)
        tw = bb[2] - bb[0]
        tx = x0 + 0.5 * (bw - tw) - bb[0] if center else (x0 + 8 - bb[0])
        dr.text((tx, cur_y - bb[1]), txt, fill=fill, font=fl)
        cur_y += step


def _render_panel_rgb(r5, rgb, lbl, pl, plan, lang, panel_info, smeta):
    W, H = rgb.size
    W2, H2 = W * SS, H * SS
    theme = panel_info["theme"]
    side = panel_info["side"]
    pc = [v * SS for v in panel_info["plan_card"]]
    ib = [v * SS for v in panel_info["info_box"]]
    lb = [v * SS for v in panel_info["legend_box"]] if panel_info["legend_box"] is not None else None

    if theme == "dark_plaque":
        panel_bg = r5.choice([(18, 20, 24), (26, 26, 30), (22, 28, 34), (32, 26, 24)])
        card_bg = r5.choice([(226, 218, 202), (236, 232, 222), (244, 242, 236), (218, 212, 198)])
        card_out = None
        text_col = (24, 24, 26)
        band_col = r5.choice([(178, 42, 22), (192, 32, 32), (24, 118, 60), (36, 72, 134)])
        band_col2 = r5.choice([(48, 70, 116), (36, 98, 66), (110, 44, 38)])
        radius = 12
    elif theme == "white_board":
        panel_bg = r5.choice([(248, 248, 245), (255, 255, 255), (242, 245, 242)])
        card_bg = (255, 255, 255)
        card_out = r5.choice([(46, 52, 58), (28, 112, 58), (168, 36, 32)])
        text_col = (24, 26, 30)
        band_col = r5.choice([(198, 34, 30), (24, 128, 62), (206, 86, 24)])
        band_col2 = r5.choice([(32, 68, 136), (26, 112, 58), (165, 38, 32)])
        radius = 6
    else:
        panel_bg = r5.choice([(224, 226, 222), (232, 226, 212), (214, 222, 230)])
        card_bg = (250, 249, 246)
        card_out = (72, 76, 82)
        text_col = (24, 24, 28)
        band_col = r5.choice([(186, 40, 26), (22, 116, 62), (34, 72, 132)])
        band_col2 = r5.choice([(44, 68, 112), (160, 44, 36)])
        radius = 10

    grp = "kz_sans" if lang == "kz" else "sans"
    grp_b = "kz_bold" if lang == "kz" else "sans_bold"
    fp = fonts.pick_font_path(r5, grp)
    fp_b = fonts.pick_font_path(r5, grp_b)
    content = PANEL_CONTENT.get(lang) or PANEL_CONTENT["ru"]

    canvas = Image.new("RGB", (W2, H2), panel_bg)
    dr = ImageDraw.Draw(canvas)

    # Внешняя тонкая рамка панели.
    dr.rectangle((3, 3, W2 - 4, H2 - 4), outline=(85, 88, 92) if theme == "dark_plaque" else (48, 52, 56), width=max(2, SS))

    # Карточка под сам план (её внутренняя часть заполнится изображением плана).
    plan_paper = smeta.get("paper", (252, 252, 250))
    dr.rounded_rectangle(tuple(pc), radius=radius, fill=plan_paper, outline=card_out, width=max(2, SS) if card_out else 0)

    # Содержимое информационной зоны: заголовок, текстовые блоки, цветная полоса, иконки, легенда.
    ix0, iy0, ix1, iy1 = ib
    iw, ih = ix1 - ix0, iy1 - iy0
    pad_in = 10

    if side in ("left", "right"):
        # Вертикальная стопка блоков справа или слева от плана (как evac-wall-panel).
        y_cur = iy0
        # 1. Заголовок.
        hdr_h = max(34, int(ih * 0.115))
        hdr_fill = band_col if (theme == "white_board" and r5.random() < 0.65) else card_bg
        hdr_txt_col = (255, 255, 255) if hdr_fill == band_col else text_col
        dr.rounded_rectangle((ix0, y_cur, ix1, y_cur + hdr_h), radius=radius, fill=hdr_fill, outline=card_out, width=max(1, SS // 2) if card_out else 0)
        htxt = r5.choice(content["headings"])
        fh, tw, th, bx0, by0 = styles._text_fit(dr, htxt, fp_b, iw - 20, hdr_h * 0.68, hdr_h * 0.56)
        dr.text((ix0 + 0.5 * (iw - tw) - bx0, y_cur + 0.5 * (hdr_h - th) - by0), htxt, fill=hdr_txt_col, font=fh)
        y_cur += hdr_h + pad_in

        # 2. Первый большой текстовый блок.
        b1_h = max(68, int(ih * 0.34))
        dr.rounded_rectangle((ix0, y_cur, ix1, y_cur + b1_h), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
        _draw_text_lines_in_box(dr, content["block1"], ix0 + 4, y_cur + 2, ix1 - 4, y_cur + b1_h - 2, fp, text_col, center=(theme == "dark_plaque"))
        y_cur += b1_h + pad_in

        # 3. Цветная полоса предупреждения + иконка рядом.
        band_h = max(32, int(ih * 0.105))
        ic_sz = min(band_h * 0.96, 44.0)
        _draw_panel_badge_icon(dr, r5.choice(["stairs_fire", "exit", "ext", "button"]), ix0 + 0.5 * ic_sz + 4, y_cur + 0.5 * band_h, ic_sz)
        bx_band0 = ix0 + ic_sz + 14
        dr.rounded_rectangle((bx_band0, y_cur + 3, ix1, y_cur + band_h - 3), radius=max(6, int(band_h * 0.32)), fill=band_col)
        btxt = r5.choice(content["band"])
        fb, tw, th, bx0, by0 = styles._text_fit(dr, btxt, fp_b, ix1 - bx_band0 - 16, band_h * 0.62, 16)
        dr.text((bx_band0 + 0.5 * (ix1 - bx_band0 - tw) - bx0, y_cur + 0.5 * (band_h - th) - by0), btxt, fill=(255, 255, 255), font=fb)
        y_cur += band_h + pad_in

        # 4. Второй текстовый блок (или легенда, если нет нижней легенды).
        rem_h = iy1 - y_cur
        foot_h = max(32, int(ih * 0.115))
        b2_h = max(44, rem_h - foot_h - pad_in)
        if not panel_info["has_bottom_legend"] and b2_h >= 60:
            # Делим низ на второй текстовый блок и компактную легенду.
            mid_x = ix0 + int(iw * 0.55)
            dr.rounded_rectangle((ix0, y_cur, mid_x - 6, y_cur + b2_h), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
            _draw_text_lines_in_box(dr, content["block2"], ix0 + 2, y_cur + 2, mid_x - 8, y_cur + b2_h - 2, fp, text_col, title=content["block2_title"], font_bold_path=fp_b)
            styles._draw_evac_legend(r5, dr, ((mid_x + 2) / SS, y_cur / SS, ix1 / SS, (y_cur + b2_h) / SS), lang, fp, fp_b)
        else:
            dr.rounded_rectangle((ix0, y_cur, ix1, y_cur + b2_h), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
            _draw_text_lines_in_box(
                dr, content["block2"], ix0 + 4, y_cur + 2, ix1 - 4, y_cur + b2_h - 2,
                fp, text_col, center=(theme == "dark_plaque"), title=content["block2_title"], font_bold_path=fp_b,
            )
        y_cur += b2_h + pad_in

        # 5. Нижняя цветная полоса с двумя иконками и строкой текста.
        if iy1 - y_cur >= 24:
            dr.rounded_rectangle((ix0, y_cur, ix1, iy1), radius=radius, fill=band_col2)
            ic2 = min((iy1 - y_cur) * 0.78, 34.0)
            _draw_panel_badge_icon(dr, "info", ix0 + 8 + 0.5 * ic2, 0.5 * (y_cur + iy1), ic2)
            _draw_panel_badge_icon(dr, r5.choice(["phone", "ext", "aid"]), ix1 - 8 - 0.5 * ic2, 0.5 * (y_cur + iy1), ic2)
            _draw_text_lines_in_box(dr, [r5.choice(content["footer"])], ix0 + ic2 + 14, y_cur + 2, ix1 - ic2 - 14, iy1 - 2, fp, (242, 245, 250), center=True)
    else:
        # Горизонтальная инфозона (план сверху или снизу).
        hdr_h = max(32, int(ih * 0.14))
        dr.rounded_rectangle((ix0, iy0, ix1, iy0 + hdr_h), radius=radius, fill=band_col)
        htxt = r5.choice(content["headings"])
        fh, tw, th, bx0, by0 = styles._text_fit(dr, htxt, fp_b, iw - 20, hdr_h * 0.70, hdr_h * 0.58)
        dr.text((ix0 + 0.5 * (iw - tw) - bx0, iy0 + 0.5 * (hdr_h - th) - by0), htxt, fill=(255, 255, 255), font=fh)
        y_body = iy0 + hdr_h + pad_in
        band2_h = max(26, int(ih * 0.11))
        y_body_end = iy1 - band2_h - pad_in
        if y_body_end > y_body + 36:
            c1 = ix0 + int(iw * 0.36)
            c2 = ix0 + int(iw * 0.68)
            dr.rounded_rectangle((ix0, y_body, c1 - 6, y_body_end), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
            _draw_text_lines_in_box(dr, content["block1"], ix0 + 2, y_body + 2, c1 - 8, y_body_end - 2, fp, text_col)
            dr.rounded_rectangle((c1 + 2, y_body, c2 - 6, y_body_end), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
            _draw_text_lines_in_box(dr, content["block2"], c1 + 4, y_body + 2, c2 - 8, y_body_end - 2, fp, text_col, title=content["block2_title"], font_bold_path=fp_b)
            styles._draw_evac_legend(r5, dr, ((c2 + 2) / SS, y_body / SS, ix1 / SS, y_body_end / SS), lang, fp, fp_b)
        if iy1 - (y_body_end + pad_in) >= 20:
            yb = y_body_end + pad_in
            dr.rounded_rectangle((ix0, yb, ix1, iy1), radius=radius, fill=band_col2)
            ic_s = min((iy1 - yb) * 0.78, 30.0)
            _draw_panel_badge_icon(dr, "stairs_fire", ix0 + 8 + 0.5 * ic_s, 0.5 * (yb + iy1), ic_s)
            _draw_panel_badge_icon(dr, "ext", ix1 - 8 - 0.5 * ic_s, 0.5 * (yb + iy1), ic_s)
            btxt = r5.choice(content["band"])
            fb, tw, th, bx0, by0 = styles._text_fit(dr, btxt, fp_b, iw - 2 * ic_s - 32, (iy1 - yb) * 0.68, 15)
            dr.text((ix0 + 0.5 * (iw - tw) - bx0, yb + 0.5 * (iy1 - yb - th) - by0), btxt, fill=(255, 255, 255), font=fb)

    # Нижняя карточка легенды под планом (как на evac-wall-panel).
    if lb is not None:
        lx0, ly0, lx1, ly1 = lb
        dr.rounded_rectangle((lx0, ly0, lx1, ly1), radius=radius, fill=card_bg, outline=card_out, width=max(1, SS // 2) if card_out else 0)
        items = list(PANEL_LEGEND_LAT if lang == "lat" else (fonts.LEGEND_ITEMS_KZ if lang == "kz" else fonts.LEGEND_ITEMS_RU))
        picked = items[:6]
        cols_n = 2
        rows_n = 3 if (ly1 - ly0) >= 66 else 2
        cw = (lx1 - lx0 - 14) / cols_n
        rh = (ly1 - ly0 - 10) / rows_n
        ic_sz = min(rh * 0.68, 18.0)
        fi = fonts.load_font(fp, max(8, min(11, int(rh * 0.50))))
        for idx, (ik, itxt) in enumerate(picked[:cols_n * rows_n]):
            rr, cc = divmod(idx, cols_n)
            cx_i = lx0 + 8 + cc * cw + 0.5 * ic_sz
            cy_i = ly0 + 5 + (rr + 0.5) * rh
            styles._draw_fire_icon(dr, ik, cx_i, cy_i, ic_sz)
            tx = cx_i + 0.5 * ic_sz + 6
            max_tw = (lx0 + 8 + (cc + 1) * cw) - tx - 4
            s_show = itxt
            while len(s_show) > 4 and dr.textbbox((0, 0), s_show, font=fi)[2] > max_tw:
                s_show = s_show[:-2] + "."
            bb = dr.textbbox((0, 0), s_show, font=fi)
            dr.text((tx - bb[0], cy_i - 0.5 * (bb[3] - bb[1]) - bb[1]), s_show, fill=text_col, font=fi)

    # Уменьшаем панель с 2x до (W, H) и бережно сохраняем область плана (карточка плана + все lbl != 0).
    panel_small = canvas.resize((W, H), Image.Resampling.LANCZOS)
    pan_arr = np.asarray(panel_small, dtype=np.uint8).copy()
    plan_arr = np.asarray(rgb, dtype=np.uint8)

    # Внутри plan_card оставляем отрисованный план (с мягким отступом от скругления) + все пиксели lbl != 0.
    px0, py0, px1, py1 = panel_info["plan_card"]
    keep = np.zeros((H, W), dtype=bool)
    ins = max(2, radius // (2 * SS))
    keep[max(0, py0 + ins):min(H, py1 - ins), max(0, px0 + ins):min(W, px1 - ins)] = True
    keep |= (lbl != 0)
    pan_arr[keep] = plan_arr[keep]
    return Image.fromarray(pan_arr, mode="RGB")


# --- Единая точка отрисовки всех RGB-слоев v5 ---

def render_v5_overlays(r5, rgb, lbl, rids, pl, plan, base_style, lang, state, smeta=None):
    """Накладывает все активные визуальные признаки v5 на RGB и возвращает (rgb, v5_tags)."""
    smeta = smeta or {}
    tags = []

    if state.get("window_ticks"):
        tags.append("v5-window-ticks")

    if state.get("colonnade") is not None:
        rgb = _render_colonnade_rgb(r5, rgb, lbl, pl, state["colonnade"], smeta)
        tags.append("v5-colonnade")

    if state.get("piers"):
        rgb = _render_piers_rgb(r5, rgb, lbl, rids, pl, state["piers"], smeta)
        tags.append("v5-piers")

    if state.get("spaced_names") is not None:
        rgb, ok_sp = _render_spaced_names_rgb(r5, rgb, lbl, rids, pl, plan, lang, state["spaced_names"], smeta)
        if ok_sp:
            tags.append("v5-spaced-names")

    if state.get("multi") is not None:
        rgb = _render_multi_rgb(r5, rgb, lbl, pl, plan, lang, state["multi"], smeta, col_data=state.get("colonnade"))
        tags.append("v5-multi")

    if state.get("panel") is not None:
        rgb = _render_panel_rgb(r5, rgb, lbl, pl, plan, lang, state["panel"], smeta)
        tags.append("v5-panel")

    return rgb, tags
