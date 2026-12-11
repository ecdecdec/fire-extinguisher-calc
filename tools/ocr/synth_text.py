#!/usr/bin/env python3
"""Генератор синтетических планов этажей с известным текстом для замера OCR.

Два стиля:
- bti: план БТИ (тонкие чёрные стены, номер помещения, название и площадь «15,6» / «15,6 м²»,
  в части помещений только номер и площадь);
- evac: план эвакуации (толще стены, цветные заливки части планов, зелёные линии путей,
  только названия помещений).

Запуск:
  python tools/ocr/synth_text.py --count 60 --seed 1 --out bench/vision/ocr-synth
"""

import argparse
import io
import json
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# Подключаем списки шрифтов из tools/ai/synth/fonts.py без правки того файла.
_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from tools.ai.synth import fonts as synth_fonts


# Фиксированный справочник названий с ожидаемым кодом назначения (или None).
# Охватывает все 17 назначений из BY_NAME в js/presets.js, типовые сокращения БТИ
# и официальные казахские термины из js/library-kk.js (шаг 5 задания).
# Формат записи: (text, purpose, tags)
# tags: ru | abbrev | kz | neutral
NAME_ENTRIES = [
    # server
    ("Серверная", "server", "ru"),
    ("Узел связи", "server", "ru"),
    ("АТС", "server", "ru"),
    ("Кроссовая", "server", "ru"),
    ("Коммутационная", "server", "ru"),
    # archive
    ("Архив", "archive", "ru"),
    ("Книгохранилище", "archive", "ru"),
    ("Мұрағат", "archive", "kz"),
    # museum
    ("Музей", "museum", "ru"),
    ("Выставочный зал", "museum", "ru"),
    ("Экспозиция", "museum", "ru"),
    # electro
    ("Электрощитовая", "electro", "ru"),
    ("Щитовая", "electro", "ru"),
    ("ГРЩ", "electro", "ru"),
    ("ВРУ", "electro", "ru"),
    ("Эл. щит.", "electro", "abbrev"),
    # store_liquid
    ("Склад ЛВЖ", "store_liquid", "ru"),
    ("Склад ГСМ", "store_liquid", "ru"),
    ("Лакокрасочная", "store_liquid", "ru"),
    # boiler
    ("Котельная", "boiler", "ru"),
    # vent
    ("Венткамера", "vent", "ru"),
    ("Насосная", "vent", "ru"),
    ("Тепловой пункт", "vent", "ru"),
    ("Бойлерная", "vent", "ru"),
    ("ИТП", "vent", "ru"),
    ("Вент.", "vent", "abbrev"),
    # storeroom
    ("Кладовая", "storeroom", "ru"),
    ("Подсобная", "storeroom", "ru"),
    ("Инвентарная", "storeroom", "ru"),
    ("Уборочная", "storeroom", "ru"),
    ("Подс.", "storeroom", "abbrev"),
    ("Клад.", "storeroom", "abbrev"),
    ("Қойма", "storeroom", "kz"),
    # store_solid
    ("Склад", "store_solid", "ru"),
    ("Скл.", "store_solid", "abbrev"),
    # workshop
    ("Цех", "workshop", "ru"),
    ("Мастерская", "workshop", "ru"),
    ("Производственный цех", "workshop", "ru"),
    # corridor (коридоры, холлы, лестницы, тамбуры)
    ("Коридор", "corridor", "ru"),
    ("Холл", "corridor", "ru"),
    ("Вестибюль", "corridor", "ru"),
    ("Фойе", "corridor", "ru"),
    ("Лестничная клетка", "corridor", "ru"),
    ("Тамбур", "corridor", "ru"),
    ("Рекреация", "corridor", "ru"),
    ("Кор.", "corridor", "abbrev"),
    ("Л/кл", "corridor", "abbrev"),
    ("ЛК", "corridor", "abbrev"),
    ("Тамб.", "corridor", "abbrev"),
    ("Вест.", "corridor", "abbrev"),
    ("Дәліз", "corridor", "kz"),
    # canteen
    ("Столовая", "canteen", "ru"),
    ("Обеденный зал", "canteen", "ru"),
    ("Буфет", "canteen", "ru"),
    ("Пищеблок", "canteen", "ru"),
    # shopfloor
    ("Торговый зал", "shopfloor", "ru"),
    # ward
    ("Палата", "ward", "ru"),
    ("Спальня", "ward", "ru"),
    ("Жилая комната", "ward", "ru"),
    # classroom
    ("Учебный класс", "classroom", "ru"),
    ("Аудитория", "classroom", "ru"),
    ("Класс", "classroom", "ru"),
    ("Лекционная", "classroom", "ru"),
    ("Ауд.", "classroom", "abbrev"),
    # hall
    ("Актовый зал", "hall", "ru"),
    ("Спортзал", "hall", "ru"),
    ("Конференц-зал", "hall", "ru"),
    ("Зал", "hall", "ru"),
    # office
    ("Кабинет", "office", "ru"),
    ("Офис", "office", "ru"),
    ("Приёмная", "office", "ru"),
    ("Бухгалтерия", "office", "ru"),
    ("Ординаторская", "office", "ru"),
    ("Учительская", "office", "ru"),
    ("Переговорная", "office", "ru"),
    ("Каб.", "office", "abbrev"),
    ("Бух.", "office", "abbrev"),
    # neutral (назначение не определяется по названию: None)
    ("Санузел", None, "neutral"),
    ("С/У", None, "neutral"),
    ("Туалет", None, "neutral"),
    ("Гардероб", None, "neutral"),
    ("Кухня", None, "neutral"),
    ("Лаборатория", None, "neutral"),
    ("Библиотека", None, "neutral"),
    ("Раздевалка", None, "neutral"),
    ("Душевая", None, "neutral"),
    ("Охрана", None, "neutral"),
    ("Комната", None, "neutral"),
]

