# Эталонная реализация слоев и графа firecalc-nn/1 на numpy (docs/ai.md).
# Запуск: python tools/ai/ref_numpy.py
# Создает небольшие случайные тестовые модели, входы и эталонные выходы в tests/fixtures/nn/.

import hashlib
import json
import math
import os
import struct
import sys
import numpy as np


def _align4(buf):
    rem = len(buf) % 4
    if rem:
        buf.extend(b'\x00' * (4 - rem))


def quantize_conv_weights(w_f32):
    """Симметричное квантование весов [cout, cin_per_g, k, k] в int8 по выходному каналу."""
    w_f32 = np.asarray(w_f32, dtype=np.float32)
    cout = w_f32.shape[0]
    q = np.zeros_like(w_f32, dtype=np.int8)
    ws = np.zeros((cout,), dtype=np.float32)
    for oc in range(cout):
        mx = float(np.max(np.abs(w_f32[oc])))
        if mx > 0.0:
            sc = np.float32(mx / 127.0)
            ws[oc] = sc
            q[oc] = np.clip(np.rint(w_f32[oc] / sc), -127, 127).astype(np.int8)
        else:
            ws[oc] = np.float32(0.0)
            q[oc] = 0
    return q, ws


def pack_model(spec_base, layer_defs):
    """Упаковывает описание слоев и тензоры весов в пару (json_dict, bin_bytes)."""
    buf = bytearray()
    graph = []
    for ld in layer_defs:
        op = ld['op']
        if op == 'conv':
            q, ws = quantize_conv_weights(ld['w'])
            b = np.asarray(ld['b'], dtype=np.float32).reshape(-1)
            q_flat = np.ascontiguousarray(q, dtype=np.int8).reshape(-1)
            ws_flat = np.ascontiguousarray(ws, dtype='<f4').reshape(-1)
            b_flat = np.ascontiguousarray(b, dtype='<f4').reshape(-1)

            _align4(buf)
            w_off = len(buf)
            buf.extend(q_flat.tobytes())

            _align4(buf)
            ws_off = len(buf)
            buf.extend(ws_flat.tobytes())

            _align4(buf)
            b_off = len(buf)
            buf.extend(b_flat.tobytes())

            graph.append({
                'op': 'conv',
                'in': ld['in'],
                'out': ld['out'],
                'cin': int(ld['cin']),
                'cout': int(ld['cout']),
                'k': int(ld['k']),
                'stride': int(ld['stride']),
                'groups': int(ld.get('groups', 1)),
                'act': ld.get('act', 'none'),
                'w': {'offset': w_off, 'length': int(q_flat.size)},
                'ws': {'offset': ws_off, 'length': int(ws_flat.size)},
                'b': {'offset': b_off, 'length': int(b_flat.size)},
            })
        elif op == 'upsample':
            graph.append({'op': 'upsample', 'in': ld['in'], 'out': ld['out']})
        elif op == 'concat':
            graph.append({'op': 'concat', 'in': list(ld['in']), 'out': ld['out']})
        elif op == 'add':
            graph.append({'op': 'add', 'in': list(ld['in']), 'out': ld['out']})
        else:
            raise ValueError('Неизвестный слой: ' + str(op))

    bin_bytes = bytes(buf)
    spec = {
        'format': 'firecalc-nn/1',
        'name': spec_base.get('name', 'test-model'),
        'version': spec_base.get('version', '0.1.0'),
        'binSha256': hashlib.sha256(bin_bytes).hexdigest(),
        'input': spec_base['input'],
        'classes': spec_base.get('classes', ['outside', 'wall', 'opening', 'room']),
        'graph': graph,
        'output': spec_base['output'],
    }
    return spec, bin_bytes


