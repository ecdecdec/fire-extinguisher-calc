# Эталонный граф на PyTorch (nn.Conv2d, groups, ReLU6, F.interpolate, cat, add).
# Проверяет совпадение PyTorch и tools/ai/ref_numpy.py и записывает фикстуру torch-golden
# в tests/fixtures/nn/.
# Запуск: python tools/ai/golden_torch.py

import os
import sys
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ref_numpy as ref


class MiniUNetTorch(nn.Module):
    def __init__(self):
        super().__init__()
        self.s0 = nn.Conv2d(3, 6, kernel_size=3, stride=1, padding=1)
        self.e1 = nn.Conv2d(6, 8, kernel_size=3, stride=2, padding=1)

        self.e2_dw = nn.Conv2d(8, 8, kernel_size=3, stride=2, padding=1, groups=8)
        self.e2_a = nn.Conv2d(8, 12, kernel_size=1, stride=1, padding=0)
        self.e2_dw2 = nn.Conv2d(12, 12, kernel_size=3, stride=1, padding=1, groups=12)
        self.e2_b = nn.Conv2d(12, 12, kernel_size=1, stride=1, padding=0)

        self.b_dw = nn.Conv2d(12, 12, kernel_size=3, stride=2, padding=1, groups=12)
        self.b_pw = nn.Conv2d(12, 16, kernel_size=1, stride=1, padding=0)

        self.d2_p1 = nn.Conv2d(28, 12, kernel_size=1, stride=1, padding=0)
        self.d2_dw = nn.Conv2d(12, 12, kernel_size=3, stride=1, padding=1, groups=12)
        self.d2 = nn.Conv2d(12, 12, kernel_size=1, stride=1, padding=0)

        self.d1_p1 = nn.Conv2d(20, 8, kernel_size=1, stride=1, padding=0)
        self.d1_dw = nn.Conv2d(8, 8, kernel_size=3, stride=1, padding=1, groups=8)
        self.d1 = nn.Conv2d(8, 8, kernel_size=1, stride=1, padding=0)

        self.d0_p1 = nn.Conv2d(14, 6, kernel_size=1, stride=1, padding=0)
        self.d0_dw = nn.Conv2d(6, 6, kernel_size=3, stride=1, padding=1, groups=6)
        self.d0 = nn.Conv2d(6, 6, kernel_size=1, stride=1, padding=0)

        self.logits = nn.Conv2d(6, 4, kernel_size=1, stride=1, padding=0)
        self.relu = nn.ReLU()
        self.relu6 = nn.ReLU6()

    def forward(self, x):
        s0 = self.relu6(self.s0(x))
        e1 = self.relu6(self.e1(s0))

        e2_dw = self.relu6(self.e2_dw(e1))
        e2_a = self.relu6(self.e2_a(e2_dw))
        e2_dw2 = self.relu(self.e2_dw2(e2_a))
        e2_b = self.e2_b(e2_dw2)
        e2 = e2_a + e2_b

        b_dw = self.relu6(self.b_dw(e2))
        b_pw = self.relu6(self.b_pw(b_dw))

        u2 = F.interpolate(b_pw, scale_factor=2, mode='bilinear', align_corners=False)
        c2 = torch.cat([u2, e2], dim=1)
        d2 = self.relu6(self.d2(self.relu6(self.d2_dw(self.relu6(self.d2_p1(c2))))))

        u1 = F.interpolate(d2, scale_factor=2, mode='bilinear', align_corners=False)
        c1 = torch.cat([u1, e1], dim=1)
        d1 = self.relu6(self.d1(self.relu6(self.d1_dw(self.relu6(self.d1_p1(c1))))))

        u0 = F.interpolate(d1, scale_factor=2, mode='bilinear', align_corners=False)
        c0 = torch.cat([u0, s0], dim=1)
        d0 = self.relu6(self.d0(self.relu6(self.d0_dw(self.relu6(self.d0_p1(c0))))))

        return self.logits(d0)