# Подмножества названий по ролям помещений.
CORRIDOR_NARROW_ENTRIES = [
    e for e in NAME_ENTRIES
    if e[1] == "corridor" and e[0] in ("Коридор", "Кор.", "Дәліз", "Рекреация")
]
CORRIDOR_HALL_ENTRIES = [
    e for e in NAME_ENTRIES
    if e[1] == "corridor" and e[0] in ("Холл", "Вестибюль", "Фойе", "Тамбур", "Тамб.", "Вест.", "Л/кл", "ЛК", "Лестничная клетка")
]
NARROW_OTHER_ENTRIES = [
    e for e in NAME_ENTRIES
    if e[1] in ("storeroom", "archive", "store_solid", None)
    and e[0] in ("Кладовая", "Подсобная", "Подс.", "Клад.", "Қойма", "Архив", "Мұрағат", "Склад", "Скл.", "Гардероб", "Санузел", "Раздевалка")
]
LARGE_ROOM_ENTRIES = [
    e for e in NAME_ENTRIES
    if e[1] in ("hall", "shopfloor", "canteen", "workshop", "museum", "classroom", "store_solid", "store_liquid", "office")
]
SMALL_ROOM_ENTRIES = [
    e for e in NAME_ENTRIES
    if e[1] in ("server", "archive", "electro", "boiler", "vent", "storeroom", "office", "ward", None)
]
ALL_NON_CORRIDOR_ENTRIES = [e for e in NAME_ENTRIES if e[1] != "corridor"]

# Спокойные пастельные заливки для части планов эвакуации (высокая светлота для контраста текста).
EVAC_PASTELS = [
    (248, 245, 232),
    (237, 245, 250),
    (240, 248, 236),
    (252, 240, 235),
    (246, 240, 250),
    (245, 245, 240),
]

EVAC_ROUTE_COLORS = [
    (0, 146, 56),
    (12, 160, 62),
    (0, 130, 48),
]


def point_in_poly(poly, x, y):
    """Проверка принадлежности точки простому многоугольнику (ray casting)."""
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def box_inside_poly(poly, box, margin=0.0):
    """Проверяет, что все 4 угла и центр прямоугольника лежат внутри многоугольника."""
    x0, y0, x1, y1 = box
    if x1 <= x0 or y1 <= y0:
        return False
    pts = [
        (x0 + margin, y0 + margin),
        (x1 - margin, y0 + margin),
        (x1 - margin, y1 - margin),
        (x0 + margin, y1 - margin),
        ((x0 + x1) * 0.5, (y0 + y1) * 0.5),
    ]
    return all(point_in_poly(poly, px, py) for px, py in pts)


def poly_area(poly):
    s = 0.0
    n = len(poly)
    for i in range(n):
        x0, y0 = poly[i]
        x1, y1 = poly[(i + 1) % n]
        s += x0 * y1 - x1 * y0
    return abs(s) * 0.5


def _pick_font_path(rng, text, style):
    has_kz = any(ch in "ӘәҒғҚқҢңӨөҰұҮүҺһІі" for ch in text)
    if has_kz:
        group = rng.choice(["kz_sans", "kz_bold"]) if style == "evac" else "kz_sans"
    elif style == "evac":
        group = rng.choice(["sans", "sans_bold", "sans"])
    else:
        group = rng.choice(["sans", "sans", "serif", "mono"])
    return synth_fonts.pick_font_path(rng, group)


def _render_text_mask(text, font, multiline_gap=4):
    """Рисует текст (1 или 2 строки) в маску оттенков серого и обрезает по непустым пикселям."""
    lines = text.split("\n")
    tmp = Image.new("L", (16, 16), 0)
    td = ImageDraw.Draw(tmp)
    bboxes = []
    max_w = 0
    total_h = 0
    for idx, line in enumerate(lines):
        bb = td.textbbox((0, 0), line, font=font)
        lw = max(1, bb[2] - bb[0])
        lh = max(1, bb[3] - bb[1])
        bboxes.append((line, bb, lw, lh))
        max_w = max(max_w, lw)
        total_h += lh + (multiline_gap if idx > 0 else 0)
    pad = 4
    canvas = Image.new("L", (max_w + pad * 2, total_h + pad * 2), 0)
    draw = ImageDraw.Draw(canvas)
    y = pad
    for line, bb, lw, lh in bboxes:
        x = pad + (max_w - lw) // 2 - bb[0]
        draw.text((x, y - bb[1]), line, fill=255, font=font)
        y += lh + multiline_gap
    tight = canvas.getbbox()
    if tight is None:
        return None
    return canvas.crop(tight)


def _maybe_wrap(text):
    """Делит название из 2+ слов на две строки примерно равной ширины."""
    words = text.split(" ")
    if len(words) < 2:
        return text
    best = None
    best_diff = 10**9
    for k in range(1, len(words)):
        a = " ".join(words[:k])
        b = " ".join(words[k:])
        d = abs(len(a) - len(b))
        if d < best_diff:
            best_diff = d
            best = a + "\n" + b
    return best or text


def _format_bti_area(rng, area_m2):
    """Форматирует площадь помещения в стиле БТИ."""
    s = f"{area_m2:.1f}".replace(".", ",")
    r = rng.random()
    if r < 0.48:
        return s
    if r < 0.78:
        return f"{s} м²"
    if r < 0.90:
        return f"{s} м2"
    if r < 0.96:
        return f"{s} кв.м"
    return f"S={s}"


