# Загрузка системных шрифтов Windows (кириллица, казахский, латиница) и словари подписей.

import os
from functools import lru_cache
from PIL import ImageFont

FONT_DIR = "C:/Windows/Fonts"

# Группы шрифтов, проверенные на поддержку кириллицы и казахских букв.
FONT_GROUPS = {
    "sans": [
        "arial.ttf", "calibri.ttf", "tahoma.ttf", "verdana.ttf",
        "segoeui.ttf", "trebuc.ttf", "bahnschrift.ttf",
    ],
    "sans_bold": [
        "arialbd.ttf", "calibrib.ttf", "tahomabd.ttf", "verdanab.ttf",
        "segoeuib.ttf", "trebucbd.ttf",
    ],
    "serif": [
        "times.ttf", "georgia.ttf", "pala.ttf",
    ],
    "serif_bold": [
        "timesbd.ttf", "arialbd.ttf",
    ],
    "mono": [
        "consola.ttf", "cour.ttf", "consolab.ttf", "courbd.ttf",
    ],
    "hand": [
        "segoesc.ttf", "segoepr.ttf", "comic.ttf", "ariali.ttf", "palai.ttf",
    ],
    "kz_sans": [
        "arial.ttf", "calibri.ttf", "tahoma.ttf", "verdana.ttf",
        "segoeui.ttf", "bahnschrift.ttf",
    ],
    "kz_bold": [
        "arialbd.ttf", "calibrib.ttf", "tahomabd.ttf", "verdanab.ttf",
        "segoeuib.ttf",
    ],
}

_AVAILABLE_CACHE = None


def _discover_fonts():
    global _AVAILABLE_CACHE
    if _AVAILABLE_CACHE is not None:
        return _AVAILABLE_CACHE
    existing = {}
    if os.path.isdir(FONT_DIR):
        for name in os.listdir(FONT_DIR):
            low = name.lower()
            if low.endswith(".ttf"):
                existing[low] = os.path.join(FONT_DIR, name)
    groups = {}
    all_paths = []
    for group, names in FONT_GROUPS.items():
        found = [existing[n.lower()] for n in names if n.lower() in existing]
        groups[group] = found
        for p in found:
            if p not in all_paths:
                all_paths.append(p)
    fallback = existing.get("arial.ttf") or (all_paths[0] if all_paths else None)
    for group in list(groups.keys()):
        if not groups[group] and fallback:
            groups[group] = [fallback]
    _AVAILABLE_CACHE = groups
    return groups


@lru_cache(maxsize=512)
def load_font(path, size):
    sz = max(6, int(round(size)))
    if path and os.path.exists(path):
        try:
            return ImageFont.truetype(path, sz)
        except OSError:
            pass
    return ImageFont.load_default()


def pick_font_path(rng, group="sans"):
    groups = _discover_fonts()
    pool = groups.get(group) or groups.get("sans") or []
    if not pool:
        return None
    return pool[rng.randrange(len(pool))]


def get_font(rng, group, size):
    return load_font(pick_font_path(rng, group), size)


# Словари названий помещений (русский, казахский, немного латиницы).
ROOM_NAMES_RU = {
    "office": [
        "Кабинет", "Офис", "Приёмная", "Бухгалтерия", "Директор",
        "Переговорная", "Учебный класс", "Аудитория", "Лаборатория",
        "Методкабинет", "Ординаторская", "Отдел кадров", "Касса",
        "Диспетчерская", "Учительская", "Палата", "Комната", "Спальня",
        "Гостиная", "Мастерская", "Редакция", "Библиотека",
    ],
    "corridor": [
        "Коридор", "Холл", "Галерея", "Проход", "Рекреация",
    ],
    "lobby": [
        "Вестибюль", "Фойе", "Тамбур", "Входная группа", "Ресепшн", "Прихожая",
    ],
    "hall": [
        "Актовый зал", "Зрительный зал", "Торговый зал", "Спортзал",
        "Конференц-зал", "Выставочный зал", "Зал ожидания", "Читальный зал",
        "Столовая", "Операционный зал", "Цех", "Манеж", "Павильон",
    ],
    "stair": [
        "ЛК", "ЛК-1", "ЛК-2", "Лестничная клетка", "Лестница",
    ],
    "toilet": [
        "Санузел", "С/У", "Туалет", "Муж. т.", "Жен. т.", "Умывальная", "Душевая",
    ],
    "cubicle": [
        "С/У", "WC", "",
    ],
    "lift": [
        "Лифт", "Л", "ЛШ", "Лифтовая",
    ],
    "storage": [
        "Склад", "Кладовая", "Архив", "Серверная", "Электрощитовая",
        "Щитовая", "Венткамера", "Подсобка", "Гардероб", "Кухня",
        "Посудомойка", "Теплоузел", "Инвентарная", "Котельная",
    ],
}

