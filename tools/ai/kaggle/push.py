# Обучение на видеокарте Kaggle: набор данных, запуск, состояние, скачивание результата.
# В Kaggle уходят только синтетические наборы (v1, v2 ...) и разметка учителя по общедоступным планам
# (teacher-v1 ...): реальные планы объектов туда не попадают (docs/security.md).
# Токен: %USERPROFILE%\.kaggle\access_token. Утилита kaggle стоит в ai-venv.
#
#   python -m tools.ai.kaggle.push --user <имя> data --sets v1 v2 v3 v4 teacher-v1   (имя запоминается)
#   python -m tools.ai.kaggle.push run --data v1:1 --data v2:1 --data v3:2 --job c1 "--cfg C --minutes 90"
#   python -m tools.ai.kaggle.push ckpt --from <ai-runs\\прогон\\final.pt> --name c2   (веса для --init {ckpt}/c2.pt)
#   python -m tools.ai.kaggle.push run --ckpt ... --job f1 "--init {ckpt}/c2.pt --minutes 90"
#   python -m tools.ai.kaggle.push status
#   python -m tools.ai.kaggle.push fetch

import argparse
import base64
import io
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
BUILD = os.path.join(os.environ.get('LOCALAPPDATA', '.'), 'firecalc-build')
DATA_ROOT = os.path.join(BUILD, 'ai-data')
RUNS = os.path.join(BUILD, 'ai-runs')
WORK = os.path.join(BUILD, 'kaggle')
USER_FILE = os.path.join(WORK, 'user.txt')
DATASET = 'firecalc-plan-data'
CKPT_DATASET = 'firecalc-ckpt'
KERNEL = 'firecalc-train'
CODE_FILES = ['model.py', 'dataset.py', 'eval.py', 'train.py']
ALLOWED_SET = re.compile(r'^(v\d+|teacher-v\d+)$')
JOB_NAME = re.compile(r'^[A-Za-z0-9._-]+$')


def kaggle(*args, check=True):
    exe = os.path.join(os.path.dirname(sys.executable), 'kaggle.exe' if os.name == 'nt' else 'kaggle')
    if not os.path.exists(exe):
        exe = 'kaggle'
    env = dict(os.environ, PYTHONIOENCODING='utf-8')
    print('> kaggle ' + ' '.join(args), flush=True)
    r = subprocess.run([exe] + list(args), env=env)
    if check and r.returncode:
        raise SystemExit('kaggle завершилась с кодом %d' % r.returncode)
    return r.returncode


def user_name(a):
    if a.user:
        os.makedirs(WORK, exist_ok=True)
        with open(USER_FILE, 'w', encoding='utf-8') as f:
            f.write(a.user)
        return a.user
    if os.path.exists(USER_FILE):
        with open(USER_FILE, encoding='utf-8') as f:
            return f.read().strip()
    raise SystemExit('укажите --user <имя на Kaggle> (запоминается)')


