# CLI-генератор наборов синтетических планов с разметкой и многопроцессорным ускорением.

import argparse
import collections
import json
import multiprocessing
import os
import random
import sys
import time
import numpy as np
from PIL import Image

from . import VERSION, KINDS, DEFAULT_KIND_WEIGHTS, DEFAULT_PHOTO_RATE
from . import layout, labels, styles, degrade, v2 as v2mod, v3 as v3mod, v4 as v4mod, v5 as v5mod, v6 as v6mod

try:
    from . import margins
except ImportError:
    margins = None

# Консоль Windows по умолчанию в cp1252: без этого печать русского текста прогресса падает.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            pass


def default_data_root():
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return os.path.join(local, "firecalc-build", "ai-data")
    return os.path.join(os.path.expanduser("~"), "firecalc-build", "ai-data")


def _pick_weighted_kind(rng, weights):
    r = rng.random()
    acc = 0.0
    items = list(weights.items())
    for k, w in items:
        acc += w
        if r <= acc:
            return k
    return items[-1][0]


def _pick_lang(rng):
    r = rng.random()
    if r < 0.74:
        return "ru"
    if r < 0.89:
        return "kz"
    return "lat"


def _add_subtle_grain(rng, rgb_img, sigma=2.5):
    nrng = np.random.default_rng(rng.randrange(0, 2**32))
    arr = np.asarray(rgb_img, dtype=np.float32)
    arr += nrng.normal(0.0, sigma, size=arr.shape).astype(np.float32)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")


