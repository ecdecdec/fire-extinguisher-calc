# Геометрические и фотометрические искажения для стилей scan и photo (рамка, перспектива, блики, свет, шум).

import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import labels as lbl_mod


def _solve_perspective_coeffs(dst_pts, src_pts):
    """Решает 8 коэффициентов гомографии Pillow PERSPECTIVE (dst -> src)."""
    A = np.zeros((8, 8), dtype=np.float64)
    B = np.zeros(8, dtype=np.float64)
    for i in range(4):
        x, y = dst_pts[i]
        u, v = src_pts[i]
        A[2 * i] = [x, y, 1.0, 0.0, 0.0, 0.0, -x * u, -y * u]
        B[2 * i] = u
        A[2 * i + 1] = [0.0, 0.0, 0.0, x, y, 1.0, -x * v, -y * v]
        B[2 * i + 1] = v
    coeffs = np.linalg.solve(A, B)
    return tuple(float(v) for v in coeffs)


def _solve_affine_rotation(W, H, angle_deg, scale=1.0):
    """Матрица обратного аффинного поворота (dst -> src) вокруг центра."""
    rad = math.radians(-angle_deg)
    ca = math.cos(rad) / scale
    sa = math.sin(rad) / scale
    cx, cy = 0.5 * W, 0.5 * H
    tx = cx - ca * cx + sa * cy
    ty = cy - sa * cx - ca * cy
    return (ca, -sa, tx, sa, ca, ty)


def _nprng(rng):
    return np.random.default_rng(rng.randrange(0, 2**32))


def _make_smooth_noise(nrng, H, W, grid_h=8, grid_w=8):
    """Гладкое низкочастотное поле [0, 1] через билинейный апскейл малой сетки."""
    small = nrng.uniform(0.0, 1.0, size=(grid_h, grid_w)).astype(np.float32)
    im = Image.fromarray((small * 255.0).astype(np.uint8), mode="L")
    up = im.resize((W, H), Image.Resampling.BICUBIC)
    return np.asarray(up, dtype=np.float32) / 255.0


# --- Искажения скана (scan) ---

