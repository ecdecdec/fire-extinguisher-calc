# Обучение сети сегментации плана. Запуск из корня репозитория:
#   python -m tools.ai.train --run smoke --data v1:1 --minutes 20
#   python -m tools.ai.train --run full --data v1:1 --data teacher-v1:4 --min-conf 0.6 --epochs 60
# Прогресс p идёт от 0 до 1 по времени (--minutes) или по шагам (--epochs); по нему же скорость
# обучения (разогрев и косинус) и переход на целые снимки 512 x 512 в конце (--full-from).
# Чекпоинты и csv: %LOCALAPPDATA%\firecalc-build\ai-runs\<run>\ ; --resume продолжает с last.pt.
# last.pt пишется каждые --save-every минут. Если загрузчик данных молчит --loader-timeout секунд
# (умер процесс-загрузчик), обучение падает с ошибкой, а не висит: скрипт запуска продолжит с last.pt.

import argparse
import json
import math
import os
import sys
import time

import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader, WeightedRandomSampler

from tools.ai.dataset import PlanData, make_sources, dataset_dir
from tools.ai.eval import evaluate
from tools.ai.model import PlanSeg, count_params, DEFAULT_CFG, CFG_C

RUNS = os.path.join(os.environ.get('LOCALAPPDATA', '.'), 'firecalc-build', 'ai-runs')
CLASS_W = [1.0, 2.0, 5.0, 1.0]


def dice_loss(logits, y, cls):
    # мягкий Dice по классу cls, точки с меткой 255 не считаются
    valid = (y != 255)
    p = F.softmax(logits, 1)[:, cls]
    t = ((y == cls) & valid).float()
    p = p * valid.float()
    inter = (p * t).sum()
    den = p.sum() + t.sum()
    if t.sum() == 0:
        return p.sum() * 0.0
    return 1.0 - (2 * inter + 1.0) / (den + 1.0)


def loss_fn(logits, y, cw):
    ce = F.cross_entropy(logits, y, weight=cw, ignore_index=255)
    d = 0.5 * dice_loss(logits, y, 1) + 1.0 * dice_loss(logits, y, 2)
    return ce + d, ce, d


def lr_at(p, lr, warm=0.03, floor=0.02):
    if p < warm:
        return lr * (0.1 + 0.9 * p / warm)
    q = min(1.0, (p - warm) / (1.0 - warm))
    return lr * (floor + (1 - floor) * 0.5 * (1 + math.cos(math.pi * q)))


_POWER = []


def no_throttle(_worker_id=None):
    # Процесс без окна Windows считает фоновым и урезает ему частоту (EcoQoS): обучение шло вдвое медленнее
    if os.name != 'nt':
        return
    try:
        import ctypes

        class PPTS(ctypes.Structure):
            _fields_ = [('Version', ctypes.c_ulong), ('ControlMask', ctypes.c_ulong), ('StateMask', ctypes.c_ulong)]

        st = PPTS(1, 1, 0)  # PROCESS_POWER_THROTTLING_EXECUTION_SPEED под контролем, экономия выключена
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = ctypes.c_void_p
        k32.SetProcessInformation(ctypes.c_void_p(k32.GetCurrentProcess()), 4, ctypes.byref(st), ctypes.sizeof(st))
    except Exception as e:  # noqa: BLE001
        print('не удалось снять экономию питания: %s' % e)


def keep_awake():
    # Windows не уходит в сон по простою, пока идёт обучение; запрет снимается при выходе процесса.
    # Закрытая крышка всё равно усыпляет ноутбук: это решают настройки питания.
    if os.name != 'nt':
        return
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        k32.SetThreadExecutionState(0x80000000 | 0x00000001)

        class REASON_CONTEXT(ctypes.Structure):
            _fields_ = [('Version', ctypes.c_ulong), ('Flags', ctypes.c_ulong),
                        ('SimpleReasonString', ctypes.c_wchar_p)]

        ctx = REASON_CONTEXT(0, 1, 'обучение сети сегментации плана')
        k32.PowerCreateRequest.restype = ctypes.c_void_p
        h = k32.PowerCreateRequest(ctypes.byref(ctx))
        if h and h != ctypes.c_void_p(-1).value:
            k32.PowerSetRequest(ctypes.c_void_p(h), 1)  # PowerRequestSystemRequired
            k32.PowerSetRequest(ctypes.c_void_p(h), 3)  # PowerRequestExecutionRequired
            _POWER.append((ctx, h))
        no_throttle()
    except Exception as e:  # noqa: BLE001
        print('не удалось запретить сон: %s' % e)