ROOM_NAMES_KZ = {
    "office": [
        "Кеңсе", "Кабинет", "Сынып", "Бөлме", "Қабылдау бөлмесі",
        "Бухгалтерия", "Зертхана", "Кітапхана", "Оқу сыныбы", "Директор",
    ],
    "corridor": ["Дәліз", "Холл", "Өткел"],
    "lobby": ["Кіреберіс", "Фойе", "Тамбур"],
    "hall": ["Мәжіліс залы", "Спорт залы", "Сауда залы", "Күту залы", "Асхана"],
    "stair": ["Баспалдақ", "БК", "БК-1"],
    "toilet": ["Дәретхана", "С/Т", "Жуынатын бөлме"],
    "cubicle": ["С/Т", ""],
    "lift": ["Лифт", "Л"],
    "storage": ["Қойма", "Мұрағат", "Асхана", "Электр қалқаны", "Гардероб"],
}

ROOM_NAMES_LAT = {
    "office": ["Office", "Room", "Class", "Lab", "Studio", "Apt", "Bedroom", "Living"],
    "corridor": ["Corridor", "Hallway", "Passage", "Gallery"],
    "lobby": ["Lobby", "Foyer", "Entrance", "Reception"],
    "hall": ["Main Hall", "Auditorium", "Gym", "Concourse", "Cafeteria", "Showroom"],
    "stair": ["Stairs", "ST-1", "ST-2"],
    "toilet": ["WC", "Restroom", "Bath"],
    "cubicle": ["WC", ""],
    "lift": ["Lift", "Elev", "E.V."],
    "storage": ["Storage", "Kitchen", "Utility", "Archive", "Mech."],
}

EVAC_TITLES_RU = [
    "ПЛАН ЭВАКУАЦИИ",
    "ПЛАН ЭВАКУАЦИИ ПРИ ПОЖАРЕ",
    "СХЕМА ЭВАКУАЦИИ ЛЮДЕЙ",
    "ПЛАН ЭВАКУАЦИИ ПОМЕЩЕНИЙ",
]

EVAC_TITLES_KZ = [
    "ЭВАКУАЦИЯ ЖОСПАРЫ",
    "ӨРТ КЕЗІНДЕГІ ЭВАКУАЦИЯ ЖОСПАРЫ",
    "ПЛАН ЭВАКУАЦИИ / ЭВАКУАЦИЯ ЖОСПАРЫ",
]

EVAC_SUBTITLES_RU = [
    "людей и материальных ценностей в случае пожара",
    "персонала и посетителей при возникновении пожара",
    "Бизнес-центр «Сарыарка», г. Астана, пр. Достык, 18",
    "Средняя школа № 42, г. Алматы, ул. Абая, 105",
    "Поликлиника № 7, г. Караганда, пр. Бухар Жырау, 54",
    "Торговый дом «Алатау», г. Шымкент, пр. Тауке хана, 32",
    "Административное здание, г. Актобе, ул. Абилкайыр хана, 24",
    "Гостиница «Казахстан», г. Павлодар, ул. Сатпаева, 61",
    "Культурно-досуговый центр, г. Костанай, ул. Аль-Фараби, 88",
]

FLOOR_LABELS_RU = [
    "1 ЭТАЖ", "2 ЭТАЖ", "3 ЭТАЖ", "4 ЭТАЖ", "5 ЭТАЖ",
    "1 этаж", "2 этаж", "3 этаж", "ЦОКОЛЬНЫЙ ЭТАЖ", "ПОДВАЛ",
]

FLOOR_LABELS_KZ = [
    "1 ҚАБАТ", "2 ҚАБАТ", "3 ҚАБАТ", "1 ЭТАЖ / 1 ҚАБАТ", "2 ЭТАЖ / 2 ҚАБАТ",
]

