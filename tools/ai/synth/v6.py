# Дополнения набора v6: участок и ограда вокруг здания, соседние постройки и парковка,
# наружные стрелки эвакуации к месту сбора, свесы кровли и входные ступени/пандусы,
# крупные однородные тональные поля и панели вокруг плана (все элементы v6 относятся к классу 0).

import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import fonts, labels as lbl_mod, styles, v2 as v2mod

SS = 2

V6_KEYS = ("site", "neighbours", "outside_arrows", "eaves", "paper")

# Вероятности признаков v6 по виду плана.
FEATURE_RATES = {
    "site": {
        "evacuation": 0.39,
        "bti": 0.27,
        "cad": 0.27,
        "scan": 0.27,
        "sketch": 0.26,
        "colored": 0.15,
        "photo": 0.16,
        "other": 0.15,
    },
    "neighbours": {
        "evacuation": 0.22,
        "bti": 0.22,
        "cad": 0.22,
        "scan": 0.11,
        "sketch": 0.10,
        "colored": 0.10,
        "photo": 0.11,
        "other": 0.10,
    },
    "outside_arrows": 0.42,
    "eaves": {
        "bti": 0.25,
        "cad": 0.25,
        "scan": 0.25,
        "sketch": 0.25,
        "evacuation": 0.115,
        "colored": 0.10,
        "photo": 0.11,
        "other": 0.10,
    },
    "paper": 0.16,
}

NEIGHBOUR_LABELS = {
    "ru": [
        "Соседнее здание", "Стр. 2", "Корп. 2", "Гараж", "Склад",
        "Котельная", "ТП", "Хозблок", "КПП", "Лит. Б", "Лит. В",
        "Жилой дом", "Здание 2", "Хозпостройка", "№ 4", "№ 12",
    ],
    "kz": [
        "Көрші ғимарат", "2-корпус", "Қойма", "Гараж", "Қазандық",
        "Лит. Б", "Шаруашылық бөлік", "КПП", "№ 4", "№ 8",
    ],
    "lat": [
        "Adjacent Bldg", "Annex", "Storage", "Garage", "Bldg B",
        "Utility", "Block 2", "Workshop", "No. 2", "No. 4",
    ],
}

BOOTH_LABELS = {
    "ru": ["КПП", "Охрана", "Будка", "Пост"],
    "kz": ["КПП", "Күзет", "Бекет"],
    "lat": ["Gatehouse", "Guard", "Booth", "Post"],
}

ASSEMBLY_LABELS = {
    "ru": ["Место сбора", "Пункт сбора", "Зона сбора"],
    "kz": ["Жиналу орны", "Қауіпсіз аймақ"],
    "lat": ["Assembly point", "Muster point", "Safe area"],
}

PARKING_LABELS = {
    "ru": ["Парковка", "Стоянка", "P"],
    "kz": ["Тұрақ", "P"],
    "lat": ["Parking", "P"],
}

STREETS = {
    "ru": list(fonts.STREETS_RU),
    "kz": ["Абай даңғ.", "Достық даңғ.", "Сәтбаев көш.", "Республика даңғ.", "Қабанбай батыр көш."],
    "lat": ["Main St.", "Park Ave.", "Central Rd.", "North Blvd.", "Oak St."],
}


def pick_features(rng, kind, will_photo=False):
    """Выбирает признаки v6 отдельным генератором, не затрагивая потоки v1-v5."""
    s_rate = FEATURE_RATES["site"].get(kind, FEATURE_RATES["site"]["other"])
    n_rate = FEATURE_RATES["neighbours"].get(kind, FEATURE_RATES["neighbours"]["other"])
    e_rate = FEATURE_RATES["eaves"].get(kind, FEATURE_RATES["eaves"]["other"])
    site = rng.random() < s_rate
    neighbours = rng.random() < n_rate
    outside_arrows = site and (kind == "evacuation") and (rng.random() < FEATURE_RATES["outside_arrows"])
    eaves = rng.random() < e_rate
    paper = rng.random() < FEATURE_RATES["paper"]
    return {
        "site": site,
        "neighbours": neighbours,
        "outside_arrows": outside_arrows,
        "eaves": eaves,
        "paper": paper,
    }


def has_v6_features(feats):
    return any(bool(feats.get(k)) for k in V6_KEYS)


# --- Общие вспомогательные функции ---

def _rgba(col, a=255):
    return (int(col[0]), int(col[1]), int(col[2]), int(a))


def _dilate_mask(mask, radius):
    if radius <= 0:
        return mask.copy()
    return v2mod._box_any(mask, int(radius))


def _zones_mask(W, H, zones, pad=4):
    m = np.zeros((H, W), dtype=bool)
    for (zx0, zy0, zx1, zy1) in (zones or {}).values():
        x0 = max(0, int(math.floor(zx0)) - pad)
        y0 = max(0, int(math.floor(zy0)) - pad)
        x1 = min(W, int(math.ceil(zx1)) + pad)
        y1 = min(H, int(math.ceil(zy1)) + pad)
        if x1 > x0 and y1 > y0:
            m[y0:y1, x0:x1] = True
    return m


def _clear_bounds(pl, pad=6):
    """Возвращает свободную от панелей (title/side/bottom) область листа."""
    x0, y0, x1, y1 = float(pad), float(pad), float(pl.W - pad), float(pl.H - pad)
    zones = pl.zones or {}
    if "title" in zones:
        y0 = max(y0, float(zones["title"][3]) + 4.0)
    if "bottom" in zones:
        y1 = min(y1, float(zones["bottom"][1]) - 4.0)
    if "side" in zones:
        sx0, sy0, sx1, sy1 = zones["side"]
        if 0.5 * (sx0 + sx1) > 0.5 * pl.W:
            x1 = min(x1, float(sx0) - 4.0)
        else:
            x0 = max(x0, float(sx1) + 4.0)
    if x1 - x0 < 40:
        x0, x1 = float(pad), float(pl.W - pad)
    if y1 - y0 < 40:
        y0, y1 = float(pad), float(pl.H - pad)
    return (x0, y0, x1, y1)


def _main_building_mask(lbl, v5_state=None):
    """Маска основного здания (без отдельно стоящих колонн веранды v5)."""
    m = lbl != 0
    if v5_state and v5_state.get("colonnade") is not None:
        cm = v5_state["colonnade"].get("col_mask")
        if cm is not None and cm.shape == m.shape:
            m = m & (~cm)
    return m


def _colonnade_exclude_mask(W, H, pl, v5_state):
    """Область веранды v5, чтобы свесы, ограда и ступени v6 не накладывались на неё."""
    m = np.zeros((H, W), dtype=bool)
    if not v5_state or v5_state.get("colonnade") is None:
        return m
    col_data = v5_state["colonnade"]
    im = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(im)
    for fp in col_data.get("floor_polys", ()):
        pts = [(pl.ox + p[0] * pl.px_per_m, pl.oy + p[1] * pl.px_per_m) for p in fp]
        dr.polygon(pts, fill=1)
    m = np.asarray(im, dtype=np.uint8) > 0
    cm = col_data.get("col_mask")
    if cm is not None and cm.shape == m.shape:
        m |= cm
    if np.any(m):
        m = _dilate_mask(m, 3)
    return m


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


def _build_ii(mask_bool):
    H, W = mask_bool.shape
    ii = np.zeros((H + 1, W + 1), dtype=np.int32)
    ii[1:, 1:] = mask_bool.astype(np.int32).cumsum(0).cumsum(1)
    return ii


def _rect_all_true(ii, W, H, x0, y0, x1, y1):
    ix0 = int(math.floor(x0))
    iy0 = int(math.floor(y0))
    ix1 = int(math.ceil(x1))
    iy1 = int(math.ceil(y1))
    if ix0 < 0 or iy0 < 0 or ix1 > W or iy1 > H or ix1 <= ix0 or iy1 <= iy0:
        return False
    s = ii[iy1, ix1] - ii[iy0, ix1] - ii[iy1, ix0] + ii[iy0, ix0]
    return s == (ix1 - ix0) * (iy1 - iy0)


def _segment_clear(forbidden_mask, p1, p2, step=1.5):
    H, W = forbidden_mask.shape
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    dist = math.hypot(dx, dy)
    n = max(2, int(math.ceil(dist / max(0.5, step))))
    for k in range(n + 1):
        t = k / n
        x = int(round(p1[0] + dx * t))
        y = int(round(p1[1] + dy * t))
        if x < 0 or y < 0 or x >= W or y >= H:
            return False
        if forbidden_mask[y, x]:
            return False
    return True


def _poly_clear(forbidden_mask, pts):
    H, W = forbidden_mask.shape
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    if min(xs) < 1 or min(ys) < 1 or max(xs) >= W - 1 or max(ys) >= H - 1:
        return False
    im = Image.new("L", (W, H), 0)
    ImageDraw.Draw(im).polygon(pts, fill=1)
    pm = np.asarray(im, dtype=np.uint8) > 0
    return not np.any(pm & forbidden_mask)


def _draw_styled_seg(dr, p1, p2, style, col, lw, r6=None, wobbly=False, ss=SS):
    """Рисует отрезок линии в заданном стиле (solid, dashed, dash_dot, ticks, crosses, double)."""
    x1, y1 = p1
    x2, y2 = p2
    dx = x2 - x1
    dy = y2 - y1
    dist = math.hypot(dx, dy)
    if dist < 1.0:
        return
    ux, uy = dx / dist, dy / dist
    nx, ny = -uy, ux

    if style == "dashed":
        styles._draw_dashed_line(dr, p1, p2, col, width=lw, dash=6.5 * ss, gap=4.0 * ss)
    elif style == "dash_dot":
        dash_l = 10.0 * ss
        gap_l = 3.2 * ss
        dot_l = 1.8 * ss
        pos = 0.0
        while pos < dist:
            e1 = min(dist, pos + dash_l)
            dr.line([(x1 + ux * pos, y1 + uy * pos), (x1 + ux * e1, y1 + uy * e1)], fill=col, width=lw)
            pos = e1 + gap_l
            if pos >= dist:
                break
            e2 = min(dist, pos + dot_l)
            dr.line([(x1 + ux * pos, y1 + uy * pos), (x1 + ux * e2, y1 + uy * e2)], fill=col, width=lw)
            pos = e2 + gap_l
    elif style == "ticks":
        if wobbly and r6 is not None:
            styles._draw_wobbly_line(r6, dr, p1, p2, col, width=lw, amp=0.9, step=14.0)
        else:
            dr.line([p1, p2], fill=col, width=lw)
        step = 7.5 * ss
        tlen = 3.4 * ss
        pos = 0.5 * step
        while pos < dist - 2.0:
            cx, cy = x1 + ux * pos, y1 + uy * pos
            dr.line([(cx - nx * tlen, cy - ny * tlen), (cx + nx * tlen, cy + ny * tlen)], fill=col, width=max(1, lw - 1))
            pos += step
    elif style == "crosses":
        if wobbly and r6 is not None:
            styles._draw_wobbly_line(r6, dr, p1, p2, col, width=lw, amp=0.9, step=14.0)
        else:
            dr.line([p1, p2], fill=col, width=lw)
        step = 11.0 * ss
        ch = 2.8 * ss
        pos = 0.5 * step
        while pos < dist - 3.0:
            cx, cy = x1 + ux * pos, y1 + uy * pos
            a1 = (cx + (ux + nx) * ch, cy + (uy + ny) * ch)
            a2 = (cx - (ux + nx) * ch, cy - (uy + ny) * ch)
            b1 = (cx + (ux - nx) * ch, cy + (uy - ny) * ch)
            b2 = (cx - (ux - nx) * ch, cy - (uy - ny) * ch)
            dr.line([a1, a2], fill=col, width=max(1, lw - 1))
            dr.line([b1, b2], fill=col, width=max(1, lw - 1))
            pos += step
    elif style == "double":
        off = 1.45 * ss
        for sgn in (-1.0, 1.0):
            qa = (x1 + nx * off * sgn, y1 + ny * off * sgn)
            qb = (x2 + nx * off * sgn, y2 + ny * off * sgn)
            if wobbly and r6 is not None:
                styles._draw_wobbly_line(r6, dr, qa, qb, col, width=lw, amp=0.8, step=14.0)
            else:
                dr.line([qa, qb], fill=col, width=lw)
    else:
        if wobbly and r6 is not None:
            styles._draw_wobbly_line(r6, dr, p1, p2, col, width=lw, amp=1.0, step=14.0)
        else:
            dr.line([p1, p2], fill=col, width=lw)


def _exit_anchors(plan, pl, lbl):
    """Находит наружные выходы (mx, my, nx, ny, width_px, is_exit) в пикселях листа."""
    H, W = lbl.shape
    sc = pl.px_per_m
    out = []
    for op in getattr(plan, "openings", ()):
        if not op.is_ext and op.kind != "exit":
            continue
        mx = pl.ox + 0.5 * (op.p1[0] + op.p2[0]) * sc
        my = pl.oy + 0.5 * (op.p1[1] + op.p2[1]) * sc
        nx, ny = op.nx, op.ny
        nl = math.hypot(nx, ny) or 1.0
        nx, ny = nx / nl, ny / nl
        probe = max(5.0, 1.0 * sc)
        chosen_sgn = None
        for sgn in (1.0, -1.0):
            qx = int(round(mx + sgn * nx * probe))
            qy = int(round(my + sgn * ny * probe))
            if 0 <= qx < W and 0 <= qy < H and lbl[qy, qx] == 0:
                chosen_sgn = sgn
                break
        if chosen_sgn is None:
            continue
        w_px = max(6.0, op.width_m * sc)
        out.append((mx, my, chosen_sgn * nx, chosen_sgn * ny, w_px, op.kind == "exit"))
    out.sort(key=lambda t: not t[5])
    return out


def _outer_wall_anchors(r6, plan, pl, lbl, count=3):
    """Запасные точки на прямых наружных стенах, если выходов на улицу не нашлось."""
    H, W = lbl.shape
    sc = pl.px_per_m
    cands = []
    for w in getattr(plan, "walls", ()):
        if not w.is_ext or w.is_curved:
            continue
        dx = w.p2[0] - w.p1[0]
        dy = w.p2[1] - w.p1[1]
        l = math.hypot(dx, dy)
        if l < 2.2:
            continue
        mx = pl.ox + 0.5 * (w.p1[0] + w.p2[0]) * sc
        my = pl.oy + 0.5 * (w.p1[1] + w.p2[1]) * sc
        nx, ny = -dy / l, dx / l
        probe = max(5.0, 1.0 * sc)
        for sgn in (1.0, -1.0):
            qx = int(round(mx + sgn * nx * probe))
            qy = int(round(my + sgn * ny * probe))
            if 0 <= qx < W and 0 <= qy < H and lbl[qy, qx] == 0:
                cands.append((mx, my, sgn * nx, sgn * ny, max(8.0, 1.2 * sc), False))
                break
    r6.shuffle(cands)
    return cands[:count]


def _pick_font_pair(r6, lang, smeta):
    fp = smeta.get("font_path")
    fp_b = smeta.get("font_bold_path")
    if not fp:
        grp = "kz_sans" if lang == "kz" else "sans"
        fp = fonts.pick_font_path(r6, grp)
    if not fp_b:
        grp_b = "kz_bold" if lang == "kz" else "sans_bold"
        fp_b = fonts.pick_font_path(r6, grp_b)
    return fp, fp_b


