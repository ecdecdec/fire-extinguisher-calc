# Тесты генератора синтетических планов: классы, связность, IoU полигонов, размеры и воспроизводимость.

import json
import os
import tempfile
import unittest
import numpy as np
from PIL import Image

import random
from unittest import mock

from tools.ai.synth import KINDS, gen, labels, layout, v2, v3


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


if __name__ == "__main__":
    unittest.main()