LEGEND_ITEMS_RU = [
    ("exit", "Эвакуационный выход"),
    ("arrow", "Основной путь эвакуации"),
    ("dash_arrow", "Запасный путь эвакуации"),
    ("ext", "Огнетушитель"),
    ("hydrant", "Пожарный кран (ПК)"),
    ("button", "Кнопка пожарной автоматики"),
    ("phone", "Телефон связи с пожарной охраной"),
    ("elec", "Электрощит"),
    ("here", "Вы находитесь здесь"),
    ("aid", "Аптечка первой помощи"),
]

LEGEND_ITEMS_KZ = [
    ("exit", "Эвакуациялық шығу"),
    ("arrow", "Эвакуация бағыты"),
    ("ext", "Өрт сөндіргіш"),
    ("hydrant", "Өрт краны (ӨК)"),
    ("button", "Өрт дабылы түймесі"),
    ("phone", "Телефон"),
    ("elec", "Электр қалқаны"),
    ("here", "Сіз осында тұрсыз"),
]

ACTION_BLOCKS_RU = [
    (
        "ДЕЙСТВИЯ ПРИ ПОЖАРЕ",
        [
            "1. Сообщить по телефону 101 или 112:",
            "   адрес объекта, место пожара, ФИО.",
            "2. Включить систему оповещения,",
            "   вывести людей по путям эвакуации.",
            "3. Приступить к тушению первичными",
            "   средствами (огнетушитель, ПК).",
            "4. Отключить электроэнергию при",
            "   необходимости. Встретить пожарных.",
        ],
    ),
    (
        "ИНСТРУКЦИЯ",
        [
            "При обнаружении пожара или задымления:",
            "- немедленно позвонить 101 / 112;",
            "- оповестить руководителя и охрану;",
            "- организовать эвакуацию по знакам;",
            "- не пользоваться лифтами;",
            "- использовать огнетушители и ПК;",
            "- проверить отсутствие людей в залах.",
        ],
    ),
]

BTI_TITLES = [
    "ПОЭТАЖНЫЙ ПЛАН",
    "ПЛАН 1-ГО ЭТАЖА",
    "ПЛАН 2-ГО ЭТАЖА",
    "ПЛАН ТИПОВОГО ЭТАЖА",
    "ЭКСПЛИКАЦИЯ ПОМЕЩЕНИЙ",
    "ПЛАН ПОДВАЛА",
    "ТЕХНИЧЕСКИЙ ПАСПОРТ. 1 ЭТАЖ",
]

CAD_NOTES = [
    "ПРИМЕЧАНИЯ:",
    "1. Размеры указаны в миллиметрах.",
    "2. Отметка 0.000 соответствует уровню пола 1 этажа.",
    "3. Перегородки выполнить из ГКЛ 100 мм.",
    "4. Двери эвакуационных выходов открывать по ходу движения.",
    "5. Огнестойкость стен REI 45, дверей EI 30.",
]

COLORED_ZONE_LABELS = [
    "Административные",
    "Коридоры и холлы",
    "Залы и переговорные",
    "Санитарные узлы",
    "Подсобные помещения",
    "Лестничные клетки",
    "Технические зоны",
]

STREETS_RU = [
    "ул. Достык", "пр. Абая", "ул. Сатпаева", "пр. Республики",
    "ул. Кабанбай батыра", "ул. Гоголя", "пр. Назарбаева", "ул. Мира",
]


def pick_room_name(rng, room_kind, lang="ru"):
    if lang == "kz":
        table = ROOM_NAMES_KZ
    elif lang == "lat":
        table = ROOM_NAMES_LAT
    else:
        table = ROOM_NAMES_RU
    pool = table.get(room_kind) or table["office"]
    return pool[rng.randrange(len(pool))]


def format_area(rng, area_m2, lang="ru"):
    if area_m2 >= 100:
        s = f"{area_m2:.0f}"
    else:
        s = f"{area_m2:.1f}"
    if lang != "lat" or rng.random() < 0.7:
        s = s.replace(".", ",")
    style = rng.randrange(4)
    if style == 0:
        return s
    if style == 1:
        return f"{s} м²" if lang != "lat" else f"{s} m²"
    if style == 2:
        return f"S={s}"
    return f"{s} кв.м" if lang != "lat" else f"{s} qm"
