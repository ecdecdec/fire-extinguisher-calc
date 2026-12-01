# Генерация HTML-превью набора данных: 48 случайных примеров с наложением разметки.

import argparse
import base64
import colorsys
import html
import io
import json
import os
import random
import sys
import numpy as np
from PIL import Image

from . import gen, labels


def _room_pastel_palette(n_rooms, seed):
    """Генерирует n_rooms светлых различимых цветов (по одному на связное помещение)."""
    rng = random.Random(seed)
    base_h = rng.random()
    cols = np.zeros((n_rooms + 1, 3), dtype=np.float32)
    for cid in range(1, n_rooms + 1):
        h = (base_h + cid * 0.61803398875) % 1.0
        s = rng.uniform(0.38, 0.62)
        v = rng.uniform(0.88, 0.99)
        r, g, b = colorsys.hsv_to_rgb(h, s, v)
        cols[cid] = [r * 255.0, g * 255.0, b * 255.0]
    return cols


def make_label_overlay(rgb_img, label_u8, seed=0):
    """Строит наложение разметки: 0 прозрачный, 1 черный, 2 оранжевый, 3 свой светлый цвет на комнату."""
    base = np.asarray(rgb_img, dtype=np.float32)
    out = base.copy()

    # Класс 3: каждая связная комната получает свой случайный светлый цвет.
    comp_map, n_rooms = labels.connected_components_class3(label_u8, connectivity=8)
    if n_rooms > 0:
        pal = _room_pastel_palette(n_rooms, seed)
        m3 = comp_map > 0
        room_rgb = pal[comp_map[m3]]
        out[m3] = base[m3] * 0.45 + room_rgb * 0.55

    # Класс 1 (стена): черный.
    m1 = (label_u8 == 1)
    if np.any(m1):
        out[m1] = base[m1] * 0.12

    # Класс 2 (проем/дверь): оранжевый.
    m2 = (label_u8 == 2)
    if np.any(m2):
        orange = np.array([255.0, 140.0, 0.0], dtype=np.float32)
        out[m2] = base[m2] * 0.15 + orange * 0.85

    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB"), n_rooms


def _img_to_data_uri(pil_img, fmt="JPEG", quality=86):
    buf = io.BytesIO()
    if fmt == "PNG":
        pil_img.save(buf, format="PNG")
        mime = "image/png"
    else:
        pil_img.save(buf, format="JPEG", quality=quality)
        mime = "image/jpeg"
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def _collect_samples(set_dir):
    found = []
    for split in ("train", "val"):
        sdir = os.path.join(set_dir, split)
        if not os.path.isdir(sdir):
            continue
        for name in sorted(os.listdir(sdir)):
            if name.endswith(".json") and name != "index.json":
                stem = name[:-5]
                jpg_p = os.path.join(sdir, f"{stem}.jpg")
                png_p = os.path.join(sdir, f"{stem}.png")
                js_p = os.path.join(sdir, name)
                if os.path.exists(jpg_p) and os.path.exists(png_p):
                    found.append((split, stem, jpg_p, png_p, js_p))
    return found