def _build_layout(rng, plan_idx):
    """Создаёт схему помещений (в метрах) и дверных проёмов.

    Возвращает dict:
      bw_m, bh_m: габариты здания в метрах
      rooms: список {id, rect_m: (x0, y0, x1, y1), role, doors_m: [(side, pos_m, width_m)]}
      corridor_ids: id узких коридоров
      corridor_orient: 'h' или 'v'
      exits_m: точки эвакуационных выходов [(x, y)]
      route_segs_m: отрезки зелёных путей [((x0, y0), (x1, y1))]
    """
    # Чередуем горизонтальный и вертикальный коридор, а также план с широким холлом,
    # чтобы около половины узких коридоров были вертикальными (с поворотом подписи на 90/270).
    modes = ["h_corr", "v_corr", "v_corr", "hall_wing_h", "hall_wing_v"]
    mode = modes[plan_idx % len(modes)]
    if rng.random() < 0.20:
        mode = rng.choice(["h_corr", "v_corr", "v_corr", "hall_wing_h", "hall_wing_v"])

    rooms = []
    doors = []  # (x0, y0, x1, y1, orient)  orient='h' wall or 'v' wall
    route_segs = []
    exits = []
    rid = 1

    def add_room(x0, y0, x1, y1, role):
        nonlocal rid
        rec = {"id": rid, "rect_m": (x0, y0, x1, y1), "role": role}
        rid += 1
        rooms.append(rec)
        return rec

    def split_span(start, end, count, min_w):
        total = end - start
        if count <= 1:
            return [(start, end)]
        weights = [rng.uniform(0.65, 1.45) for _ in range(count)]
        # Делаем одну комнату поуже для разнообразия пропорций.
        if count >= 3 and rng.random() < 0.55:
            weights[rng.randrange(count)] *= 0.52
        wsum = sum(weights)
        raw = [max(min_w, total * w / wsum) for w in weights]
        scale = total / sum(raw)
        widths = [v * scale for v in raw]
        out = []
        cur = start
        for idx, w in enumerate(widths):
            nxt = end if idx == len(widths) - 1 else round(cur + w, 2)
            out.append((cur, nxt))
            cur = nxt
        return out

    if mode == "h_corr":
        bw = round(rng.uniform(15.0, 22.0), 1)
        top_d = round(rng.uniform(3.8, 5.4), 1)
        corr_d = round(rng.uniform(1.9, 2.9), 1)
        bot_d = round(rng.uniform(3.8, 5.4), 1)
        bh = round(top_d + corr_d + bot_d, 1)

        # Опционально слева квадратный вестибюль/холл, чтобы проверить looksLikeCorridor.
        has_lobby = rng.random() < 0.6
        lobby_w = round(rng.uniform(3.6, 5.0), 1) if has_lobby else 0.0
        corr_x0 = lobby_w
        corr_x1 = bw

        if has_lobby:
            # Вестибюль занимает коридор + часть нижней полосы (квадратная форма).
            lob = add_room(0.0, top_d, lobby_w, bh, "corridor_hall")
            corr = add_room(corr_x0, top_d, corr_x1, top_d + corr_d, "corridor_narrow_h")
            doors.append((lobby_w, top_d + corr_d * 0.5, 1.1, "v"))
            doors.append((lobby_w * 0.5, bh, 1.2, "h"))
            exits.append((lobby_w * 0.5, bh))
            route_segs.append(((corr_x1 - 1.0, top_d + corr_d * 0.5), (lobby_w * 0.5, top_d + corr_d * 0.5)))
            route_segs.append(((lobby_w * 0.5, top_d + corr_d * 0.5), (lobby_w * 0.5, bh - 0.15)))
        else:
            corr = add_room(0.0, top_d, bw, top_d + corr_d, "corridor_narrow_h")
            doors.append((0.0, top_d + corr_d * 0.5, 1.2, "v"))
            exits.append((0.0, top_d + corr_d * 0.5))
            route_segs.append(((bw - 1.0, top_d + corr_d * 0.5), (0.15, top_d + corr_d * 0.5)))

        # Верхний ряд помещений.
        n_top = rng.randint(3, 5)
        for idx, (x0, x1) in enumerate(split_span(0.0, bw, n_top, 2.3)):
            role = "regular"
            if x1 - x0 >= 5.2:
                role = "large"
            elif x1 - x0 <= 2.9:
                role = "small"
            add_room(x0, 0.0, x1, top_d, role)
            cx = (x0 + x1) * 0.5
            if cx > corr_x0 + 0.5 or not has_lobby:
                doors.append((cx, top_d, 0.9, "h"))
            else:
                doors.append((cx, top_d, 0.9, "h"))

        # Нижний ряд помещений (справа от вестибюля, если он есть).
        bot_start = lobby_w
        # Иногда добавляем узкую длинную кладовую/архив внизу (проверка ложных коридоров по форме).
        make_narrow_other = (bw - bot_start) >= 9.0 and rng.random() < 0.55
        if make_narrow_other:
            n_other_w = round(rng.uniform(6.2, 8.2), 1)
            n_other_h = round(rng.uniform(1.6, 2.0), 1)
            other_x0 = bw - n_other_w
            add_room(other_x0, bh - n_other_h, bw, bh, "narrow_other")
            add_room(other_x0, top_d + corr_d, bw, bh - n_other_h, "regular")
            doors.append((other_x0 + n_other_w * 0.5, top_d + corr_d, 0.9, "h"))
            doors.append((other_x0 + 1.0, bh - n_other_h, 0.85, "h"))
            rem_end = other_x0
        else:
            rem_end = bw

        if rem_end - bot_start >= 2.6:
            n_bot = max(1, min(4, int((rem_end - bot_start) / 3.4)))
            for x0, x1 in split_span(bot_start, rem_end, n_bot, 2.2):
                role = "large" if (x1 - x0) >= 5.0 else ("small" if (x1 - x0) <= 2.9 else "regular")
                add_room(x0, top_d + corr_d, x1, bh, role)
                doors.append(((x0 + x1) * 0.5, top_d + corr_d, 0.9, "h"))

        return {
            "bw_m": bw,
            "bh_m": bh,
            "rooms": rooms,
            "doors": doors,
            "route_segs_m": route_segs,
            "exits_m": exits,
            "corridor_orient": "h",
        }

    if mode == "v_corr":
        # Вертикальный узкий коридор: идеально для надписей вдоль коридора (90 / 270 град.).
        left_w = round(rng.uniform(4.0, 5.6), 1)
        corr_w = round(rng.uniform(1.9, 2.8), 1)
        right_w = round(rng.uniform(4.0, 5.6), 1)
        bw = round(left_w + corr_w + right_w, 1)
        bh = round(rng.uniform(13.0, 19.5), 1)

        has_lobby = rng.random() < 0.55
        lobby_h = round(rng.uniform(3.4, 4.6), 1) if has_lobby else 0.0
        corr_y1 = round(bh - lobby_h, 1)

        add_room(left_w, 0.0, left_w + corr_w, corr_y1, "corridor_narrow_v")
        if has_lobby:
            add_room(0.0, corr_y1, left_w + corr_w, bh, "corridor_hall")
            doors.append((left_w + corr_w * 0.5, corr_y1, 1.1, "h"))
            doors.append(((left_w + corr_w) * 0.5, bh, 1.2, "h"))
            exits.append(((left_w + corr_w) * 0.5, bh))
            route_segs.append(((left_w + corr_w * 0.5, 0.8), (left_w + corr_w * 0.5, bh - 0.15)))
        else:
            doors.append((left_w + corr_w * 0.5, bh, 1.2, "h"))
            exits.append((left_w + corr_w * 0.5, bh))
            route_segs.append(((left_w + corr_w * 0.5, 0.8), (left_w + corr_w * 0.5, bh - 0.15)))

        # Левый столбец (до вестибюля).
        left_end = corr_y1 if has_lobby else bh
        n_left = max(2, min(4, int(left_end / 3.4)))
        for y0, y1 in split_span(0.0, left_end, n_left, 2.3):
            role = "large" if (y1 - y0) >= 4.8 else ("small" if (y1 - y0) <= 2.9 else "regular")
            add_room(0.0, y0, left_w, y1, role)
            doors.append((left_w, (y0 + y1) * 0.5, 0.9, "v"))

        # Правый столбец: иногда с узкой вертикальной кладовой/архивом у правого края.
        make_narrow_other = bh >= 13.5 and rng.random() < 0.5
        if make_narrow_other:
            other_w = round(rng.uniform(1.6, 1.9), 1)
            other_h = round(rng.uniform(6.4, 7.8), 1)
            mid_x = round(bw - other_w, 1)
            add_room(mid_x, 0.0, bw, other_h, "narrow_other")
            add_room(left_w + corr_w, 0.0, mid_x, other_h, "regular")
            doors.append((left_w + corr_w, other_h * 0.5, 0.9, "v"))
            doors.append((mid_x, other_h * 0.35, 0.85, "v"))
            rem_y0 = other_h
        else:
            rem_y0 = 0.0

        n_right = max(2, min(4, int((bh - rem_y0) / 3.4)))
        for y0, y1 in split_span(rem_y0, bh, n_right, 2.3):
            role = "large" if (y1 - y0) >= 4.8 else ("small" if (y1 - y0) <= 2.9 else "regular")
            add_room(left_w + corr_w, y0, bw, y1, role)
            if y1 <= corr_y1 + 0.1:
                doors.append((left_w + corr_w, (y0 + y1) * 0.5, 0.9, "v"))
            else:
                doors.append((left_w + corr_w, max(corr_y1 + 0.7, (y0 + y1) * 0.5), 0.9, "v"))

        return {
            "bw_m": bw,
            "bh_m": bh,
            "rooms": rooms,
            "doors": doors,
            "route_segs_m": route_segs,
            "exits_m": exits,
            "corridor_orient": "v",
        }

    if mode == "hall_wing_v":
        # Широкий холл сверху + узкий вертикальный коридор вниз.
        bw = round(rng.uniform(11.5, 14.5), 1)
        bh = round(rng.uniform(15.5, 20.0), 1)
        hall_w = round(rng.uniform(4.4, 5.6), 1)
        hall_h = round(rng.uniform(4.4, 5.6), 1)
        left_w = round((bw - hall_w) * 0.5, 1)
        right_x = round(left_w + hall_w, 1)
        corr_w = round(rng.uniform(1.9, 2.5), 1)
        corr_x0 = round(left_w + (hall_w - corr_w) * 0.5, 1)
        corr_x1 = round(corr_x0 + corr_w, 1)

        add_room(left_w, 0.0, right_x, hall_h, "corridor_hall")
        add_room(corr_x0, hall_h, corr_x1, bh, "corridor_narrow_v")
        doors.append(((corr_x0 + corr_x1) * 0.5, hall_h, 1.2, "h"))
        doors.append(((left_w + right_x) * 0.5, 0.0, 1.3, "h"))
        exits.append(((left_w + right_x) * 0.5, 0.0))
        route_segs.append((((corr_x0 + corr_x1) * 0.5, bh - 0.8), ((corr_x0 + corr_x1) * 0.5, 0.15)))

        for y0, y1 in split_span(0.0, hall_h, 2, 2.1):
            add_room(0.0, y0, left_w, y1, "regular")
            doors.append((left_w, (y0 + y1) * 0.5, 0.9, "v"))
            add_room(right_x, y0, bw, y1, "small")
            doors.append((right_x, (y0 + y1) * 0.5, 0.9, "v"))
        for y0, y1 in split_span(hall_h, bh, rng.randint(2, 3), 2.5):
            role = "large" if (y1 - y0) >= 4.8 else "regular"
            add_room(0.0, y0, corr_x0, y1, role)
            doors.append((corr_x0, (y0 + y1) * 0.5, 0.9, "v"))
            add_room(corr_x1, y0, bw, y1, role)
            doors.append((corr_x1, (y0 + y1) * 0.5, 0.9, "v"))

        return {
            "bw_m": bw,
            "bh_m": bh,
            "rooms": rooms,
            "doors": doors,
            "route_segs_m": route_segs,
            "exits_m": exits,
            "corridor_orient": "v",
        }

    # Режим hall_wing_h: широкий холл слева + узкий горизонтальный коридор вправо.
    bw = round(rng.uniform(16.0, 21.0), 1)
    bh = round(rng.uniform(11.5, 15.0), 1)
    hall_w = round(rng.uniform(5.2, 6.8), 1)
    hall_h = round(rng.uniform(4.2, 5.4), 1)
    top_h = round((bh - hall_h) * 0.5, 1)
    bot_y = round(top_h + hall_h, 1)

    # Холл по центру-слева, узкий коридор уходит вправо.
    corr_h = round(rng.uniform(1.9, 2.5), 1)
    corr_y0 = round(top_h + (hall_h - corr_h) * 0.5, 1)
    corr_y1 = round(corr_y0 + corr_h, 1)

    add_room(0.0, top_h, hall_w, bot_y, "corridor_hall")
    add_room(hall_w, corr_y0, bw, corr_y1, "corridor_narrow_h")
    doors.append((hall_w, (corr_y0 + corr_y1) * 0.5, 1.2, "v"))
    doors.append((0.0, (top_h + bot_y) * 0.5, 1.3, "v"))
    exits.append((0.0, (top_h + bot_y) * 0.5))
    route_segs.append(((bw - 0.8, (corr_y0 + corr_y1) * 0.5), (0.15, (corr_y0 + corr_y1) * 0.5)))

    # Сверху над холлом и коридором.
    for x0, x1 in split_span(0.0, hall_w, 2, 2.3):
        add_room(x0, 0.0, x1, top_h, "regular")
        doors.append(((x0 + x1) * 0.5, top_h, 0.9, "h"))
    for x0, x1 in split_span(hall_w, bw, rng.randint(2, 3), 2.5):
        role = "large" if (x1 - x0) >= 4.8 else "regular"
        add_room(x0, 0.0, x1, corr_y0, role)
        doors.append(((x0 + x1) * 0.5, corr_y0, 0.9, "h"))

    # Снизу под холлом и коридором.
    for x0, x1 in split_span(0.0, hall_w, 2, 2.3):
        add_room(x0, bot_y, x1, bh, "small")
        doors.append(((x0 + x1) * 0.5, bot_y, 0.9, "h"))
    for x0, x1 in split_span(hall_w, bw, rng.randint(2, 3), 2.5):
        role = "large" if (x1 - x0) >= 4.8 else "regular"
        add_room(x0, corr_y1, x1, bh, role)
        doors.append(((x0 + x1) * 0.5, corr_y1, 0.9, "h"))

    return {
        "bw_m": bw,
        "bh_m": bh,
        "rooms": rooms,
        "doors": doors,
        "route_segs_m": route_segs,
        "exits_m": exits,
        "corridor_orient": "h",
    }