def export_torch_module(mod):
    def c(name_in, attr, act):
        conv = getattr(mod, attr)
        return {
            'op': 'conv',
            'in': name_in,
            'out': attr,
            'cin': conv.in_channels,
            'cout': conv.out_channels,
            'k': conv.kernel_size[0],
            'stride': conv.stride[0],
            'groups': conv.groups,
            'act': act,
            'w': conv.weight.detach().cpu().numpy().astype(np.float32),
            'b': conv.bias.detach().cpu().numpy().astype(np.float32),
        }

    layer_defs = [
        c('input', 's0', 'relu6'),
        c('s0', 'e1', 'relu6'),
        c('e1', 'e2_dw', 'relu6'),
        c('e2_dw', 'e2_a', 'relu6'),
        c('e2_a', 'e2_dw2', 'relu'),
        c('e2_dw2', 'e2_b', 'none'),
        {'op': 'add', 'in': ['e2_a', 'e2_b'], 'out': 'e2'},
        c('e2', 'b_dw', 'relu6'),
        c('b_dw', 'b_pw', 'relu6'),
        {'op': 'upsample', 'in': 'b_pw', 'out': 'u2'},
        {'op': 'concat', 'in': ['u2', 'e2'], 'out': 'c2'},
        c('c2', 'd2_p1', 'relu6'),
        c('d2_p1', 'd2_dw', 'relu6'),
        c('d2_dw', 'd2', 'relu6'),
        {'op': 'upsample', 'in': 'd2', 'out': 'u1'},
        {'op': 'concat', 'in': ['u1', 'e1'], 'out': 'c1'},
        c('c1', 'd1_p1', 'relu6'),
        c('d1_p1', 'd1_dw', 'relu6'),
        c('d1_dw', 'd1', 'relu6'),
        {'op': 'upsample', 'in': 'd1', 'out': 'u0'},
        {'op': 'concat', 'in': ['u0', 's0'], 'out': 'c0'},
        c('c0', 'd0_p1', 'relu6'),
        c('d0_p1', 'd0_dw', 'relu6'),
        c('d0_dw', 'd0', 'relu6'),
        c('d0', 'logits', 'none'),
    ]
    input_cfg = {'size': 40, 'multiple': 16, 'mean': [0.5, 0.5, 0.5], 'std': [0.25, 0.25, 0.25]}
    return ref.pack_model(
        {'name': 'torch-golden', 'version': '0.1.0', 'input': input_cfg, 'output': 'logits'},
        layer_defs,
    )


def load_dequantized_into_torch(mod, loaded_model):
    with torch.no_grad():
        for L in loaded_model['layers']:
            if L['op'] == 'conv':
                conv = getattr(mod, L['out'])
                conv.weight.copy_(torch.from_numpy(L['w']))
                conv.bias.copy_(torch.from_numpy(L['b']))


def main():
    torch.manual_seed(42)
    rng = np.random.default_rng(42)

    mod = MiniUNetTorch().eval()
    spec, bin_bytes = export_torch_module(mod)
    loaded = ref.load_model(spec, bin_bytes)
    load_dequantized_into_torch(mod, loaded)

    # Прямоугольный снимок 48 x 36 -> уменьшение до 40 x 30, поля до 48 x 32, обрезка обратно.
    w, h = 48, 36
    rgba = rng.integers(0, 256, size=(h, w, 4), dtype=np.uint8)
    rgba[:, :, 3] = 255

    chw, in_w, in_h, pad_w, pad_h, scale = ref.preprocess_rgba(rgba, w, h, spec['input'])
    with torch.no_grad():
        t_out = mod(torch.from_numpy(chw).unsqueeze(0))[0].cpu().numpy().astype(np.float32)

    t_logits = np.ascontiguousarray(t_out[:, :in_h, :in_w], dtype=np.float32)
    t_labels = np.argmax(t_logits, axis=0).astype(np.uint8)

    np_res = ref.run_model(loaded, rgba, w, h)
    max_diff = float(np.max(np.abs(t_logits - np_res['logits'])))
    label_eq = float(np.mean(t_labels == np_res['labels']))
    print('PyTorch vs numpy: max_diff=%.3e, label_eq=%.4f%%' % (max_diff, label_eq * 100.0))
    assert max_diff < 1e-4, 'Слишком большое расхождение PyTorch и numpy: ' + str(max_diff)
    assert label_eq >= 0.999, 'Несовпадение меток PyTorch и numpy: ' + str(label_eq)

    root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'nn')
    os.makedirs(out_dir, exist_ok=True)
    ref.write_rgba_fixture(
        out_dir, 'torch-golden', spec, bin_bytes, rgba, w, h,
        res={'logits': t_logits, 'labels': t_labels, 'w': in_w, 'h': in_h, 'scale': scale},
    )
    total = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir))
    print('Фикстура PyTorch записана в %s (все фикстуры вместе: %.1f КБ)' % (out_dir, total / 1024.0))
    assert total < 400 * 1024, 'Фикстуры превысили 400 КБ: ' + str(total)


if __name__ == '__main__':
    main()
