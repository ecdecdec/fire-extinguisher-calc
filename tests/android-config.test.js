// Настройки Android, от которых зависит кнопка «Сфотографировать план» (Capacitor BridgeWebChromeClient):
// без объявления IMAGE_CAPTURE и без своей папки Pictures в FileProvider вместо камеры открывается галерея.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const MAIN = path.join(__dirname, '..', 'native', 'android', 'app', 'src', 'main');

test('камера: объявлен вызов IMAGE_CAPTURE, разрешение CAMERA не требуется', function () {
  const m = fs.readFileSync(path.join(MAIN, 'AndroidManifest.xml'), 'utf8');
  assert.match(m, /<queries>[\s\S]*android\.media\.action\.IMAGE_CAPTURE[\s\S]*<\/queries>/);
  // с объявленным CAMERA приложение должно спрашивать разрешение, иначе Capacitor откроет галерею
  assert.doesNotMatch(m, /android\.permission\.CAMERA/);
});

test('FileProvider: своя папка Pictures для снимка камеры, без доступа ко всей памяти', function () {
  const x = fs.readFileSync(path.join(MAIN, 'res', 'xml', 'file_paths.xml'), 'utf8');
  assert.match(x, /<external-files-path[^>]*path="Pictures\/"/);
  assert.doesNotMatch(x, /<external-path/);
  assert.doesNotMatch(x, /<root-path/);
});