def _assign_names(rng, layout, style, plan_idx):
    """Назначает названия помещениям с гарантированным покрытием всех назначений, БТИ-сокращений и казахских слов."""
    # Целевая ротация по плану: гарантируем, что все 17 назначений + казахские слова + сокращения равномерно встречаются.
    all_purposes = [
        "server", "archive", "museum", "electro", "store_liquid", "boiler",
        "vent", "storeroom", "store_solid", "workshop", "canteen", "shopfloor",
        "ward", "classroom", "hall", "office",
    ]
    focus_purpose = all_purposes[plan_idx % len(all_purposes)]
    focus_pool = [e for e in NAME_ENTRIES if e[1] == focus_purpose]
    focus_used = False

    # В части планов специально включаем казахские названия из шага 5.
    want_kz = (plan_idx % 3 == 0)
    kz_corr = [e for e in NAME_ENTRIES if e[2] == "kz" and e[1] == "corridor"]
    kz_other = [e for e in NAME_ENTRIES if e[2] == "kz" and e[1] != "corridor"]
    kz_other_used = False

    assigned = []
    for rm in layout["rooms"]:
        role = rm["role"]
        # В БТИ примерно в 20% обычных помещений печатаются только номер и площадь.
        if style == "bti" and role in ("regular", "small") and rng.random() < 0.22:
            assigned.append(None)
            continue

        if role in ("corridor_narrow_h", "corridor_narrow_v"):
            if want_kz and kz_corr and rng.random() < 0.7:
                entry = rng.choice(kz_corr)
            elif style == "bti" and rng.random() < 0.45:
                entry = ("Кор.", "corridor", "abbrev")
            else:
                entry = rng.choice(CORRIDOR_NARROW_ENTRIES)
        elif role == "corridor_hall":
            if style == "bti" and rng.random() < 0.45:
                abbrev_halls = [e for e in CORRIDOR_HALL_ENTRIES if e[2] == "abbrev"]
                entry = rng.choice(abbrev_halls)
            else:
                entry = rng.choice(CORRIDOR_HALL_ENTRIES)
        elif role == "narrow_other":
            if want_kz and not kz_other_used and kz_other:
                entry = rng.choice(kz_other)
                kz_other_used = True
            else:
                entry = rng.choice(NARROW_OTHER_ENTRIES)
        else:
            if not focus_used and focus_pool:
                entry = rng.choice(focus_pool)
                focus_used = True
            elif want_kz and not kz_other_used and kz_other and rng.random() < 0.5:
                entry = rng.choice(kz_other)
                kz_other_used = True
            elif rng.random() < 0.18:
                neutrals = [e for e in NAME_ENTRIES if e[2] == "neutral"]
                entry = rng.choice(neutrals)
            elif style == "bti" and rng.random() < 0.30:
                abbrevs = [e for e in ALL_NON_CORRIDOR_ENTRIES if e[2] == "abbrev"]
                entry = rng.choice(abbrevs)
            elif role == "large":
                entry = rng.choice(LARGE_ROOM_ENTRIES)
            elif role == "small":
                entry = rng.choice(SMALL_ROOM_ENTRIES)
            else:
                entry = rng.choice(ALL_NON_CORRIDOR_ENTRIES)
        assigned.append(entry)
    return assigned


