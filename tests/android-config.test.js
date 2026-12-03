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

test('безопасность Android: без INTERNET, без Safe Browsing, без открытого трафика и резервных копий', function () {
  const m = fs.readFileSync(path.join(MAIN, 'AndroidManifest.xml'), 'utf8');
  assert.match(m, /xmlns:tools="http:\/\/schemas\.android\.com\/tools"/, 'объявлено пространство имён tools');
  const internetTags = m.match(/<uses-permission\b[^>]*android\.permission\.INTERNET[^>]*>/g) || [];
  assert.equal(internetTags.length, 1, 'ровно одно правило для INTERNET');
  assert.match(internetTags[0], /tools:node="remove"/, 'INTERNET удаляется через tools:node="remove"');
  const appBlock = /<application\b([\s\S]*?)<\/application>/.exec(m);
  assert.ok(appBlock, 'есть блок <application>');
  assert.match(appBlock[1], /<meta-data\b[^>]*android:name="android\.webkit\.WebView\.EnableSafeBrowsing"[^>]*android:value="false"[^>]*\/?>/, 'Safe Browsing отключён');
  assert.match(m, /<application\b[^>]*android:usesCleartextTraffic="false"/, 'незашифрованный трафик запрещён');
  assert.match(m, /<application\b[^>]*android:allowBackup="false"/, 'резервное копирование отключено');
  assert.match(m, /<application\b[^>]*android:fullBackupContent="false"/, 'fullBackupContent отключён');
  assert.match(m, /<application\b[^>]*android:dataExtractionRules="@xml\/data_extraction_rules"/, 'правила dataExtractionRules указаны');
  assert.ok(fs.existsSync(path.join(MAIN, 'res', 'xml', 'data_extraction_rules.xml')), 'файл data_extraction_rules.xml существует');
});