def build_preview(set_dir, count=48, seed=42, contact_sheet_path=None):
    """Создает <set_dir>/preview.html с count случайными примерами и наложением разметки."""
    all_items = _collect_samples(set_dir)
    if not all_items:
        raise FileNotFoundError(f"В папке {set_dir} не найдены примеры train/val")

    rng = random.Random(seed)
    n_pick = min(count, len(all_items))
    picked = rng.sample(all_items, n_pick)

    cards_html = []
    sheet_pairs = []

    for idx, (split, stem, jpg_p, png_p, js_p) in enumerate(picked):
        with open(js_p, encoding="utf-8") as f:
            meta = json.load(f)
        with Image.open(jpg_p) as im_j, Image.open(png_p) as im_p:
            rgb = im_j.convert("RGB")
            lbl = np.asarray(im_p, dtype=np.uint8)

        overlay, n_comp = make_label_overlay(rgb, lbl, seed=meta.get("seed", idx))
        if contact_sheet_path and len(sheet_pairs) < 24:
            sheet_pairs.append((rgb.copy(), overlay.copy(), meta))

        rel_jpg = f"{split}/{stem}.jpg"
        ov_uri = _img_to_data_uri(overlay, fmt="JPEG", quality=88)

        kind = meta.get("kind", "?")
        tags = meta.get("tags", [])
        px_per_m = meta.get("pxPerM", 0)
        n_rooms = len(meta.get("rooms", []))
        tags_str = ", ".join(tags)
        is_photo = (kind == "photo") or ("photo" in tags)
        filter_key = f"{kind} {'photo' if is_photo else 'flat'}"

        card = f"""
        <div class="card" data-kind="{html.escape(kind)}" data-filter="{html.escape(filter_key)}">
          <div class="meta">
            <strong>{html.escape(split)}/{html.escape(stem)}</strong>
            <span class="badge kind-{html.escape(kind)}">{html.escape(kind)}</span>
            {'<span class="badge photo-tag">photo</span>' if is_photo and kind != 'photo' else ''}
            <span class="info">{rgb.width}x{rgb.height} | {px_per_m:.1f} px/m | {n_rooms} комн.</span>
          </div>
          <div class="imgs">
            <img src="{html.escape(rel_jpg)}" alt="plan" loading="lazy">
            <img src="{ov_uri}" alt="overlay" loading="lazy">
          </div>
          <div class="tags">{html.escape(tags_str)}</div>
        </div>
        """
        cards_html.append(card)

    # Опционально сохраняем компактный лист контактов PNG/JPG для быстрой проверки.
    if contact_sheet_path and sheet_pairs:
        cell = 320
        cols = 4
        rows = (len(sheet_pairs) + cols - 1) // cols
        cs_rgb = Image.new("RGB", (cols * cell, rows * cell), (32, 32, 32))
        cs_ov = Image.new("RGB", (cols * cell, rows * cell), (32, 32, 32))
        for i, (im_r, im_o, _) in enumerate(sheet_pairs):
            rr, cc = divmod(i, cols)
            sc = min((cell - 8) / im_r.width, (cell - 8) / im_r.height)
            nw, nh = max(1, int(im_r.width * sc)), max(1, int(im_r.height * sc))
            r_sm = im_r.resize((nw, nh), Image.Resampling.LANCZOS)
            o_sm = im_o.resize((nw, nh), Image.Resampling.LANCZOS)
            ox = cc * cell + (cell - nw) // 2
            oy = rr * cell + (cell - nh) // 2
            cs_rgb.paste(r_sm, (ox, oy))
            cs_ov.paste(o_sm, (ox, oy))
        base_cs, ext_cs = os.path.splitext(contact_sheet_path)
        cs_rgb.save(contact_sheet_path, quality=90)
        cs_ov.save(f"{base_cs}_overlay{ext_cs or '.jpg'}", quality=90)

    # Подгружаем сводку index.json, если есть.
    summary_line = f"{len(all_items)} примеров в наборе, показано {n_pick}"
    idx_file = os.path.join(set_dir, "index.json")
    if os.path.exists(idx_file):
        with open(idx_file, encoding="utf-8") as f:
            sdata = json.load(f)
        summary_line = (
            f"Набор: {sdata.get('setName', os.path.basename(set_dir))} | "
            f"Всего: {sdata.get('totalCount', len(all_items))} | "
            f"Скорость: {sdata.get('samplesPerSec', '?')} прим/с | "
            f"Размер: {sdata.get('diskMB', '?')} МБ | Показано: {n_pick}"
        )

    page = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Превью синтетического набора планов</title>
