# Тесты генератора синтетических планов: классы, связность, IoU полигонов, размеры и воспроизводимость.

import hashlib
import json
import os
import tempfile
import unittest
import numpy as np
from PIL import Image

import random
from unittest import mock

from tools.ai.synth import KINDS, gen, labels, layout, styles, v2, v3, v5, v6


VALID_CLASSES = {0, 1, 2, 3, 255}


class TestSynthGenerator(unittest.TestCase):
    def _assert_sample_invariants(self, rgb, lbl, meta):
        # 1. Размеры картинки и разметки совпадают; длинная сторона 512, короткая 256..512.
        w, h = rgb.size
        self.assertEqual(lbl.shape, (h, w))
        self.assertEqual(max(w, h), 512)
        self.assertGreaterEqual(min(w, h), 256)
        self.assertLessEqual(min(w, h), 512)

        # 2. В разметке только допустимые классы 0, 1, 2, 3, 255.
        uniq = set(int(v) for v in np.unique(lbl))
        self.assertTrue(uniq.issubset(VALID_CLASSES), f"Недопустимые классы: {uniq}")
        self.assertIn(1, uniq, "На плане должны быть стены (класс 1)")
        self.assertIn(3, uniq, "На плане должны быть помещения (класс 3)")

        # 3. Поля JSON соответствуют контракту docs/ai.md.
        self.assertIn(meta["kind"], KINDS)
        self.assertIsInstance(meta["tags"], list)
        self.assertGreater(meta["pxPerM"], 0.0)
        self.assertIsInstance(meta["seed"], int)
        rooms = meta["rooms"]
        self.assertGreaterEqual(len(rooms), 2)

        # 4. Помещения отделены от фона (0) и друг от друга только классами 1 и 2.
        pad = np.pad(lbl, 1, mode="edge")
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                nbr = pad[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]
                touches_zero = np.any((lbl == 3) & (nbr == 0))
                self.assertFalse(touches_zero, f"Помещение (3) касается фона (0) при смещении ({dx},{dy})")

        # 5. Каждый полигон помещения из JSON соответствует одной связной области класса 3 с IoU >= 0.9.
        comp8, n8 = labels.connected_components_class3(lbl, connectivity=8)
        comp4, n4 = labels.connected_components_class3(lbl, connectivity=4)
        self.assertEqual(n4, n8, "4-связные и 8-связные компоненты помещений должны совпадать")
        self.assertEqual(
            len(rooms), n8,
            f"Число полигонов в JSON ({len(rooms)}) != числу компонент класса 3 ({n8})",
        )

        matched_comps = set()
        for idx, r in enumerate(rooms):
            self.assertIn("poly", r)
            self.assertIn("areaM2", r)
            self.assertGreater(r["areaM2"], 0.0)
            self.assertGreaterEqual(len(r["poly"]), 3)

            rmask = labels.rasterize_poly(r["poly"], w, h)
            cids = [int(c) for c in np.unique(comp8[rmask]) if c > 0]
            self.assertTrue(cids, f"Полигон #{idx} не пересекает ни одну компоненту класса 3")
            best_cid = max(cids, key=lambda c: int(np.logical_and(rmask, comp8 == c).sum()))
            self.assertNotIn(best_cid, matched_comps, f"Компонента {best_cid} сопоставлена двум полигонам")
            matched_comps.add(best_cid)

            cmask = (comp8 == best_cid)
            inter = int(np.logical_and(rmask, cmask).sum())
            union = int(np.logical_or(rmask, cmask).sum())
            iou = inter / max(1, union)
            self.assertGreaterEqual(
                iou, 0.90,
                f"Низкий IoU={iou:.4f} для помещения #{idx} (kind={meta['kind']}, seed={meta['seed']})",
            )

        self.assertEqual(len(matched_comps), n8)

    def test_all_kinds_invariants(self):
        """Проверка всех 7 видов планов (включая фото-обработку и изогнутые планировки)."""
        for idx, kind in enumerate(KINDS):
            for rep in range(3):
                seed = 10000 + idx * 100 + rep
                force_photo = (rep == 2) if kind in ("evacuation", "bti", "colored") else None
                rgb, lbl, meta, jq = gen.generate_sample(seed, kind=kind, force_photo=force_photo)
                self.assertEqual(meta["kind"], kind)
                self.assertGreaterEqual(jq, 60)
                self.assertLessEqual(jq, 95)
                self._assert_sample_invariants(rgb, lbl, meta)

    def test_curved_and_special_layouts(self):
        """Проверка дуговых, круглых, ломаных, дворовых и зальных планировок."""
        families = ["bsp_rect", "wing_shape", "courtyard", "open_hall", "arc_wing", "rotunda", "broken"]
        for idx, fam in enumerate(families):
            for photo in (False, True):
                seed = 20000 + idx * 50 + (1 if photo else 0)
                rgb, lbl, meta, _ = gen.generate_sample(
                    seed, kind="evacuation", layout_family=fam, force_photo=photo,
                )
                self._assert_sample_invariants(rgb, lbl, meta)

    def test_same_seed_gives_identical_files(self):
        """Одинаковый seed дает побайтово одинаковые jpg, png и json."""
        with tempfile.TemporaryDirectory() as tmp:
            d1 = os.path.join(tmp, "run1")
            d2 = os.path.join(tmp, "run2")
            os.makedirs(d1)
            os.makedirs(d2)

            for seed in (31415, 27182):
                rgb1, lbl1, meta1, jq1 = gen.generate_sample(seed)
                rgb2, lbl2, meta2, jq2 = gen.generate_sample(seed)
                gen.save_sample(d1, seed, rgb1, lbl1, meta1, jq1)
                gen.save_sample(d2, seed, rgb2, lbl2, meta2, jq2)

                for ext in ("jpg", "png", "json"):
                    p1 = os.path.join(d1, f"{seed:06d}.{ext}")
                    p2 = os.path.join(d2, f"{seed:06d}.{ext}")
                    with open(p1, "rb") as f1, open(p2, "rb") as f2:
                        self.assertEqual(f1.read(), f2.read(), f"Файлы .{ext} разошлись при seed={seed}")

    def test_saved_dataset_format_and_index(self):
        """Проверка сохранения мини-набора (train/val, файлы и index.json) с многопроцессорностью."""
        with tempfile.TemporaryDirectory() as tmp:
            summary = gen.generate_dataset(
                out_root=tmp, set_name="mini", train_count=8, val_count=4, seed=777, workers=2,
            )
            self.assertEqual(summary["totalCount"], 12)
            for split, expected_n in (("train", 8), ("val", 4)):
                sdir = os.path.join(tmp, "mini", split)
                idx_path = os.path.join(sdir, "index.json")
                self.assertTrue(os.path.exists(idx_path))
                with open(idx_path, encoding="utf-8") as f:
                    idx_data = json.load(f)
                self.assertEqual(idx_data["count"], expected_n)
                self.assertEqual(sum(idx_data["kindCounts"].values()), expected_n)

                for i in range(1, expected_n + 1):
                    stem = f"{i:06d}"
                    jpg_p = os.path.join(sdir, f"{stem}.jpg")
                    png_p = os.path.join(sdir, f"{stem}.png")
                    js_p = os.path.join(sdir, f"{stem}.json")
                    self.assertTrue(os.path.exists(jpg_p))
                    self.assertTrue(os.path.exists(png_p))
                    self.assertTrue(os.path.exists(js_p))

                    with open(js_p, encoding="utf-8") as f:
                        meta = json.load(f)
                    with Image.open(jpg_p) as im_j, Image.open(png_p) as im_p:
                        self.assertEqual(im_j.mode, "RGB")
                        self.assertEqual(im_p.mode, "L")
                        self.assertEqual(im_j.size, im_p.size)
                        lbl = np.asarray(im_p, dtype=np.uint8)
                        self._assert_sample_invariants(im_j, lbl, meta)

    def test_v2_features_invariants(self):
        """Все признаки v2 сразу на каждом виде: те же инварианты разметки."""
        allf = {"big_rooms": "big_rooms", "texture": True, "thin": True, "fill": "floors", "letterbox": True}
        for idx, kind in enumerate(KINDS):
            for rep in range(2):
                f = dict(allf)
                if rep == 1:
                    f["big_rooms"] = "long_corridor"
                    f["fill"] = "zones"
                rgb, lbl, meta, _ = gen.generate_sample(
                    40000 + idx * 10 + rep, kind=kind, force_photo=(rep == 1) if kind in ("evacuation", "bti", "colored") else None,
                    features=f,
                )
                self._assert_sample_invariants(rgb, lbl, meta)
                self.assertIn("v2-letterbox", meta["tags"])

    def test_v2_thin_partitions_are_walls_at_least_one_px(self):
        """Тонкие перегородки помечены стеной (1), ширина не меньше 1 px, наружные стены остаются толстыми."""
        for seed in range(5):
            rng = random.Random(500 + seed)
            plan = layout.generate_plan(rng, layout_family="bsp_rect")
            v2.apply_thin_partitions(random.Random(seed), plan)
            thin = [w for w in plan.walls if w.thin > 0.0]
            self.assertTrue(thin, "тонкие перегородки не выбраны")
            pl = labels.compute_sheet_placement(rng, plan, "bti")
            lbl, _ = labels.render_labels(plan, pl)
            for w in thin:
                self.assertFalse(w.is_ext)
                self.assertGreaterEqual(labels.wall_px_thickness(w, pl.px_per_m, pl.min_ext_px, pl.min_int_px), 1.0)
                # Середина перегородки (вне проёмов) в разметке: стена или проём, но не помещение и не фон.
                mx = pl.ox + 0.5 * (w.p1[0] + w.p2[0]) * pl.px_per_m
                my = pl.oy + 0.5 * (w.p1[1] + w.p2[1]) * pl.px_per_m
                x0, x1 = int(mx) - 1, int(mx) + 2
                y0, y1 = int(my) - 1, int(my) + 2
                self.assertTrue(np.isin(lbl[y0:y1, x0:x1], (1, 2)).any(), "на перегородке нет стены в разметке")
            ext = [w for w in plan.walls if w.is_ext]
            self.assertTrue(all(w.thin == 0.0 for w in ext))

    def test_v2_thin_walls_in_sample(self):
        """В примере с тонкими перегородками в json есть тег и по-прежнему выполняются инварианты."""
        for kind in ("bti", "cad", "scan", "sketch"):
            rgb, lbl, meta, _ = gen.generate_sample(51000 + KINDS.index(kind), kind=kind, layout_family="bsp_rect", features={"thin": True})
            self.assertIn("v2-thin", meta["tags"])
            self._assert_sample_invariants(rgb, lbl, meta)

    def test_v2_letterbox_margin_is_outside(self):
        """Поля letterbox: по краю кадра метка 0, длинная сторона 512."""
        for seed, kind, fp in ((61001, "evacuation", False), (61002, "bti", True), (61003, "scan", None), (61004, "photo", None)):
            rgb, lbl, meta, _ = gen.generate_sample(seed, kind=kind, force_photo=fp, features={"letterbox": True})
            h, w = lbl.shape
            self.assertEqual(max(h, w), 512)
            ring = np.concatenate([lbl[0, :], lbl[-1, :], lbl[:, 0], lbl[:, -1]])
            self.assertTrue((ring == 0).all(), "край кадра с полями должен быть классом 0")
            # Хотя бы одна полоса поля шире 3 px по одной из осей.
            self.assertTrue((lbl[:, :4] == 0).all() or (lbl[:4, :] == 0).all())

    def test_v2_texture_and_fill_change_only_picture(self):
        """Текстура бумаги и заливки меняют снимок, но не разметку."""
        for kind, extra in (("evacuation", {"texture": True}), ("bti", {"fill": "partial"}), ("colored", {"fill": "tile"})):
            seed = 71000 + KINDS.index(kind)
            rgb0, lbl0, _, _ = gen.generate_sample(seed, kind=kind, force_photo=False, features={})
            rgb1, lbl1, meta1, _ = gen.generate_sample(seed, kind=kind, force_photo=False, features=extra)
            self.assertTrue(np.array_equal(lbl0, lbl1))
            self.assertFalse(np.array_equal(np.asarray(rgb0), np.asarray(rgb1)))
            self.assertTrue(any(t.startswith("v2-") for t in meta1["tags"]))

    def test_v2_big_rooms_have_large_room(self):
        """Крупные помещения: хотя бы одна комната занимает заметную долю кадра."""
        for fam in ("big_rooms", "long_corridor"):
            best = 0.0
            for seed in range(6):
                rgb, lbl, meta, _ = gen.generate_sample(
                    81000 + seed, kind="bti", force_photo=False, features={"big_rooms": fam},
                )
                self.assertIn("v2-big-rooms" if fam == "big_rooms" else "v2-long-corridor", meta["tags"])
                best = max(best, float((lbl == 3).sum()) / lbl.size)
            self.assertGreater(best, 0.2)

    def test_v2_same_seed_gives_identical_files(self):
        """С признаками v2 одинаковый seed тоже даёт побайтово одинаковые файлы."""
        allf = {"big_rooms": "big_rooms", "texture": True, "thin": True, "fill": "parquet", "letterbox": True}
        with tempfile.TemporaryDirectory() as tmp:
            d1 = os.path.join(tmp, "a")
            d2 = os.path.join(tmp, "b")
            os.makedirs(d1)
            os.makedirs(d2)
            for seed in (91001, 91002):
                for d in (d1, d2):
                    rgb, lbl, meta, jq = gen.generate_sample(seed, features=dict(allf))
                    gen.save_sample(d, seed, rgb, lbl, meta, jq)
                for ext in ("jpg", "png", "json"):
                    with open(os.path.join(d1, f"{seed:06d}.{ext}"), "rb") as f1, open(os.path.join(d2, f"{seed:06d}.{ext}"), "rb") as f2:
                        self.assertEqual(f1.read(), f2.read())

    def test_v3_corridor_route_pixels_are_room(self):
        """Пиксели под коридорным маршрутом помечены помещением (3), разметка не меняется."""
        checked = 0
        saw_dashed = False
        saw_solid = False
        saw_text = False
        for seed in range(100, 145):
            rgb0, lbl0, _, _ = gen.generate_sample(
                seed, kind="evacuation", force_photo=False, layout_family="wing_shape", features={},
            )
            rgb1, lbl1, meta1, _ = gen.generate_sample(
                seed, kind="evacuation", force_photo=False, layout_family="wing_shape",
                features={"corridor_route": True},
            )
            self.assertTrue(np.array_equal(lbl0, lbl1), "коридорный маршрут не должен менять разметку")
            if "v3-corridor-route" not in meta1["tags"]:
                continue
            checked += 1
            if "v3-route-dashed" in meta1["tags"]:
                saw_dashed = True
            if "v3-route-solid" in meta1["tags"]:
                saw_solid = True
            if "v3-route-text" in meta1["tags"]:
                saw_text = True
            diff = np.any(np.asarray(rgb1) != np.asarray(rgb0), axis=2)
            self.assertGreater(int(diff.sum()), 20, "коридорный маршрут должен изменить пиксели на снимке")
            self.assertTrue(
                np.all(lbl1[diff] == 3),
                f"маршрут задел не-помещение (классы: {np.unique(lbl1[diff])}) при seed={seed}",
            )
            self._assert_sample_invariants(rgb1, lbl1, meta1)
            if checked >= 12 and saw_dashed and saw_solid and saw_text:
                break
        self.assertGreaterEqual(checked, 8, "слишком мало примеров с коридорным маршрутом")
        self.assertTrue(saw_dashed, "должны встречаться пунктирные маршруты")
        self.assertTrue(saw_solid, "должны встречаться сплошные маршруты")
        self.assertTrue(saw_text, "должны встречаться подписи коридора поверх линии")

    def test_v3_corridor_routes_all_kinds_and_dashed_walls(self):
        """Коридорные маршруты вместе с пунктирными перегородками на всех видах планов."""
        for idx, kind in enumerate(KINDS):
            rgb, lbl, meta, _ = gen.generate_sample(
                95000 + idx, kind=kind, layout_family="wing_shape",
                force_photo=False if kind in ("evacuation", "bti", "colored") else None,
                features={"corridor_route": True, "thin_dashed": True},
            )
            self.assertIn("v3-corridor-route", meta["tags"])
            self.assertIn("thin-dashed", meta["tags"])
            self._assert_sample_invariants(rgb, lbl, meta)

    def test_v3_dashed_thin_partitions_are_walls(self):
        """Пунктирные тонкие перегородки v3 помечены стеной (1) шириной не меньше 1 px."""
        for seed in range(5):
            rng = random.Random(600 + seed)
            plan = layout.generate_plan(rng, layout_family="bsp_rect")
            tags = v3.apply_dashed_thin_partitions(random.Random(seed), plan)
            self.assertIn("thin-dashed", tags)
            dashed_walls = [w for w in plan.walls if w.dashed and w.thin > 0.0]
            self.assertTrue(dashed_walls)
            pl = labels.compute_sheet_placement(rng, plan, "evacuation")
            lbl, _ = labels.render_labels(plan, pl)
            for w in dashed_walls:
                self.assertFalse(w.is_ext)
                self.assertGreaterEqual(labels.wall_px_thickness(w, pl.px_per_m, pl.min_ext_px, pl.min_int_px), 1.0)
                mx = pl.ox + 0.5 * (w.p1[0] + w.p2[0]) * pl.px_per_m
                my = pl.oy + 0.5 * (w.p1[1] + w.p2[1]) * pl.px_per_m
                x0, x1 = int(mx) - 1, int(mx) + 2
                y0, y1 = int(my) - 1, int(my) + 2
                self.assertTrue(np.isin(lbl[y0:y1, x0:x1], (1, 2)).any())

    def test_v1_and_v2_output_unchanged_for_same_seed(self):
        """Наборы v1 и v2 при том же seed не меняются и не содержат тегов более новых версий."""
        for seed in (101, 202, 303, 606, 707):
            # v1 совпадает с явным features={}.
            rgb_v1, lbl_v1, meta_v1, jq_v1 = gen.generate_sample(seed, set_version="v1")
            rgb_e, lbl_e, meta_e, jq_e = gen.generate_sample(seed, features={})
            self.assertEqual(jq_v1, jq_e)
            self.assertEqual(meta_v1, meta_e)
            self.assertTrue(np.array_equal(lbl_v1, lbl_e))
            self.assertTrue(np.array_equal(np.asarray(rgb_v1), np.asarray(rgb_e)))
            self.assertFalse(any(t.startswith("v2-") or t.startswith("v3-") for t in meta_v1["tags"]))

            # v2 детерминирован и не содержит тегов v3.
            rgb_v2a, lbl_v2a, meta_v2a, jq_v2a = gen.generate_sample(seed, set_version="v2")
            rgb_v2b, lbl_v2b, meta_v2b, jq_v2b = gen.generate_sample(seed, set_version="v2")
            self.assertEqual(jq_v2a, jq_v2b)
            self.assertEqual(meta_v2a, meta_v2b)
            self.assertTrue(np.array_equal(lbl_v2a, lbl_v2b))
            self.assertTrue(np.array_equal(np.asarray(rgb_v2a), np.asarray(rgb_v2b)))
            self.assertFalse(any(t.startswith("v3-") for t in meta_v2a["tags"]))

        # Если признаки v3 не сработали, v3 даёт в точности тот же результат, что и v2 (отдельный r3).
        found_plain = False
        for seed in range(1, 80):
            rgb2, lbl2, meta2, jq2 = gen.generate_sample(seed, set_version="v2")
            rgb3, lbl3, meta3, jq3 = gen.generate_sample(seed, set_version="v3")
            if not any(t.startswith("v3-") for t in meta3["tags"]):
                found_plain = True
                self.assertEqual(jq2, jq3)
                self.assertEqual(meta2, meta3)
                self.assertTrue(np.array_equal(lbl2, lbl3))
                self.assertTrue(np.array_equal(np.asarray(rgb2), np.asarray(rgb3)))
                break
        self.assertTrue(found_plain, "не найден пример без признаков v3 для проверки независимости r3")

    def test_v3_feature_picker_rates_and_determinism(self):
        """Частоты выбора признаков v3 близки к заданным, а файлы v3 повторяемы по seed."""
        n = 1000
        ev_cr = sum(v3.pick_features(random.Random(i), "evacuation")["corridor_route"] for i in range(n))
        ev_mg = sum(v3.pick_features(random.Random(i), "evacuation")["margins"] for i in range(n))
        ot_cr = sum(v3.pick_features(random.Random(i), "bti")["corridor_route"] for i in range(n))
        ot_mg = sum(v3.pick_features(random.Random(i), "bti")["margins"] for i in range(n))
        self.assertGreater(ev_cr / n, 0.55)
        self.assertLess(ev_cr / n, 0.80)
        self.assertGreater(ev_mg / n, 0.42)
        self.assertLess(ev_mg / n, 0.58)
        self.assertGreater(ot_cr / n, 0.05)
        self.assertLess(ot_cr / n, 0.16)
        self.assertGreater(ot_mg / n, 0.10)
        self.assertLess(ot_mg / n, 0.21)

        with tempfile.TemporaryDirectory() as tmp:
            d1 = os.path.join(tmp, "a")
            d2 = os.path.join(tmp, "b")
            os.makedirs(d1)
            os.makedirs(d2)
            for seed in (92001, 92002):
                for d in (d1, d2):
                    rgb, lbl, meta, jq = gen.generate_sample(seed, set_version="v3")
                    gen.save_sample(d, seed, rgb, lbl, meta, jq)
                for ext in ("jpg", "png", "json"):
                    with open(os.path.join(d1, f"{seed:06d}.{ext}"), "rb") as f1, open(os.path.join(d2, f"{seed:06d}.{ext}"), "rb") as f2:
                        self.assertEqual(f1.read(), f2.read())

    def test_v3_margins_hook_invocation(self):
        """Хук margins в gen.py вызывает draw_margins(r3, rgb, lbl, pl, plan, base_style, lang) и добавляет теги."""
        calls = []

        class _FakeMargins:
            @staticmethod
            def draw_margins(r, rgb, lbl, pl, plan, kind, lang):
                calls.append((isinstance(r, random.Random), rgb.size, lbl.shape, kind, lang))
                return rgb, ["v3-margin-mock"]

        with mock.patch.object(gen, "margins", _FakeMargins):
            _, _, meta, _ = gen.generate_sample(
                93001, kind="evacuation", force_photo=False, features={"margins": True},
            )
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0][0])
        self.assertEqual(calls[0][3], "evacuation")
        self.assertIn("v3-margin-mock", meta["tags"])


    def test_v4_hall_и_граница_цветом(self):
        """v4: метки только wall/room внутри плана; бледный зал и граница только цветом не дают класс outside внутри."""
        import numpy as np
        found = {"v4-hall": 0, "v4-color-only": 0}
        for seed in range(1, 80):
            _, lbl, meta, _ = gen.generate_sample(seed, set_version="v4")
            for k in found:
                if k in meta["tags"]:
                    found[k] += 1
                    self.assertTrue((lbl == 1).sum() > 0)
                    self.assertTrue((lbl == 3).sum() > 500)
        self.assertGreater(found["v4-hall"], 0)
        self.assertGreater(found["v4-color-only"], 0)

    def test_v4_не_меняет_v3(self):
        """Тот же seed в v3 не получает тегов v4."""
        _, _, meta, _ = gen.generate_sample(5, set_version="v3")
        self.assertFalse([t for t in meta["tags"] if t.startswith("v4-")])

    def test_v5_labels_and_invariants_across_kinds(self):
        """Набор v5 на всех видах планов: только классы 0, 1, 2, 3, 255 и полные инварианты разметки."""
        for idx, kind in enumerate(KINDS):
            for rep in range(2):
                seed = 70000 + idx * 50 + rep
                force_photo = (rep == 1) if kind in ("evacuation", "bti", "colored") else None
                rgb, lbl, meta, _ = gen.generate_sample(
                    seed, kind=kind, force_photo=force_photo, set_version="v5",
                )
                uniq = set(int(v) for v in np.unique(lbl))
                self.assertTrue(uniq.issubset(VALID_CLASSES), f"Недопустимые классы: {uniq}")
                self._assert_sample_invariants(rgb, lbl, meta)

    def test_v5_each_feature_forced_produces_tag_and_valid_labels(self):
        """Каждый признак v5 можно включить принудительно, он дает свой тег и верную разметку."""
        cases = [
            ("colonnade", "bti", False, "v5-colonnade"),
            ("colonnade", "scan", None, "v5-colonnade"),
            ("window_ticks", "bti", False, "v5-window-ticks"),
            ("window_ticks", "sketch", None, "v5-window-ticks"),
            ("piers", "cad", None, "v5-piers"),
            ("spaced_names", "bti", False, "v5-spaced-names"),
            ("panel", "evacuation", False, "v5-panel"),
            ("panel", "evacuation", True, "v5-panel"),
            ("multi", "bti", False, "v5-multi"),
            ("multi", "scan", None, "v5-multi"),
        ]
        for idx, (feat, kind, fp, tag) in enumerate(cases):
            rgb, lbl, meta, _ = gen.generate_sample(
                75000 + idx * 7, kind=kind, force_photo=fp, features={feat: True},
            )
            self.assertIn(tag, meta["tags"], f"Ожидался тег {tag} для {feat} ({kind})")
            self._assert_sample_invariants(rgb, lbl, meta)
            if feat == "panel":
                # На панели большая часть кадра (вне плана) должна быть классом 0.
                plan_frac = float((lbl != 0).sum()) / lbl.size
                self.assertGreater(plan_frac, 0.08, f"Слишком мелкий план на панели: {plan_frac:.3f}")
                self.assertLess(plan_frac, 0.50, f"Слишком крупный план на панели: {plan_frac:.3f}")

    def test_v5_window_ticks_keep_wall_closed(self):
        """Окна-засечки и разрывы наружных стен в разметке полностью остаются стеной (класс 1)."""
        for seed in range(5):
            rng = random.Random(76000 + seed)
            plan = layout.generate_plan(rng, layout_family="bsp_rect", multi_building=False)
            state = {}
            ok = v5.apply_window_ticks(random.Random(seed + 1), plan, state)
            self.assertTrue(ok)
            self.assertTrue(plan.windows)
            pl = labels.compute_sheet_placement(rng, plan, "bti", edge_touch=False)
            lbl, _ = labels.render_labels(plan, pl)
            for win in plan.windows:
                mx = int(round(pl.ox + 0.5 * (win.p1[0] + win.p2[0]) * pl.px_per_m))
                my = int(round(pl.oy + 0.5 * (win.p1[1] + win.p2[1]) * pl.px_per_m))
                patch = lbl[max(0, my - 1):my + 2, max(0, mx - 1):mx + 2]
                self.assertTrue(np.any(patch == 1), "Окно-засечка должно иметь класс 1 в разметке")
                self.assertFalse(np.any(patch == 2), "Окно-засечка не должно быть проемом (класс 2)")

    def test_v5_colonnade_floor_is_outside_and_columns_are_wall(self):
        """Пол веранды v5-colonnade имеет класс 0, колонны имеют класс 1, лишних помещений нет."""
        checked = 0
        for seed in range(8):
            rng = random.Random(77000 + seed)
            plan = layout.generate_plan(rng, layout_family="bsp_rect", multi_building=False)
            state = {}
            if not v5.apply_colonnade(random.Random(seed + 11), plan, state):
                continue
            pl = labels.compute_sheet_placement(rng, plan, "bti", edge_touch=False)
            lbl0, rids0 = labels.render_labels(plan, pl)
            _, n_rooms_before = labels.connected_components_class3(lbl0, connectivity=8)

            lbl = lbl0.copy()
            rids = rids0.copy()
            v5.apply_v5_labels(lbl, rids, plan, pl, state)
            col_data = state.get("colonnade")
            self.assertIsNotNone(col_data)

            _, n_rooms_after = labels.connected_components_class3(lbl, connectivity=8)
            self.assertEqual(n_rooms_before, n_rooms_after, "Веранда не должна создавать помещение")

            # Колонны веранды отмечены классом 1.
            self.assertGreater(len(col_data["px_columns"]), 0)
            for px, py, _ in col_data["px_columns"]:
                self.assertEqual(int(lbl[int(round(py)), int(round(px))]), 1)

            # Пол веранды (за вычетом колонн и стен здания) имеет класс 0.
            from PIL import ImageDraw as _ID
            f_img = Image.new("L", (pl.W, pl.H), 0)
            f_dr = _ID.Draw(f_img)
            for fp in col_data["floor_polys"]:
                pts = [(pl.ox + p[0] * pl.px_per_m, pl.oy + p[1] * pl.px_per_m) for p in fp]
                f_dr.polygon(pts, fill=1)
            floor_mask = (np.asarray(f_img, dtype=np.uint8) > 0) & (lbl0 == 0) & (~col_data["col_mask"])
            self.assertGreater(int(floor_mask.sum()), 30)
            self.assertTrue(np.all(lbl[floor_mask] == 0), "Пол веранды должен быть классом 0")
            checked += 1
        self.assertGreaterEqual(checked, 5)

    def test_v5_piers_do_not_split_hall(self):
        """Простенки и осевые колонны v5-piers имеют класс 1 и не делят зал на части."""
        checked = 0
        for seed in range(10):
            rng = random.Random(78000 + seed)
            fam = "big_rooms" if seed % 2 == 0 else "open_hall"
            plan = layout.generate_plan(rng, layout_family=fam, multi_building=False)
            state = {}
            if not v5.apply_piers(random.Random(seed + 23), plan, state):
                continue
            pl = labels.compute_sheet_placement(rng, plan, "bti", edge_touch=False)
            lbl, rids = labels.render_labels(plan, pl)
            v5.apply_v5_labels(lbl, rids, plan, pl, state)
            piers_list = state.get("piers") or []
            if not piers_list:
                continue
            for hspec in piers_list:
                rid = hspec["room_id"]
                self.assertGreater(len(hspec.get("px_stubs", [])), 0)
                rm = (rids == rid) & (lbl == 3)
                c4, _ = labels._scanline_runs_components(rm, connectivity=4)
                c8, _ = labels._scanline_runs_components(rm, connectivity=8)
                self.assertEqual(len(c4), 1, f"Простенки разделили зал {rid} (4-связность) при seed={seed}")
                self.assertEqual(len(c8), 1, f"Простенки разделили зал {rid} (8-связность) при seed={seed}")
            checked += 1
        self.assertGreaterEqual(checked, 6)

        # Полный прогон generate_sample с принудительными простенками проверяет и IoU полигонов.
        for seed in (78100, 78101, 78102):
            rgb, lbl, meta, _ = gen.generate_sample(
                seed, kind="bti", force_photo=False, layout_family="big_rooms", features={"piers": True},
            )
            self.assertIn("v5-piers", meta["tags"])
            self._assert_sample_invariants(rgb, lbl, meta)

    def test_v5_leaves_v1_to_v4_unchanged_and_writes_index_stats(self):
        """Наборы v1-v4 не меняются при тех же seed, а v5 пишет статистику v5Features в index.json."""
        expected_png = {
            "v1": {5: "46d30e17b3b791ff", 12: "f11faffe395c9506", 101: "2863b572d834c593", 202: "2f28895a72efa052", 303: "8b5e38a58d2fbf0f"},
            "v2": {5: "46d30e17b3b791ff", 12: "aeccb47be3c14b14", 101: "2863b572d834c593", 202: "2f28895a72efa052", 303: "8b5e38a58d2fbf0f"},
            "v3": {5: "46d30e17b3b791ff", 12: "aeccb47be3c14b14", 101: "2863b572d834c593", 202: "2f28895a72efa052", 303: "8b5e38a58d2fbf0f"},
            "v4": {5: "46d30e17b3b791ff", 12: "aeccb47be3c14b14", 101: "2863b572d834c593", 202: "2f28895a72efa052", 303: "8b5e38a58d2fbf0f"},
        }
        with tempfile.TemporaryDirectory() as tmp:
            for sv, seed_hashes in expected_png.items():
                sub = os.path.join(tmp, sv)
                os.makedirs(sub)
                for s, h_exp in seed_hashes.items():
                    rgb, lbl, meta, jq = gen.generate_sample(s, set_version=sv)
                    self.assertFalse(any(t.startswith("v5-") for t in meta["tags"]))
                    gen.save_sample(sub, s, rgb, lbl, meta, jq)
                    png_p = os.path.join(sub, f"{s:06d}.png")
                    with open(png_p, "rb") as f:
                        h_got = hashlib.sha256(f.read()).hexdigest()[:16]
                    self.assertEqual(h_got, h_exp, f"Разметка {sv} изменилась при seed={s}")

            # Если в v5 ни один признак v5 не сработал, пример полностью совпадает с v4 (независимый r5).
            found_same = False
            for s in range(1, 60):
                rgb4, lbl4, meta4, jq4 = gen.generate_sample(s, set_version="v4")
                rgb5, lbl5, meta5, jq5 = gen.generate_sample(s, set_version="v5")
                if not any(t.startswith("v5-") for t in meta5["tags"]):
                    found_same = True
                    self.assertEqual(jq4, jq5)
                    self.assertEqual(meta4, meta5)
                    self.assertTrue(np.array_equal(lbl4, lbl5))
                    self.assertTrue(np.array_equal(np.asarray(rgb4), np.asarray(rgb5)))
                    break
            self.assertTrue(found_same, "Не найден пример без признаков v5 для проверки независимости r5")

            # Мини-набор v5 пишет v5Features и v5FeatureFractions в index.json.
            summary = gen.generate_dataset(
                out_root=tmp, set_name="mini-v5", train_count=12, val_count=4,
                seed=888, workers=1, set_version="v5",
            )
            self.assertEqual(summary["setVersion"], "v5")
            with open(os.path.join(tmp, "mini-v5", "train", "index.json"), encoding="utf-8") as f:
                idx_data = json.load(f)
            self.assertIn("v5Features", idx_data)
            self.assertIn("v5FeatureFractions", idx_data)
            self.assertIn("v5AnyFeatureFraction", idx_data)
            self.assertIn("v5FeatureRates", idx_data["params"])

    def test_v5_feature_picker_rates(self):
        """Частоты выбора признаков v5 близки к заданным в FEATURE_RATES."""
        n = 1000
        bti_f = [v5.pick_features(random.Random(i), "bti", False) for i in range(n)]
        ev_f = [v5.pick_features(random.Random(i), "evacuation", True) for i in range(n)]
        self.assertGreater(sum(f["colonnade"] for f in bti_f) / n, 0.15)
        self.assertLess(sum(f["colonnade"] for f in bti_f) / n, 0.27)
        self.assertGreater(sum(f["window_ticks"] for f in bti_f) / n, 0.29)
        self.assertLess(sum(f["window_ticks"] for f in bti_f) / n, 0.41)
        self.assertGreater(sum(f["spaced_names"] for f in bti_f) / n, 0.19)
        self.assertLess(sum(f["spaced_names"] for f in bti_f) / n, 0.31)
        self.assertGreater(sum(f["multi"] for f in bti_f) / n, 0.06)
        self.assertLess(sum(f["multi"] for f in bti_f) / n, 0.15)
        self.assertGreater(sum(f["piers"] for f in bti_f) / n, 0.24)
        self.assertLess(sum(f["piers"] for f in bti_f) / n, 0.36)
        self.assertGreater(sum(f["panel"] for f in ev_f) / n, 0.08)
        self.assertLess(sum(f["panel"] for f in ev_f) / n, 0.17)
        self.assertGreater(sum(f["colonnade"] for f in ev_f) / n, 0.04)
        self.assertLess(sum(f["colonnade"] for f in ev_f) / n, 0.13)

    def test_v6_labels_and_invariants_across_kinds(self):
        """Набор v6 на всех видах планов: только классы 0, 1, 2, 3, 255 и полные инварианты разметки."""
        for idx, kind in enumerate(KINDS):
            for rep in range(2):
                seed = 80000 + idx * 50 + rep
                force_photo = (rep == 1) if kind in ("evacuation", "bti", "colored") else None
                rgb, lbl, meta, _ = gen.generate_sample(
                    seed, kind=kind, force_photo=force_photo, set_version="v6",
                )
                uniq = set(int(v) for v in np.unique(lbl))
                self.assertTrue(uniq.issubset(VALID_CLASSES), f"Недопустимые классы: {uniq}")
                self._assert_sample_invariants(rgb, lbl, meta)

    def test_v6_each_feature_forced_produces_tag_and_valid_labels(self):
        """Каждый признак v6 можно включить принудительно, он дает свой тег и верную разметку."""
        cases = [
            ({"site": True}, "evacuation", False, ["v6-site"]),
            ({"site": True}, "evacuation", True, ["v6-site"]),
            ({"site": True}, "bti", False, ["v6-site"]),
            ({"neighbours": True}, "bti", False, ["v6-neighbours"]),
            ({"neighbours": True}, "cad", None, ["v6-neighbours"]),
            ({"neighbours": True}, "evacuation", True, ["v6-neighbours"]),
            ({"outside_arrows": True}, "evacuation", False, ["v6-outside-arrows"]),
            ({"site": True, "outside_arrows": True}, "evacuation", True, ["v6-site", "v6-outside-arrows"]),
            ({"eaves": True}, "bti", False, ["v6-eaves"]),
            ({"eaves": True}, "colored", False, ["v6-eaves"]),
            ({"eaves": True}, "sketch", None, ["v6-eaves"]),
            ({"paper": True}, "bti", False, ["v6-paper"]),
            ({"paper": True}, "evacuation", True, ["v6-paper"]),
            ({"paper": True}, "scan", None, ["v6-paper"]),
        ]
        for idx, (feat_dict, kind, fp, exp_tags) in enumerate(cases):
            rgb, lbl, meta, _ = gen.generate_sample(
                85000 + idx * 11, kind=kind, force_photo=fp, features=dict(feat_dict),
            )
            for tag in exp_tags:
                self.assertIn(tag, meta["tags"], f"Ожидался тег {tag} для {feat_dict} ({kind})")
            self._assert_sample_invariants(rgb, lbl, meta)
            if feat_dict == {"paper": True} and fp is False:
                occ = float((lbl != 0).sum()) / lbl.size
                self.assertGreater(occ, 0.28, f"Слишком малая доля здания для v6-paper: {occ:.3f}")
                self.assertLess(occ, 0.62, f"Слишком большая доля здания для v6-paper: {occ:.3f}")

    def test_v6_site_yard_and_fence_are_outside_and_class3_unchanged(self):
        """Для v6-site двор и ограда имеют класс 0, а число пикселей класса 3 равно числу без признака."""
        from PIL import ImageDraw as _ID

        fams = ["bsp_rect", "wing_shape", "courtyard", "bsp_rect", "wing_shape", "bsp_rect"]
        for i, fam in enumerate(fams):
            seed = 86000 + i * 17
            rng = random.Random(seed)
            r6 = random.Random(seed + 101)
            kind = "evacuation" if i % 2 == 0 else "bti"
            plan = layout.generate_plan(rng, lang="ru", layout_family=fam, multi_building=False)
            feats = {"site": True}
            v6_state = {}
            pl = v6.compute_v6_placement(r6, rng, plan, kind, False, feats, v6_state)
            smeta = {}
            rgb0, _ = styles.render_sheet(rng, plan, pl, kind, lang="ru", v2={"_v5_style_meta": smeta})
            lbl0, rids0 = labels.render_labels(plan, pl)
            pre_counts = {int(v): int((rids0 == v).sum()) for v in np.unique(rids0) if v > 0}
            lbl_fin0, rooms0 = labels.finalize_and_extract_rooms(
                plan, lbl0.copy(), rids0.copy(), pl.px_per_m, pre_warp_counts=pre_counts,
            )

            lbl = lbl0.copy()
            rids = rids0.copy()
            rgb1, v6_tags = v6.render_v6_overlays(
                r6, rgb0, lbl, rids, pl, plan, kind, "ru", feats, v6_state, smeta=smeta,
            )
            self.assertIn("v6-site", v6_tags)
            self.assertTrue(np.array_equal(lbl, lbl0), "v6-site не должен менять разметку")
            self.assertEqual(int((lbl == 3).sum()), int((lbl0 == 3).sum()))

            lbl_fin1, rooms1 = labels.finalize_and_extract_rooms(
                plan, lbl.copy(), rids.copy(), pl.px_per_m, pre_warp_counts=pre_counts,
            )
            self.assertEqual(int((lbl_fin1 == 3).sum()), int((lbl_fin0 == 3).sum()))
            self.assertEqual(len(rooms1), len(rooms0))

            # Все нарисованные пиксели ограды и двора имеют класс 0 и не касаются стен здания.
            changed = np.any(np.asarray(rgb1) != np.asarray(rgb0), axis=2)
            self.assertGreater(int(changed.sum()), 40)
            self.assertTrue(np.all(lbl[changed] == 0), "Элементы v6-site попали не в класс 0")
            near1 = v2._box_any(lbl0 != 0, 1)
            self.assertFalse(np.any(changed & near1), "Линия v6-site коснулась наружной стены")

            # Вся область двора внутри контура ограды (вне здания) имеет класс 0.
            fence_poly = v6_state["site"]["fence_poly"]
            y_im = Image.new("L", (pl.W, pl.H), 0)
            _ID.Draw(y_im).polygon(fence_poly, fill=1)
            yard_mask = (np.asarray(y_im, dtype=np.uint8) > 0) & (lbl0 == 0)
            self.assertGreater(int(yard_mask.sum()), 300, "Двор внутри ограды слишком мал")
            self.assertTrue(np.all(lbl[yard_mask] == 0), "Двор внутри ограды должен быть классом 0")

    def test_v6_never_draws_over_building_and_no_lines_touch_wall(self):
        """Признаки v6 не рисуют поверх здания; линии (кроме ступеней/пандусов) не касаются наружных стен."""
        for idx, feat in enumerate(("site", "neighbours", "outside_arrows", "eaves", "paper")):
            seed = 87000 + idx * 23
            rng = random.Random(seed)
            r6 = random.Random(seed + 37)
            kind = "evacuation" if feat in ("site", "outside_arrows") else "bti"
            plan = layout.generate_plan(rng, lang="ru", layout_family="bsp_rect", multi_building=False)
            feats = {feat: True}
            v6_state = {}
            pl = v6.compute_v6_placement(r6, rng, plan, kind, False, feats, v6_state)
            smeta = {}
            rgb0, _ = styles.render_sheet(rng, plan, pl, kind, lang="ru", v2={"_v5_style_meta": smeta})
            lbl0, rids0 = labels.render_labels(plan, pl)

            lbl = lbl0.copy()
            rids = rids0.copy()
            rgb1, tags = v6.render_v6_overlays(
                r6, rgb0, lbl, rids, pl, plan, kind, "ru", feats, v6_state, smeta=smeta,
            )
            self.assertTrue(tags, f"Признак {feat} не сработал")
            self.assertTrue(np.array_equal(lbl, lbl0))
            changed = np.any(np.asarray(rgb1) != np.asarray(rgb0), axis=2)
            self.assertTrue(changed.any())
            self.assertFalse(np.any(changed & (lbl0 != 0)), f"{feat} нарисовал поверх здания")
            if feat in ("site", "neighbours", "outside_arrows"):
                near1 = v2._box_any(lbl0 != 0, 1)
                self.assertFalse(np.any(changed & near1), f"{feat} коснулся наружной стены")

    def test_v6_leaves_v1_to_v5_unchanged_and_writes_index_stats(self):
        """Наборы v1-v5 побайтово не меняются при тех же seed, а v6 пишет статистику v6Features в index.json."""
        expected_hashes = {
            "v1": {
                5: ("8af736c5ffacd786", "46d30e17b3b791ff", "c77780f61e5ef99f"),
                12: ("a0d584151118a803", "f11faffe395c9506", "ff993476900eec2a"),
                101: ("021d4300f85c9fc1", "2863b572d834c593", "bb13fcc36e35dfa0"),
                202: ("19d10f1045873792", "2f28895a72efa052", "831256657782d8d4"),
                303: ("59853059141c5b49", "8b5e38a58d2fbf0f", "b11cf30f54370f6b"),
            },
            "v2": {
                5: ("8af736c5ffacd786", "46d30e17b3b791ff", "c77780f61e5ef99f"),
                12: ("da12babd52f1c755", "aeccb47be3c14b14", "bea113437c491d8b"),
                101: ("021d4300f85c9fc1", "2863b572d834c593", "bb13fcc36e35dfa0"),
                202: ("9e2cfa99e2749191", "2f28895a72efa052", "abfdec62aa055726"),
                303: ("3fd2ceefb21e5dc5", "8b5e38a58d2fbf0f", "c31353f677105577"),
            },
            "v3": {
                5: ("34a3b5cd919d5343", "46d30e17b3b791ff", "e7eabf6fe166a144"),
                12: ("da12babd52f1c755", "aeccb47be3c14b14", "bea113437c491d8b"),
                101: ("8620ff9ecffd2314", "2863b572d834c593", "dca167834fe92337"),
                202: ("9e2cfa99e2749191", "2f28895a72efa052", "abfdec62aa055726"),
                303: ("3e5d4b891ee99947", "8b5e38a58d2fbf0f", "fc539a18f97d78d2"),
            },
            "v4": {
                5: ("ec1dabf2da7dcc31", "46d30e17b3b791ff", "dc31c9c0f594d065"),
                12: ("e1275bf540e9a434", "aeccb47be3c14b14", "91f7765a3d4bee92"),
                101: ("929446195f34ad30", "2863b572d834c593", "64b7b544754ddf65"),
                202: ("9e2cfa99e2749191", "2f28895a72efa052", "abfdec62aa055726"),
                303: ("3e5d4b891ee99947", "8b5e38a58d2fbf0f", "fc539a18f97d78d2"),
            },
            "v5": {
                5: ("05c02438af732180", "4dc4de5ac238c00e", "6c0acd51315c4439"),
                12: ("6fa4c085c52f205b", "aeccb47be3c14b14", "93e454ef22ab4f40"),
                101: ("929446195f34ad30", "2863b572d834c593", "64b7b544754ddf65"),
                202: ("9e2cfa99e2749191", "2f28895a72efa052", "abfdec62aa055726"),
                303: ("3e5d4b891ee99947", "8b5e38a58d2fbf0f", "fc539a18f97d78d2"),
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            for sv, seed_map in expected_hashes.items():
                sub = os.path.join(tmp, sv)
                os.makedirs(sub)
                for s, (h_jpg, h_png, h_json) in seed_map.items():
                    rgb, lbl, meta, jq = gen.generate_sample(s, set_version=sv)
                    self.assertFalse(any(t.startswith("v6-") for t in meta["tags"]))
                    gen.save_sample(sub, s, rgb, lbl, meta, jq)
                    for ext, h_exp in (("jpg", h_jpg), ("png", h_png), ("json", h_json)):
                        p = os.path.join(sub, f"{s:06d}.{ext}")
                        with open(p, "rb") as f:
                            h_got = hashlib.sha256(f.read()).hexdigest()[:16]
                        self.assertEqual(h_got, h_exp, f"Файл {sv} .{ext} изменился при seed={s}")

            # Если в v6 ни один признак v6 не сработал, пример полностью совпадает с v5 (независимый r6).
            found_same = False
            for s in range(1, 60):
                rgb5, lbl5, meta5, jq5 = gen.generate_sample(s, set_version="v5")
                rgb6, lbl6, meta6, jq6 = gen.generate_sample(s, set_version="v6")
                if not any(t.startswith("v6-") for t in meta6["tags"]):
                    found_same = True
                    self.assertEqual(jq5, jq6)
                    self.assertEqual(meta5, meta6)
                    self.assertTrue(np.array_equal(lbl5, lbl6))
                    self.assertTrue(np.array_equal(np.asarray(rgb5), np.asarray(rgb6)))
                    break
            self.assertTrue(found_same, "Не найден пример без признаков v6 для проверки независимости r6")

            # Мини-набор v6 пишет v6Features и v6FeatureFractions в index.json.
            summary = gen.generate_dataset(
                out_root=tmp, set_name="mini-v6", train_count=14, val_count=4,
                seed=999, workers=1, set_version="v6",
            )
            self.assertEqual(summary["setVersion"], "v6")
            with open(os.path.join(tmp, "mini-v6", "train", "index.json"), encoding="utf-8") as f:
                idx_data = json.load(f)
            self.assertIn("v6Features", idx_data)
            self.assertIn("v6FeatureFractions", idx_data)
            self.assertIn("v6AnyFeatureFraction", idx_data)
            self.assertIn("v6FeatureRates", idx_data["params"])

    def test_v6_feature_picker_rates(self):
        """Частоты выбора признаков v6 близки к заданным в FEATURE_RATES."""
        n = 1000
        ev_f = [v6.pick_features(random.Random(i), "evacuation", False) for i in range(n)]
        bti_f = [v6.pick_features(random.Random(i), "bti", False) for i in range(n)]
        col_f = [v6.pick_features(random.Random(i), "colored", False) for i in range(n)]

        ev_site = sum(f["site"] for f in ev_f)
        ev_arr = sum(f["outside_arrows"] for f in ev_f)
        self.assertGreater(ev_site / n, 0.32)
        self.assertLess(ev_site / n, 0.46)
        self.assertGreater(ev_arr / max(1, ev_site), 0.34)
        self.assertLess(ev_arr / max(1, ev_site), 0.50)
        self.assertTrue(all(f["site"] for f in ev_f if f["outside_arrows"]))
        self.assertEqual(sum(f["outside_arrows"] for f in bti_f), 0)

        self.assertGreater(sum(f["site"] for f in bti_f) / n, 0.21)
        self.assertLess(sum(f["site"] for f in bti_f) / n, 0.33)
        self.assertGreater(sum(f["neighbours"] for f in bti_f) / n, 0.17)
        self.assertLess(sum(f["neighbours"] for f in bti_f) / n, 0.28)
        self.assertGreater(sum(f["eaves"] for f in bti_f) / n, 0.19)
        self.assertLess(sum(f["eaves"] for f in bti_f) / n, 0.31)

        self.assertGreater(sum(f["site"] for f in col_f) / n, 0.10)
        self.assertLess(sum(f["site"] for f in col_f) / n, 0.21)
        self.assertGreater(sum(f["paper"] for f in col_f) / n, 0.11)
        self.assertLess(sum(f["paper"] for f in col_f) / n, 0.21)


if __name__ == "__main__":
    unittest.main()