def _place_mask_in_box(img_arr, mask, cx, cy, color):
    """Накладывает альфа-маску текста по центру (cx, cy) на numpy RGB массив. Возвращает box [x0, y0, x1, y1]."""
    mw, mh = mask.size
    x0 = int(round(cx - mw * 0.5))
    y0 = int(round(cy - mh * 0.5))
    x1 = x0 + mw
    y1 = y0 + mh
    h, w, _ = img_arr.shape
    if x0 < 0 or y0 < 0 or x1 > w or y1 > h:
        return None
    alpha = np.asarray(mask, dtype=np.float32) / 255.0
    roi = img_arr[y0:y1, x0:x1].astype(np.float32)
    col = np.array(color, dtype=np.float32).reshape(1, 1, 3)
    blended = roi * (1.0 - alpha[:, :, None]) + col * alpha[:, :, None]
    img_arr[y0:y1, x0:x1] = np.clip(np.round(blended), 0, 255).astype(np.uint8)
    return [x0, y0, x1, y1]


def _fit_text_mask(rng, text, max_w, max_h, font_path, target_size, angle, allow_wrap=True):
    """Подбирает размер шрифта в диапазоне [8, 22] и (если нужно) перенос на 2 строки, чтобы текст поместился."""
    # Пробуем варианты: исходная строка и (при необходимости) перенос на 2 строки для горизонтального текста.
    variants = [text]
    if allow_wrap and angle == 0 and " " in text and len(text) >= 10:
        wrapped = _maybe_wrap(text)
        if wrapped != text:
            # Иногда специально переносим двухсловное название на 2 строки.
            if max_w < target_size * len(text) * 0.62 or rng.random() < 0.25:
                variants = [wrapped, text]
            else:
                variants = [text, wrapped]

    sz_start = max(8, min(22, int(round(target_size))))
    for cand in variants:
        for sz in range(sz_start, 7, -1):
            font = synth_fonts.load_font(font_path, sz)
            mask = _render_text_mask(cand, font, multiline_gap=max(3, int(round(sz * 0.25))))
            if mask is None:
                continue
            if angle in (90, 270):
                mask = mask.rotate(angle, expand=True)
            mw, mh = mask.size
            if mw <= max_w and mh <= max_h:
                return mask, sz
    return None, 0