# --- Компоновка листа с запасом под участок, соседей, свесы и поля v6-paper ---

def compute_v6_placement(r6, rng, plan, base_style, will_photo, feats, v6_state,
                         long_side=512, has_colonnade=False, has_multi=False):
    """Строит SheetPlacement с нужными полями вокруг здания, сохраняя plan_box строго по зданию."""
    want_site = bool(feats.get("site"))
    want_neigh = bool(feats.get("neighbours"))
    want_arrows = bool(feats.get("outside_arrows"))
    want_eaves = bool(feats.get("eaves"))
    want_paper = bool(feats.get("paper"))

    # Если активны только свесы (без участка/соседей/стрелок/панели), берем стандартную компоновку
    # и при необходимости слегка поджимаем масштаб, чтобы свесы и ступени не обрезались.
    if want_eaves and not (want_site or want_neigh or want_arrows or want_paper):
        pl = lbl_mod.compute_sheet_placement(
            rng, plan, base_style, will_photo=will_photo, edge_touch=False, long_side=long_side,
        )
        cx0, cy0, cx1, cy1 = _clear_bounds(pl, pad=6)
        bx0, by0, bx1, by1 = plan.bbox
        bw = max(1.0, bx1 - bx0)
        bh = max(1.0, by1 - by0)
        need_px = max(14.0, 2.0 * pl.px_per_m)
        px0, py0, px1, py1 = pl.plan_box
        min_gap = min(px0 - cx0, cx1 - px1, py0 - cy0, cy1 - py1)
        if min_gap < need_px and (cx1 - cx0) > 80 and (cy1 - cy0) > 80:
            aw = max(48.0, (cx1 - cx0) - 2.0 * need_px)
            ah = max(48.0, (cy1 - cy0) - 2.0 * need_px)
            new_sc = min(pl.px_per_m, aw / bw, ah / bh)
            new_sc = max(new_sc, min(pl.px_per_m, 4.4))
            dw, dh = bw * new_sc, bh * new_sc
            ox = cx0 + 0.5 * ((cx1 - cx0) - dw) - bx0 * new_sc
            oy = cy0 + 0.5 * ((cy1 - cy0) - dh) - by0 * new_sc
            pl = lbl_mod.SheetPlacement(
                W=pl.W, H=pl.H, ox=ox, oy=oy, px_per_m=new_sc,
                plan_box=(ox + bx0 * new_sc, oy + by0 * new_sc, ox + bx1 * new_sc, oy + by1 * new_sc),
                min_ext_px=pl.min_ext_px, min_int_px=pl.min_int_px,
                edge_touch=False, zones=pl.zones,
            )
        return pl

    bx0, by0, bx1, by1 = plan.bbox
    bw = max(1.0, bx1 - bx0)
    bh = max(1.0, by1 - by0)
    rooms_area = sum(r.area_m2 for r in plan.rooms)
    fill_ratio = max(0.45, min(1.0, rooms_area / max(1e-3, bw * bh)))
    # Учитываем наружные стены (~6-8% к площади помещений) в оценке доли lbl != 0.
    fill_eff = min(1.0, fill_ratio * 1.06 + 0.02)

    # 1. Выбираем желаемые отступы участка/соседей вокруг здания (в метрах).
    if want_site or want_neigh or want_arrows:
        roll = r6.random()
        if roll < 0.48 or (want_site and want_neigh):
            # Крупный асимметричный двор с одной стороны (как на evac-mosque).
            big_side = r6.choice(["left", "right", "bottom", "top"])
            big_m = r6.uniform(6.5, 15.0)
            opp_m = r6.uniform(1.4, 4.5)
            side_a = r6.uniform(2.2, 7.5)
            side_b = r6.uniform(2.2, 7.5)
            if want_neigh:
                side_a = max(side_a, r6.uniform(5.0, 10.5))
            if big_side == "left":
                ml, mr, mt, mb = big_m, opp_m, side_a, side_b
            elif big_side == "right":
                ml, mr, mt, mb = opp_m, big_m, side_a, side_b
            elif big_side == "bottom":
                ml, mr, mt, mb = side_a, side_b, opp_m, big_m
            else:
                ml, mr, mt, mb = side_a, side_b, big_m, opp_m
        elif roll < 0.85 or want_neigh:
            # Участок со всех сторон.
            lo = 3.0 if want_neigh else 2.2
            hi = 10.0 if want_neigh else 8.5
            ml = r6.uniform(lo, hi)
            mr = r6.uniform(lo, hi)
            mt = r6.uniform(lo, hi)
            mb = r6.uniform(lo, hi)
        else:
            # Компактная ограда близко к зданию (1.2-4.2 м).
            ml = r6.uniform(1.2, 4.2)
            mr = r6.uniform(1.2, 4.2)
            mt = r6.uniform(1.2, 4.2)
            mb = r6.uniform(1.2, 4.2)
    else:
        # Только v6-paper: симметричные или слегка смещённые поля под 30-60% площади здания.
        ml = r6.uniform(2.5, 6.0)
        mr = r6.uniform(2.5, 6.0)
        mt = r6.uniform(2.5, 6.0)
        mb = r6.uniform(2.5, 6.0)

    if has_colonnade:
        ml, mr, mt, mb = max(ml, 3.0), max(mr, 3.0), max(mt, 3.0), max(mb, 3.0)

    # 2. Пропорции листа и компактные зоны (заголовок, легенда/штамп).
    has_title = False
    has_side = False
    has_bottom = False
    side_pos = "right"

    if want_paper:
        # Для v6-paper оставляем минимум панелей, чтобы сам план занимал 30-60% кадра.
        if (not will_photo) and base_style in ("evacuation", "bti", "cad", "scan"):
            has_title = r6.random() < 0.40
    else:
        if base_style == "evacuation":
            has_title = r6.random() < 0.85
            m_roll = r6.random()
            if m_roll < 0.35:
                has_bottom = True
            elif m_roll < 0.62:
                has_side = True
                side_pos = "right" if r6.random() < 0.72 else "left"
        elif base_style in ("bti", "cad"):
            has_title = r6.random() < 0.55
            m_roll = r6.random()
            if m_roll < 0.32:
                has_bottom = True
            elif m_roll < 0.55:
                has_side = True
                side_pos = "right"
        elif base_style in ("scan", "colored", "sketch"):
            has_title = r6.random() < 0.30

    tot_w_m = bw + ml + mr
    tot_h_m = bh + mt + mb
    w_est = tot_w_m * (1.26 if has_side else 1.08)
    h_est = tot_h_m * (1.22 if has_bottom else 1.08) * (1.12 if has_title else 1.0)
    sheet_aspect = (w_est / max(1e-3, h_est)) * r6.uniform(0.90, 1.14)
    if want_paper:
        # Подгоняем форму листа ближе к пропорциям здания, чтобы уложить долю 30-60% кадра.
        b_asp = bw / bh
        jit = r6.uniform(0.92, 1.09) if will_photo else r6.uniform(0.88, 1.16)
        sheet_aspect = max(0.54, min(1.88, b_asp * jit))
    else:
        sheet_aspect = max(0.62, min(1.78, sheet_aspect))

    min_side = 256 if long_side >= 512 else max(160, int(256 * long_side / 512))
    if sheet_aspect >= 1.0:
        W = long_side
        H = max(min_side, min(long_side, int(round(long_side / sheet_aspect))))
    else:
        H = long_side
        W = max(min_side, min(long_side, int(round(long_side * sheet_aspect))))
    W = (W // 2) * 2
    H = (H // 2) * 2

    pad = r6.randint(8, 14)
    ax0, ay0, ax1, ay1 = float(pad), float(pad), float(W - pad), float(H - pad)
    zones = {}

    if has_title:
        hdr_h = int(H * r6.uniform(0.085, 0.125))
        zones["title"] = (pad, pad, W - pad, pad + hdr_h)
        ay0 = float(pad + hdr_h + 5)

    if has_side:
        side_w = int(W * r6.uniform(0.18, 0.24))
        if side_pos == "right":
            zones["side"] = (W - pad - side_w, int(ay0), W - pad, H - pad)
            ax1 = float(W - pad - side_w - 6)
        else:
            zones["side"] = (pad, int(ay0), pad + side_w, H - pad)
            ax0 = float(pad + side_w + 6)

    if has_bottom:
        bot_h = int(H * r6.uniform(0.14, 0.19))
        zones["bottom"] = (pad, H - pad - bot_h, W - pad, H - pad)
        ay1 = float(H - pad - bot_h - 6)
        if "side" in zones:
            sx0, sy0, sx1, sy1 = zones["side"]
            zones["side"] = (sx0, sy0, sx1, min(sy1, int(ay1)))

    aw = max(96.0, ax1 - ax0)
    ah = max(96.0, ay1 - ay0)

    # 3. Вычисляем масштаб px_per_m и положение здания (ox, oy).
    fit_bldg = min(aw / bw, ah / bh)
    if want_paper:
        # Целевая доля площади самого здания (lbl != 0) в итоговом кадре: 30-60%.
        # При photo (в panel_mode) лист в рамке и перспективе сжимается по площади примерно в 0.65 раза.
        target_occ = r6.uniform(0.58, 0.76) if will_photo else r6.uniform(0.38, 0.55)
        if want_site or want_neigh:
            target_occ = min(target_occ, 0.56 if will_photo else 0.44)
        sc_occ = math.sqrt((target_occ * W * H) / max(1.0, bw * bh * fill_eff))
        # Оставляем запас вокруг здания под тональную область и опциональные элементы.
        margin_cap = 0.85 if (want_site or want_neigh) else (0.95 if will_photo else 0.93)
        px_per_m = min(sc_occ, fit_bldg * margin_cap, 30.0)
        min_ok = min(fit_bldg * 0.82, 4.6)
        px_per_m = max(px_per_m, min_ok)

        draw_w = bw * px_per_m
        draw_h = bh * px_per_m
        extra_w = max(0.0, aw - draw_w)
        extra_h = max(0.0, ah - draw_h)
        if want_site or want_neigh:
            fx = ml / max(1e-3, ml + mr)
            fy = mt / max(1e-3, mt + mb)
        else:
            fx = r6.uniform(0.18, 0.82)
            fy = r6.uniform(0.18, 0.82)
        ox = ax0 + extra_w * fx - bx0 * px_per_m
        oy = ay0 + extra_h * fy - by0 * px_per_m
    else:
        fit_site = min(aw / max(1.0, tot_w_m), ah / max(1.0, tot_h_m))
        min_sc = 5.0 if will_photo else 4.2
        max_bldg_sc = fit_bldg * 0.78
        px_per_m = max(min(fit_site, 24.0), min(min_sc, max_bldg_sc))
        px_per_m = min(px_per_m, max_bldg_sc, 26.0)

        draw_w = bw * px_per_m
        draw_h = bh * px_per_m
        extra_w = max(0.0, aw - draw_w)
        extra_h = max(0.0, ah - draw_h)
        fx = ml / max(1e-3, ml + mr)
        fy = mt / max(1e-3, mt + mb)
        ox = ax0 + extra_w * fx - bx0 * px_per_m
        oy = ay0 + extra_h * fy - by0 * px_per_m

    plan_box = (
        ox + bx0 * px_per_m,
        oy + by0 * px_per_m,
        ox + bx1 * px_per_m,
        oy + by1 * px_per_m,
    )

    # Минимальные толщины стен (как в labels.compute_sheet_placement, но чуть компактнее при малом масштабе).
    if will_photo:
        min_ext_px = r6.uniform(3.0, 4.4)
        min_int_px = r6.uniform(2.3, 3.2)
    elif base_style == "evacuation":
        min_ext_px = r6.uniform(2.8, 4.8)
        min_int_px = r6.uniform(2.1, 3.5)
    elif base_style in ("bti", "cad"):
        min_ext_px = r6.uniform(2.4, 3.8)
        min_int_px = r6.uniform(1.9, 2.7)
    else:
        min_ext_px = r6.uniform(2.6, 4.2)
        min_int_px = r6.uniform(2.0, 3.0)

    v6_state["placement_meta"] = {
        "clear_box": (ax0, ay0, ax1, ay1),
        "site_margins_m": (ml, mr, mt, mb),
    }

    return lbl_mod.SheetPlacement(
        W=W, H=H, ox=ox, oy=oy, px_per_m=px_per_m,
        plan_box=plan_box, min_ext_px=min_ext_px, min_int_px=min_int_px,
        edge_touch=False, zones=zones,
    )


# --- 1. Тональные панели, цветные полосы полей и пожелтение вокруг плана (v6-paper) ---

def _render_paper_bg(r6, rgb, lbl, pl, base_style, smeta, will_photo, v6_state):
    """Накладывает крупную однородную область иного тона вокруг плана (строго класс 0)."""
    W, H = rgb.size
    arr = np.asarray(rgb, dtype=np.float32)
    paper = np.array(smeta.get("paper", (252, 252, 250)), dtype=np.float32)
    out_mask = (lbl == 0)
    if int(out_mask.sum()) < 200:
        return rgb, False

    mode_roll = r6.random()
    if mode_roll < 0.42:
        mode = "tinted_panel"
    elif mode_roll < 0.72:
        mode = "margin_band"
    else:
        mode = "yellowed_area"

    region = np.zeros((H, W), dtype=bool)
    px0, py0, px1, py1 = pl.plan_box
    bcx = 0.5 * (px0 + px1)
    bcy = 0.5 * (py0 + py1)

    if mode == "tinted_panel":
        # Крупная прямоугольная панель позади части плана (половина, угол или смещённый блок).
        sub = r6.choice(["split_v", "split_h", "corner_panel", "inset_sheet"])
        if sub == "split_v":
            cut = int(round(W * r6.uniform(0.28, 0.72)))
            if r6.random() < 0.5:
                region[:, :cut] = True
            else:
                region[:, cut:] = True
        elif sub == "split_h":
            cut = int(round(H * r6.uniform(0.28, 0.72)))
            if r6.random() < 0.5:
                region[:cut, :] = True
            else:
                region[cut:, :] = True
        elif sub == "corner_panel":
            rx0 = 0 if r6.random() < 0.5 else int(W * r6.uniform(0.20, 0.48))
            rx1 = W if rx0 > 0 else int(W * r6.uniform(0.52, 0.80))
            ry0 = 0 if r6.random() < 0.5 else int(H * r6.uniform(0.20, 0.48))
            ry1 = H if ry0 > 0 else int(H * r6.uniform(0.52, 0.80))
            region[ry0:ry1, rx0:rx1] = True
        else:
            # Светлый лист на слегка серой/тонированной подложке по периметру.
            m_l = int(W * r6.uniform(0.06, 0.16))
            m_r = int(W * r6.uniform(0.06, 0.16))
            m_t = int(H * r6.uniform(0.05, 0.14))
            m_b = int(H * r6.uniform(0.05, 0.14))
            # Не допускаем, чтобы край подложки касался стен здания.
            m_l = min(m_l, max(4, int(px0) - 5))
            m_r = min(m_r, max(4, int(W - px1) - 5))
            m_t = min(m_t, max(4, int(py0) - 5))
            m_b = min(m_b, max(4, int(H - py1) - 5))
            region[:, :] = True
            region[m_t:H - m_b, m_l:W - m_r] = False

        palette = [
            (218, 222, 226), (206, 210, 216), (226, 224, 218),
            (212, 222, 232), (216, 228, 220), (224, 218, 210),
            (196, 202, 208), (232, 230, 224),
        ]
        target = np.array(r6.choice(palette), dtype=np.float32)

    elif mode == "margin_band":
        # Широкая цветная полоса вдоль одного или двух краев листа.
        band_cfg = r6.choice(["left", "right", "top", "bottom", "lr", "tb", "L_corner"])
        bw_l = max(14, min(int(W * r6.uniform(0.14, 0.28)), max(14, int(px0) - 4)))
        bw_r = max(14, min(int(W * r6.uniform(0.14, 0.28)), max(14, int(W - px1) - 4)))
        bh_t = max(14, min(int(H * r6.uniform(0.13, 0.26)), max(14, int(py0) - 4)))
        bh_b = max(14, min(int(H * r6.uniform(0.13, 0.26)), max(14, int(H - py1) - 4)))
        if band_cfg == "left":
            region[:, :bw_l] = True
        elif band_cfg == "right":
            region[:, W - bw_r:] = True
        elif band_cfg == "top":
            region[:bh_t, :] = True
        elif band_cfg == "bottom":
            region[H - bh_b:, :] = True
        elif band_cfg == "lr":
            region[:, :bw_l] = True
            region[:, W - bw_r:] = True
        elif band_cfg == "tb":
            region[:bh_t, :] = True
            region[H - bh_b:, :] = True
        else:
            if bcx >= 0.5 * W:
                region[:, :bw_l] = True
            else:
                region[:, W - bw_r:] = True
            if bcy >= 0.5 * H:
                region[:bh_t, :] = True
            else:
                region[H - bh_b:, :] = True

        palette = [
            (196, 212, 228), (202, 222, 206), (234, 222, 198),
            (226, 206, 206), (194, 202, 210), (206, 224, 232),
            (222, 216, 232), (218, 224, 202),
        ]
        target = np.array(r6.choice(palette), dtype=np.float32)

    else:
        # Бледно-жёлтая/кремовая область старой или подложенной бумаги вокруг части плана.
        sub = r6.choice(["border", "half_v", "half_h", "panel"])
        if sub == "border":
            b_x = max(12, min(int(W * r6.uniform(0.10, 0.22)), max(12, int(min(px0, W - px1)) - 4)))
            b_y = max(12, min(int(H * r6.uniform(0.10, 0.22)), max(12, int(min(py0, H - py1)) - 4)))
            region[:, :] = True
            region[b_y:H - b_y, b_x:W - b_x] = False
        elif sub == "half_v":
            cut = int(round(W * r6.uniform(0.32, 0.68)))
            if r6.random() < 0.5:
                region[:, :cut] = True
            else:
                region[:, cut:] = True
        elif sub == "half_h":
            cut = int(round(H * r6.uniform(0.32, 0.68)))
            if r6.random() < 0.5:
                region[:cut, :] = True
            else:
                region[cut:, :] = True
        else:
            x0 = int(W * r6.uniform(0.05, 0.22))
            x1 = int(W * r6.uniform(0.76, 0.95))
            y0 = int(H * r6.uniform(0.05, 0.22))
            y1 = int(H * r6.uniform(0.76, 0.95))
            region[y0:y1, x0:x1] = True

        target = np.array([
            r6.uniform(242, 252),
            r6.uniform(232, 244),
            r6.uniform(194, 218),
        ], dtype=np.float32)

    apply_mask = region & out_mask
    if int(apply_mask.sum()) < 400:
        # Запасной вариант: левая или нижняя полоса вне здания.
        region[:, :] = False
        region[:, :max(20, int(W * 0.25))] = True
        apply_mask = region & out_mask
        if int(apply_mask.sum()) < 100:
            return rgb, False

    out = arr.copy()
    # Мультипликативная тонировка сохраняет тёмный текст, рамки и подписи в классе 0 чёткими.
    if float(paper.min()) > 175.0:
        mult = np.clip(target / np.maximum(paper, 40.0), 0.55, 1.12)
        out[apply_mask] = out[apply_mask] * mult[None, :]
    else:
        # Например, зелёный газон на colored-планах: мягкий сдвиг тона светлых/фоновых пикселей.
        is_bg = np.abs(arr - paper[None, None, :]).max(axis=2) < 38.0
        sel = apply_mask & is_bg
        out[sel] = out[sel] * 0.55 + target[None, :] * 0.45

    # Лёгкая микрофактура тональной панели, чтобы тон выглядел натурально.
    nrng = np.random.default_rng(r6.randrange(0, 2**32))
    micro = (v2mod._smooth(nrng, H, W, 6, 6) - 0.5) * r6.uniform(4.0, 10.0)
    out[apply_mask] += micro[apply_mask, None]

    # Физический край панели / листа (лёгкая тень и блик вдоль границы, не касаясь стен здания).
    near_bldg = _dilate_mask(lbl != 0, 3)
    edge_allow = out_mask & (~near_bldg)
    reg_f = region.astype(np.float32)
    # Смещаем маску на 1-2 px, чтобы получить направленную тень от кромки панели/бумаги.
    sx = r6.choice([-1, 1]) * r6.randint(1, 2)
    sy = r6.choice([-1, 1]) * r6.randint(1, 2)
    shifted = np.roll(np.roll(region, sy, axis=0), sx, axis=1)
    if sy > 0:
        shifted[:sy, :] = region[:sy, :]
    else:
        shifted[sy:, :] = region[sy:, :]
    if sx > 0:
        shifted[:, :sx] = region[:, :sx]
    else:
        shifted[:, sx:] = region[:, sx:]

    shadow_band = (shifted & (~region))
    hi_band = (region & (~shifted))
    if will_photo or base_style == "scan" or r6.random() < 0.55:
        sh_im = Image.fromarray((shadow_band * 255).astype(np.uint8), mode="L")
        sh_rad = r6.uniform(1.2, 2.8) if will_photo else r6.uniform(0.7, 1.6)
        sh_soft = np.asarray(sh_im.filter(ImageFilter.GaussianBlur(radius=sh_rad)), dtype=np.float32) / 255.0
        sh_str = r6.uniform(14.0, 28.0) if will_photo else r6.uniform(7.0, 16.0)
        sh_eff = np.where(edge_allow & (~region), sh_soft * sh_str, 0.0)
        out -= sh_eff[:, :, None]

        hi_str = r6.uniform(5.0, 11.0) if will_photo else r6.uniform(3.0, 7.0)
        hi_sel = hi_band & edge_allow
        out[hi_sel] += hi_str

    v6_state["paper"] = {"mode": mode, "pixels": int(apply_mask.sum())}
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB"), True


# --- 2. Участок вокруг здания: ограда, ворота, дорожки, двор, деревья, будка (v6-site) ---

def _clip_segment_against_gaps(p1, p2, gaps):
    """Разбивает отрезок на видимые части, вырезая интервалы ворот [(t0, t1), ...]."""
    if not gaps:
        return [(p1, p2)]
    gaps = sorted(gaps)
    segs = []
    cur = 0.0
    for g0, g1 in gaps:
        g0 = max(0.0, min(1.0, g0))
        g1 = max(0.0, min(1.0, g1))
        if g0 > cur + 1e-3:
            segs.append((cur, g0))
        cur = max(cur, g1)
    if cur < 1.0 - 1e-3:
        segs.append((cur, 1.0))
    dx, dy = p2[0] - p1[0], p2[1] - p1[1]
    return [((p1[0] + dx * a, p1[1] + dy * a), (p1[0] + dx * b, p1[1] + dy * b)) for a, b in segs]


def _draw_tree(r6, dr, cx, cy, rad, line_col, paper, tinted_green, ss=SS):
    """Рисует дерево в архитектурной графике (кружок с точкой или кроной)."""
    cx2, cy2, r2 = cx * ss, cy * ss, rad * ss
    lw = max(1, int(round(0.75 * ss)))
    if tinted_green:
        fill_c = _rgba((196, 228, 190), 165)
    else:
        fill_c = _rgba(paper, 180)
    kind = r6.randrange(3)
    if kind == 0:
        # Простой кружок + точка ствола.
        dr.ellipse((cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2), fill=fill_c, outline=line_col, width=lw)
        dr.ellipse((cx2 - 1.3 * ss, cy2 - 1.3 * ss, cx2 + 1.3 * ss, cy2 + 1.3 * ss), fill=line_col)
    elif kind == 1:
        # Крона из волнистого контура и коротких радиальных ветвей.
        n_pts = r6.randint(10, 16)
        pts = []
        for i in range(n_pts):
            a = math.tau * i / n_pts
            rr = r2 * (0.84 + 0.24 * (0.5 + 0.5 * math.sin(i * 2.5 + r6.uniform(-0.3, 0.3))))
            pts.append((cx2 + rr * math.cos(a), cy2 + rr * math.sin(a)))
        dr.polygon(pts, fill=fill_c, outline=line_col)
        for _ in range(r6.randint(3, 6)):
            a = r6.uniform(0.0, math.tau)
            dr.line([(cx2, cy2), (cx2 + r2 * 0.65 * math.cos(a), cy2 + r2 * 0.65 * math.sin(a))], fill=line_col, width=max(1, lw - 1))
    else:
        # Концентрическая крона (внешний круг + внутренний тонкий круг + крестик).
        dr.ellipse((cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2), fill=fill_c, outline=line_col, width=lw)
        ir = r2 * 0.45
        dr.ellipse((cx2 - ir, cy2 - ir, cx2 + ir, cy2 + ir), outline=line_col, width=max(1, lw - 1))
        dr.line([(cx2 - 2.0 * ss, cy2), (cx2 + 2.0 * ss, cy2)], fill=line_col, width=max(1, lw - 1))
        dr.line([(cx2, cy2 - 2.0 * ss), (cx2, cy2 + 2.0 * ss)], fill=line_col, width=max(1, lw - 1))


def _detect_pre_ink_mask(rgb_pil, lbl, smeta):
    """Находит пиксели существующих надписей, размеров и осей в классе 0 до наложения v6."""
    arr = np.asarray(rgb_pil, dtype=np.int16)
    paper = np.array(smeta.get("paper", (252, 252, 250)), dtype=np.int16)
    H, W = lbl.shape
    out = (lbl == 0)
    diff = np.abs(arr - paper[None, None, :]).max(axis=2)
    ink = out & (diff > 30)
    # Исключаем самую внешнюю рамку листа (6-10 px от края), чтобы не блокировать полосы у краёв.
    edge = np.zeros((H, W), dtype=bool)
    b = 9
    edge[:b, :] = True
    edge[-b:, :] = True
    edge[:, :b] = True
    edge[:, -b:] = True
    return ink & (~edge)


def _render_site(r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state,
                 has_neighbours=False, pre_ink=None):
    """Рисует участок вокруг здания: ограду с воротами, двор, дорожки, газон/мощение, деревья, будку."""
    W, H = rgb.size
    sc = pl.px_per_m
    near_bldg = _dilate_mask(lbl != 0, 2)
    z_mask = _zones_mask(W, H, pl.zones, pad=3)
    col_excl = _colonnade_exclude_mask(W, H, pl, v5_state)
    forbidden = near_bldg | z_mask | col_excl

    cx0, cy0, cx1, cy1 = _clear_bounds(pl, pad=5)
    px0, py0, px1, py1 = pl.plan_box

    # Доступные запасы вокруг здания в пикселях.
    av_l = px0 - cx0
    av_r = cx1 - px1
    av_t = py0 - cy0
    av_b = cy1 - py1
    if max(av_l, av_r, av_t, av_b) < 8.0:
        return rgb, False

    # Для БТИ и CAD стараемся вынести ограду за размерные цепочки (~24 px), если хватает места.
    dim_min = 24.0 if base_style in ("bti", "cad") else 4.5
    # Если также активны соседи/дорога, на самой широкой стороне оставляем внешний пояс за оградой.
    av_list = [("l", av_l), ("r", av_r), ("t", av_t), ("b", av_b)]
    widest_side = max(av_list, key=lambda t: t[1])[0]

    # Вычисляем отступы ограды (1-15 м, минимум 4.5 px от границ здания).
    def _pick_off(side_key, av_px, m_hint=None):
        if av_px < 6.0:
            return max(4.0, av_px - 1.0)
        lo_base = dim_min if av_px >= dim_min + 6.0 else 4.5
        lo = min(av_px - 2.5, max(lo_base, 1.0 * sc))
        # Если рядом будут соседние постройки или дорога, оставляем за оградой 35-48% широкой полосы.
        outer_res = 0.0
        if has_neighbours and side_key == widest_side and av_px >= 64.0:
            outer_res = max(26.0, av_px * r6.uniform(0.36, 0.48))
        hi = min(av_px - 2.5 - outer_res, max(lo + 1.0, 15.0 * sc))
        if hi < lo:
            hi = min(av_px - 2.5, max(lo, av_px - 2.5))
        if m_hint is not None:
            tgt = min(hi, max(lo, m_hint * sc * r6.uniform(0.70, 0.94)))
            return tgt
        return r6.uniform(lo, hi)

    pm = v6_state.get("placement_meta", {})
    m_hints = pm.get("site_margins_m")
    if m_hints:
        off_l = _pick_off("l", av_l, m_hints[0])
        off_r = _pick_off("r", av_r, m_hints[1])
        off_t = _pick_off("t", av_t, m_hints[2])
        off_b = _pick_off("b", av_b, m_hints[3])
    else:
        off_l = _pick_off("l", av_l)
        off_r = _pick_off("r", av_r)
        off_t = _pick_off("t", av_t)
        off_b = _pick_off("b", av_b)

    fx0 = max(cx0 + 1.5, px0 - off_l)
    fx1 = min(cx1 - 1.5, px1 + off_r)
    fy0 = max(cy0 + 1.5, py0 - off_t)
    fy1 = min(cy1 - 1.5, py1 + off_b)
    if fx1 - fx0 < (px1 - px0) + 6.0 or fy1 - fy0 < (py1 - py0) + 6.0:
        return rgb, False

    # Строим контур участка: прямоугольник, трапеция/срезанный угол или почти замкнутый контур к краю листа.
    shape_roll = r6.random()
    open_to_edge = False
    if shape_roll < 0.48:
        poly = [(fx0, fy0), (fx1, fy0), (fx1, fy1), (fx0, fy1)]
    elif shape_roll < 0.82:
        # Неправильный четырёхугольник или пятиугольник со срезанным углом.
        poly = [(fx0, fy0), (fx1, fy0), (fx1, fy1), (fx0, fy1)]
        if r6.random() < 0.55:
            # Срезаем 1 или 2 угла (проверяя, что срез не задевает здание).
            n_ch = 1 if r6.random() < 0.65 else 2
            corners = r6.sample([0, 1, 2, 3], n_ch)
            new_poly = []
            for ci in range(4):
                p_cur = poly[ci]
                p_prv = poly[(ci - 1) % 4]
                p_nxt = poly[(ci + 1) % 4]
                if ci in corners:
                    f1 = r6.uniform(0.14, 0.30)
                    f2 = r6.uniform(0.14, 0.30)
                    q1 = (p_cur[0] + (p_prv[0] - p_cur[0]) * f1, p_cur[1] + (p_prv[1] - p_cur[1]) * f1)
                    q2 = (p_cur[0] + (p_nxt[0] - p_cur[0]) * f2, p_cur[1] + (p_nxt[1] - p_cur[1]) * f2)
                    if _segment_clear(forbidden, q1, q2):
                        new_poly.extend([q1, q2])
                    else:
                        new_poly.append(p_cur)
                else:
                    new_poly.append(p_cur)
            poly = new_poly
        else:
            # Лёгкий скос одной стороны участка (трапеция).
            cand = list(poly)
            side_i = r6.randrange(4)
            shift = r6.uniform(6.0, 22.0)
            if side_i == 0 and (fy0 + shift < py0 - 5.0):
                cand[0] = (fx0, fy0 + shift)
            elif side_i == 1 and (fx1 - shift > px1 + 5.0):
                cand[1] = (fx1 - shift, fy0)
            elif side_i == 2 and (fy1 - shift > py1 + 5.0):
                cand[2] = (fx1, fy1 - shift)
            elif side_i == 3 and (fx0 + shift < px0 - 5.0):
                cand[3] = (fx0 + shift, fy1)
            if all(_segment_clear(forbidden, cand[i], cand[(i + 1) % 4]) for i in range(4)):
                poly = cand
    else:
        # Почти замкнутый контур с продолжением линий до края листа / чистой зоны.
        open_to_edge = True
        poly = [(fx0, fy0), (fx1, fy0), (fx1, fy1), (fx0, fy1)]

    # Выбираем стиль линии ограды.
    fence_style = r6.choices(
        ["solid", "ticks", "crosses", "dash_dot", "double"],
        weights=[26, 22, 18, 18, 16],
    )[0]

    paper = smeta.get("paper", (252, 252, 250))
    line_col = smeta.get("line_color", (34, 34, 38))
    text_col = smeta.get("text_color", (26, 26, 30))
    wobbly = (smeta.get("wall_mode") == "wobbly")
    fp, fp_b = _pick_font_pair(r6, lang, smeta)

    # Цвет ограды: тонкая чёрная или тёмно-серая линия, иногда сине-серая для CAD.
    if r6.random() < 0.55:
        fc = line_col
    else:
        g = r6.randint(58, 112)
        fc = (g, g, g + 4) if base_style == "cad" else (g, g, g)
    fence_rgba = _rgba(fc, r6.randint(210, 248))
    detail_rgba = _rgba((min(255, fc[0] + 24), min(255, fc[1] + 24), min(255, fc[2] + 24)), 220)
    lw_fence = max(1, int(round(r6.uniform(0.85, 1.35) * SS)))
    lw_thin = max(1, int(round(r6.uniform(0.65, 1.05) * SS)))

    # Определяем ворота (0, 1 или 2 разрыва в ограде).
    n_edges = len(poly)
    edge_lens = [math.hypot(poly[(i + 1) % n_edges][0] - poly[i][0],
                            poly[(i + 1) % n_edges][1] - poly[i][1]) for i in range(n_edges)]
    n_gates = 0 if r6.random() < 0.22 else (1 if r6.random() < 0.60 else 2)
    edge_gaps = {i: [] for i in range(n_edges)}
    gates_info = []

    long_edges = [i for i in range(n_edges) if edge_lens[i] >= 40.0]
    r6.shuffle(long_edges)
    for ei in long_edges[:n_gates]:
        el = edge_lens[ei]
        gw = max(10.0, min(el * 0.28, r6.uniform(2.2, 5.2) * sc))
        t_mid = r6.uniform(0.25, 0.75)
        dt = 0.5 * gw / el
        t0, t1 = max(0.08, t_mid - dt), min(0.92, t_mid + dt)
        if t1 - t0 > 0.04:
            edge_gaps[ei].append((t0, t1))
            a, b = poly[ei], poly[(ei + 1) % n_edges]
            gx = a[0] + (b[0] - a[0]) * 0.5 * (t0 + t1)
            gy = a[1] + (b[1] - a[1]) * 0.5 * (t0 + t1)
            gates_info.append((gx, gy, ei, a, b, t0, t1))

    # Часто (~42%) двор остается простым пустым многоугольником (или только ограда + дорожка),
    # чтобы сеть видела крупные замкнутые пустые области вне здания.
    empty_yard = r6.random() < 0.42

    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)

    # Маска свободного места строго внутри двора (вне здания с запасом 4 px и вне существующих надписей).
    yard_im = Image.new("L", (W, H), 0)
    ImageDraw.Draw(yard_im).polygon(poly, fill=1)
    yard_interior = (np.asarray(yard_im, dtype=np.uint8) > 0)
    yard_mask = yard_interior & (~_dilate_mask(lbl != 0, 4)) & (~z_mask) & (~col_excl)
    if pre_ink is not None and np.any(pre_ink):
        yard_mask = yard_mask & (~_dilate_mask(pre_ink, 2))
    yard_free = yard_mask.copy()
    occupied_boxes = []
    occ_mask = np.zeros((H, W), dtype=bool)
    fence_line_im = Image.new("L", (W, H), 0)
    fence_line_dr = ImageDraw.Draw(fence_line_im)

    # 1. Внутреннее наполнение участка (мощение, газон, дорожки, деревья, флагшток, скамейки, будка).
    if not empty_yard:
        # 1a. Мощёная площадка или штриховка газона внутри двора.
        if r6.random() < 0.50:
            # Ищем самую крупную свободную полосу внутри двора вокруг здания.
            strips = [
                (fx0 + 4, fy0 + 4, px0 - 6, fy1 - 4),
                (px1 + 6, fy0 + 4, fx1 - 4, fy1 - 4),
                (fx0 + 4, fy0 + 4, fx1 - 4, py0 - 6),
                (fx0 + 4, py1 + 6, fx1 - 4, fy1 - 4),
            ]
            strips = [s for s in strips if s[2] - s[0] >= 24 and s[3] - s[1] >= 20]
            strips.sort(key=lambda s: (s[2] - s[0]) * (s[3] - s[1]), reverse=True)
            if strips:
                sx0, sy0, sx1, sy1 = strips[0]
                sw, sh = sx1 - sx0, sy1 - sy0
                pw = r6.uniform(max(18.0, sw * 0.35), max(20.0, sw * 0.78))
                ph = r6.uniform(max(16.0, sh * 0.35), max(18.0, sh * 0.75))
                rx0 = r6.uniform(sx0 + 2, max(sx0 + 2, sx1 - pw - 2))
                ry0 = r6.uniform(sy0 + 2, max(sy0 + 2, sy1 - ph - 2))
                rx1, ry1 = rx0 + pw, ry0 + ph
                ii_y = _build_ii(yard_free)
                if _rect_all_true(ii_y, W, H, rx0, ry0, rx1, ry1):
                    if r6.random() < 0.52:
                        # Мощёная площадка: тонкий контур + лёгкая плиточная сетка.
                        pave_fill = _rgba((max(0, paper[0] - 14), max(0, paper[1] - 14), max(0, paper[2] - 12)), 140)
                        dr.rectangle((rx0 * SS, ry0 * SS, rx1 * SS, ry1 * SS), fill=pave_fill, outline=detail_rgba, width=lw_thin)
                        step_p = max(5.0, min(11.0, 0.9 * sc)) * SS
                        grid_c = _rgba((max(0, fc[0] + 65), max(0, fc[1] + 65), max(0, fc[2] + 65)), 125)
                        gx = rx0 * SS + step_p
                        while gx < rx1 * SS - 2:
                            dr.line([(gx, ry0 * SS), (gx, ry1 * SS)], fill=grid_c, width=1)
                            gx += step_p
                        gy = ry0 * SS + step_p
                        while gy < ry1 * SS - 2:
                            dr.line([(rx0 * SS, gy), (rx1 * SS, gy)], fill=grid_c, width=1)
                            gy += step_p
                    else:
                        # Газон: лёгкая зелёная подложка (на цветных/эвак) или пучки травы / штриховка.
                        if base_style in ("colored", "evacuation") and r6.random() < 0.55:
                            lawn_c = _rgba((214, 236, 206), 130)
                            dr.rectangle((rx0 * SS, ry0 * SS, rx1 * SS, ry1 * SS), fill=lawn_c, outline=detail_rgba, width=max(1, lw_thin - 1))
                        else:
                            dr.rectangle((rx0 * SS, ry0 * SS, rx1 * SS, ry1 * SS), outline=detail_rgba, width=max(1, lw_thin - 1))
                        n_tufts = max(4, min(28, int((pw * ph) / 140.0)))
                        g_col = _rgba((68, 128, 66) if base_style in ("colored", "evacuation") else fc, 165)
                        for _ in range(n_tufts):
                            tx = r6.uniform(rx0 + 4, rx1 - 4) * SS
                            ty = r6.uniform(ry0 + 5, ry1 - 3) * SS
                            dr.line([(tx, ty), (tx - 2.2 * SS, ty - 3.6 * SS)], fill=g_col, width=1)
                            dr.line([(tx, ty), (tx, ty - 4.2 * SS)], fill=g_col, width=1)
                            dr.line([(tx, ty), (tx + 2.2 * SS, ty - 3.6 * SS)], fill=g_col, width=1)
                    occ_mask[max(0, int(ry0) - 2):min(H, int(ry1) + 3),
                             max(0, int(rx0) - 2):min(W, int(rx1) + 3)] = True
                    occupied_boxes.append((rx0, ry0, rx1, ry1))

        # 1b. Дорожки (пара тонких параллельных линий) от входов к воротам.
        anchors = _exit_anchors(plan, pl, lbl)
        if not anchors:
            anchors = _outer_wall_anchors(r6, plan, pl, lbl, count=2)
        if gates_info and anchors and r6.random() < 0.72:
            walk_w = max(5.0, min(14.0, r6.uniform(1.2, 2.3) * sc))
            half_w = 0.5 * walk_w
            for gx, gy, ei, _, _, _, _ in gates_info[:2]:
                # Подбираем ближайший вход.
                best_a = min(anchors, key=lambda a: math.hypot(a[0] - gx, a[1] - gy))
                mx, my, nx, ny, _, _ = best_a
                # Начинаем дорожку строго вне наружной стены (запас >= 3.5 px от lbl != 0).
                s_start = max(4.0, 0.45 * sc)
                sx, sy = mx + nx * s_start, my + ny * s_start
                while s_start < 16.0 and 0 <= int(round(sx)) < W and 0 <= int(round(sy)) < H and near_bldg[int(round(sy)), int(round(sx))]:
                    s_start += 2.0
                    sx, sy = mx + nx * s_start, my + ny * s_start
                if not (0 <= int(round(sx)) < W and 0 <= int(round(sy)) < H):
                    continue
                if near_bldg[int(round(sy)), int(round(sx))]:
                    continue
                # Пробуем два Г-образных маршрута без пересечения здания.
                cand_paths = [
                    [(sx, sy), (gx, sy), (gx, gy)],
                    [(sx, sy), (sx, gy), (gx, gy)],
                    [(sx, sy), (gx, gy)],
                ]
                chosen_path = None
                for path in cand_paths:
                    if all(_segment_clear(forbidden, path[k], path[k + 1], step=1.5) for k in range(len(path) - 1)):
                        chosen_path = path
                        break
                if chosen_path is None:
                    continue
                # Рисуем параллельные кромки дорожки (тонкие линии).
                pave_walk = _rgba((max(0, paper[0] - 10), max(0, paper[1] - 10), max(0, paper[2] - 8)), 110)
                for k in range(len(chosen_path) - 1):
                    p_a = (chosen_path[k][0] * SS, chosen_path[k][1] * SS)
                    p_b = (chosen_path[k + 1][0] * SS, chosen_path[k + 1][1] * SS)
                    dx, dy = p_b[0] - p_a[0], p_b[1] - p_a[1]
                    l = math.hypot(dx, dy)
                    if l < 4.0:
                        continue
                    wnx, wny = -dy / l * (half_w * SS), dx / l * (half_w * SS)
                    q = [(p_a[0] + wnx, p_a[1] + wny), (p_b[0] + wnx, p_b[1] + wny),
                         (p_b[0] - wnx, p_b[1] - wny), (p_a[0] - wnx, p_a[1] - wny)]
                    dr.polygon(q, fill=pave_walk)
                    dr.line([(p_a[0] + wnx, p_a[1] + wny), (p_b[0] + wnx, p_b[1] + wny)], fill=detail_rgba, width=lw_thin)
                    dr.line([(p_a[0] - wnx, p_a[1] - wny), (p_b[0] - wnx, p_b[1] - wny)], fill=detail_rgba, width=lw_thin)
                    # Помечаем дорожку занятой, чтобы деревья и парковка не встали прямо на ней.
                    w_im = Image.new("L", (W, H), 0)
                    ImageDraw.Draw(w_im).line([chosen_path[k], chosen_path[k + 1]], fill=1, width=max(4, int(round(walk_w + 4))))
                    wm_b = np.asarray(w_im, dtype=np.uint8) > 0
                    yard_free[wm_b] = False
                    occ_mask |= wm_b

        # 1c. Малая будка / КПП у ворот (~30%).
        if r6.random() < 0.32:
            ii_y = _build_ii(yard_free)
            bw_b = max(12.0, min(26.0, r6.uniform(2.0, 3.6) * sc))
            bh_b = max(10.0, min(22.0, r6.uniform(1.8, 3.0) * sc))
            booth_cands = []
            for gx, gy, _, _, _, _, _ in gates_info:
                for ox_b in (-bw_b - 5, 5):
                    for oy_b in (-bh_b - 5, 5):
                        booth_cands.append((gx + ox_b, gy + oy_b))
            for _ in range(18):
                booth_cands.append((r6.uniform(fx0 + 5, max(fx0 + 6, fx1 - bw_b - 5)),
                                    r6.uniform(fy0 + 5, max(fy0 + 6, fy1 - bh_b - 5))))
            for bx, by in booth_cands:
                if _rect_all_true(ii_y, W, H, bx - 2, by - 2, bx + bw_b + 2, by + bh_b + 2):
                    bfill = _rgba((220, 222, 224), 210) if r6.random() < 0.5 else _rgba(paper, 220)
                    dr.rectangle((bx * SS, by * SS, (bx + bw_b) * SS, (by + bh_b) * SS),
                                 fill=bfill, outline=fence_rgba, width=lw_thin)
                    lbl_b = r6.choice(BOOTH_LABELS.get(lang) or BOOTH_LABELS["ru"])
                    f_b, tw, th, tbx0, tby0 = styles._text_fit(dr, lbl_b, fp, (bw_b - 2) * SS, (bh_b - 2) * SS, 11)
                    if tw <= (bw_b + 4) * SS and th <= (bh_b + 2) * SS:
                        dr.text(((bx + 0.5 * bw_b) * SS - 0.5 * tw - tbx0,
                                 (by + 0.5 * bh_b) * SS - 0.5 * th - tby0),
                                lbl_b, fill=_rgba(text_col, 225), font=f_b)
                    yard_free[max(0, int(by - 3)):min(H, int(by + bh_b + 4)),
                              max(0, int(bx - 3)):min(W, int(bx + bw_b + 4))] = False
                    occ_mask[max(0, int(by - 3)):min(H, int(by + bh_b + 4)),
                             max(0, int(bx - 3)):min(W, int(bx + bw_b + 4))] = True
                    occupied_boxes.append((bx, by, bx + bw_b, by + bh_b))
                    break

        # 1d. Деревья (кружки с кронами или без), скамейки, флагшток.
        ii_y = _build_ii(yard_free)
        if r6.random() < 0.72:
            n_trees = r6.randint(2, 9)
            tinted_g = base_style in ("colored", "evacuation") and r6.random() < 0.65
            placed_t = 0
            for _ in range(n_trees * 8):
                if placed_t >= n_trees:
                    break
                rad = max(3.5, min(11.0, r6.uniform(0.8, 2.0) * sc))
                tx = r6.uniform(fx0 + rad + 3, max(fx0 + rad + 4, fx1 - rad - 3))
                ty = r6.uniform(fy0 + rad + 3, max(fy0 + rad + 4, fy1 - rad - 3))
                if _rect_all_true(ii_y, W, H, tx - rad - 1, ty - rad - 1, tx + rad + 1, ty + rad + 1):
                    _draw_tree(r6, dr, tx, ty, rad, detail_rgba, paper, tinted_g)
                    yard_free[max(0, int(ty - rad - 2)):min(H, int(ty + rad + 3)),
                              max(0, int(tx - rad - 2)):min(W, int(tx + rad + 3))] = False
                    occ_mask[max(0, int(ty - rad - 2)):min(H, int(ty + rad + 3)),
                             max(0, int(tx - rad - 2)):min(W, int(tx + rad + 3))] = True
                    ii_y = _build_ii(yard_free)
                    occupied_boxes.append((tx - rad, ty - rad, tx + rad, ty + rad))
                    placed_t += 1

        # Скамейки (1-3 штуки).
        if r6.random() < 0.42:
            for _ in range(r6.randint(1, 3)):
                horiz = r6.random() < 0.5
                bl = max(7.0, min(16.0, 1.8 * sc))
                bd = max(2.8, min(5.5, 0.55 * sc))
                bw_s, bh_s = (bl, bd) if horiz else (bd, bl)
                for _try in range(12):
                    bx = r6.uniform(fx0 + 4, max(fx0 + 5, fx1 - bw_s - 4))
                    by = r6.uniform(fy0 + 4, max(fy0 + 5, fy1 - bh_s - 4))
                    if _rect_all_true(ii_y, W, H, bx - 1, by - 1, bx + bw_s + 1, by + bh_s + 1):
                        dr.rectangle((bx * SS, by * SS, (bx + bw_s) * SS, (by + bh_s) * SS),
                                     fill=_rgba(paper, 200), outline=detail_rgba, width=max(1, lw_thin - 1))
                        if horiz:
                            dr.line([(bx * SS, (by + 0.35 * bh_s) * SS), ((bx + bw_s) * SS, (by + 0.35 * bh_s) * SS)],
                                    fill=detail_rgba, width=1)
                        else:
                            dr.line([((bx + 0.35 * bw_s) * SS, by * SS), ((bx + 0.35 * bw_s) * SS, (by + bh_s) * SS)],
                                    fill=detail_rgba, width=1)
                        yard_free[max(0, int(by - 2)):min(H, int(by + bh_s + 3)),
                                  max(0, int(bx - 2)):min(W, int(bx + bw_s + 3))] = False
                        ii_y = _build_ii(yard_free)
                        break

        # Флагшток (~28%).
        if r6.random() < 0.28:
            for _try in range(15):
                rx = r6.uniform(fx0 + 10, max(fx0 + 11, fx1 - 10))
                ry = r6.uniform(fy0 + 10, max(fy0 + 11, fy1 - 10))
                if _rect_all_true(ii_y, W, H, rx - 6, ry - 6, rx + 8, ry + 6):
                    r_p = 2.6 * SS
                    dr.ellipse((rx * SS - r_p, ry * SS - r_p, rx * SS + r_p, ry * SS + r_p),
                               fill=_rgba(paper, 230), outline=fence_rgba, width=lw_thin)
                    dr.line([(rx * SS, ry * SS), ((rx + 7.5) * SS, (ry - 3.5) * SS),
                             ((rx + 4.5) * SS, (ry + 0.5) * SS), (rx * SS, ry * SS)],
                            fill=fence_rgba, width=max(1, lw_thin - 1))
                    break

    # 2. Рисуем саму ограду (с разрывами ворот) и фиксируем маску линии ограды.
    skip_edge = r6.randrange(n_edges) if open_to_edge else -1
    for i in range(n_edges):
        if i == skip_edge:
            continue
        p1 = poly[i]
        p2 = poly[(i + 1) % n_edges]
        fence_line_dr.line([p1, p2], fill=1, width=9)
        sub_segs = _clip_segment_against_gaps(p1, p2, edge_gaps[i])
        for sa, sb in sub_segs:
            _draw_styled_seg(dr, (sa[0] * SS, sa[1] * SS), (sb[0] * SS, sb[1] * SS),
                             fence_style, fence_rgba, lw_fence, r6=r6, wobbly=wobbly)

    # Столбики ворот на концах разрывов.
    for _, _, _, a, b, t0, t1 in gates_info:
        if r6.random() < 0.65:
            for t in (t0, t1):
                gx = (a[0] + (b[0] - a[0]) * t) * SS
                gy = (a[1] + (b[1] - a[1]) * t) * SS
                pr = 1.6 * SS
                dr.rectangle((gx - pr, gy - pr, gx + pr, gy + pr), fill=fence_rgba)

    # 3. Иногда линии ограды/границ участка продолжаются до края листа.
    if open_to_edge or r6.random() < 0.35:
        n_ext = 2 if open_to_edge else r6.randint(1, 2)
        ext_corners = []
        if open_to_edge:
            ext_corners = [skip_edge, (skip_edge + 1) % n_edges]
        else:
            ext_corners = r6.sample(range(n_edges), min(n_ext, n_edges))
        for ci in ext_corners:
            px, py = poly[ci]
            # Выбираем луч от угла наружу к ближайшему краю чистой области.
            rays = [
                ((px, py), (cx0, py)),
                ((px, py), (cx1, py)),
                ((px, py), (px, cy0)),
                ((px, py), (px, cy1)),
            ]
            # Отбираем лучи, уходящие наружу от центра здания и не пересекающие здание.
            bcx = 0.5 * (px0 + px1)
            bcy = 0.5 * (py0 + py1)
            out_rays = []
            for ra, rb in rays:
                vx, vy = rb[0] - ra[0], rb[1] - ra[1]
                vl = math.hypot(vx, vy)
                if vl < 5.0:
                    continue
                if vx * (px - bcx) + vy * (py - bcy) > 0 and _segment_clear(forbidden, ra, rb):
                    out_rays.append((ra, rb))
            if out_rays:
                ra, rb = r6.choice(out_rays)
                fence_line_dr.line([ra, rb], fill=1, width=9)
                _draw_styled_seg(dr, (ra[0] * SS, ra[1] * SS), (rb[0] * SS, rb[1] * SS),
                                 fence_style, fence_rgba, lw_fence, r6=r6, wobbly=wobbly)

    allow = (lbl == 0) & (~forbidden)
    rgb_out = _alpha_composite_masked(rgb, ov, allow)
    v6_state["site"] = {
        "fence_poly": poly,
        "fence_box": (fx0, fy0, fx1, fy1),
        "gates": [(g[0], g[1]) for g in gates_info],
        "style": fence_style,
        "empty_yard": empty_yard,
        "occupied": occupied_boxes,
        "occupied_mask": occ_mask,
        "fence_line_mask": np.asarray(fence_line_im, dtype=np.uint8) > 0,
        "yard_interior": yard_interior,
    }
    return rgb_out, True


# --- 3. Соседние/вспомогательные постройки, дороги, парковка, переход (v6-neighbours) ---

def _draw_hatched_poly(dr, pts_ss, col, spacing=6.0 * SS, width=1):
    """Заполняет многоугольник диагональной штриховкой 45 градусов."""
    xs = [p[0] for p in pts_ss]
    ys = [p[1] for p in pts_ss]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    # Используем временную маску полигона и рисуем диагонали только внутри него.
    w = max(4, int(math.ceil(x1 - x0)) + 4)
    h = max(4, int(math.ceil(y1 - y0)) + 4)
    ox, oy = int(math.floor(x0)) - 2, int(math.floor(y0)) - 2
    local_pts = [(p[0] - ox, p[1] - oy) for p in pts_ss]
    hatch_img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    hdr = ImageDraw.Draw(hatch_img)
    c = -h
    while c < w + h:
        hdr.line([(c, 0), (c - h, h)], fill=col, width=width)
        c += spacing
    pmask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(pmask).polygon(local_pts, fill=255)
    # Обрезаем штриховку по маске полигона.
    arr = np.asarray(hatch_img, dtype=np.uint8).copy()
    arr[:, :, 3] = np.where(np.asarray(pmask, dtype=np.uint8) > 0, arr[:, :, 3], 0)
    return Image.fromarray(arr, mode="RGBA"), (ox, oy)


def _make_neighbour_poly(r6, x0, y0, bw, bh, allow_l=True, allow_rot=True):
    """Строит прямоугольный, Г-образный или слегка повёрнутый контур соседнего здания."""
    if allow_l and bw >= 28 and bh >= 24 and r6.random() < 0.25:
        nx = bw * r6.uniform(0.35, 0.55)
        ny = bh * r6.uniform(0.35, 0.55)
        corner = r6.randrange(4)
        if corner == 0:
            return [(x0 + nx, y0), (x0 + bw, y0), (x0 + bw, y0 + bh), (x0, y0 + bh), (x0, y0 + ny), (x0 + nx, y0 + ny)]
        if corner == 1:
            return [(x0, y0), (x0 + bw - nx, y0), (x0 + bw - nx, y0 + ny), (x0 + bw, y0 + ny), (x0 + bw, y0 + bh), (x0, y0 + bh)]
        if corner == 2:
            return [(x0, y0), (x0 + bw, y0), (x0 + bw, y0 + bh - ny), (x0 + bw - nx, y0 + bh - ny), (x0 + bw - nx, y0 + bh), (x0, y0 + bh)]
        return [(x0, y0), (x0 + bw, y0), (x0 + bw, y0 + bh), (x0 + nx, y0 + bh), (x0 + nx, y0 + bh - ny), (x0, y0 + bh - ny)]
    pts = [(x0, y0), (x0 + bw, y0), (x0 + bw, y0 + bh), (x0, y0 + bh)]
    if allow_rot and r6.random() < 0.22:
        ang = math.radians(r6.uniform(-14.0, 14.0))
        if abs(ang) > 0.05:
            cx, cy = x0 + 0.5 * bw, y0 + 0.5 * bh
            ca, sa = math.cos(ang), math.sin(ang)
            pts = [(cx + (p[0] - cx) * ca - (p[1] - cy) * sa,
                    cy + (p[0] - cx) * sa + (p[1] - cy) * ca) for p in pts]
    return pts


def _render_neighbours(r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state, pre_ink=None):
    """Рисует соседние/вспомогательные постройки, дорогу с зеброй и парковочные места (класс 0)."""
    W, H = rgb.size
    sc = pl.px_per_m
    near_bldg = _dilate_mask(lbl != 0, 3)
    z_mask = _zones_mask(W, H, pl.zones, pad=3)
    col_excl = _colonnade_exclude_mask(W, H, pl, v5_state)
    forbidden = near_bldg | z_mask | col_excl

    cx0, cy0, cx1, cy1 = _clear_bounds(pl, pad=4)
    px0, py0, px1, py1 = pl.plan_box
    gap = max(7.0, min(14.0, 1.4 * sc))

    free = (~forbidden).copy()
    free[:int(cy0), :] = False
    free[int(cy1):, :] = False
    free[:, :int(cx0)] = False
    free[:, int(cx1):] = False

    # Не рисуем поверх существующих надписей, размеров и осей.
    if pre_ink is not None and np.any(pre_ink):
        free &= ~_dilate_mask(pre_ink, 2)

    # Не пересекаем линию ограды и элементы внутри двора (дорожки, будка, мощение, деревья).
    site_info = v6_state.get("site")
    if site_info:
        flm = site_info.get("fence_line_mask")
        if flm is not None and flm.shape == free.shape:
            free &= ~flm
        om = site_info.get("occupied_mask")
        if om is not None and om.shape == free.shape:
            free &= ~om
        for (ox0, oy0, ox1, oy1) in site_info.get("occupied", ()):
            free[max(0, int(oy0) - 2):min(H, int(oy1) + 3),
                 max(0, int(ox0) - 2):min(W, int(ox1) + 3)] = False

    paper = smeta.get("paper", (252, 252, 250))
    line_col = smeta.get("line_color", (34, 34, 38))
    text_col = smeta.get("text_color", (26, 26, 30))
    wobbly = (smeta.get("wall_mode") == "wobbly")
    fp, fp_b = _pick_font_pair(r6, lang, smeta)

    g_line = r6.randint(48, 105)
    n_line_col = _rgba(line_col if r6.random() < 0.45 else (g_line, g_line, g_line), 232)
    lw_n = max(1, int(round(r6.uniform(0.8, 1.3) * SS)))
    lw_thin = max(1, int(round(r6.uniform(0.65, 1.0) * SS)))

    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)

    drawn_any = False
    drawn_buildings = 0
    drawn_road = False
    drawn_parking = False
    occupied_neigh = []

    # 4 полосы вокруг здания (внутри clear_box).
    strips = [
        ("left", cx0 + 2, cy0 + 2, px0 - gap, cy1 - 2),
        ("right", px1 + gap, cy0 + 2, cx1 - 2, cy1 - 2),
        ("top", cx0 + 2, cy0 + 2, cx1 - 2, py0 - gap),
        ("bottom", cx0 + 2, py1 + gap, cx1 - 2, cy1 - 2),
    ]
    strips = [s for s in strips if (s[3] - s[1]) >= 16 and (s[4] - s[2]) >= 16]
    strips.sort(key=lambda s: (s[3] - s[1]) * (s[4] - s[2]), reverse=True)

    # 1. Дорога с двумя кромками, осевым пунктиром и опциональной зеброй (~52%).
    ii_f = _build_ii(free)
    if strips and r6.random() < 0.52:
        for side, sx0, sy0, sx1, sy1 in strips:
            sw, sh = sx1 - sx0, sy1 - sy0
            horiz = side in ("top", "bottom")
            thick = sh if horiz else sw
            span = sw if horiz else sh
            if thick < 20.0 or span < 85.0:
                continue
            road_w = max(16.0, min(thick - 4.0, min(42.0, r6.uniform(3.8, 6.4) * sc)))
            if horiz:
                ry0 = sy0 + 1.0 if side == "top" else (sy1 - road_w - 1.0)
                ry1 = ry0 + road_w
                rx0, rx1 = cx0 + 1.0, cx1 - 1.0
                if not _rect_all_true(ii_f, W, H, rx0, ry0, rx1, ry1):
                    rx0, rx1 = sx0, sx1
                    if not _rect_all_true(ii_f, W, H, rx0, ry0, rx1, ry1):
                        continue
            else:
                rx0 = sx0 + 1.0 if side == "left" else (sx1 - road_w - 1.0)
                rx1 = rx0 + road_w
                ry0, ry1 = cy0 + 1.0, cy1 - 1.0
                if not _rect_all_true(ii_f, W, H, rx0, ry0, rx1, ry1):
                    ry0, ry1 = sy0, sy1
                    if not _rect_all_true(ii_f, W, H, rx0, ry0, rx1, ry1):
                        continue

            # Лёгкая заливка асфальта (иногда) + кромки + осевой пунктир.
            if r6.random() < 0.45:
                asph = r6.randint(226, 240)
                dr.rectangle((rx0 * SS, ry0 * SS, rx1 * SS, ry1 * SS), fill=_rgba((asph, asph, asph + 2), 145))
            if horiz:
                dr.line([(rx0 * SS, ry0 * SS), (rx1 * SS, ry0 * SS)], fill=n_line_col, width=lw_n)
                dr.line([(rx0 * SS, ry1 * SS), (rx1 * SS, ry1 * SS)], fill=n_line_col, width=lw_n)
                ym = 0.5 * (ry0 + ry1) * SS
                styles._draw_dashed_line(dr, (rx0 * SS, ym), (rx1 * SS, ym), n_line_col,
                                         width=lw_thin, dash=7.0 * SS, gap=6.0 * SS)
            else:
                dr.line([(rx0 * SS, ry0 * SS), (rx0 * SS, ry1 * SS)], fill=n_line_col, width=lw_n)
                dr.line([(rx1 * SS, ry0 * SS), (rx1 * SS, ry1 * SS)], fill=n_line_col, width=lw_n)
                xm = 0.5 * (rx0 + rx1) * SS
                styles._draw_dashed_line(dr, (xm, ry0 * SS), (xm, ry1 * SS), n_line_col,
                                         width=lw_thin, dash=7.0 * SS, gap=6.0 * SS)

            # Пешеходный переход (зебра, ~50%).
            if r6.random() < 0.50:
                cw_len = max(9.0, min(20.0, 2.5 * sc))
                n_bars = r6.randint(4, 7)
                bar_col = _rgba((90, 92, 96), 190)
                if horiz:
                    cx_z = r6.uniform(rx0 + cw_len, max(rx0 + cw_len + 1, rx1 - cw_len))
                    step_b = (road_w - 4.0) / max(1, n_bars)
                    for bi in range(n_bars):
                        by_i = ry0 + 2.0 + (bi + 0.15) * step_b
                        by_j = by_i + step_b * 0.55
                        dr.rectangle(((cx_z - 0.5 * cw_len) * SS, by_i * SS,
                                      (cx_z + 0.5 * cw_len) * SS, by_j * SS),
                                     fill=_rgba(paper, 220), outline=bar_col, width=1)
                else:
                    cy_z = r6.uniform(ry0 + cw_len, max(ry0 + cw_len + 1, ry1 - cw_len))
                    step_b = (road_w - 4.0) / max(1, n_bars)
                    for bi in range(n_bars):
                        bx_i = rx0 + 2.0 + (bi + 0.15) * step_b
                        bx_j = bx_i + step_b * 0.55
                        dr.rectangle((bx_i * SS, (cy_z - 0.5 * cw_len) * SS,
                                      bx_j * SS, (cy_z + 0.5 * cw_len) * SS),
                                     fill=_rgba(paper, 220), outline=bar_col, width=1)

            # Название улицы (для горизонтальных дорог).
            if horiz and road_w >= 18.0 and r6.random() < 0.50:
                st_name = r6.choice(STREETS.get(lang) or STREETS["ru"])
                fs, tw, th, tbx0, tby0 = styles._text_fit(dr, st_name, fp, (rx1 - rx0) * 0.45 * SS, (road_w * 0.42) * SS, 11)
                tx = (rx0 + (rx1 - rx0) * r6.uniform(0.15, 0.55)) * SS
                ty = (ry0 + 0.25 * road_w) * SS - 0.5 * th - tby0
                dr.text((tx - tbx0, ty), st_name, fill=_rgba(text_col, 195), font=fs)

            free[max(0, int(ry0) - 3):min(H, int(ry1) + 4),
                 max(0, int(rx0) - 3):min(W, int(rx1) + 4)] = False
            ii_f = _build_ii(free)
            occupied_neigh.append((rx0, ry0, rx1, ry1))
            drawn_road = True
            drawn_any = True
            break

    # 2. Соседние и вспомогательные здания (1-3 штуки, без внутренних стен).
    n_want = r6.choices([1, 2, 3], weights=[48, 36, 16])[0]
    bldg_style = r6.choices(["thin_outline", "hatched", "dashed", "grey_block"], weights=[32, 26, 18, 24])[0]
    lbl_pool = list(NEIGHBOUR_LABELS.get(lang) or NEIGHBOUR_LABELS["ru"])
    r6.shuffle(lbl_pool)

    # Перебираем полосы и свободные области, подбирая подходящие прямоугольники.
    for b_idx in range(n_want):
        placed = False
        cand_strips = list(strips)
        r6.shuffle(cand_strips)
        cand_strips.sort(key=lambda s: (s[3] - s[1]) * (s[4] - s[2]), reverse=True)
        for _side, sx0, sy0, sx1, sy1 in cand_strips:
            sw, sh = sx1 - sx0, sy1 - sy0
            if sw < 16 or sh < 14:
                continue
            for _try in range(22):
                max_w = min(sw - 4, max(18.0, min(125.0, r6.uniform(5.0, 15.0) * sc)))
                max_h = min(sh - 4, max(16.0, min(115.0, r6.uniform(4.0, 13.0) * sc)))
                if max_w < 15.0 or max_h < 13.0:
                    continue
                bw = r6.uniform(max(14.0, 0.45 * max_w), max_w)
                bh = r6.uniform(max(12.0, 0.45 * max_h), max_h)
                bx = r6.uniform(sx0 + 1, max(sx0 + 1, sx1 - bw - 1))
                by = r6.uniform(sy0 + 1, max(sy0 + 1, sy1 - bh - 1))
                if not _rect_all_true(ii_f, W, H, bx - 2, by - 2, bx + bw + 2, by + bh + 2):
                    continue
                poly_n = _make_neighbour_poly(r6, bx, by, bw, bh, allow_l=(bw >= 30 and bh >= 26), allow_rot=(bw < sw - 12 and bh < sh - 12))
                if not _poly_clear(forbidden, poly_n):
                    poly_n = [(bx, by), (bx + bw, by), (bx + bw, by + bh), (bx, by + bh)]
                pts_ss = [(p[0] * SS, p[1] * SS) for p in poly_n]

                st_cur = bldg_style if r6.random() < 0.78 else r6.choice(["thin_outline", "hatched", "dashed", "grey_block"])
                if st_cur == "grey_block":
                    gv = r6.randint(196, 226)
                    dr.polygon(pts_ss, fill=_rgba((gv, gv, gv), 235), outline=n_line_col)
                    for k in range(len(pts_ss)):
                        dr.line([pts_ss[k], pts_ss[(k + 1) % len(pts_ss)]], fill=n_line_col, width=lw_n)
                elif st_cur == "hatched":
                    dr.polygon(pts_ss, fill=_rgba(paper, 210))
                    h_patch, (hox, hoy) = _draw_hatched_poly(dr, pts_ss, _rgba((115, 118, 122), 170),
                                                             spacing=r6.uniform(4.5, 7.5) * SS, width=max(1, SS // 2))
                    ov.alpha_composite(h_patch, dest=(hox, hoy))
                    for k in range(len(pts_ss)):
                        _draw_styled_seg(dr, pts_ss[k], pts_ss[(k + 1) % len(pts_ss)], "solid", n_line_col, lw_n, r6=r6, wobbly=wobbly)
                elif st_cur == "dashed":
                    for k in range(len(pts_ss)):
                        _draw_styled_seg(dr, pts_ss[k], pts_ss[(k + 1) % len(pts_ss)], "dashed", n_line_col, lw_n)
                else:
                    # Тонкий контур с пустой внутренней частью (без внутренних стен).
                    for k in range(len(pts_ss)):
                        _draw_styled_seg(dr, pts_ss[k], pts_ss[(k + 1) % len(pts_ss)], "solid", n_line_col, lw_n, r6=r6, wobbly=wobbly)

                # Подпись или номер внутри соседнего здания.
                if bw >= 18 and bh >= 14:
                    cap = lbl_pool[b_idx % len(lbl_pool)]
                    cx_n = (sum(p[0] for p in poly_n) / len(poly_n)) * SS
                    cy_n = (sum(p[1] for p in poly_n) / len(poly_n)) * SS
                    fn, tw, th, tbx0, tby0 = styles._text_fit(dr, cap, fp, (bw * 0.85) * SS, (bh * 0.55) * SS, 13)
                    if tw <= bw * 0.96 * SS and th <= bh * 0.85 * SS:
                        if st_cur == "hatched":
                            dr.rectangle((cx_n - 0.5 * tw - 3, cy_n - 0.5 * th - 2,
                                          cx_n + 0.5 * tw + 3, cy_n + 0.5 * th + 2),
                                         fill=_rgba(paper, 230))
                        dr.text((cx_n - 0.5 * tw - tbx0, cy_n - 0.5 * th - tby0),
                                cap, fill=_rgba(text_col, 225), font=fn)

                xs_n = [p[0] for p in poly_n]
                ys_n = [p[1] for p in poly_n]
                free[max(0, int(min(ys_n)) - 4):min(H, int(max(ys_n)) + 5),
                     max(0, int(min(xs_n)) - 4):min(W, int(max(xs_n)) + 5)] = False
                ii_f = _build_ii(free)
                occupied_neigh.append((min(xs_n), min(ys_n), max(xs_n), max(ys_n)))
                drawn_buildings += 1
                drawn_any = True
                placed = True
                break
            if placed:
                break

    # 3. Парковочные места (ряд тонких параллельных линий, ~55%).
    if strips and (r6.random() < 0.55 or not drawn_any):
        for side, sx0, sy0, sx1, sy1 in strips:
            sw, sh = sx1 - sx0, sy1 - sy0
            horiz = sw >= sh
            stall_w = max(4.5, min(10.5, r6.uniform(2.3, 2.8) * sc))
            stall_d = max(9.0, min(20.0, r6.uniform(4.5, 5.4) * sc))
            if horiz:
                max_stalls = int((sw - 6) / stall_w)
                if max_stalls < 3 or sh < stall_d + 4:
                    continue
                n_st = r6.randint(3, min(10, max_stalls))
                pw, ph = n_st * stall_w, stall_d
            else:
                max_stalls = int((sh - 6) / stall_w)
                if max_stalls < 3 or sw < stall_d + 4:
                    continue
                n_st = r6.randint(3, min(10, max_stalls))
                pw, ph = stall_d, n_st * stall_w

            placed_p = False
            for _try in range(20):
                px_p = r6.uniform(sx0 + 2, max(sx0 + 2, sx1 - pw - 2))
                py_p = r6.uniform(sy0 + 2, max(sy0 + 2, sy1 - ph - 2))
                if not _rect_all_true(ii_f, W, H, px_p - 2, py_p - 2, px_p + pw + 2, py_p + ph + 2):
                    continue
                skew = r6.choice([0.0, 0.0, 0.32 * stall_d])
                p_col = _rgba((80, 84, 90), 210)
                if horiz:
                    # Базовая линия сверху или снизу + ряд разделителей.
                    base_y = py_p if r6.random() < 0.5 else (py_p + ph)
                    open_y = (py_p + ph) if base_y == py_p else py_p
                    dr.line([(px_p * SS, base_y * SS), ((px_p + pw) * SS, base_y * SS)], fill=p_col, width=lw_thin)
                    for k in range(n_st + 1):
                        xk = px_p + k * stall_w
                        x_end = min(px_p + pw, xk + skew) if skew > 0 else xk
                        dr.line([(xk * SS, base_y * SS), (x_end * SS, open_y * SS)], fill=p_col, width=lw_thin)
                else:
                    base_x = px_p if r6.random() < 0.5 else (px_p + pw)
                    open_x = (px_p + pw) if base_x == px_p else px_p
                    dr.line([(base_x * SS, py_p * SS), (base_x * SS, (py_p + ph) * SS)], fill=p_col, width=lw_thin)
                    for k in range(n_st + 1):
                        yk = py_p + k * stall_w
                        y_end = min(py_p + ph, yk + skew) if skew > 0 else yk
                        dr.line([(base_x * SS, yk * SS), (open_x * SS, y_end * SS)], fill=p_col, width=lw_thin)

                # Подпись «P» или «Парковка» рядом (если помещается).
                if r6.random() < 0.65:
                    p_txt = r6.choice(PARKING_LABELS.get(lang) or PARKING_LABELS["ru"])
                    fp_p = fonts.load_font(fp_b, max(9, int(5.8 * SS)))
                    bb = dr.textbbox((0, 0), p_txt, font=fp_p)
                    tw, th = (bb[2] - bb[0]) / SS, (bb[3] - bb[1]) / SS
                    lx = px_p + 0.5 * (pw - tw)
                    ly = py_p - th - 2.5 if py_p - th - 3 > cy0 else (py_p + ph + 2.5)
                    if _rect_all_true(ii_f, W, H, lx, ly, lx + tw, ly + th):
                        dr.text((lx * SS - bb[0], ly * SS - bb[1]), p_txt, fill=_rgba(text_col, 200), font=fp_p)

                free[max(0, int(py_p) - 2):min(H, int(py_p + ph) + 3),
                     max(0, int(px_p) - 2):min(W, int(px_p + pw) + 3)] = False
                ii_f = _build_ii(free)
                occupied_neigh.append((px_p, py_p, px_p + pw, py_p + ph))
                drawn_parking = True
                drawn_any = True
                placed_p = True
                break
            if placed_p:
                break

    # Гарантированный запасной малый контур, если место оказалось очень тесным.
    if not drawn_any:
        fallback_masks = [free]
        if pre_ink is not None and np.any(pre_ink):
            relaxed = (~forbidden).copy()
            relaxed[:int(cy0), :] = False
            relaxed[int(cy1):, :] = False
            relaxed[:, :int(cx0)] = False
            relaxed[:, int(cx1):] = False
            if site_info and site_info.get("fence_line_mask") is not None:
                relaxed &= ~site_info["fence_line_mask"]
            fallback_masks.append(relaxed)
        for f_mask in fallback_masks:
            ii_fb = _build_ii(f_mask)
            ys, xs = np.nonzero(f_mask)
            if len(xs) > 150:
                for bw, bh in ((22, 16), (16, 14), (14, 12)):
                    for _ in range(40):
                        k = r6.randrange(len(xs))
                        bx, by = float(xs[k]), float(ys[k])
                        if _rect_all_true(ii_fb, W, H, bx, by, bx + bw, by + bh):
                            dr.rectangle((bx * SS, by * SS, (bx + bw) * SS, (by + bh) * SS),
                                         fill=_rgba((218, 220, 222), 210), outline=n_line_col, width=lw_n)
                            drawn_buildings += 1
                            drawn_any = True
                            break
                    if drawn_any:
                        break
            if drawn_any:
                break

    if not drawn_any:
        return rgb, False

    allow = (lbl == 0) & (~forbidden)
    rgb_out = _alpha_composite_masked(rgb, ov, allow)
    v6_state["neighbours"] = {
        "buildings": drawn_buildings,
        "road": drawn_road,
        "parking": drawn_parking,
        "occupied": occupied_neigh,
    }
    return rgb_out, True


# --- 4. Свесы кровли, козырьки, наружные ступени и пандусы (v6-eaves) ---

def _dilate_circle_mask(mask, radius):
    """Круговое расширение бинарной маски для изогнутых корпусов."""
    H, W = mask.shape
    pad = np.pad(mask, 1, mode="constant", constant_values=False)
    edge = mask & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    ey, ex = np.nonzero(edge)
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    dr = ImageDraw.Draw(im)
    r = float(radius)
    step = max(1, len(ex) // 450)
    for k in range(0, len(ex), step):
        x, y = float(ex[k]), float(ey[k])
        dr.ellipse((x - r, y - r, x + r, y + r), fill=255)
    return np.asarray(im, dtype=np.uint8) > 127


def _render_eaves(r6, rgb, lbl, pl, plan, base_style, smeta, v5_state, v6_state):
    """Рисует пунктирный/тонкий контур свеса кровли (0.3-1.2 м) и наружные ступени/пандусы (класс 0)."""
    W, H = rgb.size
    sc = pl.px_per_m
    main_bldg = _main_building_mask(lbl, v5_state)
    if not np.any(main_bldg):
        return rgb, False

    near_bldg = _dilate_mask(lbl != 0, 2)
    z_mask = _zones_mask(W, H, pl.zones, pad=3)
    col_excl = _colonnade_exclude_mask(W, H, pl, v5_state)

    paper = smeta.get("paper", (252, 252, 250))
    line_col = smeta.get("line_color", (34, 34, 38))
    wobbly = (smeta.get("wall_mode") == "wobbly")

    # 1. Контур свеса кровли / навеса на расстоянии 0.3-1.2 м от наружных стен.
    d_m = r6.uniform(0.35, 1.20)
    # Минимум 4 px, чтобы линия свеса шла строго вне 2-пиксельного буфера стены.
    d_px = int(round(max(4.0, min(14.0, d_m * sc))))
    has_curved = any(getattr(w, "is_curved", False) for w in plan.walls)
    if has_curved:
        dil = _dilate_circle_mask(main_bldg, d_px)
    else:
        dil = _dilate_mask(main_bldg, d_px)

    comps, comp_map = lbl_mod._scanline_runs_components(dil, connectivity=4)
    ov_eaves = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_e = ImageDraw.Draw(ov_eaves)

    eaves_style = "dashed" if r6.random() < 0.68 else "solid"
    g_e = r6.randint(42, 102)
    e_col = _rgba(line_col if r6.random() < 0.45 else (g_e, g_e, g_e), r6.randint(215, 248))
    lw_e = max(1, int(round(r6.uniform(0.85, 1.25) * SS)))
    full_perim = r6.random() < 0.56

    drew_eaves = False
    for cid, area in comps:
        if area < 100:
            continue
        cm = (comp_map == cid)
        raw_poly = lbl_mod._trace_outer_contour(cm, 0, 0)
        if len(raw_poly) < 3:
            continue
        eps = 0.85 if has_curved else 1.25
        poly = lbl_mod._rdp_simplify_closed(raw_poly, eps)
        if len(poly) < 3:
            continue
        n_p = len(poly)
        edges = [(poly[i], poly[(i + 1) % n_p]) for i in range(n_p)]
        if not full_perim and n_p >= 4:
            # Часть периметра: связный кусок из 35-75% рёбер.
            k_keep = max(1, min(n_p - 1, int(round(n_p * r6.uniform(0.35, 0.72)))))
            start_i = r6.randrange(n_p)
            edges = [edges[(start_i + j) % n_p] for j in range(k_keep)]

        for p1, p2 in edges:
            # Не рисуем отрезки, упёршиеся прямо в границу холста.
            if (p1[0] <= 1.2 and p2[0] <= 1.2) or (p1[0] >= W - 2.2 and p2[0] >= W - 2.2):
                continue
            if (p1[1] <= 1.2 and p2[1] <= 1.2) or (p1[1] >= H - 2.2 and p2[1] >= H - 2.2):
                continue
            _draw_styled_seg(
                dr_e, (p1[0] * SS, p1[1] * SS), (p2[0] * SS, p2[1] * SS),
                eaves_style, e_col, lw_e, r6=r6, wobbly=wobbly,
            )
            drew_eaves = True

    allow_eaves = (lbl == 0) & (~near_bldg) & (~z_mask) & (~col_excl)
    rgb = _alpha_composite_masked(rgb, ov_eaves, allow_eaves)

    # 2. Наружные ступени и пандусы у входов (допускается касание наружной стены у входа, строго lbl == 0).
    ov_steps = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr_s = ImageDraw.Draw(ov_steps)

    anchors = _exit_anchors(plan, pl, lbl)
    if len(anchors) < 2:
        anchors = anchors + _outer_wall_anchors(r6, plan, pl, lbl, count=2)
    r6.shuffle(anchors)

    step_col = _rgba(line_col if r6.random() < 0.65 else (56, 56, 60), 235)
    lw_s = max(1, int(round(r6.uniform(0.75, 1.15) * SS)))
    want_fill = (base_style == "colored") or (r6.random() < 0.25)
    step_fill = _rgba((max(0, paper[0] - 18), max(0, paper[1] - 20), max(0, paper[2] - 26)), 175)

    n_steps_target = r6.randint(1, min(3, max(1, len(anchors))))
    drew_steps = 0
    drew_ramp = False
    cx0, cy0, cx1, cy1 = _clear_bounds(pl, pad=4)

    for mx, my, nx, ny, door_w_px, _ in anchors:
        if drew_steps >= n_steps_target:
            break
        tx, ty = -ny, nx

        # Находим наружную грань стены вдоль (nx, ny).
        s_wall = 0.0
        found_out = False
        for k in range(1, 14):
            qx = int(round(mx + nx * k))
            qy = int(round(my + ny * k))
            if 0 <= qx < W and 0 <= qy < H and lbl[qy, qx] == 0:
                s_wall = float(k) - 0.8
                found_out = True
                break
        if not found_out:
            continue

        sw = max(9.0, min(32.0, door_w_px + r6.uniform(0.25, 1.1) * sc))
        half_w = 0.5 * sw
        has_landing = r6.random() < 0.52
        land_d = max(4.0, min(12.0, r6.uniform(0.7, 1.3) * sc)) if has_landing else 0.0
        n_treads = r6.randint(3, 6)
        td = max(2.1, min(3.8, r6.uniform(0.28, 0.36) * sc))
        tot_d = land_d + n_treads * td

        # Проверяем, что ступени помещаются в свободной области (lbl == 0) и не выходят за пределы листа.
        ok_fit = False
        for _shrink in range(3):
            s0 = s_wall + 1.0
            s1 = s_wall + tot_d
            corners = [
                (mx + nx * s0 - tx * half_w, my + ny * s0 - ty * half_w),
                (mx + nx * s0 + tx * half_w, my + ny * s0 + ty * half_w),
                (mx + nx * s1 + tx * half_w, my + ny * s1 + ty * half_w),
                (mx + nx * s1 - tx * half_w, my + ny * s1 - ty * half_w),
            ]
            in_bounds = all(cx0 <= p[0] <= cx1 and cy0 <= p[1] <= cy1 for p in corners)
            if in_bounds and _poly_clear((lbl != 0) | z_mask | col_excl, corners):
                ok_fit = True
                break
            land_d = 0.0
            n_treads = max(2, n_treads - 1)
            tot_d = n_treads * td
        if not ok_fit:
            continue

        # Рисуем ступени (сплошные боковые щеки к стене + ряд параллельных линий ступеней).
        s_start = max(0.0, s_wall - 1.0)
        s_end = s_wall + tot_d
        p_l0 = ((mx + nx * s_start - tx * half_w) * SS, (my + ny * s_start - ty * half_w) * SS)
        p_r0 = ((mx + nx * s_start + tx * half_w) * SS, (my + ny * s_start + ty * half_w) * SS)
        p_l1 = ((mx + nx * s_end - tx * half_w) * SS, (my + ny * s_end - ty * half_w) * SS)
        p_r1 = ((mx + nx * s_end + tx * half_w) * SS, (my + ny * s_end + ty * half_w) * SS)

        if want_fill:
            dr_s.polygon([p_l0, p_r0, p_r1, p_l1], fill=step_fill)

        # Боковые бортики / поручни (иногда двойной линией, как на arch-house-color).
        double_cheek = r6.random() < 0.45
        for side_sgn in (-1.0, 1.0):
            pa = ((mx + nx * s_start + tx * half_w * side_sgn) * SS,
                  (my + ny * s_start + ty * half_w * side_sgn) * SS)
            pb = ((mx + nx * s_end + tx * half_w * side_sgn) * SS,
                  (my + ny * s_end + ty * half_w * side_sgn) * SS)
            dr_s.line([pa, pb], fill=step_col, width=lw_s)
            if double_cheek:
                hw2 = half_w + 1.8
                pa2 = ((mx + nx * s_start + tx * hw2 * side_sgn) * SS,
                       (my + ny * s_start + ty * hw2 * side_sgn) * SS)
                pb2 = ((mx + nx * s_end + tx * hw2 * side_sgn) * SS,
                       (my + ny * s_end + ty * hw2 * side_sgn) * SS)
                dr_s.line([pa2, pb2], fill=step_col, width=max(1, lw_s - 1))
                dr_s.line([pb, pb2], fill=step_col, width=max(1, lw_s - 1))

        # Параллельные линии ступеней.
        t_start = s_wall + land_d
        for k in range(0 if has_landing else 1, n_treads + 1):
            sk = t_start + k * td
            qa = ((mx + nx * sk - tx * half_w) * SS, (my + ny * sk - ty * half_w) * SS)
            qb = ((mx + nx * sk + tx * half_w) * SS, (my + ny * sk + ty * half_w) * SS)
            dr_s.line([qa, qb], fill=step_col, width=max(1, lw_s - 1) if k < n_treads else lw_s)

        # Стрелка направления подъёма на ступенях (~50%).
        if n_treads >= 3 and r6.random() < 0.50:
            a_from = ((mx + nx * (s_end - 1.0)) * SS, (my + ny * (s_end - 1.0)) * SS)
            a_to = ((mx + nx * (t_start + 1.0)) * SS, (my + ny * (t_start + 1.0)) * SS)
            dr_s.line([a_from, a_to], fill=step_col, width=max(1, lw_s - 1))
            styles._draw_arrow_head(dr_s, a_from, a_to, step_col, size=min(4.2 * SS, 0.35 * half_w * SS))

        drew_steps += 1

        # Пандус вдоль стены от площадки входа (~45% на одном из входов).
        if not drew_ramp and r6.random() < 0.48:
            r_len = max(14.0, min(36.0, r6.uniform(2.4, 4.5) * sc))
            r_w = max(5.5, min(11.0, r6.uniform(0.95, 1.35) * sc))
            for dir_sgn in (1.0, -1.0):
                u0 = half_w * dir_sgn
                u1 = u0 + r_len * dir_sgn
                r_s0 = s_wall + 1.0
                r_s1 = s_wall + r_w
                r_corners = [
                    (mx + nx * r_s0 + tx * u0, my + ny * r_s0 + ty * u0),
                    (mx + nx * r_s0 + tx * u1, my + ny * r_s0 + ty * u1),
                    (mx + nx * r_s1 + tx * u1, my + ny * r_s1 + ty * u1),
                    (mx + nx * r_s1 + tx * u0, my + ny * r_s1 + ty * u0),
                ]
                in_b = all(cx0 <= p[0] <= cx1 and cy0 <= p[1] <= cy1 for p in r_corners)
                if in_b and _poly_clear((lbl != 0) | z_mask | col_excl, r_corners):
                    # Рисуем пандус: контур + поручень + продольная стрелка уклона к входу.
                    r_ss = [
                        ((mx + nx * s_start + tx * u0) * SS, (my + ny * s_start + ty * u0) * SS),
                        ((mx + nx * s_start + tx * u1) * SS, (my + ny * s_start + ty * u1) * SS),
                        ((mx + nx * r_s1 + tx * u1) * SS, (my + ny * r_s1 + ty * u1) * SS),
                        ((mx + nx * r_s1 + tx * u0) * SS, (my + ny * r_s1 + ty * u0) * SS),
                    ]
                    if want_fill:
                        dr_s.polygon(r_ss, fill=step_fill)
                    dr_s.line([r_ss[0], r_ss[1], r_ss[2], r_ss[3]], fill=step_col, width=lw_s)
                    # Внутренний поручень.
                    s_rail = r_s1 - 1.4
                    dr_s.line([
                        ((mx + nx * s_rail + tx * u0) * SS, (my + ny * s_rail + ty * u0) * SS),
                        ((mx + nx * s_rail + tx * u1) * SS, (my + ny * s_rail + ty * u1) * SS),
                    ], fill=step_col, width=1)
                    # Стрелка подъёма вдоль пандуса.
                    s_mid = 0.5 * (s_wall + r_s1)
                    arr_a = ((mx + nx * s_mid + tx * (u1 - 2.5 * dir_sgn)) * SS,
                             (my + ny * s_mid + ty * (u1 - 2.5 * dir_sgn)) * SS)
                    arr_b = ((mx + nx * s_mid + tx * (u0 + 2.5 * dir_sgn)) * SS,
                             (my + ny * s_mid + ty * (u0 + 2.5 * dir_sgn)) * SS)
                    dr_s.line([arr_a, arr_b], fill=step_col, width=max(1, lw_s - 1))
                    styles._draw_arrow_head(dr_s, arr_a, arr_b, step_col, size=min(4.0 * SS, 0.45 * r_w * SS))
                    drew_ramp = True
                    break

    allow_steps = (lbl == 0) & (~z_mask) & (~col_excl)
    rgb = _alpha_composite_masked(rgb, ov_steps, allow_steps)

    if not (drew_eaves or drew_steps > 0):
        return rgb, False

    v6_state["eaves"] = {
        "d_px": d_px,
        "style": eaves_style,
        "full_perim": full_perim,
        "steps": drew_steps,
        "ramp": drew_ramp,
    }
    return rgb, True


# --- 5. Наружные зелёные стрелки эвакуации и место сбора (v6-outside-arrows) ---

def _draw_assembly_point(r6, dr, cx, cy, rad, green_col, text_col, paper, lang, fp_b, canvas_w, canvas_h, ss=SS):
    """Рисует знак места сбора (круг или квадрат ГОСТ E21) и подпись рядом."""
    cx2, cy2, r2 = cx * ss, cy * ss, rad * ss
    lw = max(2, int(round(1.1 * ss)))
    white = (255, 255, 255, 255)
    is_square = r6.random() < 0.55

    if is_square:
        dr.rounded_rectangle((cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2),
                             radius=max(2, int(r2 * 0.16)), fill=green_col, outline=(14, 88, 38, 255), width=lw)
        # 4 угловых стрелки внутрь + силуэт группы в центре (знак E21).
        for sx in (-1.0, 1.0):
            for sy in (-1.0, 1.0):
                p_out = (cx2 + sx * r2 * 0.78, cy2 + sy * r2 * 0.78)
                p_in = (cx2 + sx * r2 * 0.36, cy2 + sy * r2 * 0.36)
                dr.line([p_out, p_in], fill=white, width=max(1, int(r2 * 0.12)))
                styles._draw_arrow_head(dr, p_out, p_in, white, size=r2 * 0.30)
        # Маленькие точки/фигуры людей в центре.
        pr = max(1.4, r2 * 0.13)
        for dx_p in (-0.22, 0.0, 0.22):
            dr.ellipse((cx2 + dx_p * r2 - pr, cy2 - pr * 1.4, cx2 + dx_p * r2 + pr, cy2 + pr * 0.6), fill=white)
            dr.rectangle((cx2 + dx_p * r2 - pr * 0.9, cy2 + pr * 0.6, cx2 + dx_p * r2 + pr * 0.9, cy2 + pr * 2.1), fill=white)
    else:
        filled = r6.random() < 0.65
        if filled:
            dr.ellipse((cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2), fill=green_col, outline=(14, 88, 38, 255), width=lw)
            fg = white
        else:
            dr.ellipse((cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2), fill=_rgba(paper, 240), outline=green_col, width=max(2, lw + 1))
            fg = green_col
        sym = "A" if lang == "lat" else r6.choice(["С", "М", "E21"])
        fs, tw, th, bx0, by0 = styles._text_fit(dr, sym, fp_b, r2 * 1.35, r2 * 1.2, r2 * 1.05)
        dr.text((cx2 - 0.5 * tw - bx0, cy2 - 0.5 * th - by0), sym, fill=fg, font=fs)

    # Подпись «Место сбора» под знаком (или над ним, если внизу мало места).
    cap = r6.choice(ASSEMBLY_LABELS.get(lang) or ASSEMBLY_LABELS["ru"])
    fc_f = fonts.load_font(fp_b, max(10, int(6.2 * ss)))
    bb = dr.textbbox((0, 0), cap, font=fc_f)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    tx = cx2 - 0.5 * tw
    ty = cy2 + r2 + 2.5 * ss
    if ty + th > canvas_h - 4:
        ty = cy2 - r2 - th - 2.5 * ss
    tx = max(4.0, min(canvas_w - tw - 4.0, tx))
    dr.rectangle((tx - 3, ty - 1, tx + tw + 3, ty + th + 2), fill=_rgba(paper, 210))
    dr.text((tx - bb[0], ty - bb[1]), cap, fill=green_col if r6.random() < 0.6 else _rgba(text_col, 235), font=fc_f)


def _render_outside_arrows(r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state, pre_ink=None):
    """Рисует зелёные пути эвакуации и стрелки снаружи здания к месту сбора (строго класс 0)."""
    W, H = rgb.size
    sc = pl.px_per_m
    near_bldg = _dilate_mask(lbl != 0, 2)
    z_mask = _zones_mask(W, H, pl.zones, pad=3)
    col_excl = _colonnade_exclude_mask(W, H, pl, v5_state)
    forbidden = near_bldg | z_mask | col_excl

    # Мягкая маска препятствий: избегаем прокладки маршрута прямо сквозь соседние здания, парковки и будки.
    soft_forbidden = forbidden.copy()
    for src_key in ("site", "neighbours"):
        info = v6_state.get(src_key)
        if info:
            for (ox0, oy0, ox1, oy1) in info.get("occupied", ()):
                soft_forbidden[max(0, int(oy0) - 2):min(H, int(oy1) + 3),
                               max(0, int(ox0) - 2):min(W, int(ox1) + 3)] = True

    cx0, cy0, cx1, cy1 = _clear_bounds(pl, pad=5)
    paper = smeta.get("paper", (252, 252, 250))
    text_col = smeta.get("text_color", (24, 24, 28))
    _, fp_b = _pick_font_pair(r6, lang, smeta)

    route_rgb = r6.choice([(18, 132, 52), (22, 148, 60), (14, 118, 48), (28, 142, 56)])
    green_rgba = _rgba(route_rgb, 248)
    lw = max(2, int(round(r6.uniform(1.3, 2.0) * SS)))
    arrow_sz = max(6.5, min(12.5, 0.62 * sc)) * SS

    # 1. Ищем свободное место для пункта сбора (Assembly point) во дворе или на полях.
    free_ap = (~_dilate_mask(lbl != 0, 10)) & (~z_mask) & (~col_excl)
    free_ap[:int(cy0) + 10, :] = False
    free_ap[max(0, int(cy1) - 16):, :] = False
    free_ap[:, :int(cx0) + 10] = False
    free_ap[:, max(0, int(cx1) - 10):] = False

    # Стараемся не накладывать место сбора на соседние здания, будки и существующие надписи.
    ap_avoid = free_ap.copy()
    if pre_ink is not None and np.any(pre_ink):
        ap_avoid &= ~_dilate_mask(pre_ink, 2)
    for src_key in ("site", "neighbours"):
        info = v6_state.get(src_key)
        if info:
            flm = info.get("fence_line_mask")
            if flm is not None and flm.shape == ap_avoid.shape:
                ap_avoid &= ~flm
            for (ox0, oy0, ox1, oy1) in info.get("occupied", ()):
                ap_avoid[max(0, int(oy0) - 4):min(H, int(oy1) + 5),
                         max(0, int(ox0) - 4):min(W, int(ox1) + 5)] = False

    ap_rad = max(6.0, min(10.5, 0.85 * sc))
    ap_pos = None
    for mask_try in (ap_avoid, free_ap):
        ii_ap = _build_ii(mask_try)
        cands = []
        site_info = v6_state.get("site")
        if site_info:
            fx0, fy0, fx1, fy1 = site_info["fence_box"]
            for gx, gy in site_info.get("gates", ()):
                # Около ворот (внутри или снаружи двора).
                for ox_g, oy_g in ((0, -14), (0, 14), (-14, 0), (14, 0)):
                    cands.append((gx + ox_g, gy + oy_g))
            for _ in range(36):
                cands.append((r6.uniform(fx0 + ap_rad + 2, max(fx0 + ap_rad + 3, fx1 - ap_rad - 2)),
                              r6.uniform(fy0 + ap_rad + 2, max(fy0 + ap_rad + 3, fy1 - ap_rad - 2))))
        for _ in range(36):
            cands.append((r6.uniform(cx0 + ap_rad + 8, max(cx0 + ap_rad + 9, cx1 - ap_rad - 8)),
                          r6.uniform(cy0 + ap_rad + 8, max(cy0 + ap_rad + 9, cy1 - ap_rad - 14))))
        for tx, ty in cands:
            if _rect_all_true(ii_ap, W, H, tx - ap_rad - 2, ty - ap_rad - 2, tx + ap_rad + 2, ty + ap_rad + 8):
                ap_pos = (tx, ty)
                break
        if ap_pos is not None:
            break

    ov = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)

    drew_any = False

    # 2. Строим маршруты от 1-3 наружных выходов к месту сбора.
    anchors = _exit_anchors(plan, pl, lbl)
    if not anchors:
        anchors = _outer_wall_anchors(r6, plan, pl, lbl, count=3)

    if ap_pos is not None and anchors:
        ap_x, ap_y = ap_pos
        # Сортируем выходы по расстоянию до места сбора.
        anchors_sorted = sorted(anchors, key=lambda a: math.hypot(a[0] - ap_x, a[1] - ap_y))
        n_routes = min(len(anchors_sorted), r6.randint(1, 3))
        dashed_all = r6.random() < 0.35

        px0, py0, px1, py1 = pl.plan_box
        lane_off = max(7.0, 1.0 * sc)
        lanes_x = [max(cx0 + 5, px0 - lane_off), min(cx1 - 5, px1 + lane_off)]
        lanes_y = [max(cy0 + 5, py0 - lane_off), min(cy1 - 5, py1 + lane_off)]

        routes_drawn = 0
        for mx, my, nx, ny, _, _ in anchors_sorted:
            if routes_drawn >= n_routes:
                break
            # Выходим строго за пределы буфера наружной стены (не касаясь стены).
            s_out = max(4.5, 0.55 * sc)
            sx, sy = mx + nx * s_out, my + ny * s_out
            while s_out < 18.0 and 0 <= int(round(sx)) < W and 0 <= int(round(sy)) < H and forbidden[int(round(sy)), int(round(sx))]:
                s_out += 2.0
                sx, sy = mx + nx * s_out, my + ny * s_out
            if not (cx0 <= sx <= cx1 and cy0 <= sy <= cy1):
                continue
            if forbidden[int(round(sy)), int(round(sx))]:
                continue

            # Укорачиваем конец пути до границы знака места сбора.
            def _trim_end(pa, pb, trim_r):
                dx, dy = pb[0] - pa[0], pb[1] - pa[1]
                l = math.hypot(dx, dy)
                if l <= trim_r + 4.0:
                    return None
                return (pb[0] - dx / l * trim_r, pb[1] - dy / l * trim_r)

            cand_paths = [
                [(sx, sy), (ap_x, sy), (ap_x, ap_y)],
                [(sx, sy), (sx, ap_y), (ap_x, ap_y)],
                [(sx, sy), (ap_x, ap_y)],
            ]
            # Добавляем обходные пути вокруг здания по боковым полосам.
            for lx in lanes_x:
                cand_paths.append([(sx, sy), (lx, sy), (lx, ap_y), (ap_x, ap_y)])
            for ly in lanes_y:
                cand_paths.append([(sx, sy), (sx, ly), (ap_x, ly), (ap_x, ap_y)])

            chosen = None
            for obs_mask in (soft_forbidden, forbidden):
                for pth in cand_paths:
                    # Убираем повторяющиеся короткие сегменты.
                    clean = [pth[0]]
                    for pt in pth[1:]:
                        if math.hypot(pt[0] - clean[-1][0], pt[1] - clean[-1][1]) >= 4.0:
                            clean.append(pt)
                    if len(clean) < 2:
                        continue
                    end_t = _trim_end(clean[-2], clean[-1], ap_rad + 2.5)
                    if end_t is None:
                        continue
                    clean[-1] = end_t
                    if all(_segment_clear(obs_mask, clean[k], clean[k + 1], step=1.5) for k in range(len(clean) - 1)):
                        chosen = clean
                        break
                if chosen is not None:
                    break

            if chosen is None:
                continue

            is_dashed = dashed_all or (routes_drawn > 0 and r6.random() < 0.45)
            for k in range(len(chosen) - 1):
                a_ss = (chosen[k][0] * SS, chosen[k][1] * SS)
                b_ss = (chosen[k + 1][0] * SS, chosen[k + 1][1] * SS)
                if is_dashed:
                    styles._draw_dashed_line(dr, a_ss, b_ss, green_rgba, width=lw, dash=6.5 * SS, gap=4.0 * SS)
                else:
                    dr.line([a_ss, b_ss], fill=green_rgba, width=lw)
                seg_l = math.hypot(b_ss[0] - a_ss[0], b_ss[1] - a_ss[1])
                if seg_l >= arrow_sz * 2.4:
                    mid = (0.5 * (a_ss[0] + b_ss[0]), 0.5 * (a_ss[1] + b_ss[1]))
                    styles._draw_arrow_head(dr, a_ss, mid, green_rgba, size=arrow_sz)
                if k == len(chosen) - 2 and seg_l >= arrow_sz * 1.0:
                    styles._draw_arrow_head(dr, a_ss, b_ss, green_rgba, size=arrow_sz)
            routes_drawn += 1
            drew_any = True

    # 3. Отдельные короткие зелёные стрелки вдоль наружных стен и во дворе (как на evac-mosque).
    if r6.random() < 0.75 or not drew_any:
        px0, py0, px1, py1 = pl.plan_box
        arr_len = max(11.0, min(24.0, 2.0 * sc))
        stand_cands = []
        # Вдоль 4 сторон здания на отступе 6-14 px (не касаясь стены).
        for off in (7.0, 12.0):
            for f_t in (0.25, 0.50, 0.75):
                # Сверху и снизу.
                x_m = px0 + (px1 - px0) * f_t
                stand_cands.append(((x_m - 0.5 * arr_len, py0 - off), (x_m + 0.5 * arr_len, py0 - off)))
                stand_cands.append(((x_m + 0.5 * arr_len, py1 + off), (x_m - 0.5 * arr_len, py1 + off)))
                # Слева и справа.
                y_m = py0 + (py1 - py0) * f_t
                stand_cands.append(((px0 - off, y_m - 0.5 * arr_len), (px0 - off, y_m + 0.5 * arr_len)))
                stand_cands.append(((px1 + off, y_m - 0.5 * arr_len), (px1 + off, y_m + 0.5 * arr_len)))
        r6.shuffle(stand_cands)
        placed_s = 0
        want_s = r6.randint(2, 5)
        for p1, p2 in stand_cands:
            if placed_s >= want_s:
                break
            if ap_pos is not None:
                if math.hypot(0.5 * (p1[0] + p2[0]) - ap_pos[0], 0.5 * (p1[1] + p2[1]) - ap_pos[1]) < ap_rad + 10:
                    continue
            if not (cx0 + 3 <= p1[0] <= cx1 - 3 and cy0 + 3 <= p1[1] <= cy1 - 3):
                continue
            if not (cx0 + 3 <= p2[0] <= cx1 - 3 and cy0 + 3 <= p2[1] <= cy1 - 3):
                continue
            if not _segment_clear(soft_forbidden, p1, p2, step=1.5):
                continue
            # Ориентируем стрелку ближе к месту сбора, если оно есть.
            if ap_pos is not None:
                if math.hypot(p1[0] - ap_pos[0], p1[1] - ap_pos[1]) < math.hypot(p2[0] - ap_pos[0], p2[1] - ap_pos[1]):
                    p1, p2 = p2, p1
            a_ss, b_ss = (p1[0] * SS, p1[1] * SS), (p2[0] * SS, p2[1] * SS)
            dr.line([a_ss, b_ss], fill=green_rgba, width=lw)
            styles._draw_arrow_head(dr, a_ss, b_ss, green_rgba, size=arrow_sz * 0.92)
            placed_s += 1
            drew_any = True

    # 4. Знак места сбора рисуется поверх концов маршрутов.
    if ap_pos is not None:
        _draw_assembly_point(r6, dr, ap_pos[0], ap_pos[1], ap_rad, green_rgba, text_col, paper, lang, fp_b, W * SS, H * SS)
        drew_any = True

    if not drew_any:
        return rgb, False

    allow = (lbl == 0) & (~forbidden)
    rgb_out = _alpha_composite_masked(rgb, ov, allow)
    v6_state["outside_arrows"] = {"assembly_point": ap_pos}
    return rgb_out, True


# --- Единая точка отрисовки всех RGB-слоев v6 (разметка lbl не меняется) ---

def render_v6_overlays(r6, rgb, lbl, rids, pl, plan, base_style, lang, feats, v6_state,
                       smeta=None, v5_state=None, will_photo=False):
    """Накладывает активные признаки v6 строго в классе 0. Возвращает (rgb, v6_tags)."""
    smeta = smeta or {}
    tags = []

    # Фиксируем существующие надписи и размерные линии до тонировки фона v6-paper.
    pre_ink = _detect_pre_ink_mask(rgb, lbl, smeta)

    if feats.get("paper"):
        rgb, ok = _render_paper_bg(r6, rgb, lbl, pl, base_style, smeta, will_photo, v6_state)
        if ok:
            tags.append("v6-paper")

    if feats.get("site"):
        rgb, ok = _render_site(
            r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state,
            has_neighbours=bool(feats.get("neighbours")), pre_ink=pre_ink,
        )
        if ok:
            tags.append("v6-site")

    if feats.get("neighbours"):
        rgb, ok = _render_neighbours(
            r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state,
            pre_ink=pre_ink,
        )
        if ok:
            tags.append("v6-neighbours")

    if feats.get("eaves"):
        rgb, ok = _render_eaves(r6, rgb, lbl, pl, plan, base_style, smeta, v5_state, v6_state)
        if ok:
            tags.append("v6-eaves")

    if feats.get("outside_arrows"):
        rgb, ok = _render_outside_arrows(
            r6, rgb, lbl, pl, plan, base_style, lang, smeta, v5_state, v6_state,
            pre_ink=pre_ink,
        )
        if ok:
            tags.append("v6-outside-arrows")

    return rgb, tags
