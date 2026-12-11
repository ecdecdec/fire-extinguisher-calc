# Обучение на Kaggle. Файл не запускается напрямую: tools/ai/kaggle/push.py подставляет
# архив кода tools/ai (CODE_ZIP) и список прогонов (JOBS) и отправляет результат как скрипт Kaggle.
# Набор данных (синтетика и разметка учителя по общедоступным планам) подключён в /kaggle/input.

import base64
import io
import json
import os
import re
import subprocess
import sys
import time
import zipfile

CODE_ZIP = '__CODE_ZIP__'
JOBS = json.loads('__JOBS__')
# предел версии Kaggle минус запас: при его превышении Kaggle выбрасывает все результаты
DEADLINE_MIN = float('__DEADLINE_MIN__')
T0 = time.time()
SRC = '/tmp/fc-src'
DATA = '/tmp/fc-data'
OUT = '/kaggle/working'


def find_sets(top):
    # папка, в которой лежат наборы v1, v2 ... (в каждом train и val)
    for root, dirs, _files in os.walk(top):
        if any(re.match(r'^(v\d+|teacher-v\d+)$', d) and os.path.isdir(os.path.join(root, d, 'train'))
               for d in dirs):
            return root
        dirs[:] = [d for d in dirs if d not in ('train', 'val')]
    return None


def find_data():
    root = find_sets('/kaggle/input')
    if root:
        return root
    # Kaggle не распаковал архив: распаковываем сами
    for top, dirs, files in os.walk('/kaggle/input'):
        dirs[:] = [d for d in dirs if d not in ('train', 'val')]
        for f in files:
            if f.endswith('.zip'):
                print('распаковка %s' % f, flush=True)
                with zipfile.ZipFile(os.path.join(top, f)) as z:
                    z.extractall(DATA)
    root = find_sets(DATA)
    if not root:
        raise SystemExit('набор не найден в /kaggle/input')
    return root


def find_ckpt():
    # папка с весами из набора firecalc-ckpt (файлы .pt)
    for top, dirs, files in os.walk('/kaggle/input'):
        dirs[:] = [d for d in dirs if d not in ('train', 'val')]
        if any(f.endswith('.pt') for f in files):
            return top
    return ''


def main():
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(CODE_ZIP))) as z:
        z.extractall(SRC)
    try:
        subprocess.run(['nvidia-smi', '-L'])
    except OSError:
        print('видеокарты нет', flush=True)
    data = find_data()
    print('наборы: %s (%s)' % (data, ', '.join(sorted(os.listdir(data)))), flush=True)
    ckpt = find_ckpt()
    if ckpt:
        print('веса: %s (%s)' % (ckpt, ', '.join(sorted(os.listdir(ckpt)))), flush=True)
    ok = 0
    for job in JOBS:
        out = os.path.join(OUT, job['name'])
        args = [sys.executable, '-u', '-m', 'tools.ai.train', '--run', out]
        args += [x.replace('{data}', data).replace('{ckpt}', ckpt) for x in job['args']]
        # обучение заканчивается само за 10 минут до предела: остаётся время на итоговую оценку и final.pt
        args += ['--stop-at', '%.0f' % (T0 + (DEADLINE_MIN - 10) * 60)]
        left = DEADLINE_MIN - (time.time() - T0) / 60
        # до --stop-at остаётся left - 10 минут; 5 минут на чтение наборов и запуск
        need = job_minutes(job['args'])
        if (need or 0) + 5 > left - 10:
            print('прогон %s пропущен: нужно %.0f мин, осталось %.0f' % (job['name'], need, left), flush=True)
            continue
        print(' '.join(args), flush=True)
        t = time.time()
        try:
            code = subprocess.run(args, cwd=SRC, timeout=left * 60).returncode
        except subprocess.TimeoutExpired:
            code = -1
            print('прогон %s остановлен по пределу времени, остались last.pt и best.pt' % job['name'], flush=True)
        ok += code == 0
        print('прогон %s: код %d, %.1f мин' % (job['name'], code, (time.time() - t) / 60), flush=True)
    if not ok:
        raise SystemExit('ни один прогон не завершился')


def job_minutes(args):
    # время обучения из --minutes (как в argparse, действует последнее); 0, если прогон идёт по эпохам
    val = 0.0
    for i, x in enumerate(args):
        if x == '--minutes' and i + 1 < len(args):
            val = float(args[i + 1])
        elif x.startswith('--minutes='):
            val = float(x.split('=', 1)[1])
    return val


if __name__ == '__main__':
    main()