def generate_one(seed, plan_idx):
    """Генерирует один синтетический план. Возвращает (PIL.Image, metadata_dict)."""
    rng = random.Random(seed * 100003 + plan_idx * 9173 + 17)
    style = "bti" if (plan_idx % 2 == 0) else "evac"
    layout = _build_layout(rng, plan_idx)
    bw_m, bh_m = layout["bw_m"], layout["bh_m"]

    # Подбираем исходный масштаб так, чтобы лист был ~750..1280 px по длинной стороне.
    long_m = max(bw_m, bh_m)
    scale = round(rng.uniform(34.0, 50.0), 2)
    if long_m * scale > 1200:
        scale = round(1200.0 / long_m, 2)
    if long_m * scale < 700:
        scale = round(700.0 / long_m, 2)

    # Поля вокруг здания (для заголовка / размерных линий, вне помещений).
    margin_top = rng.randint(58, 90)
    margin_bot = rng.randint(44, 72)
    margin_left = rng.randint(48, 76)
    margin_right = rng.randint(48, 90)

    W = int(round(bw_m * scale)) + margin_left + margin_right
    H = int(round(bh_m * scale)) + margin_top + margin_bot

    bg_val = rng.randint(248, 255) if style == "bti" else rng.randint(246, 255)
    img = Image.new("RGB", (W, H), (bg_val, bg_val, bg_val))
    draw = ImageDraw.Draw(img)

    # Пересчёт координат комнат в пиксели.
    px_rooms = []
    for rm in layout["rooms"]:
        x0m, y0m, x1m, y1m = rm["rect_m"]
        x0 = margin_left + x0m * scale
        y0 = margin_top + y0m * scale
        x1 = margin_left + x1m * scale
        y1 = margin_top + y1m * scale
        poly = [
            [round(x0, 2), round(y0, 2)],
            [round(x1, 2), round(y0, 2)],
            [round(x1, 2), round(y1, 2)],
            [round(x0, 2), round(y1, 2)],
        ]
        area_m2 = round((x1m - x0m) * (y1m - y0m), 1)
        px_rooms.append({
            "id": rm["id"],
            "role": rm["role"],
            "poly": poly,
            "rect": (x0, y0, x1, y1),
            "area": area_m2,
        })

    # Цветные заливки помещений в части планов эвакуации.
    colored_evac = (style == "evac") and (rng.random() < 0.65)
    if colored_evac:
        for pr in px_rooms:
            x0, y0, x1, y1 = pr["rect"]
            if pr["role"].startswith("corridor"):
                fill = (242, 248, 236) if rng.random() < 0.5 else (250, 250, 246)
            else:
                fill = rng.choice(EVAC_PASTELS)
            draw.rectangle([x0, y0, x1, y1], fill=fill)

    # Зелёные линии путей эвакуации (до стен и текста, с аккуратным смещением от центра подписи).
    if style == "evac":
        rcol = rng.choice(EVAC_ROUTE_COLORS)
        rw = rng.randint(2, 4)
        for (axm, aym), (bxm, bym) in layout["route_segs_m"]:
            ax = margin_left + axm * scale
            ay = margin_top + aym * scale
            bx = margin_left + bxm * scale
            by = margin_top + bym * scale
            # Сдвигаем линию слегка к краю коридора, чтобы не перечёркивать надпись вплотную.
            if abs(ay - by) < 1.0:
                ay += scale * 0.42
                by += scale * 0.42
            elif abs(ax - bx) < 1.0:
                ax += scale * 0.42
                bx += scale * 0.42
            draw.line([(ax, ay), (bx, by)], fill=rcol, width=rw)
            # Небольшая стрелка направления на 2/3 пути.
            mx = ax + (bx - ax) * 0.68
            my = ay + (by - ay) * 0.68
            ang = math.atan2(by - ay, bx - ax)
            alen = max(6.0, scale * 0.28)
            p1 = (mx - alen * math.cos(ang - 0.5), my - alen * math.sin(ang - 0.5))
            p2 = (mx - alen * math.cos(ang + 0.5), my - alen * math.sin(ang + 0.5))
            draw.polygon([(mx, my), p1, p2], fill=rcol)

    # Стены помещений.
    if style == "bti":
        inner_w = rng.choice([2, 3])
        outer_w = rng.choice([3, 4, 5])
        wall_col = (rng.randint(10, 35),) * 3
    else:
        inner_w = rng.choice([3, 4, 5])
        outer_w = rng.choice([5, 7, 8])
        wall_col = (rng.randint(15, 45),) * 3

    for pr in px_rooms:
        x0, y0, x1, y1 = pr["rect"]
        draw.rectangle([x0, y0, x1, y1], outline=wall_col, width=inner_w)

    # Наружный контур здания толще.
    bx0, by0 = margin_left, margin_top
    bx1, by1 = margin_left + bw_m * scale, margin_top + bh_m * scale
    draw.rectangle([bx0, by0, bx1, by1], outline=wall_col, width=outer_w)

    # Проёмы дверей (стираем кусок стены, в БТИ рисуем короткий штрих полотна в сторону от центра).
    for dxm, dym, dwm, orient in layout["doors"]:
        dx = margin_left + dxm * scale
        dy = margin_top + dym * scale
        half = dwm * scale * 0.5
        pad = outer_w // 2 + 2
        tick = max(4.0, min(half * 0.55, scale * 0.22))
        if orient == "h":
            draw.rectangle([dx - half, dy - pad, dx + half, dy + pad], fill=(bg_val, bg_val, bg_val))
            if style == "bti":
                draw.line([(dx - half, dy), (dx - half, dy - tick)], fill=wall_col, width=1)
        else:
            draw.rectangle([dx - pad, dy - half, dx + pad, dy + half], fill=(bg_val, bg_val, bg_val))
            if style == "bti":
                draw.line([(dx, dy - half), (dx + tick, dy - half)], fill=wall_col, width=1)

    # Внешний заголовок плана (вне помещений, в разметку labels не попадает).
    title_text = rng.choice(synth_fonts.BTI_TITLES if style == "bti" else synth_fonts.EVAC_TITLES_RU)
    title_font = synth_fonts.load_font(synth_fonts.pick_font_path(rng, "sans_bold"), rng.randint(14, 20))
    draw.text((margin_left, max(8, margin_top // 3 - 4)), title_text, fill=(30, 30, 30), font=title_font)

    # Будем ли уменьшать готовую картинку (считаем заранее, чтобы шрифт остался в пределах 8..22 px).
    do_downscale = rng.random() < 0.35
    down_factor = round(rng.uniform(0.72, 0.90), 3) if do_downscale else 1.0

    # Подбор базового размера шрифта (в конечных пикселях 8..22).
    plan_font_final = rng.uniform(9.5, 20.5)
    plan_font_raw = plan_font_final / down_factor

    assigned = _assign_names(rng, layout, style, plan_idx)
    img_arr = np.asarray(img).copy()
    ink_col = (rng.randint(10, 40),) * 3
    wall_margin = max(outer_w, inner_w) + 5

    labels_out = []
    rooms_out = []

    for idx, pr in enumerate(px_rooms):
        entry = assigned[idx]
        x0, y0, x1, y1 = pr["rect"]
        ix0, iy0 = x0 + wall_margin, y0 + wall_margin
        ix1, iy1 = x1 - wall_margin, y1 - wall_margin
        rw_px = max(1.0, ix1 - ix0)
        rh_px = max(1.0, iy1 - iy0)
        cx = (ix0 + ix1) * 0.5
        cy = (iy0 + iy1) * 0.5

        room_purpose = None
        room_labels = []

        # Определяем угол для названия: в вертикальных узких коридорах пишем вдоль коридора (90 или 270),
        # так примерно половина узких коридоров оказывается повёрнутой на 90 градусов.
        name_angle = 0
        if pr["role"] == "corridor_narrow_v":
            name_angle = 90 if rng.random() < 0.55 else 270
        elif pr["role"] == "narrow_other" and rh_px > rw_px * 1.6:
            name_angle = 90 if rng.random() < 0.5 else 270
        elif style == "evac" and pr["role"] == "corridor_narrow_h":
            name_angle = 0

        if style == "evac":
            # Только названия.
            if entry is not None:
                text, purpose, _tag = entry
                fpath = _pick_font_path(rng, text, style)
                mask, _sz = _fit_text_mask(
                    rng, text, rw_px - 2, rh_px - 2, fpath, plan_font_raw, name_angle,
                    allow_wrap=(name_angle == 0)
                )
                if mask is not None:
                    # В коридоре чуть смещаем от зелёной линии, чтобы не наехать на неё.
                    ty = cy - min(rh_px * 0.14, 10.0) if pr["role"] == "corridor_narrow_h" else cy
                    tx = cx - min(rw_px * 0.14, 10.0) if pr["role"] == "corridor_narrow_v" else cx
                    # Проверяем, чтобы при смещении текст остался строго внутри.
                    mw, mh = mask.size
                    if tx - mw * 0.5 < ix0 or tx + mw * 0.5 > ix1:
                        tx = cx
                    if ty - mh * 0.5 < iy0 or ty + mh * 0.5 > iy1:
                        ty = cy
                    box = _place_mask_in_box(img_arr, mask, tx, ty, ink_col)
                    if box is not None and box_inside_poly(pr["poly"], box, margin=0.5):
                        room_labels.append({
                            "roomId": pr["id"],
                            "text": text,
                            "kind": "name",
                            "angle": name_angle,
                            "box": box,
                        })
                        room_purpose = purpose
        else:
            # Стиль БТИ: номер, название (если есть) и площадь.
            num_text = str(pr["id"])
            area_text = _format_bti_area(rng, pr["area"])
            num_fpath = _pick_font_path(rng, num_text, style)
            area_fpath = _pick_font_path(rng, area_text, style)

            # Целевой размер шрифта для номера и площади.
            num_sz = max(8.0, min(20.0, plan_font_raw * 0.88))
            area_sz = max(8.5, min(21.0, plan_font_raw * 0.95))

            if name_angle in (90, 270) and entry is not None:
                # Узкое вертикальное помещение: номер сверху, повёрнутое название в середине, площадь снизу.
                text, purpose, _tag = entry
                name_fpath = _pick_font_path(rng, text, style)
                gap = max(6, int(round(plan_font_raw * 0.45)))

                num_mask, _ = _fit_text_mask(rng, num_text, rw_px - 2, rh_px * 0.18, num_fpath, num_sz, 0, False)
                area_mask, _ = _fit_text_mask(rng, area_text, rw_px - 2, rh_px * 0.18, area_fpath, area_sz, 0, False)
                used_h = (num_mask.size[1] + gap if num_mask else 0) + (area_mask.size[1] + gap if area_mask else 0)
                avail_name_h = max(12.0, rh_px - used_h - 4)
                name_mask, _ = _fit_text_mask(rng, text, rw_px - 2, avail_name_h, name_fpath, plan_font_raw, name_angle, False)

                items = []
                if num_mask is not None:
                    items.append(("number", num_text, 0, num_mask, None))
                if name_mask is not None:
                    items.append(("name", text, name_angle, name_mask, purpose))
                if area_mask is not None:
                    items.append(("area", area_text, 0, area_mask, None))

                total_h = sum(it[3].size[1] for it in items) + gap * max(0, len(items) - 1)
                cur_y = cy - total_h * 0.5
                for kind, ltxt, ang, mk, purp in items:
                    mh = mk.size[1]
                    box = _place_mask_in_box(img_arr, mk, cx, cur_y + mh * 0.5, ink_col)
                    if box is not None and box_inside_poly(pr["poly"], box, margin=0.5):
                        room_labels.append({
                            "roomId": pr["id"],
                            "text": ltxt,
                            "kind": kind,
                            "angle": ang,
                            "box": box,
                        })
                        if kind == "name":
                            room_purpose = purp
                    cur_y += mh + gap
            else:
                # Горизонтальная компоновка: номер, (название), площадь.
                # В ~12% широких комнат БТИ название и площадь ставим на одной строке (проверка разбора).
                same_line = (
                    entry is not None
                    and rw_px >= 145
                    and len(entry[0]) <= 12
                    and rng.random() < 0.14
                )
                gap_y = max(5, int(round(plan_font_raw * 0.42)))

                num_mask, _ = _fit_text_mask(rng, num_text, rw_px - 2, rh_px * 0.28, num_fpath, num_sz, 0, False)
                area_mask, _ = _fit_text_mask(rng, area_text, rw_px - 2, rh_px * 0.30, area_fpath, area_sz, 0, False)

                name_mask = None
                name_text = None
                name_purpose = None
                if entry is not None:
                    name_text, name_purpose, _tag = entry
                    name_fpath = _pick_font_path(rng, name_text, style)
                    if same_line and area_mask is not None:
                        gap_x = max(6, int(round(plan_font_raw * 0.5)))
                        max_nw = rw_px - area_mask.size[0] - gap_x - 4
                        if max_nw >= 24:
                            name_mask, _ = _fit_text_mask(
                                rng, name_text, max_nw, rh_px * 0.38, name_fpath, plan_font_raw, 0, False
                            )
                        if name_mask is None:
                            same_line = False
                    if not same_line:
                        used_h = (num_mask.size[1] + gap_y if num_mask else 0) + (area_mask.size[1] + gap_y if area_mask else 0)
                        avail_h = max(10.0, rh_px - used_h - 4)
                        name_mask, _ = _fit_text_mask(
                            rng, name_text, rw_px - 2, avail_h, name_fpath, plan_font_raw, 0, True
                        )

                if same_line and name_mask is not None and area_mask is not None:
                    gap_x = max(6, int(round(plan_font_raw * 0.5)))
                    row_w = name_mask.size[0] + gap_x + area_mask.size[0]
                    row_h = max(name_mask.size[1], area_mask.size[1])
                    tot_h = row_h + (num_mask.size[1] + gap_y if num_mask else 0)
                    cur_y = cy - tot_h * 0.5
                    if num_mask is not None:
                        nh = num_mask.size[1]
                        box = _place_mask_in_box(img_arr, num_mask, cx, cur_y + nh * 0.5, ink_col)
                        if box is not None and box_inside_poly(pr["poly"], box, margin=0.5):
                            room_labels.append({"roomId": pr["id"], "text": num_text, "kind": "number", "angle": 0, "box": box})
                        cur_y += nh + gap_y
                    row_cy = cur_y + row_h * 0.5
                    rx0 = cx - row_w * 0.5
                    nb = _place_mask_in_box(img_arr, name_mask, rx0 + name_mask.size[0] * 0.5, row_cy, ink_col)
                    ab = _place_mask_in_box(img_arr, area_mask, rx0 + name_mask.size[0] + gap_x + area_mask.size[0] * 0.5, row_cy, ink_col)
                    if nb is not None and box_inside_poly(pr["poly"], nb, margin=0.5):
                        room_labels.append({"roomId": pr["id"], "text": name_text, "kind": "name", "angle": 0, "box": nb})
                        room_purpose = name_purpose
                    if ab is not None and box_inside_poly(pr["poly"], ab, margin=0.5):
                        room_labels.append({"roomId": pr["id"], "text": area_text, "kind": "area", "angle": 0, "box": ab})
                else:
                    items = []
                    if num_mask is not None:
                        items.append(("number", num_text, num_mask, None))
                    if name_mask is not None:
                        items.append(("name", name_text, name_mask, name_purpose))
                    if area_mask is not None:
                        items.append(("area", area_text, area_mask, None))

                    # Если стек не влезает по высоте, пробуем чуть уменьшить межстрочный зазор или убрать номер.
                    total_h = sum(it[2].size[1] for it in items) + gap_y * max(0, len(items) - 1)
                    if total_h > rh_px - 2 and len(items) == 3:
                        gap_y = max(3, int((rh_px - 2 - sum(it[2].size[1] for it in items)) / 2))
                        total_h = sum(it[2].size[1] for it in items) + gap_y * 2
                    if total_h > rh_px - 2 and len(items) == 3:
                        items = [it for it in items if it[0] != "number"]
                        gap_y = max(3, gap_y)
                        total_h = sum(it[2].size[1] for it in items) + gap_y * max(0, len(items) - 1)

                    cur_y = cy - total_h * 0.5
                    for kind, ltxt, mk, purp in items:
                        mh = mk.size[1]
                        box = _place_mask_in_box(img_arr, mk, cx, cur_y + mh * 0.5, ink_col)
                        if box is not None and box_inside_poly(pr["poly"], box, margin=0.5):
                            room_labels.append({
                                "roomId": pr["id"],
                                "text": ltxt,
                                "kind": kind,
                                "angle": 0,
                                "box": box,
                            })
                            if kind == "name":
                                room_purpose = purp
                        cur_y += mh + gap_y

        labels_out.extend(room_labels)
        rooms_out.append({
            "id": pr["id"],
            "poly": pr["poly"],
            "area": pr["area"],
            "purpose": room_purpose,
        })

    out_img = Image.fromarray(img_arr, mode="RGB")

    # Искажения: масштабирование, лёгкое размытие, сжатие JPEG.
    if down_factor < 1.0:
        nw = max(64, int(round(W * down_factor)))
        nh = max(64, int(round(H * down_factor)))
        sx = nw / float(W)
        sy = nh / float(H)
        out_img = out_img.resize((nw, nh), Image.Resampling.LANCZOS)
        W, H = nw, nh
        scale = round(scale * math.sqrt(sx * sy), 3)
        for rm in rooms_out:
            rm["poly"] = [[round(p[0] * sx, 2), round(p[1] * sy, 2)] for p in rm["poly"]]
        for lb in labels_out:
            b = lb["box"]
            lb["box"] = [
                round(b[0] * sx, 2),
                round(b[1] * sy, 2),
                round(b[2] * sx, 2),
                round(b[3] * sy, 2),
            ]

    if rng.random() < 0.25:
        out_img = out_img.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.35, 0.75)))

    if rng.random() < 0.30:
        buf = io.BytesIO()
        out_img.save(buf, format="JPEG", quality=rng.randint(58, 84))
        buf.seek(0)
        out_img = Image.open(buf).convert("RGB")

    plan_id = f"{plan_idx + 1:03d}"
    meta = {
        "id": plan_id,
        "style": style,
        "w": W,
        "h": H,
        "scale": scale,
        "rooms": rooms_out,
        "labels": labels_out,
    }
    return out_img, meta


def generate_dataset(count, seed, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    metas = []
    for idx in range(count):
        img, meta = generate_one(seed, idx)
        stem = meta["id"]
        img.save(os.path.join(out_dir, f"{stem}.png"), format="PNG")
        with open(os.path.join(out_dir, f"{stem}.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        metas.append(meta)
    return metas


def main(argv=None):
    ap = argparse.ArgumentParser(description="Синтетические планы с текстом для проверки OCR.")
    ap.add_argument("--count", type=int, default=60, help="Количество планов")
    ap.add_argument("--seed", type=int, default=1, help="Начальное зерно ГСЧ")
    ap.add_argument("--out", type=str, default="bench/vision/ocr-synth", help="Папка вывода")
    args = ap.parse_args(argv)
    metas = generate_dataset(args.count, args.seed, args.out)
    n_rooms = sum(len(m["rooms"]) for m in metas)
    n_labels = sum(len(m["labels"]) for m in metas)
    n_rot = sum(1 for m in metas for lb in m["labels"] if lb["angle"] in (90, 270))
    print(f"Готово: {len(metas)} планов, {n_rooms} помещений, {n_labels} надписей (повёрнутых: {n_rot}) -> {args.out}")


if __name__ == "__main__":
    main()