def load_model(spec, bin_bytes):
    """Загружает модель из dict (или пути к json) и bytes (или пути к bin)."""
    if isinstance(spec, str):
        with open(spec, 'r', encoding='utf-8') as f:
            spec = json.load(f)
    if isinstance(bin_bytes, str):
        with open(bin_bytes, 'rb') as f:
            bin_bytes = f.read()

    assert spec.get('format') == 'firecalc-nn/1', 'Неподдерживаемый формат'
    layers = []
    for g in spec['graph']:
        op = g['op']
        if op == 'conv':
            cin = int(g['cin'])
            cout = int(g['cout'])
            k = int(g['k'])
            stride = int(g['stride'])
            groups = int(g.get('groups', 1))
            w_desc, ws_desc, b_desc = g['w'], g['ws'], g['b']

            q = np.frombuffer(bin_bytes, dtype=np.int8, count=w_desc['length'], offset=w_desc['offset'])
            ws = np.frombuffer(bin_bytes, dtype='<f4', count=ws_desc['length'], offset=ws_desc['offset']).astype(np.float32)
            b = np.frombuffer(bin_bytes, dtype='<f4', count=b_desc['length'], offset=b_desc['offset']).astype(np.float32)

            q = q.reshape((cout, cin // groups, k, k)).astype(np.float32)
            w = (q * ws[:, None, None, None]).astype(np.float32)
            layers.append({
                'op': 'conv',
                'in': g['in'],
                'out': g['out'],
                'cin': cin,
                'cout': cout,
                'k': k,
                'stride': stride,
                'groups': groups,
                'act': g.get('act', 'none'),
                'w': w,
                'b': b,
            })
        else:
            layers.append(dict(g))
    return {'spec': spec, 'layers': layers, 'input': spec['input'], 'output': spec['output']}


def apply_act(x, act):
    if act == 'relu':
        return np.maximum(x, np.float32(0.0))
    if act == 'relu6':
        return np.clip(x, np.float32(0.0), np.float32(6.0))
    return x


def conv2d_np(x, w, b, k, stride, groups, act):
    """Свертка CHW float32 с отступом (k - 1) // 2 нулями."""
    cin, in_h, in_w = x.shape
    cout = w.shape[0]
    pad = (k - 1) // 2
    out_h = (in_h + 2 * pad - k) // stride + 1
    out_w = (in_w + 2 * pad - k) // stride + 1
    if pad > 0:
        xp = np.pad(x, ((0, 0), (pad, pad), (pad, pad)), mode='constant', constant_values=np.float32(0.0))
    else:
        xp = x

    out = np.broadcast_to(b[:, None, None], (cout, out_h, out_w)).astype(np.float32).copy()
    if groups == 1:
        for ky in range(k):
            for kx in range(k):
                patch = xp[:, ky:ky + out_h * stride:stride, kx:kx + out_w * stride:stride]
                out += np.tensordot(w[:, :, ky, kx], patch, axes=([1], [0])).astype(np.float32)
    elif groups == cin and cout == cin:
        for ky in range(k):
            for kx in range(k):
                patch = xp[:, ky:ky + out_h * stride:stride, kx:kx + out_w * stride:stride]
                out += (w[:, 0, ky, kx][:, None, None] * patch).astype(np.float32)
    else:
        raise ValueError('Неподдерживаемое число групп: ' + str(groups))
    return apply_act(out, act).astype(np.float32)


def upsample2x_np(x):
    """Билинейное увеличение x2, как F.interpolate(mode='bilinear', align_corners=False)."""
    c, in_h, in_w = x.shape
    out_h = in_h * 2
    out_w = in_w * 2
    sy = np.clip((np.arange(out_h, dtype=np.float32) + np.float32(0.5)) * np.float32(0.5) - np.float32(0.5),
                 np.float32(0.0), np.float32(in_h - 1))
    sx = np.clip((np.arange(out_w, dtype=np.float32) + np.float32(0.5)) * np.float32(0.5) - np.float32(0.5),
                 np.float32(0.0), np.float32(in_w - 1))
    y0 = np.floor(sy).astype(np.int32)
    x0 = np.floor(sx).astype(np.int32)
    y1 = np.minimum(y0 + 1, in_h - 1)
    x1 = np.minimum(x0 + 1, in_w - 1)
    wy = (sy - y0).astype(np.float32)
    wx = (sx - x0).astype(np.float32)

    top = x[:, y0, :][:, :, x0] * (np.float32(1.0) - wx) + x[:, y0, :][:, :, x1] * wx
    bot = x[:, y1, :][:, :, x0] * (np.float32(1.0) - wx) + x[:, y1, :][:, :, x1] * wx
    out = top * (np.float32(1.0) - wy)[:, None] + bot * wy[:, None]
    return out.astype(np.float32)


def compute_input_dims(w, h, input_cfg):
    in_w, in_h = int(w), int(h)
    target = int(input_cfg['size'])
    longest = max(in_w, in_h)
    if target > 0 and longest > target:
        if in_w >= in_h:
            in_w = target
            in_h = max(1, int(math.floor(h * target / w + 0.5)))
        else:
            in_h = target
            in_w = max(1, int(math.floor(w * target / h + 0.5)))
    mult = int(input_cfg.get('multiple', 1))
    pad_w = int(math.ceil(in_w / mult) * mult) if mult > 1 else in_w
    pad_h = int(math.ceil(in_h / mult) * mult) if mult > 1 else in_h
    return in_w, in_h, pad_w, pad_h, float(in_w) / float(w)


def preprocess_rgba(rgba_u8, w, h, input_cfg):
    """Усреднение по площади до input.size, белые поля справа и снизу, нормировка CHW."""
    in_w, in_h, pad_w, pad_h, scale = compute_input_dims(w, h, input_cfg)
    rgb = np.asarray(rgba_u8, dtype=np.uint8).reshape((h, w, 4))[:, :, :3].astype(np.float64)

    if in_w == w and in_h == h:
        resized = rgb
    else:
        sx = float(w) / float(in_w)
        sy = float(h) / float(in_h)
        inv_sx = 1.0 / sx
        inv_sy = 1.0 / sy

        horiz = np.zeros((h, in_w, 3), dtype=np.float64)
        for ix in range(w):
            dx0 = min(in_w - 1, int(math.floor(ix * inv_sx)))
            edge = (dx0 + 1) * sx
            if dx0 + 1 < in_w and ix + 1 > edge:
                wl = (edge - ix) * inv_sx
                wr = inv_sx - wl
                horiz[:, dx0, :] += rgb[:, ix, :] * wl
                horiz[:, dx0 + 1, :] += rgb[:, ix, :] * wr
            else:
                horiz[:, dx0, :] += rgb[:, ix, :] * inv_sx

        resized = np.zeros((in_h, in_w, 3), dtype=np.float64)
        for iy in range(h):
            dy0 = min(in_h - 1, int(math.floor(iy * inv_sy)))
            y_edge = (dy0 + 1) * sy
            if dy0 + 1 < in_h and iy + 1 > y_edge:
                wl = (y_edge - iy) * inv_sy
                wr = inv_sy - wl
                resized[dy0, :, :] += horiz[iy, :, :] * wl
                resized[dy0 + 1, :, :] += horiz[iy, :, :] * wr
            else:
                resized[dy0, :, :] += horiz[iy, :, :] * inv_sy

    padded = np.full((pad_h, pad_w, 3), 255.0, dtype=np.float64)
    padded[:in_h, :in_w, :] = resized
    mean = np.asarray(input_cfg['mean'], dtype=np.float64).reshape((1, 1, 3))
    std = np.asarray(input_cfg['std'], dtype=np.float64).reshape((1, 1, 3))
    norm = ((padded / 255.0) - mean) / std
    chw = np.transpose(norm, (2, 0, 1)).astype(np.float32)
    return chw, in_w, in_h, pad_w, pad_h, scale


def run_tensor(model, x_chw):
    tensors = {'input': np.asarray(x_chw, dtype=np.float32)}
    for L in model['layers']:
        op = L['op']
        if op == 'conv':
            tensors[L['out']] = conv2d_np(
                tensors[L['in']], L['w'], L['b'],
                L['k'], L['stride'], L['groups'], L['act']
            )
        elif op == 'upsample':
            tensors[L['out']] = upsample2x_np(tensors[L['in']])
        elif op == 'concat':
            tensors[L['out']] = np.concatenate([tensors[n] for n in L['in']], axis=0).astype(np.float32)
        elif op == 'add':
            acc = tensors[L['in'][0]].astype(np.float32).copy()
            for n in L['in'][1:]:
                acc += tensors[n]
            tensors[L['out']] = acc.astype(np.float32)
        else:
            raise ValueError('Неизвестный слой: ' + str(op))
    return tensors[model['output']]


def run_model(model, rgba_u8, w, h):
    chw, in_w, in_h, pad_w, pad_h, scale = preprocess_rgba(rgba_u8, w, h, model['input'])
    logits_pad = run_tensor(model, chw)
    crop_h = min(in_h, logits_pad.shape[1])
    crop_w = min(in_w, logits_pad.shape[2])
    logits = np.ascontiguousarray(logits_pad[:, :crop_h, :crop_w], dtype=np.float32)
    labels = np.argmax(logits, axis=0).astype(np.uint8)
    return {'logits': logits, 'labels': labels, 'w': crop_w, 'h': crop_h, 'scale': scale}


# ---------- генерация тестовых фикстур ----------

def _rand_conv(rng, name_in, name_out, cin, cout, k, stride, groups=1, act='none'):
    fan_in = (cin // groups) * k * k
    scale = 1.0 / math.sqrt(max(1, fan_in))
    w = rng.normal(0.0, scale, size=(cout, cin // groups, k, k)).astype(np.float32)
    b = rng.normal(0.0, 0.25, size=(cout,)).astype(np.float32)
    return {
        'op': 'conv', 'in': name_in, 'out': name_out,
        'cin': cin, 'cout': cout, 'k': k, 'stride': stride,
        'groups': groups, 'act': act, 'w': w, 'b': b,
    }


def build_mini_unet_layers(rng):
    """Небольшой U-Net со всеми типами слоев: conv 3x3, dw 3x3, pw 1x1, upsample, concat, add."""
    layers = [
        _rand_conv(rng, 'input', 's0', 3, 6, 3, 1, 1, 'relu6'),
        _rand_conv(rng, 's0', 'e1', 6, 8, 3, 2, 1, 'relu6'),
        # Стадия 1 (depthwise + pointwise + остаточная связь add)
        _rand_conv(rng, 'e1', 'e2_dw', 8, 8, 3, 2, 8, 'relu6'),
        _rand_conv(rng, 'e2_dw', 'e2_a', 8, 12, 1, 1, 1, 'relu6'),
        _rand_conv(rng, 'e2_a', 'e2_dw2', 12, 12, 3, 1, 12, 'relu'),
        _rand_conv(rng, 'e2_dw2', 'e2_b', 12, 12, 1, 1, 1, 'none'),
        {'op': 'add', 'in': ['e2_a', 'e2_b'], 'out': 'e2'},
        # Стадия 2 (дно)
        _rand_conv(rng, 'e2', 'b_dw', 12, 12, 3, 2, 12, 'relu6'),
        _rand_conv(rng, 'b_dw', 'b_pw', 12, 16, 1, 1, 1, 'relu6'),
        # Декодер 1
        {'op': 'upsample', 'in': 'b_pw', 'out': 'u2'},
        {'op': 'concat', 'in': ['u2', 'e2'], 'out': 'c2'},
        _rand_conv(rng, 'c2', 'd2_p1', 28, 12, 1, 1, 1, 'relu6'),
        _rand_conv(rng, 'd2_p1', 'd2_dw', 12, 12, 3, 1, 12, 'relu6'),
        _rand_conv(rng, 'd2_dw', 'd2', 12, 12, 1, 1, 1, 'relu6'),
        # Декодер 2
        {'op': 'upsample', 'in': 'd2', 'out': 'u1'},
        {'op': 'concat', 'in': ['u1', 'e1'], 'out': 'c1'},
        _rand_conv(rng, 'c1', 'd1_p1', 20, 8, 1, 1, 1, 'relu6'),
        _rand_conv(rng, 'd1_p1', 'd1_dw', 8, 8, 3, 1, 8, 'relu6'),
        _rand_conv(rng, 'd1_dw', 'd1', 8, 8, 1, 1, 1, 'relu6'),
        # Декодер 3 (полное разрешение)
        {'op': 'upsample', 'in': 'd1', 'out': 'u0'},
        {'op': 'concat', 'in': ['u0', 's0'], 'out': 'c0'},
        _rand_conv(rng, 'c0', 'd0_p1', 14, 6, 1, 1, 1, 'relu6'),
        _rand_conv(rng, 'd0_p1', 'd0_dw', 6, 6, 3, 1, 6, 'relu6'),
        _rand_conv(rng, 'd0_dw', 'd0', 6, 6, 1, 1, 1, 'relu6'),
        # Выходные логиты (4 класса, без активации)
        _rand_conv(rng, 'd0', 'logits', 6, 4, 1, 1, 1, 'none'),
    ]
    return layers


def write_tensor_fixture(out_dir, name, spec, bin_bytes, x_chw):
    model = load_model(spec, bin_bytes)
    y_chw = run_tensor(model, x_chw)
    prefix = os.path.join(out_dir, name)
    with open(prefix + '.model.json', 'w', encoding='utf-8') as f:
        json.dump(spec, f, separators=(',', ':'))
    with open(prefix + '.model.bin', 'wb') as f:
        f.write(bin_bytes)
    with open(prefix + '.in.bin', 'wb') as f:
        f.write(np.ascontiguousarray(x_chw, dtype='<f4').tobytes())
    with open(prefix + '.out.bin', 'wb') as f:
        f.write(np.ascontiguousarray(y_chw, dtype='<f4').tobytes())
    meta = {
        'mode': 'tensor',
        'inShape': [int(v) for v in x_chw.shape],
        'outShape': [int(v) for v in y_chw.shape],
    }
    with open(prefix + '.io.json', 'w', encoding='utf-8') as f:
        json.dump(meta, f, indent=2)


def write_rgba_fixture(out_dir, name, spec, bin_bytes, rgba_u8, w, h, res=None):
    if res is None:
        model = load_model(spec, bin_bytes)
        res = run_model(model, rgba_u8, w, h)
    prefix = os.path.join(out_dir, name)
    with open(prefix + '.model.json', 'w', encoding='utf-8') as f:
        json.dump(spec, f, separators=(',', ':'))
    with open(prefix + '.model.bin', 'wb') as f:
        f.write(bin_bytes)
    with open(prefix + '.rgba.bin', 'wb') as f:
        f.write(np.ascontiguousarray(rgba_u8, dtype=np.uint8).tobytes())
    with open(prefix + '.logits.bin', 'wb') as f:
        f.write(np.ascontiguousarray(res['logits'], dtype='<f4').tobytes())
    with open(prefix + '.labels.bin', 'wb') as f:
        f.write(np.ascontiguousarray(res['labels'], dtype=np.uint8).tobytes())
    meta = {
        'mode': 'rgba',
        'w': int(w),
        'h': int(h),
        'outC': int(res['logits'].shape[0]),
        'outW': int(res['w']),
        'outH': int(res['h']),
        'scale': float(res['scale']),
    }
    with open(prefix + '.io.json', 'w', encoding='utf-8') as f:
        json.dump(meta, f, indent=2)


def generate_fixtures(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    rng = np.random.default_rng(20261201)
    base_in = {'size': 32, 'multiple': 1, 'mean': [0.5, 0.5, 0.5], 'std': [0.25, 0.25, 0.25]}

    # 1. Обычная свертка 3x3, шаг 2, нечетные размеры (13 x 17 -> 7 x 9), relu6.
    spec, bb = pack_model(
        {'name': 'conv3-odd', 'input': base_in, 'output': 'y'},
        [_rand_conv(rng, 'input', 'y', 3, 6, 3, 2, 1, 'relu6')]
    )
    x = rng.normal(0.0, 1.0, size=(3, 13, 17)).astype(np.float32)
    write_tensor_fixture(out_dir, 'layer-conv3-odd', spec, bb, x)

    # 2. Depthwise 3x3: шаг 2 на нечетном размере (11 x 15 -> 6 x 8, relu) и шаг 1 (none).
    spec, bb = pack_model(
        {'name': 'dw-odd', 'input': base_in, 'output': 'y2'},
        [
            _rand_conv(rng, 'input', 'y1', 6, 6, 3, 2, 6, 'relu'),
            _rand_conv(rng, 'y1', 'y2', 6, 6, 3, 1, 6, 'none'),
        ]
    )
    x = rng.normal(0.0, 1.0, size=(6, 11, 15)).astype(np.float32)
    write_tensor_fixture(out_dir, 'layer-dw-odd', spec, bb, x)

    # 3. Pointwise 1x1 (шаг 1 и шаг 2 на нечетном размере) + поэлементная сумма add.
    spec, bb = pack_model(
        {'name': 'pw-add', 'input': base_in, 'output': 's'},
        [
            _rand_conv(rng, 'input', 'p1', 8, 10, 1, 1, 1, 'relu6'),
            _rand_conv(rng, 'p1', 'a', 10, 5, 1, 2, 1, 'none'),
            _rand_conv(rng, 'input', 'b', 8, 5, 1, 2, 1, 'relu'),
            {'op': 'add', 'in': ['a', 'b'], 'out': 's'},
        ]
    )
    x = rng.normal(0.0, 1.0, size=(8, 9, 13)).astype(np.float32)
    write_tensor_fixture(out_dir, 'layer-pw-add', spec, bb, x)

    # 4. Upsample x2 + concat с пропуском + pointwise 1x1.
    spec, bb = pack_model(
        {'name': 'up-concat', 'input': base_in, 'output': 'out'},
        [
            _rand_conv(rng, 'input', 'down', 3, 4, 3, 2, 1, 'relu6'),
            {'op': 'upsample', 'in': 'down', 'out': 'up'},
            {'op': 'concat', 'in': ['up', 'input'], 'out': 'cat'},
            _rand_conv(rng, 'cat', 'out', 7, 4, 1, 1, 1, 'none'),
        ]
    )
    x = rng.normal(0.0, 1.0, size=(3, 10, 14)).astype(np.float32)
    write_tensor_fixture(out_dir, 'layer-up-concat', spec, bb, x)

    # 5. Полный граф mini-unet по прямоугольному снимку RGBA (уменьшение, поля, обрезка).
    unet_in = {'size': 36, 'multiple': 8, 'mean': [0.5, 0.5, 0.5], 'std': [0.25, 0.25, 0.25]}
    spec, bb = pack_model(
        {'name': 'mini-unet', 'version': '0.1.0', 'input': unet_in, 'output': 'logits'},
        build_mini_unet_layers(rng)
    )
    w, h = 50, 35
    rgba = rng.integers(0, 256, size=(h, w, 4), dtype=np.uint8)
    rgba[:, :, 3] = 255
    write_rgba_fixture(out_dir, 'graph-mini-unet', spec, bb, rgba, w, h)

    total = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir))
    print('Фикстуры numpy записаны в %s (итого %.1f КБ)' % (out_dir, total / 1024.0))


if __name__ == '__main__':
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'nn')
    generate_fixtures(out_dir)