def generate_sample(seed, kind=None, photo_rate=DEFAULT_PHOTO_RATE, kind_weights=None,
                    layout_family=None, force_photo=None, features=None, set_version="v3"):
    """Детерминированно генерирует один пример: (rgb_pil, label_u8, meta_dict, jpeg_quality).

    features: None (признаки выбираются по set_version и seed), {} (как v1) или словарь признаков."""
    weights = kind_weights or DEFAULT_KIND_WEIGHTS

    for attempt in range(5):
        s_eff = seed if attempt == 0 else (seed * 1000003 + attempt * 97) & 0x7FFFFFFF
        rng = random.Random(s_eff)

        chosen_kind = kind if kind is not None else _pick_weighted_kind(rng, weights)
        lang = _pick_lang(rng)

        # Определяем базовый стиль отрисовки и применяем ли фото-искажения.
        if chosen_kind == "photo":
            will_photo = True
            r_base = rng.random()
            if r_base < 0.45:
                base_style = "evacuation"
            elif r_base < 0.70:
                base_style = "bti"
            elif r_base < 0.85:
                base_style = "colored"
            else:
                base_style = "cad"
        elif chosen_kind in ("evacuation", "bti", "colored"):
            base_style = chosen_kind
            if force_photo is not None:
                will_photo = bool(force_photo)
            else:
                will_photo = rng.random() < photo_rate
        else:
            base_style = chosen_kind
            will_photo = False

        # Признаки v2, v3, v5 и v6 выбираются отдельными генераторами: v1-v5 остаются без изменений.
        r2 = random.Random((s_eff * 2654435761 + 40503) & 0xFFFFFFFF)
        r3 = random.Random((s_eff * 2246822519 + 3266489917) & 0xFFFFFFFF)
        r5 = random.Random((s_eff * 374761393 + 668265263) & 0xFFFFFFFF)
        r6 = random.Random((s_eff * 1597334677 + 2246822507) & 0xFFFFFFFF)
        if features is None:
            if set_version == "v1":
                feats = {}
            elif set_version == "v2":
                feats = v2mod.pick_features(r2, chosen_kind, will_photo)
            elif set_version in ("v3", "v4"):
                feats = v2mod.pick_features(r2, chosen_kind, will_photo)
                feats.update(v3mod.pick_features(r3, base_style, will_photo))
            elif set_version == "v5":
                feats = v2mod.pick_features(r2, chosen_kind, will_photo)
                feats.update(v3mod.pick_features(r3, base_style, will_photo))
                feats.update(v5mod.pick_features(r5, chosen_kind, will_photo))
            else:
                feats = v2mod.pick_features(r2, chosen_kind, will_photo)
                feats.update(v3mod.pick_features(r3, base_style, will_photo))
                feats.update(v5mod.pick_features(r5, chosen_kind, will_photo))
                feats.update(v6mod.pick_features(r6, chosen_kind, will_photo))
        else:
            feats = dict(features)

        if feats.get("panel"):
            if chosen_kind == "photo" and base_style != "evacuation":
                base_style = "evacuation"
            if force_photo is None:
                will_photo = (r5.random() < 0.80)
            if features is None:
                feats["letterbox"] = False
                feats["margins"] = False
                feats["colonnade"] = False
                feats["multi"] = False
                for _k in v6mod.V6_KEYS:
                    feats[_k] = False

        if features is None:
            if feats.get("multi"):
                feats["site"] = False
                feats["neighbours"] = False
                feats["outside_arrows"] = False
            if feats.get("site") or feats.get("neighbours") or feats.get("outside_arrows") or feats.get("paper"):
                feats["letterbox"] = False

        v6_active = v6mod.has_v6_features(feats) and not feats.get("panel")

        fam = layout_family
        if fam is None and feats.get("big_rooms"):
            fam = feats["big_rooms"]

        v5_state = {}
        if feats.get("multi") and not feats.get("panel"):
            if features is None:
                feats["big_rooms"] = None
            plan, multi_info = v5mod.generate_multi_plan(r5, lang=lang)
            v5_state["multi"] = multi_info
        elif feats.get("panel") and layout_family is None:
            p_fam = r5.choice(["bsp_rect", "wing_shape", "bsp_rect", "courtyard"])
            p_tier = r5.choice(["small", "small", "medium"])
            plan = layout._generate_single_building(r5, layout_family=p_fam, scale_tier=p_tier, lang=lang)
        else:
            plan = layout.generate_plan(rng, lang=lang, layout_family=fam)
            if features is not None and feats.get("piers") and layout_family is None and not v5mod.find_pier_halls(plan):
                plan = layout.generate_plan(r5, lang=lang, layout_family="big_rooms", multi_building=False)

        thin_tags = []
        if feats.get("thin"):
            thin_tags = v2mod.apply_thin_partitions(r2, plan, hard_to_warp=(chosen_kind in ("scan", "photo") or will_photo))
            if not any(w.thin > 0.0 for w in plan.walls):
                feats["thin"] = False
        if feats.get("thin_dashed"):
            td_tags = v3mod.apply_dashed_thin_partitions(
                r3, plan, hard_to_warp=(chosen_kind in ("scan", "photo") or will_photo),
            )
            if td_tags:
                thin_tags.extend(td_tags)
            else:
                feats["thin_dashed"] = False
        if feats.get("route_only") and not v3mod.has_corridor_route_target(plan):
            feats["route_only"] = False

        if feats.get("window_ticks"):
            if not v5mod.apply_window_ticks(r5, plan, v5_state):
                feats["window_ticks"] = False
        if feats.get("piers"):
            if not v5mod.apply_piers(r5, plan, v5_state):
                feats["piers"] = False
        if feats.get("colonnade"):
            if not v5mod.apply_colonnade(r5, plan, v5_state):
                feats["colonnade"] = False
        if feats.get("spaced_names"):
            if not v5mod.apply_spaced_names_plan(r5, plan, v5_state):
                feats["spaced_names"] = False

        # Letterbox: лист рисуется меньше 512 и кладётся на холст; для кадров с перспективой кадр сжимается после.
        lb_sheet = bool(feats.get("letterbox")) and not will_photo and not feats.get("panel")
        long_side = r2.randint(340, 480) if lb_sheet else 512
        v6_state = {}
        if feats.get("panel"):
            pl, panel_info = v5mod.compute_panel_placement(r5, plan, will_photo=will_photo)
            v5_state["panel"] = panel_info
        elif v6_active:
            pl = v6mod.compute_v6_placement(
                r6, rng, plan, base_style, will_photo, feats, v6_state,
                long_side=long_side,
                has_colonnade=(v5_state.get("colonnade") is not None),
                has_multi=(v5_state.get("multi") is not None),
            )
        else:
            edge_touch_arg = False if (v5_state.get("colonnade") is not None or v5_state.get("multi") is not None) else None
            pl = labels.compute_sheet_placement(
                rng, plan, base_style, will_photo=will_photo, edge_touch=edge_touch_arg, long_side=long_side,
            )

        smeta = {}
        if v5_state or v6_active:
            render_v2 = dict(feats)
            render_v2["_v5_style_meta"] = smeta
            if v5_state.get("panel") is not None:
                render_v2["_v5_panel"] = True
            if v5_state.get("multi") is not None:
                render_v2["_v5_multi"] = True
            if v5_state.get("piers"):
                render_v2["_v5_pier_rooms"] = {h["room_id"] for h in v5_state["piers"]}
            if v5_state.get("colonnade") is not None:
                col_ys = [c[1] for c in v5_state["colonnade"].get("columns", ())]
                if col_ys:
                    render_v2["_v5_colonnade_b0_y1"] = max(col_ys) + 0.6
            if v5_state.get("spaced_names") is not None:
                sp = v5_state["spaced_names"]
                render_v2["_v5_skip_labels"] = set(sp.get("spaced_room_ids", ())) | set(sp.get("circled_room_ids", ()))
        else:
            render_v2 = feats

        rgb, style_tags = styles.render_sheet(rng, plan, pl, base_style, lang=lang, v2=render_v2)
        lbl, rids = labels.render_labels(plan, pl)
        if v5_state:
            v5mod.apply_v5_labels(lbl, rids, plan, pl, v5_state)
        pre_counts = {int(v): int((rids == v).sum()) for v in np.unique(rids) if v > 0}

        tags = list(plan.tags) + list(style_tags)
        tags.extend(v2mod.feature_tags(feats))
        tags.extend(thin_tags)
        v5_tags = []
        if v5_state:
            rgb, v5_tags = v5mod.render_v5_overlays(r5, rgb, lbl, rids, pl, plan, base_style, lang, v5_state, smeta=smeta)
            tags.extend(v5_tags)
        v6_tags = []
        if v6_active:
            rgb, v6_tags = v6mod.render_v6_overlays(
                r6, rgb, lbl, rids, pl, plan, base_style, lang, feats, v6_state,
                smeta=smeta, v5_state=v5_state, will_photo=will_photo,
            )
            tags.extend(v6_tags)
        if feats.get("margins") and margins is not None and not v5_state.get("panel"):
            rgb, m_tags = margins.draw_margins(r3, rgb, lbl, pl, plan, base_style, lang)
            tags.extend(m_tags)
            if m_tags:
                tags.append("v3-margins")
        if feats.get("corridor_route"):
            rgb, route_tags = v3mod.draw_corridor_routes(r3, rgb, lbl, rids, pl, plan, base_style, lang)
            tags.extend(route_tags)
        if feats.get("texture") and not v5_state.get("panel"):
            rgb, tex_tags = v2mod.apply_paper_texture(r2, rgb, lbl, pl.zones, chosen_kind)
            tags.extend(tex_tags)
        if lang != "ru":
            tags.append(f"lang-{lang}")
        if chosen_kind == "photo":
            tags.append(f"base-{base_style}")
        if pl.edge_touch:
            tags.append("edge-touch")

        eff_px_per_m = pl.px_per_m
        if chosen_kind == "scan":
            rgb, lbl, rids, eff_px_per_m, jpeg_q, d_tags = degrade.apply_scan_degradation(
                rng, rgb, lbl, rids, pl.px_per_m,
            )
            tags.extend(d_tags)
        elif will_photo:
            use_panel_photo = (
                v5_state.get("panel") is not None
                or (v6_active and bool(feats.get("paper") or feats.get("site") or feats.get("neighbours")))
            )
            if use_panel_photo:
                rgb, lbl, rids, eff_px_per_m, jpeg_q, d_tags = degrade.apply_photo_degradation(
                    rng, rgb, lbl, rids, pl.px_per_m, panel_mode=True,
                )
            else:
                rgb, lbl, rids, eff_px_per_m, jpeg_q, d_tags = degrade.apply_photo_degradation(
                    rng, rgb, lbl, rids, pl.px_per_m,
                )
            tags.extend(d_tags)
        elif chosen_kind == "sketch":
            # Легкое зерно бумаги и опциональный наклон до 2 град.
            rgb = _add_subtle_grain(rng, rgb, sigma=rng.uniform(2.0, 4.5))
            if rng.random() < 0.45:
                ang = rng.uniform(-2.0, 2.0)
                if abs(ang) > 0.25:
                    coeffs = degrade._solve_affine_rotation(pl.W, pl.H, ang, scale=0.98)
                    bg_rgb = rgb.getpixel((0, 0))
                    rgb, lbl, rids = labels.warp_with_labels(
                        rgb, lbl, rids, (pl.W, pl.H), Image.Transform.AFFINE, coeffs, bg_rgb=bg_rgb,
                    )
                    tags.append("skew")
            jpeg_q = rng.randint(72, 92)
        else:
            # Цифровые планы: иногда легкий шум/сжатие как у скриншота из мессенджера.
            if rng.random() < 0.25:
                rgb = _add_subtle_grain(rng, rgb, sigma=rng.uniform(0.8, 2.2))
            jpeg_q = rng.randint(76, 95)

        if set_version == "v4" or (set_version == "v5" and not v5_tags) or (set_version == "v6" and not v5_tags and not v6_tags):
            r4 = random.Random((s_eff * 2891336453 + 1013904223) & 0xFFFFFFFF)
            rgb, lbl, v4_jq, v4_tags = v4mod.postprocess(r4, rgb, lbl, chosen_kind, will_photo)
            tags.extend(v4_tags)
            if v4_jq is not None:
                jpeg_q = v4_jq

        if feats.get("letterbox") and not v5_state.get("panel"):
            shrink = r2.uniform(0.75, 0.93) if will_photo else None
            rgb, lbl, rids, f_sc = v2mod.paste_on_canvas(r2, rgb, lbl, rids, shrink=shrink)
            eff_px_per_m *= f_sc

        lbl_clean, rooms_json = labels.finalize_and_extract_rooms(
            plan, lbl, rids, eff_px_per_m, pre_warp_counts=pre_counts,
        )

        # Проверяем размер и наличие помещений.
        W_out, H_out = rgb.size
        if (lbl_clean.shape == (H_out, W_out)
                and max(W_out, H_out) == 512
                and min(W_out, H_out) >= 256
                and len(rooms_json) >= 2):
            meta = {
                "kind": chosen_kind,
                "tags": list(dict.fromkeys(tags)),
                "pxPerM": round(float(eff_px_per_m), 2),
                "rooms": rooms_json,
                "seed": int(seed),
            }
            return rgb, lbl_clean, meta, int(jpeg_q)

    raise RuntimeError(f"Не удалось сгенерировать корректный пример для seed={seed}")


