# Тесты надписей на полях (признак v3 «margins»): рисуются только по бумаге вне плана, разметку не трогают.

import random
import unittest
import numpy as np

from tools.ai.synth import labels, layout, margins, styles


def _sheet(seed, kind):
    rng = random.Random(seed)
    plan = layout.generate_plan(rng, lang="ru")
    pl = labels.compute_sheet_placement(rng, plan, kind)
    rgb, _ = styles.render_sheet(rng, plan, pl, kind, lang="ru", v2={})
    lbl, _ = labels.render_labels(plan, pl)
    return plan, pl, rgb, lbl


class TestMargins(unittest.TestCase):
    def test_only_outside_and_labels_untouched(self):
        drawn = {"v3-margin-exit": 0, "v3-margin-scale": 0, "v3-margin-north": 0, "v3-margin-note": 0}
        for seed in range(24):
            kind = "evacuation" if seed % 2 == 0 else "bti"
            plan, pl, rgb, lbl = _sheet(1000 + seed, kind)
            lbl0 = lbl.copy()
            out, tags = margins.draw_margins(random.Random(seed), rgb, lbl, pl, plan, kind, "ru")
            self.assertTrue(np.array_equal(lbl, lbl0), "разметка изменилась")
            changed = np.any(np.asarray(out) != np.asarray(rgb), axis=2)
            # ни одного изменённого пикселя на здании и вплотную к нему
            near = lbl != 0
            near = near | np.roll(near, 1, 0) | np.roll(near, -1, 0) | np.roll(near, 1, 1) | np.roll(near, -1, 1)
            self.assertFalse(np.any(changed & near), f"seed {seed}: надпись залезла на план")
            if tags:
                self.assertTrue(changed.any(), f"seed {seed}: теги {tags} без рисунка")
            for t in tags:
                drawn[t] += 1
        self.assertGreater(drawn["v3-margin-exit"], 4, drawn)
        self.assertGreater(drawn["v3-margin-scale"], 4, drawn)

    def test_deterministic(self):
        plan, pl, rgb, lbl = _sheet(77, "evacuation")
        a, ta = margins.draw_margins(random.Random(5), rgb, lbl, pl, plan, "evacuation", "kz")
        b, tb = margins.draw_margins(random.Random(5), rgb, lbl, pl, plan, "evacuation", "kz")
        self.assertEqual(ta, tb)
        self.assertTrue(np.array_equal(np.asarray(a), np.asarray(b)))

    def test_exit_labels_close_to_building(self):
        # хотя бы часть надписей «Выход» стоит у наружной стены, где сеть путает их с помещениями
        close = 0
        for seed in range(16):
            plan, pl, rgb, lbl = _sheet(2000 + seed, "evacuation")
            r = random.Random(seed)
            arr = np.asarray(rgb)
            free = margins._Free(arr, lbl)
            img = rgb.copy()
            from PIL import ImageDraw
            n = margins._draw_exit_labels(r, ImageDraw.Draw(img), free, plan, pl, lbl, "ru")
            if not n:
                continue
            changed = np.any(np.asarray(img) != arr, axis=2)
            ys, xs = np.nonzero(changed)
            by, bx = np.nonzero(lbl != 0)
            d = np.min(np.hypot(xs[:, None][:200] - bx[None, ::50], ys[:, None][:200] - by[None, ::50]))
            if d <= 2.0 * pl.px_per_m + 4:
                close += 1
        self.assertGreater(close, 5)


if __name__ == "__main__":
    unittest.main()