<style>
  body {{ font-family: Segoe UI, Arial, sans-serif; margin: 16px; background: #1c1e22; color: #e8eaed; }}
  h1 {{ font-size: 20px; margin: 0 0 6px 0; }}
  .summary {{ font-size: 13px; color: #b0b6be; margin-bottom: 12px; }}
  .legend {{ font-size: 12px; margin-bottom: 14px; display: flex; gap: 14px; flex-wrap: wrap; align-items: center; }}
  .sw {{ display: inline-block; width: 12px; height: 12px; border: 1px solid #888; vertical-align: middle; margin-right: 4px; }}
  .filters {{ margin-bottom: 14px; display: flex; gap: 6px; flex-wrap: wrap; }}
  .filters button {{ background: #2c313a; color: #e8eaed; border: 1px solid #444b57; padding: 4px 10px; border-radius: 4px; cursor: pointer; font-size: 12px; }}
  .filters button.active {{ background: #2b6cb0; border-color: #63b3ed; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(560px, 1fr)); gap: 14px; }}
  .card {{ background: #262a30; border: 1px solid #383e47; border-radius: 6px; padding: 10px; }}
  .meta {{ display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; margin-bottom: 8px; }}
  .badge {{ padding: 2px 7px; border-radius: 3px; font-weight: 600; font-size: 11px; background: #3b4252; }}
  .kind-evacuation {{ background: #276749; }}
  .kind-bti {{ background: #2b6cb0; }}
  .kind-colored {{ background: #805ad5; }}
  .kind-cad {{ background: #2c7a7b; }}
  .kind-scan {{ background: #975a16; }}
  .kind-photo {{ background: #9b2c2c; }}
  .kind-sketch {{ background: #744210; }}
  .photo-tag {{ background: #b83280; }}
  .info {{ color: #a0aec0; margin-left: auto; }}
  .imgs {{ display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: center; justify-items: center; background: #141619; padding: 6px; border-radius: 4px; }}
  .imgs img {{ max-width: 100%; max-height: 320px; object-fit: contain; display: block; }}
  .tags {{ margin-top: 6px; font-size: 11px; color: #9aa5b1; word-break: break-word; }}
</style>
</head>
<body>
  <h1>Превью синтетических планов этажей</h1>
  <div class="summary">{html.escape(summary_line)}</div>
  <div class="legend">
    <span><span class="sw" style="background:transparent"></span>0: фон (прозрачный)</span>
    <span><span class="sw" style="background:#000"></span>1: стена (черный)</span>
    <span><span class="sw" style="background:#ff8c00"></span>2: проем/дверь (оранжевый)</span>
    <span><span class="sw" style="background:#90cdf4"></span>3: помещение (свой светлый цвет на каждую комнату)</span>
  </div>
  <div class="filters">
    <button class="active" onclick="filterKind('all', this)">Все ({n_pick})</button>
    <button onclick="filterKind('evacuation', this)">evacuation</button>
    <button onclick="filterKind('bti', this)">bti</button>
    <button onclick="filterKind('colored', this)">colored</button>
    <button onclick="filterKind('cad', this)">cad</button>
    <button onclick="filterKind('scan', this)">scan</button>
    <button onclick="filterKind('photo', this)">photo</button>
    <button onclick="filterKind('sketch', this)">sketch</button>
  </div>
  <div class="grid">
    {''.join(cards_html)}
  </div>
  <script>
    function filterKind(k, btn) {{
      var btns = document.querySelectorAll('.filters button');
      for (var i = 0; i < btns.length; i++) btns[i].classList.remove('active');
      btn.classList.add('active');
      var cards = document.querySelectorAll('.card');
      for (var i = 0; i < cards.length; i++) {{
        var c = cards[i];
        var ok = (k === 'all') || (c.getAttribute('data-kind') === k) || (k === 'photo' && c.getAttribute('data-filter').indexOf('photo') >= 0);
        c.style.display = ok ? '' : 'none';
      }}
    }}
  </script>
</body>
</html>
"""
    out_html = os.path.join(set_dir, "preview.html")
    with open(out_html, "w", encoding="utf-8") as f:
        f.write(page)
    return out_html


def main(argv=None):
    parser = argparse.ArgumentParser(description="Создание preview.html для набора синтетических планов")
    parser.add_argument("set_dir", nargs="?", default=os.path.join(gen.default_data_root(), "v1"),
                        help="Папка набора (например %%LOCALAPPDATA%%\\firecalc-build\\ai-data\\v1)")
    parser.add_argument("--count", type=int, default=48, help="Число примеров в превью")
    parser.add_argument("--seed", type=int, default=42, help="Seed выборки")
    parser.add_argument("--contact-sheet", default=None, help="Опциональный путь к сводной картинке JPG")
    args = parser.parse_args(argv)

    out_html = build_preview(
        args.set_dir, count=args.count, seed=args.seed, contact_sheet_path=args.contact_sheet,
    )
    print(f"Превью сохранено: {out_html}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