def save_sample(out_dir, index_1based, rgb_img, label_u8, meta, jpeg_quality):
    """Сохраняет тройку файлов NNNNNN.jpg, NNNNNN.png, NNNNNN.json."""
    stem = f"{index_1based:06d}"
    jpg_path = os.path.join(out_dir, f"{stem}.jpg")
    png_path = os.path.join(out_dir, f"{stem}.png")
    json_path = os.path.join(out_dir, f"{stem}.json")

    rgb_img.save(jpg_path, format="JPEG", quality=int(jpeg_quality), subsampling=0 if jpeg_quality >= 90 else 2)
    Image.fromarray(label_u8, mode="L").save(png_path, format="PNG")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))

    return (
        os.path.getsize(jpg_path)
        + os.path.getsize(png_path)
        + os.path.getsize(json_path)
    )


def _worker_task(args):
    out_dir, idx, sample_seed, photo_rate, set_version = args
    rgb, lbl, meta, jq = generate_sample(sample_seed, photo_rate=photo_rate, set_version=set_version)
    nbytes = save_sample(out_dir, idx, rgb, lbl, meta, jq)
    has_photo = (meta["kind"] == "photo") or ("photo" in meta["tags"])
    v2_tags = [t for t in meta["tags"] if t.startswith("v2-")]
    v3_tags = [t for t in meta["tags"] if t.startswith("v4-") or t.startswith("v3-") or t.startswith("margin-")]
    v5_tags = [t for t in meta["tags"] if t.startswith("v5-")]
    v6_tags = [t for t in meta["tags"] if t.startswith("v6-")]
    has_thin_dashed = "thin-dashed" in meta["tags"]
    return idx, meta["kind"], has_photo, len(meta["rooms"]), nbytes, v2_tags, v3_tags, v5_tags, v6_tags, has_thin_dashed