def cmd_data(a):
    user = user_name(a)
    for s in a.sets:
        if not ALLOWED_SET.match(s):
            raise SystemExit('набор %s не загружается: разрешены только синтетика vN и учитель teacher-vN' % s)
        if not os.path.isdir(os.path.join(DATA_ROOT, s, 'train')):
            raise SystemExit('нет набора %s' % os.path.join(DATA_ROOT, s))
    folder = os.path.join(WORK, 'data')
    os.makedirs(folder, exist_ok=True)
    arc = os.path.join(folder, 'firecalc-data.zip')
    n = 0
    with zipfile.ZipFile(arc + '.tmp', 'w', zipfile.ZIP_STORED) as z:
        for s in a.sets:
            for sub in ('train', 'val'):
                d = os.path.join(DATA_ROOT, s, sub)
                if not os.path.isdir(d):
                    continue
                for f in sorted(os.listdir(d)):
                    z.write(os.path.join(d, f), '%s/%s/%s' % (s, sub, f))
                    n += 1
    os.replace(arc + '.tmp', arc)
    print('архив: %s, файлов %d, %.0f МБ' % (arc, n, os.path.getsize(arc) / 2 ** 20))
    meta = {'title': 'firecalc plan data', 'id': '%s/%s' % (user, DATASET), 'licenses': [{'name': 'other'}]}
    with open(os.path.join(folder, 'dataset-metadata.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    if a.update:
        kaggle('datasets', 'version', '-p', folder, '-m', 'наборы: ' + ' '.join(a.sets), '-r', 'skip')
    else:
        kaggle('datasets', 'create', '-p', folder, '-r', 'skip')


def cmd_ckpt(a):
    # веса сети, обученной только на синтетике и разметке учителя: отдельный закрытый набор Kaggle
    import torch
    user = user_name(a)
    if not JOB_NAME.match(a.name):
        raise SystemExit('имя весов: только латиница, цифры, точка, дефис, подчёркивание')
    ck = torch.load(a.src, map_location='cpu', weights_only=False)
    folder = os.path.join(WORK, 'ckpt')
    os.makedirs(folder, exist_ok=True)
    dst = os.path.join(folder, a.name + '.pt')
    torch.save({'model': ck['model'], 'cfg': ck.get('cfg', {}), 'step': ck.get('step', 0),
                'data': ck.get('data'), 'from': os.path.basename(os.path.dirname(a.src))}, dst)
    print('веса: %s, %.1f МБ; в наборе: %s' % (dst, os.path.getsize(dst) / 2 ** 20,
                                            ', '.join(sorted(f for f in os.listdir(folder) if f.endswith('.pt')))))
    meta = {'title': 'firecalc ckpt', 'id': '%s/%s' % (user, CKPT_DATASET), 'licenses': [{'name': 'other'}]}
    with open(os.path.join(folder, 'dataset-metadata.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    if a.update:
        kaggle('datasets', 'version', '-p', folder, '-m', 'веса ' + a.name, '-r', 'skip')
    else:
        kaggle('datasets', 'create', '-p', folder, '-r', 'skip')


def code_zip():
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        for f in CODE_FILES:
            z.write(os.path.join(ROOT, 'tools', 'ai', f), 'tools/ai/' + f)
    return base64.b64encode(b.getvalue()).decode('ascii')


def cmd_run(a):
    user = user_name(a)
    data_args = []
    for sp in a.data:
        name = sp.rpartition(':')[0] or sp
        if not ALLOWED_SET.match(name):
            raise SystemExit('набор %s не загружается в Kaggle' % name)
        data_args += ['--data', '{data}/' + sp]
    if a.timeout < 40:
        raise SystemExit('--timeout меньше 40 минут: после запаса на предел и итоговую оценку на обучение не остаётся времени')
    jobs = []
    for name, extra in a.job:
        if not JOB_NAME.match(name) or name in ('.', '..') or name in [j['name'] for j in jobs]:
            raise SystemExit('имя прогона %s: только латиница, цифры, точка, дефис, подчёркивание, без повторов' % name)
        jobs.append({'name': name, 'args': data_args + shlex.split(a.common) + shlex.split(extra)})
    with open(os.path.join(HERE, 'kernel.py'), encoding='utf-8') as f:
        src = f.read()
    src = src.replace("'__CODE_ZIP__'", repr(code_zip())).replace("'__JOBS__'", repr(json.dumps(jobs, ensure_ascii=False)))
    src = src.replace("'__DEADLINE_MIN__'", repr(str(a.timeout - 15)))
    folder = os.path.join(WORK, 'kernel')
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, 'run.py'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(src)
    meta = {
        'id': '%s/%s' % (user, KERNEL), 'title': KERNEL, 'code_file': 'run.py', 'language': 'python',
        'kernel_type': 'script', 'is_private': 'true', 'enable_gpu': 'true', 'enable_internet': 'false',
        'machine_shape': a.accelerator,
        'dataset_sources': ['%s/%s' % (user, DATASET)] + (['%s/%s' % (user, CKPT_DATASET)] if a.ckpt else []),
        'competition_sources': [], 'kernel_sources': [], 'model_sources': [],
    }
    with open(os.path.join(folder, 'kernel-metadata.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    for j in jobs:
        print('прогон %s: %s' % (j['name'], ' '.join(j['args'])))
    if a.dry:
        print('собрано без отправки: %s' % folder)
        return
    kaggle('kernels', 'push', '-p', folder, '--accelerator', a.accelerator, '-t', str(int(a.timeout * 60)))
    with open(os.path.join(WORK, 'last-jobs.json'), 'w', encoding='utf-8') as f:
        json.dump({'jobs': [j['name'] for j in jobs], 'date': time.strftime('%d.%m.%Y %H:%M')}, f, ensure_ascii=False)


def cmd_status(a):
    kaggle('kernels', 'status', '%s/%s' % (user_name(a), KERNEL))


def cmd_fetch(a):
    user = user_name(a)
    tmp = tempfile.mkdtemp(prefix='fc-kaggle-', dir=WORK)
    kaggle('kernels', 'output', '%s/%s' % (user, KERNEL), '-p', tmp, '-o')
    moved = []
    logs = [f for f in os.listdir(tmp) if f.endswith('.log')]
    for d in sorted(os.listdir(tmp)):
        p = os.path.join(tmp, d)
        if not os.path.isdir(p):
            continue
        os.makedirs(RUNS, exist_ok=True)
        base = os.path.join(RUNS, 'kaggle-' + d)
        dst, k = base, 1
        while os.path.exists(dst):
            dst = '%s-%s-%d' % (base, time.strftime('%Y%m%d-%H%M%S'), k)
            k += 1
        shutil.move(p, dst)
        for lg in logs:
            shutil.copy(os.path.join(tmp, lg), os.path.join(dst, 'kaggle.log'))
        moved.append(dst)
    print('результаты: %s' % (', '.join(moved) or 'нет папок прогонов, файлы в ' + tmp))
    if moved:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    # консоль Windows в cp1252 не печатает русский текст
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding='utf-8', errors='replace')
        except (AttributeError, ValueError, OSError):
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--user', default='')
    sub = ap.add_subparsers(dest='cmd', required=True)
    d = sub.add_parser('data')
    d.add_argument('--sets', nargs='+', default=['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'teacher-v1'])
    d.add_argument('--update', action='store_true', help='новая версия уже созданного набора')
    r = sub.add_parser('run')
    r.add_argument('--data', action='append', required=True, help='набор:вес, как в train.py')
    r.add_argument('--job', nargs=2, action='append', required=True, metavar=('ИМЯ', 'ПАРАМЕТРЫ'),
                   help='прогон: имя и параметры train.py в кавычках; прогоны идут по очереди')
    r.add_argument('--common', default='--workers 4 --threads 4 --device cuda',
                   help='параметры для всех прогонов; без видеокарты прогон сразу падает')
    r.add_argument('--accelerator', default='NvidiaTeslaT4')
    r.add_argument('--timeout', type=float, default=11 * 60, help='предел работы в минутах')
    r.add_argument('--dry', action='store_true', help='собрать скрипт без отправки')
    r.add_argument('--ckpt', action='store_true', help='подключить набор весов (ckpt), путь {ckpt}/<имя>.pt')
    c = sub.add_parser('ckpt')
    c.add_argument('--from', dest='src', required=True, help='чекпоинт train.py (final.pt, best.pt)')
    c.add_argument('--name', required=True, help='имя файла весов в наборе')
    c.add_argument('--update', action='store_true', help='новая версия уже созданного набора весов')
    sub.add_parser('status')
    sub.add_parser('fetch')
    a = ap.parse_args()
    {'data': cmd_data, 'run': cmd_run, 'status': cmd_status, 'fetch': cmd_fetch, 'ckpt': cmd_ckpt}[a.cmd](a)


if __name__ == '__main__':
    sys.exit(main())