def apply_scan_degradation(rng, rgb_img, label_u8, room_ids_i32, px_per_m):
    """Добавляет перекос до 3 град, пожелтение, сгибы, низкий контраст, пыль или синьку (blueprint)."""
    W, H = rgb_img.size
    nrng = _nprng(rng)
    tags = []

    is_blueprint = rng.random() < 0.24
    arr = np.asarray(rgb_img, dtype=np.float32)

    if is_blueprint:
        tags.append("blueprint")
        # Инвертируем чертеж: белые/светло-голубые линии на глубоком синем фоне синьки.
        gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
        ink = np.clip((245.0 - gray) / 220.0, 0.0, 1.0)
        bg = np.array([
            rng.uniform(16, 38),
            rng.uniform(76, 118),
            rng.uniform(138, 178),
        ], dtype=np.float32)
        fg = np.array([
            rng.uniform(225, 248),
            rng.uniform(234, 250),
            rng.uniform(236, 252),
        ], dtype=np.float32)
        mottle = (_make_smooth_noise(nrng, H, W, 10, 10) - 0.5) * 22.0
        arr = bg[None, None, :] + ink[:, :, None] * (fg - bg)[None, None, :] + mottle[:, :, None]
        bg_fill = tuple(int(np.clip(c, 0, 255)) for c in bg)
    else:
        # Пожелтение / состаривание бумаги.
        tint = np.array([
            rng.uniform(0.92, 1.00),
            rng.uniform(0.87, 0.97),
            rng.uniform(0.75, 0.92),
        ], dtype=np.float32)
        arr = arr * tint[None, None, :]
        # Неоднородный фон бумаги (пятна возраста / фактура).
        paper_tex = (_make_smooth_noise(nrng, H, W, 12, 12) - 0.5) * rng.uniform(10.0, 26.0)
        arr += paper_tex[:, :, None]
        # Пониженный контраст / выцветание.
        contrast = rng.uniform(0.68, 0.95)
        mean_v = rng.uniform(175.0, 215.0)
        arr = (arr - mean_v) * contrast + mean_v + rng.uniform(-12.0, 6.0)
        # Легкая тень переплета книги с одного края (иногда).
        if rng.random() < 0.35:
            xs = np.linspace(0.0, 1.0, W, dtype=np.float32)
            if rng.random() < 0.5:
                xs = 1.0 - xs
            gutter = np.exp(-xs * rng.uniform(9.0, 16.0)) * rng.uniform(22.0, 48.0)
            arr -= gutter[None, :, None]
        bg_fill = tuple(int(np.clip(240 * t, 180, 248)) for t in tint)

    # Сгибы бумаги (1-3 полосы светлой и темной тени).
    if rng.random() < 0.65:
        tags.append("folds")
        n_folds = rng.randint(1, 3)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        for _ in range(n_folds):
            if rng.random() < 0.5:
                # Горизонтальный сгиб с легким наклоном.
                y_pos = rng.uniform(0.2, 0.8) * H
                slope = rng.uniform(-0.04, 0.04)
                dist = (yy - y_pos) - slope * (xx - 0.5 * W)
            else:
                x_pos = rng.uniform(0.2, 0.8) * W
                slope = rng.uniform(-0.04, 0.04)
                dist = (xx - x_pos) - slope * (yy - 0.5 * H)
            width = rng.uniform(2.5, 6.5)
            amp = rng.uniform(12.0, 30.0)
            fold_prof = amp * (dist / width) * np.exp(-0.5 * (dist / width) ** 2)
            arr += fold_prof[:, :, None]

    # Мелкая пыль, крапинки и зерно сканера.
    noise = nrng.normal(0.0, rng.uniform(2.5, 7.5), size=(H, W, 3)).astype(np.float32)
    arr += noise
    speck_rate = rng.uniform(0.0005, 0.0035)
    specks = nrng.random((H, W))
    arr[specks < speck_rate] *= rng.uniform(0.35, 0.65)
    arr[specks > 1.0 - speck_rate * 0.5] = np.minimum(255.0, arr[specks > 1.0 - speck_rate * 0.5] + 45.0)

    rgb_deg = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")

    # Легкое размытие оптики сканера.
    if rng.random() < 0.45:
        rgb_deg = rgb_deg.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.3, 0.8)))

    # Перекос скана до +-3 градусов (одинаковый для RGB и разметки).
    angle = rng.uniform(-3.0, 3.0)
    if abs(angle) > 0.25:
        tags.append("skew")
        coeffs = _solve_affine_rotation(W, H, angle, scale=rng.uniform(0.96, 1.0))
        rgb_deg, label_u8, room_ids_i32 = lbl_mod.warp_with_labels(
            rgb_deg, label_u8, room_ids_i32, (W, H),
            Image.Transform.AFFINE, coeffs, bg_rgb=bg_fill,
        )

    jpeg_q = rng.randint(68, 88)
    return rgb_deg, label_u8, room_ids_i32, px_per_m, jpeg_q, tags


# --- Текстуры стен и рамок для фото (photo) ---

