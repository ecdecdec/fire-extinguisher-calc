# Тесты генератора синтетических планов: классы, связность, IoU полигонов, размеры и воспроизводимость.

import json
import os
import tempfile
import unittest
import numpy as np
from PIL import Image

from tools.ai.synth import KINDS, gen, labels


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


if __name__ == "__main__":
    unittest.main()
