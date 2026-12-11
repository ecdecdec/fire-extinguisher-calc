"""Проверки генератора синтетических планов с текстом (tools/ocr/synth_text.py)."""

import json
import os
import sys
import tempfile
import unittest

import numpy as np

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from tools.ocr import synth_text as st


class TestSynthText(unittest.TestCase):
    def test_deterministic(self):
        img1, meta1 = st.generate_one(seed=42, plan_idx=3)
        img2, meta2 = st.generate_one(seed=42, plan_idx=3)
        self.assertEqual(meta1, meta2)
        self.assertTrue(np.array_equal(np.asarray(img1), np.asarray(img2)))

        img3, meta3 = st.generate_one(seed=42, plan_idx=4)
        self.assertNotEqual(meta1, meta3)

    def test_every_label_inside_its_room(self):
        for idx in range(20):
            img, meta = st.generate_one(seed=7, plan_idx=idx)
            self.assertEqual((img.width, img.height), (meta["w"], meta["h"]))
            self.assertGreater(meta["scale"], 0)
            by_id = {r["id"]: r for r in meta["rooms"]}
            self.assertGreater(len(by_id), 0)
            for lb in meta["labels"]:
                self.assertIn(lb["roomId"], by_id)
                self.assertIn(lb["kind"], ("name", "area", "number"))
                self.assertIn(lb["angle"], (0, 90, 270))
                box = lb["box"]
                self.assertEqual(len(box), 4)
                self.assertGreater(box[2], box[0])
                self.assertGreater(box[3], box[1])
                self.assertGreaterEqual(box[0], 0)
                self.assertGreaterEqual(box[1], 0)
                self.assertLessEqual(box[2], meta["w"])
                self.assertLessEqual(box[3], meta["h"])
                room = by_id[lb["roomId"]]
                self.assertTrue(
                    st.box_inside_poly(room["poly"], box),
                    f"план {meta['id']} помещение {room['id']} надпись {lb['text']!r} вне контура",
                )

    def test_styles_rotated_and_coverage(self):
        styles = set()
        purposes = set()
        has_kz = False
        has_rot = False
        narrow_corr = 0
        narrow_corr_rot = 0
        bti_area_only = 0
        for idx in range(36):
            _, meta = st.generate_one(seed=1, plan_idx=idx)
            styles.add(meta["style"])
            by_id = {r["id"]: r for r in meta["rooms"]}
            labels_by_room = {}
            for lb in meta["labels"]:
                labels_by_room.setdefault(lb["roomId"], []).append(lb)
                if lb["angle"] in (90, 270):
                    has_rot = True
                if any(ch in "ӘәҒғҚқҢңӨөҰұҮүҺһІі" for ch in lb["text"]):
                    has_kz = True
                if meta["style"] == "evac":
                    self.assertEqual(lb["kind"], "name")
                if lb["kind"] == "name":
                    r = by_id[lb["roomId"]]
                    xs = [p[0] for p in r["poly"]]
                    ys = [p[1] for p in r["poly"]]
                    bw, bh = max(xs) - min(xs), max(ys) - min(ys)
                    if r["purpose"] == "corridor" and max(bw, bh) / max(1.0, min(bw, bh)) >= 3.5:
                        narrow_corr += 1
                        if lb["angle"] in (90, 270):
                            narrow_corr_rot += 1
            for r in meta["rooms"]:
                if r["purpose"]:
                    purposes.add(r["purpose"])
                r_kinds = {lb["kind"] for lb in labels_by_room.get(r["id"], [])}
                if meta["style"] == "bti" and "area" in r_kinds and "name" not in r_kinds:
                    bti_area_only += 1
        self.assertEqual(styles, {"bti", "evac"})
        self.assertGreaterEqual(len(purposes), 15)
        self.assertTrue(has_kz, "в наборе нет казахских названий")
        self.assertTrue(has_rot, "в наборе нет повёрнутых надписей")
        self.assertGreater(narrow_corr, 10)
        rot_share = narrow_corr_rot / narrow_corr
        self.assertGreaterEqual(rot_share, 0.35, f"слишком мало повёрнутых коридоров: {narrow_corr_rot}/{narrow_corr}")
        self.assertLessEqual(rot_share, 0.70, f"слишком много повёрнутых коридоров: {narrow_corr_rot}/{narrow_corr}")
        self.assertGreater(bti_area_only, 0, "в БТИ нет помещений только с номером и площадью")

    def test_cli_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            st.main(["--count", "4", "--seed", "5", "--out", tmp])
            for i in range(1, 5):
                png = os.path.join(tmp, f"{i:03d}.png")
                js = os.path.join(tmp, f"{i:03d}.json")
                self.assertTrue(os.path.exists(png))
                self.assertTrue(os.path.exists(js))
                with open(js, "r", encoding="utf-8") as f:
                    meta = json.load(f)
                self.assertEqual(meta["id"], f"{i:03d}")


if __name__ == "__main__":
    unittest.main()