def _make_wall_background(rng, nrng, W, H):
    """Создает правдоподобный фон стены, двери или стола вокруг листа (класс 0)."""
    wall_type = rng.choice(["plaster", "plaster", "wood_door", "painted_green", "desk"])
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    if wall_type == "wood_door":
        # Вертикальная текстура деревянной двери/панели (как в evac-wall-panel).
        base = np.array([rng.uniform(130, 175), rng.uniform(106, 146), rng.uniform(82, 118)], dtype=np.float32)
        stripes = _make_smooth_noise(nrng, H, W, 6, 48)
        fine = _make_smooth_noise(nrng, H, W, 24, 96)
        tex = (stripes - 0.5) * 32.0 + (fine - 0.5) * 14.0
        arr = base[None, None, :] + tex[:, :, None]
    elif wall_type == "painted_green":
        # Крашеная стена в коридоре школы/учреждения (как evac-angle-green).
        base = rng.choice([
            np.array([154.0, 178.0, 144.0], dtype=np.float32),
            np.array([138.0, 162.0, 158.0], dtype=np.float32),
            np.array([186.0, 176.0, 148.0], dtype=np.float32),
        ])
        mottle = (_make_smooth_noise(nrng, H, W, 8, 8) - 0.5) * 24.0
        grain = nrng.normal(0.0, 3.0, size=(H, W, 1)).astype(np.float32)
        arr = base[None, None, :] + mottle[:, :, None] + grain
    elif wall_type == "desk":
        # Поверхность стола (темное дерево или серый ламинат, как photo-drawing-table).
        base = rng.choice([
            np.array([62.0, 56.0, 52.0], dtype=np.float32),
            np.array([112.0, 92.0, 74.0], dtype=np.float32),
            np.array([96.0, 100.0, 104.0], dtype=np.float32),
        ])
        mottle = (_make_smooth_noise(nrng, H, W, 10, 10) - 0.5) * 20.0
        arr = base[None, None, :] + mottle[:, :, None]
    else:
        # Светлая/средняя штукатурка или офисная стена (бежевая, серая, оливковая).
        base = rng.choice([
            np.array([196.0, 190.0, 174.0], dtype=np.float32),
            np.array([168.0, 170.0, 172.0], dtype=np.float32),
            np.array([142.0, 152.0, 148.0], dtype=np.float32),
            np.array([208.0, 198.0, 180.0], dtype=np.float32),
            np.array([118.0, 124.0, 118.0], dtype=np.float32),
        ])
        mottle = (_make_smooth_noise(nrng, H, W, 9, 9) - 0.5) * 22.0
        grain = nrng.normal(0.0, 2.8, size=(H, W, 1)).astype(np.float32)
        arr = base[None, None, :] + mottle[:, :, None] + grain

    return np.clip(arr, 0, 255).astype(np.uint8)


def _wrap_sheet_in_frame(rng, nrng, sheet_img, label_u8, room_ids_i32, thin_panel=False):
    """Оборачивает лист в рамку (дерево, металл, пластик, паспарту или без рамки) и расширяет разметку нулями."""
    sw, sh = sheet_img.size
    if thin_panel:
        frame_style = rng.choice(["plastic", "metal", "none", "wood"])
    else:
        frame_style = rng.choice(["wood", "plastic", "metal", "dark_mat", "none"])

    if frame_style == "none":
        pad = 2
        fw, fh = sw + 2 * pad, sh + 2 * pad
        framed = Image.new("RGB", (fw, fh), (220, 220, 215))
        framed.paste(sheet_img, (pad, pad))
    else:
        if thin_panel:
            mat_w = 0
            bar_w = rng.randint(4, 10)
        else:
            mat_w = rng.randint(10, 26) if frame_style == "dark_mat" else rng.randint(0, 5)
            bar_w = rng.randint(14, 30) if frame_style == "wood" else rng.randint(8, 20)
        pad = mat_w + bar_w
        fw, fh = sw + 2 * pad, sh + 2 * pad

        if frame_style == "wood":
            base = rng.choice([(158, 128, 86), (132, 98, 62), (176, 150, 108)])
            tex = (_make_smooth_noise(nrng, fh, fw, 12, 40) - 0.5) * 26.0
            f_arr = np.clip(np.array(base, dtype=np.float32)[None, None, :] + tex[:, :, None], 0, 255).astype(np.uint8)
            framed = Image.fromarray(f_arr, mode="RGB")
        elif frame_style == "metal":
            base = rng.choice([(148, 152, 156), (112, 116, 122), (172, 168, 156)])
            gx = np.linspace(-22.0, 22.0, fw, dtype=np.float32)[None, :, None]
            gy = np.linspace(14.0, -14.0, fh, dtype=np.float32)[:, None, None]
            f_arr = np.clip(np.array(base, dtype=np.float32)[None, None, :] + gx + gy, 0, 255).astype(np.uint8)
            framed = Image.fromarray(f_arr, mode="RGB")
        elif frame_style == "dark_mat":
            base = rng.choice([(42, 38, 36), (34, 44, 58), (58, 44, 36)])
            framed = Image.new("RGB", (fw, fh), base)
        else:
            # Синяя, черная или коричневая пластиковая рамка (как evac-angle-green).
            base = rng.choice([(24, 42, 118), (32, 34, 38), (94, 52, 36), (26, 86, 52)])
            framed = Image.new("RGB", (fw, fh), base)

        dr = ImageDraw.Draw(framed)
        # Паспарту внутри рамки.
        if mat_w > 0:
            mat_col = rng.choice([(236, 232, 222), (245, 245, 242), (226, 224, 218)])
            dr.rectangle((bar_w, bar_w, fw - bar_w - 1, fh - bar_w - 1), fill=mat_col, outline=(110, 108, 104), width=1)
        # Угловые стыки багета (45 градусов) и внутренняя тень рамки.
        dr.line([(0, 0), (bar_w, bar_w)], fill=(45, 38, 30), width=1)
        dr.line([(fw - 1, 0), (fw - 1 - bar_w, bar_w)], fill=(45, 38, 30), width=1)
        dr.line([(0, fh - 1), (bar_w, fh - 1 - bar_w)], fill=(45, 38, 30), width=1)
        dr.line([(fw - 1, fh - 1), (fw - 1 - bar_w, fh - 1 - bar_w)], fill=(45, 38, 30), width=1)
        # Вставляем лист.
        framed.paste(sheet_img, (pad, pad))
        # Тонкая внутренняя тень от кромки рамки на бумагу.
        dr.rectangle((pad - 1, pad - 1, pad + sw, pad + sh), outline=(72, 70, 66), width=2)

    lbl_pad = np.zeros((fh, fw), dtype=np.uint8)
    lbl_pad[pad:pad + sh, pad:pad + sw] = label_u8
    rid_pad = np.zeros((fh, fw), dtype=np.int32)
    rid_pad[pad:pad + sh, pad:pad + sw] = room_ids_i32
    return framed, lbl_pad, rid_pad, frame_style


