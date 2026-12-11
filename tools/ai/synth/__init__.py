# Генератор синтетических планов этажей с попиксельной разметкой для обучения нейросети.

VERSION = "6.0.0"

CLASSES = ("outside", "wall", "opening", "room")

KINDS = ("evacuation", "bti", "colored", "cad", "scan", "photo", "sketch")

# Доли видов в наборе по умолчанию (сумма = 1.0).
DEFAULT_KIND_WEIGHTS = {
    "evacuation": 0.30,
    "bti": 0.20,
    "colored": 0.15,
    "cad": 0.10,
    "scan": 0.10,
    "photo": 0.10,
    "sketch": 0.05,
}

# Доля примеров evacuation, bti и colored, получающих фото-искажения.
DEFAULT_PHOTO_RATE = 0.40