def make_loader(sources, crop, batch, workers, epoch_size, timeout=0, pin=False, stack=False):
    ds = PlanData(sources, train=True, crop=crop, scale=(0.6, 1.2) if crop < 512 else (0.9, 1.2), stack=stack)
    sm = WeightedRandomSampler(ds.weights, num_samples=epoch_size, replacement=True)
    return DataLoader(ds, batch_size=batch, sampler=sm, num_workers=workers, drop_last=True, pin_memory=pin,
                      persistent_workers=workers > 0, prefetch_factor=4 if workers > 0 else None,
                      timeout=timeout if workers > 0 else 0, worker_init_fn=no_throttle if workers > 0 else None)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run', required=True)
    ap.add_argument('--data', action='append', required=True, help='набор:вес, можно несколько')
    ap.add_argument('--min-conf', type=float, default=0.6, help='порог уверенности для наборов учителя')
    ap.add_argument('--minutes', type=float, default=0, help='время обучения; иначе по --epochs')
    ap.add_argument('--epochs', type=int, default=30)
    ap.add_argument('--epoch-size', type=int, default=6000, help='число кадров в эпохе')
    ap.add_argument('--batch', type=int, default=16)
    ap.add_argument('--crop', type=int, default=256)
    ap.add_argument('--full-from', type=float, default=0.9, help='с какого прогресса учить на целых 512')
    ap.add_argument('--full-batch', type=int, default=4)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--wd', type=float, default=1e-4)
    ap.add_argument('--threads', type=int, default=6)
    ap.add_argument('--workers', type=int, default=5)
    ap.add_argument('--val-every', type=float, default=0, help='минут между проверками (0: 10 раз за прогон)')
    ap.add_argument('--val-n', type=int, default=60, help='снимков val в промежуточной проверке')
    ap.add_argument('--final-n', type=int, default=0, help='снимков val в итоговой оценке (0: все)')
    ap.add_argument('--cfg', default='', help='json с ширинами модели или имя готовой: C')
    ap.add_argument('--device', default='auto', help='auto, cpu или cuda')
    ap.add_argument('--amp', default='auto', help='смешанная точность на видеокарте: auto, on, off')
    ap.add_argument('--resume', action='store_true')
    ap.add_argument('--init', default='', help='чекпоинт с начальными весами для дообучения (расписание с нуля)')
    ap.add_argument('--save-every', type=float, default=5, help='минут между записями last.pt')
    ap.add_argument('--loader-timeout', type=float, default=300, help='секунд ожидания пачки от загрузчика')
    ap.add_argument('--max-gap', type=float, default=120,
                    help='перерыв между шагами дольше этого (сон, пауза) не входит во время обучения, с')
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--aug-stack', action='store_true',
                    help='размытие, шум и JPEG поверх снимков фото и скана, как до 10.12.2026')
    ap.add_argument('--skip-degraded', action='store_true', help='учить без снимков фото и скана (опыт)')
    ap.add_argument('--stop-at', type=float, default=0,
                    help='время Unix, после которого обучение заканчивается с итоговой оценкой (ставит ядро Kaggle)')
    a = ap.parse_args()

    torch.set_num_threads(a.threads)
    keep_awake()
    dev = torch.device('cuda' if a.device == 'auto' and torch.cuda.is_available() else
                       (a.device if a.device != 'auto' else 'cpu'))
    use_amp = dev.type == 'cuda' and a.amp != 'off'
    if dev.type == 'cuda':
        torch.backends.cudnn.benchmark = True
        print('видеокарта: %s, смешанная точность: %s' % (torch.cuda.get_device_name(dev), 'да' if use_amp else 'нет'))
    else:
        print('процессор, потоков: %d' % a.threads)
    scaler = torch.amp.GradScaler('cuda', enabled=use_amp)
    torch.manual_seed(a.seed)
    run_dir = os.path.join(RUNS, a.run)
    os.makedirs(run_dir, exist_ok=True)
    last = os.path.join(run_dir, 'last.pt')

    cfg = dict(DEFAULT_CFG)
    if a.cfg:
        cfg.update(CFG_C if a.cfg == 'C' else json.loads(a.cfg))
    ck = None
    if a.resume and os.path.exists(last):
        # ширины модели берутся из чекпоинта: --cfg при продолжении можно не повторять
        ck = torch.load(last, map_location='cpu', weights_only=False)
        cfg.update(ck.get('cfg', {}))
    init_ck = None
    if a.init and ck is None:
        init_ck = torch.load(a.init, map_location='cpu', weights_only=False)
        cfg.update(init_ck.get('cfg', {}))
    model = PlanSeg(cfg).to(dev, memory_format=torch.channels_last)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=a.wd)
    step, elapsed, seen = 0, 0.0, 0
    best = -1.0
    if ck is not None:
        model.load_state_dict(ck['model'])
        opt.load_state_dict(ck['opt'])
        if use_amp and 'scaler' in ck:
            scaler.load_state_dict(ck['scaler'])
        step, elapsed, seen = ck['step'], ck['elapsed'], ck.get('seen', 0)
        best = ck.get('best', -1.0)
        print('продолжение: шаг %d, %.1f мин' % (step, elapsed / 60))
    elif init_ck is not None:
        model.load_state_dict(init_ck['model'])
        print('начальные веса: %s (шаг %d)' % (a.init, init_ck.get('step', 0)))
    print('параметров: %d, модель: %s' % (count_params(model), json.dumps(cfg)))

    src = make_sources(a.data, 'train', a.min_conf, a.skip_degraded)
    for s in src:
        print('набор %s: %d снимков, вес %g' % (s.name, len(s.stems), s.weight))
    val_dir = os.path.join(dataset_dir(a.data[0].rpartition(':')[0] or a.data[0]), 'val')
    total_time = a.minutes * 60.0
    total_seen = a.epochs * a.epoch_size
    cw = torch.tensor(CLASS_W, device=dev)
    val_every = (a.val_every * 60) if a.val_every else (total_time / 10 if total_time else 0)

    csv_path = os.path.join(run_dir, 'log.csv')
    new_csv = not os.path.exists(csv_path) or not a.resume
    csv = open(csv_path, 'a' if a.resume else 'w', encoding='utf-8')
    if new_csv:
        csv.write('step,minutes,progress,stage,lr,loss,ce,dice,crops_per_s,val_miou\n')

    def progress():
        return elapsed / total_time if total_time else seen / float(total_seen)

    def save(path):
        torch.save({'model': model.state_dict(), 'opt': opt.state_dict(), 'step': step,
                    'elapsed': elapsed, 'seen': seen, 'best': best, 'cfg': cfg,
                    'data': a.data, 'args': vars(a), 'scaler': scaler.state_dict()}, path + '.tmp')
        os.replace(path + '.tmp', path)

    stage = 'full' if progress() >= a.full_from else 'crop'
    t_last_val = elapsed
    t_last_save = elapsed
    ema_loss, ema_ce, ema_d = None, None, None
    model.train()
    done = False
    while not done:
        if progress() >= 1.0 or (a.stop_at and time.time() >= a.stop_at):
            # срок мог выйти на проверке или между эпохами: новый загрузчик не нужен
            if a.stop_at and time.time() >= a.stop_at:
                print('срок прогона вышел на p %.3f: итоговая оценка и final.pt' % progress())
            break
        crop, batch = (512, a.full_batch) if stage == 'full' else (a.crop, a.batch)
        loader = make_loader(src, crop, batch, a.workers, a.epoch_size, a.loader_timeout, pin=dev.type == 'cuda',
                             stack=a.aug_stack)
        print('этап %s: кадр %d, пачка %d' % (stage, crop, batch))
        model.train()
        if stage == 'full':
            # на целых снимках статистики BatchNorm не обновляются: белые поля сдвигают их
            for m in model.modules():
                if isinstance(m, torch.nn.BatchNorm2d):
                    m.eval()
        t0 = time.time()
        t_prev = t0
        n0 = 0
        for x, y in loader:
            p = progress()
            if p >= 1.0:
                done = True
                break
            if a.stop_at and time.time() >= a.stop_at:
                print('срок прогона вышел на p %.3f: итоговая оценка и final.pt' % p)
                done = True
                break
            if stage == 'crop' and p >= a.full_from:
                break
            lr = lr_at(p, a.lr)
            for g in opt.param_groups:
                g['lr'] = lr
            x = x.to(dev, non_blocking=True).contiguous(memory_format=torch.channels_last)
            y = y.to(dev, non_blocking=True)
            with torch.autocast(dev.type, dtype=torch.float16, enabled=use_amp):
                lg = model(x)
            loss, ce, d = loss_fn(lg.float(), y, cw)
            opt.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
            now = time.time()
            dt = now - t_prev
            if dt > a.max_gap:
                print('перерыв %.0f с не учтён во времени обучения' % dt)
                dt = 0.0
            elapsed += dt
            t_prev = now
            step += 1
            seen += len(x)
            n0 += len(x)
            lv, cv, dv = loss.item(), ce.item(), d.item()
            ema_loss = lv if ema_loss is None else 0.95 * ema_loss + 0.05 * lv
            ema_ce = cv if ema_ce is None else 0.95 * ema_ce + 0.05 * cv
            ema_d = dv if ema_d is None else 0.95 * ema_d + 0.05 * dv
            vm = ''
            if val_every and elapsed - t_last_val >= val_every:
                t_last_val = elapsed
                r = evaluate(model, val_dir, a.val_n, rooms=False, step=max(1, 300 // a.val_n))
                vm = '%.4f' % r['miou']
                print('val mIoU %.4f %s' % (r['miou'], json.dumps({k: round(v, 3) for k, v in r['iou'].items()})))
                if r['miou'] > best:
                    best = r['miou']
                    save(os.path.join(run_dir, 'best.pt'))
                save(last)
                t_last_save = elapsed
                t_prev = time.time()
                model.train()
                if stage == 'full':
                    for m in model.modules():
                        if isinstance(m, torch.nn.BatchNorm2d):
                            m.eval()
            if a.save_every and elapsed - t_last_save >= a.save_every * 60:
                save(last)
                t_last_save = elapsed
                t_prev = time.time()
            if step % 10 == 0 or vm:
                cps = n0 / max(1e-9, time.time() - t0)
                csv.write('%d,%.2f,%.4f,%s,%.5f,%.4f,%.4f,%.4f,%.2f,%s\n' % (
                    step, elapsed / 60, p, stage, lr, ema_loss, ema_ce, ema_d, cps, vm))
                csv.flush()
            if step % 50 == 0:
                print('шаг %d, %.1f мин, p %.3f, %s, loss %.3f (ce %.3f, dice %.3f), %.1f кадров/с' % (
                    step, elapsed / 60, p, stage, ema_loss, ema_ce, ema_d, n0 / max(1e-9, time.time() - t0)))
        if not done:
            stage = 'full' if progress() >= a.full_from else 'crop'
        del loader
    save(last)
    r = evaluate(model, val_dir, a.final_n or None, rooms=True)
    r['trainMinutes'] = elapsed / 60
    r['steps'] = step
    r['crops'] = seen
    r['params'] = count_params(model)
    with open(os.path.join(run_dir, 'eval.json'), 'w', encoding='utf-8') as f:
        json.dump(r, f, ensure_ascii=False, indent=1)
    save(os.path.join(run_dir, 'final.pt'))
    print('итог val: mIoU %.4f %s' % (r['miou'], json.dumps({k: round(v, 3) for k, v in r['iou'].items()})))
    print('помещения: %s' % json.dumps(r['rooms'], ensure_ascii=False))
    csv.close()


if __name__ == '__main__':
    sys.exit(main())