def _project_3d_quad(fw, fh, yaw_deg, pitch_deg, roll_deg, focal_mult=2.0):
    """Проецирует 4 угла плоской рамки (fw x fh) камерой с наклоном до 25 градусов."""
    ya = math.radians(yaw_deg)
    pi = math.radians(pitch_deg)
    ro = math.radians(roll_deg)

    cy, sy = math.cos(ya), math.sin(ya)
    cp, sp = math.cos(pi), math.sin(pi)
    cr, sr = math.cos(ro), math.sin(ro)

    # Матрица поворота R = Rz(roll) * Rx(pitch) * Ry(yaw).
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=np.float64)
    Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float64)
    Rz = np.array([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], dtype=np.float64)
    R = Rz @ Rx @ Ry

    f = focal_mult * max(fw, fh)
    z0 = f
    hw, hh = 0.5 * fw, 0.5 * fh
    corners_3d = [(-hw, -hh, 0.0), (hw, -hh, 0.0), (hw, hh, 0.0), (-hw, hh, 0.0)]
    pts_2d = []
    for x, y, z in corners_3d:
        rx, ry, rz = R @ np.array([x, y, z])
        denom = max(10.0, z0 + rz)
        pts_2d.append((f * rx / denom, f * ry / denom))
    return pts_2d