def _generate_split(split_name, out_dir, count, base_seed, split_offset, workers, photo_rate, set_name, set_version):
    os.makedirs(out_dir, exist_ok=True)
    tasks = [
        (out_dir, i, base_seed + split_offset + i, photo_rate, set_version)
        for i in range(1, count + 1)
    ]

    t0 = time.perf_counter()
    kind_counts = collections.Counter()
    photo_count = 0
    total_rooms = 0
    total_bytes = 0
    done = 0
    feat_counts = collections.Counter()
    any_feat = 0
    v3_feat_counts = collections.Counter()
    any_v3_feat = 0
    v5_feat_counts = collections.Counter()
    any_v5_feat = 0
    v6_feat_counts = collections.Counter()
    any_v6_feat = 0
    thin_dashed_count = 0

    def _note(v2_tags, v3_tags, v5_tags, v6_tags, has_td):
        nonlocal any_feat, any_v3_feat, any_v5_feat, any_v6_feat, thin_dashed_count
        if v2_tags:
            any_feat += 1
        for t in v2_tags:
            feat_counts[t] += 1
        if v3_tags:
            any_v3_feat += 1
        for t in v3_tags:
            v3_feat_counts[t] += 1
        if v5_tags:
            any_v5_feat += 1
        for t in v5_tags:
            v5_feat_counts[t] += 1
        if v6_tags:
            any_v6_feat += 1
        for t in v6_tags:
            v6_feat_counts[t] += 1
        if has_td:
            thin_dashed_count += 1

    if workers <= 1 or count <= 4:
        for task in tasks:
            _, k, has_p, nr, nb, vt, v3t, v5t, v6t, has_td = _worker_task(task)
            _note(vt, v3t, v5t, v6t, has_td)
            kind_counts[k] += 1
            if has_p:
                photo_count += 1
            total_rooms += nr
            total_bytes += nb
            done += 1
    else:
        chunk = max(1, min(24, count // (workers * 6) + 1))
        with multiprocessing.Pool(processes=workers) as pool:
            for _, k, has_p, nr, nb, vt, v3t, v5t, v6t, has_td in pool.imap_unordered(_worker_task, tasks, chunksize=chunk):
                _note(vt, v3t, v5t, v6t, has_td)
                kind_counts[k] += 1
                if has_p:
                    photo_count += 1
                total_rooms += nr
                total_bytes += nb
                done += 1
                if done % 500 == 0 or done == count:
                    el = max(1e-3, time.perf_counter() - t0)
                    print(f"[{split_name}] {done}/{count} ({done / el:.1f} прим/с)", flush=True)

    dt = max(1e-3, time.perf_counter() - t0)
    speed = count / dt
    kind_fracs = {k: round(kind_counts.get(k, 0) / max(1, count), 4) for k in KINDS}

    index_data = {
        "setName": set_name,
        "setVersion": set_version,
        "split": split_name,
        "count": count,
        "kindCounts": {k: int(kind_counts.get(k, 0)) for k in KINDS},
        "kindFractions": kind_fracs,
        "photoCount": int(photo_count),
        "photoFraction": round(photo_count / max(1, count), 4),
        "avgRooms": round(total_rooms / max(1, count), 2),
        "v2Features": {t: int(n) for t, n in sorted(feat_counts.items())},
        "v2FeatureFractions": {t: round(n / max(1, count), 4) for t, n in sorted(feat_counts.items())},
        "v2AnyFeatureFraction": round(any_feat / max(1, count), 4),
        "v3Features": {t: int(n) for t, n in sorted(v3_feat_counts.items())},
        "v3FeatureFractions": {t: round(n / max(1, count), 4) for t, n in sorted(v3_feat_counts.items())},
        "v3AnyFeatureFraction": round(any_v3_feat / max(1, count), 4),
        "v5Features": {t: int(n) for t, n in sorted(v5_feat_counts.items())},
        "v5FeatureFractions": {t: round(n / max(1, count), 4) for t, n in sorted(v5_feat_counts.items())},
        "v5AnyFeatureFraction": round(any_v5_feat / max(1, count), 4),
        "v6Features": {t: int(n) for t, n in sorted(v6_feat_counts.items())},
        "v6FeatureFractions": {t: round(n / max(1, count), 4) for t, n in sorted(v6_feat_counts.items())},
        "v6AnyFeatureFraction": round(any_v6_feat / max(1, count), 4),
        "thinDashedCount": int(thin_dashed_count),
        "thinDashedFraction": round(thin_dashed_count / max(1, count), 4),
        "generatorVersion": VERSION,
        "params": {
            "setVersion": set_version,
            "seed": base_seed,
            "splitOffset": split_offset,
            "photoRate": photo_rate,
            "kindWeights": DEFAULT_KIND_WEIGHTS,
            "featureRates": v2mod.FEATURE_RATES,
            "v3FeatureRates": v3mod.FEATURE_RATES,
            "v5FeatureRates": v5mod.FEATURE_RATES,
            "v6FeatureRates": v6mod.FEATURE_RATES,
            "workers": workers,
        },
        "durationSec": round(dt, 2),
        "samplesPerSec": round(speed, 2),
        "diskBytes": int(total_bytes),
    }
    idx_path = os.path.join(out_dir, "index.json")
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(index_data, f, ensure_ascii=False, indent=2)
    return index_data


def _is_inside_repo(path):
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    target = os.path.abspath(path)
    try:
        return os.path.commonpath([repo_root, target]) == repo_root
    except ValueError:
        return False


def generate_dataset(out_root, set_name="v3", train_count=6000, val_count=300,
                     seed=202601, workers=0, photo_rate=DEFAULT_PHOTO_RATE, set_version=None):
    """Генерирует полный набор (train и val) с файлами index.json."""
    if set_version is None:
        set_version = set_name if set_name in ("v1", "v2", "v3", "v4", "v5", "v6") else "v3"
    set_dir = os.path.join(out_root, set_name) if set_name else out_root
    if _is_inside_repo(set_dir):
        raise ValueError(f"Папка набора данных не должна находиться внутри репозитория: {set_dir}")

    if workers <= 0:
        workers = max(1, min(12, os.cpu_count() or 4))

    os.makedirs(set_dir, exist_ok=True)
    t_all = time.perf_counter()

    train_info = _generate_split(
        "train", os.path.join(set_dir, "train"),
        train_count, seed, 0, workers, photo_rate, set_name, set_version,
    ) if train_count > 0 else None

    val_info = _generate_split(
        "val", os.path.join(set_dir, "val"),
        val_count, seed, 1_000_000, workers, photo_rate, set_name, set_version,
    ) if val_count > 0 else None

    total_n = train_count + val_count
    total_dt = max(1e-3, time.perf_counter() - t_all)
    total_bytes = (train_info["diskBytes"] if train_info else 0) + (val_info["diskBytes"] if val_info else 0)

    summary = {
        "setName": set_name,
        "setVersion": set_version,
        "generatorVersion": VERSION,
        "totalCount": total_n,
        "durationSec": round(total_dt, 2),
        "samplesPerSec": round(total_n / total_dt, 2),
        "diskBytes": int(total_bytes),
        "diskMB": round(total_bytes / (1024.0 * 1024.0), 2),
        "train": train_info,
        "val": val_info,
    }
    with open(os.path.join(set_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description="Генератор синтетических планов этажей с разметкой")
    parser.add_argument("--name", default=None, help="Имя набора (папка внутри ai-data; по умолчанию как --set)")
    parser.add_argument("--set", dest="set_version", default=None, choices=("v1", "v2", "v3", "v4", "v5", "v6"),
                        help="Версия набора признаков (v1, v2, v3, v4, v5, v6)")
    parser.add_argument("--out", default=default_data_root(), help="Базовая папка вне репозитория")
    parser.add_argument("--train", type=int, default=6000, help="Число примеров в train")
    parser.add_argument("--val", type=int, default=300, help="Число примеров в val")
    parser.add_argument("--seed", type=int, default=202601, help="Начальный seed")
    parser.add_argument("--workers", type=int, default=0, help="Число процессов (0 = авто)")
    parser.add_argument("--photo-rate", type=float, default=DEFAULT_PHOTO_RATE, help="Доля фото-искажений")
    args = parser.parse_args(argv)

    set_version = args.set_version
    set_name = args.name
    if set_version is None:
        set_version = set_name if set_name in ("v1", "v2", "v3", "v4", "v5", "v6") else "v3"
    if set_name is None:
        set_name = set_version

    summary = generate_dataset(
        out_root=args.out,
        set_name=set_name,
        train_count=args.train,
        val_count=args.val,
        seed=args.seed,
        workers=args.workers,
        photo_rate=args.photo_rate,
        set_version=set_version,
    )
    print(
        f"Готово: {summary['setName']} ({summary['setVersion']}, {summary['totalCount']} примеров) "
        f"за {summary['durationSec']} с ({summary['samplesPerSec']} прим/с), размер {summary['diskMB']} МБ",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