def apply_photo_degradation(rng, sheet_img, label_u8, room_ids_i32, px_per_m, panel_mode=False):
    """Оборачивает план в рамку на стене, применяет перспективу до 25 град, свет, блики, размытие и шум."""
    nrng = _nprng(rng)
    tags = ["photo"]

    # 1. Рамка вокруг листа.
    if panel_mode:
        framed, lbl_pad, rid_pad, frame_style = _wrap_sheet_in_frame(rng, nrng, sheet_img, label_u8, room_ids_i32, thin_panel=True)
    else:
        framed, lbl_pad, rid_pad, frame_style = _wrap_sheet_in_frame(rng, nrng, sheet_img, label_u8, room_ids_i32)
    fw, fh = framed.size
    if frame_style != "none":
        tags.append(f"frame-{frame_style}")

    # 2. Перспектива до 25 градусов (для стенда v5-panel чуть мягче, чтобы малый план оставался читаемым).
    tilt_total = rng.uniform(2.0, 17.0) if panel_mode else rng.uniform(3.0, 25.0)
    tilt_dir = rng.uniform(0.0, math.tau)
    yaw = tilt_total * math.cos(tilt_dir)
    pitch = tilt_total * math.sin(tilt_dir)
    roll = rng.uniform(-3.8, 3.8)
    if tilt_total >= 10.0:
        tags.append("perspective")

    proj = _project_3d_quad(fw, fh, yaw, pitch, roll, focal_mult=rng.uniform(1.65, 2.6))
    xs = [p[0] for p in proj]
    ys = [p[1] for p in proj]
    pw = max(xs) - min(xs)
    ph = max(ys) - min(ys)

    # Размер итогового кадра: длинная сторона ровно 512, короткая 256..512.
    # Три реальных варианта кадрирования: плотный крупный план (рамка у края), обычный, широкий со стеной.
    crop_r = rng.random()
    if panel_mode:
        margin_frac = rng.uniform(0.02, 0.13)
        shift_lim = 0.55
    elif crop_r < 0.24:
        margin_frac = rng.uniform(-0.02, 0.025)
        shift_lim = 0.25
        tags.append("tight-crop")
    elif crop_r < 0.78:
        margin_frac = rng.uniform(0.03, 0.13)
        shift_lim = 0.45
    else:
        margin_frac = rng.uniform(0.13, 0.22)
        shift_lim = 0.75
        tags.append("wide-wall")

    out_aspect = (pw / max(1.0, ph)) * rng.uniform(0.92, 1.14)
    out_aspect = max(0.55, min(1.85, out_aspect))
    if out_aspect >= 1.0:
        W_out = 512
        H_out = max(256, min(512, int(round(512.0 / out_aspect))))
    else:
        H_out = 512
        W_out = max(256, min(512, int(round(512.0 * out_aspect))))
    W_out = (W_out // 2) * 2
    H_out = (H_out // 2) * 2

    avail_w = W_out * (1.0 - 2.0 * margin_frac)
    avail_h = H_out * (1.0 - 2.0 * margin_frac)
    fit_s = min(avail_w / max(1.0, pw), avail_h / max(1.0, ph))

    cx_p = 0.5 * (min(xs) + max(xs))
    cy_p = 0.5 * (min(ys) + max(ys))
    jx = rng.uniform(-shift_lim, shift_lim) * max(0.0, W_out - pw * fit_s) * 0.5
    jy = rng.uniform(-shift_lim, shift_lim) * max(0.0, H_out - ph * fit_s) * 0.5
    dst_pts = [
        (0.5 * W_out + jx + (p[0] - cx_p) * fit_s, 0.5 * H_out + jy + (p[1] - cy_p) * fit_s)
        for p in proj
    ]
    src_pts = [(0.0, 0.0), (float(fw), 0.0), (float(fw), float(fh)), (0.0, float(fh))]
    coeffs = _solve_perspective_coeffs(dst_pts, src_pts)

    # Оцениваем средний масштаб в итоговых пикселях для pxPerM.
    quad_area = 0.5 * abs(sum(
        dst_pts[i][0] * dst_pts[(i + 1) % 4][1] - dst_pts[(i + 1) % 4][0] * dst_pts[i][1]
        for i in range(4)
    ))
    eff_scale = math.sqrt(max(1.0, quad_area) / max(1.0, float(fw * fh)))
    eff_px_per_m = px_per_m * eff_scale

    # 3. Накладываем искаженную рамку на фон стены с мягкой падающей тенью.
    wall_arr = _make_wall_background(rng, nrng, W_out, H_out).astype(np.float32)

    # Тень от рамки на стене (смещенная маска четырехугольника).
    sh_dx = rng.uniform(-8.0, 8.0)
    sh_dy = rng.uniform(3.0, 11.0)
    sh_mask_img = Image.new("L", (W_out, H_out), 0)
    ImageDraw.Draw(sh_mask_img).polygon([(p[0] + sh_dx, p[1] + sh_dy) for p in dst_pts], fill=255)
    sh_mask_img = sh_mask_img.filter(ImageFilter.GaussianBlur(radius=rng.uniform(4.0, 9.0)))
    sh_alpha = (np.asarray(sh_mask_img, dtype=np.float32) / 255.0) * rng.uniform(0.25, 0.52)
    wall_arr *= (1.0 - sh_alpha[:, :, None])

    # Перспективное преобразование рамки + маски и разметки (одни и те же coeffs!).
    warped_rgb, lbl_out, rid_out = lbl_mod.warp_with_labels(
        framed, lbl_pad, rid_pad, (W_out, H_out),
        Image.Transform.PERSPECTIVE, coeffs, bg_rgb=(0, 0, 0),
    )
    alpha_src = Image.new("L", (fw, fh), 255)
    alpha_warped = alpha_src.transform(
        (W_out, H_out), Image.Transform.PERSPECTIVE, coeffs,
        resample=Image.Resampling.BILINEAR, fillcolor=0,
    )
    alpha = np.asarray(alpha_warped, dtype=np.float32)[:, :, None] / 255.0
    comp = np.asarray(warped_rgb, dtype=np.float32) * alpha + wall_arr * (1.0 - alpha)

    # 4. Неравномерное освещение и теневой градиент.
    yy, xx = np.mgrid[0:H_out, 0:W_out].astype(np.float32)
    nx = (xx / max(1.0, W_out - 1)) * 2.0 - 1.0
    ny = (yy / max(1.0, H_out - 1)) * 2.0 - 1.0
    ang_l = rng.uniform(0.0, math.tau)
    grad_dir = nx * math.cos(ang_l) + ny * math.sin(ang_l)
    grad_strength = rng.uniform(0.08, 0.28)
    vignette = 1.0 - rng.uniform(0.05, 0.22) * (nx * nx + ny * ny) * 0.5
    light = np.clip(1.0 + grad_strength * grad_dir, 0.58, 1.28) * vignette
    # Общая яркость кадра (чуть недосвеченный или нормальный снимок).
    light *= rng.uniform(0.76, 1.06)
    # Резковатая диагональная тень от снимающего или проема (в ~25% фото).
    if rng.random() < 0.25:
        tags.append("shadow-band")
        ang_s = rng.uniform(0.0, math.tau)
        off_s = rng.uniform(-0.35, 0.55)
        soft_s = rng.uniform(0.08, 0.28)
        d_s = (nx * math.cos(ang_s) + ny * math.sin(ang_s) - off_s) / soft_s
        sh_prof = 1.0 - rng.uniform(0.18, 0.42) * (1.0 / (1.0 + np.exp(-np.clip(d_s, -12.0, 12.0))))
        light *= sh_prof
    comp *= light[:, :, None]

    # Небольшие сгибы бумаги на листе без рамки (как evac-de-1).
    if frame_style == "none" and rng.random() < 0.35:
        y_f = rng.uniform(0.3, 0.7) * H_out
        dist_f = (yy - y_f) + rng.uniform(-0.04, 0.04) * (xx - 0.5 * W_out)
        w_f = rng.uniform(3.0, 7.0)
        comp += (rng.uniform(10.0, 22.0) * (dist_f / w_f) * np.exp(-0.5 * (dist_f / w_f) ** 2))[:, :, None] * alpha

    # 5. Баланс белого (теплый ламповый или холодный люминесцентный/зеленоватый).
    wb_mode = rng.choice(["warm", "cool", "greenish", "neutral"])
    if wb_mode == "warm":
        wb = np.array([rng.uniform(1.03, 1.14), rng.uniform(0.98, 1.04), rng.uniform(0.78, 0.92)], dtype=np.float32)
    elif wb_mode == "cool":
        wb = np.array([rng.uniform(0.86, 0.96), rng.uniform(0.96, 1.03), rng.uniform(1.04, 1.14)], dtype=np.float32)
    elif wb_mode == "greenish":
        wb = np.array([rng.uniform(0.90, 0.98), rng.uniform(1.02, 1.10), rng.uniform(0.88, 0.98)], dtype=np.float32)
    else:
        wb = np.array([1.0, 1.0, 1.0], dtype=np.float32)
    comp *= wb[None, None, :]

    # 6. Блики на стекле / акриле (круглое пятно или отражение окна/лампы, как в evac-wall-panel).
    if rng.random() < 0.58:
        tags.append("glare")
        glare_type = rng.choice(["spot", "spot", "window_rect"])
        if glare_type == "spot":
            gx = rng.uniform(0.18, 0.82) * W_out
            gy = rng.uniform(0.18, 0.82) * H_out
            rx = rng.uniform(0.10, 0.28) * W_out
            ry = rng.uniform(0.08, 0.26) * H_out
            g_field = np.exp(-0.5 * (((xx - gx) / rx) ** 2 + ((yy - gy) / ry) ** 2))
            g_str = rng.uniform(45.0, 125.0)
            comp = comp + g_field[:, :, None] * g_str * (1.0 - comp / 290.0)
        else:
            # Отражение прямоугольного окна/светильника на стекле.
            gx = rng.uniform(0.22, 0.78) * W_out
            gy = rng.uniform(0.20, 0.78) * H_out
            rw = rng.uniform(0.08, 0.22) * W_out
            rh = rng.uniform(0.14, 0.34) * H_out
            g_img = Image.new("L", (W_out, H_out), 0)
            ang_g = math.radians(rng.uniform(-12.0, 12.0))
            ca, sa = math.cos(ang_g), math.sin(ang_g)
            rect_c = [(-rw * 0.5, -rh * 0.5), (rw * 0.5, -rh * 0.5), (rw * 0.5, rh * 0.5), (-rw * 0.5, rh * 0.5)]
            g_poly = [(gx + x * ca - y * sa, gy + x * sa + y * ca) for x, y in rect_c]
            ImageDraw.Draw(g_img).polygon(g_poly, fill=255)
            g_img = g_img.filter(ImageFilter.GaussianBlur(radius=rng.uniform(3.5, 9.0)))
            g_a = (np.asarray(g_img, dtype=np.float32) / 255.0) * rng.uniform(0.32, 0.68)
            glare_col = np.array([245.0, 248.0, 255.0], dtype=np.float32)
            comp = comp * (1.0 - g_a[:, :, None]) + glare_col[None, None, :] * g_a[:, :, None]

    # 7. Шум матрицы камеры.
    sigma = rng.uniform(2.5, 8.5)
    comp += nrng.normal(0.0, sigma, size=(H_out, W_out, 3)).astype(np.float32)
    out_img = Image.fromarray(np.clip(comp, 0, 255).astype(np.uint8), mode="RGB")

    # 8. Слегка расфокусированное / смазанное фото (фокус или движение) или пониженное разрешение.
    blur_r = rng.random()
    if blur_r < 0.26:
        tags.append("lowres")
        ds = rng.uniform(0.55, 0.78)
        lw = max(128, int(round(W_out * ds)))
        lh = max(128, int(round(H_out * ds)))
        out_img = out_img.resize((lw, lh), Image.Resampling.BILINEAR).resize((W_out, H_out), Image.Resampling.BICUBIC)
    elif blur_r < 0.48:
        tags.append("blur")
        out_img = out_img.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.4, 1.15)))
    elif blur_r < 0.64:
        tags.append("motion-blur")
        k_len = rng.choice([3, 5])
        ang_m = rng.uniform(0.0, math.pi)
        dx_m, dy_m = math.cos(ang_m), math.sin(ang_m)
        src_a = np.asarray(out_img, dtype=np.float32)
        acc = np.zeros_like(src_a)
        half_k = k_len // 2
        for s in range(-half_k, half_k + 1):
            ox_s = int(round(s * dx_m))
            oy_s = int(round(s * dy_m))
            acc += np.roll(np.roll(src_a, oy_s, axis=0), ox_s, axis=1)
        out_img = Image.fromarray(np.clip(acc / k_len, 0, 255).astype(np.uint8), mode="RGB")

    jpeg_q = rng.randint(60, 84)
    return out_img, lbl_out, rid_out, eff_px_per_m, jpeg_q, tags
