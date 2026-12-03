# Задание: объекты в IndexedDB, файл объекта и резервная копия (пп. 5.1, 5.2, 3.7 плана)

Model: Gemini 4 Neon (XHigh). Branch: store-idb. Read docs/briefs/common.md, AGENTS.md, docs/style.md and docs/plan.md (Б1.4, Б5.1, Б5.2, 3.7, 5.1, 5.2) first.

## Why

Objects are kept in localStorage: about 5 MB for everything, synchronous, every change rewrites all objects. Plan pictures are already in IndexedDB (js/app.js, `IMG`). The information-security service of ДЧС and the inspectors need data that survives, never fails silently when memory is full, and can be moved to another device or backed up as a file without network or a flash drive being the only way.

## Scope

The current app only: index.html, js/ (new js/store.js, changes in js/app.js and js/platform.js), sw.js, tests/, tools/check-ui.js. Do not touch app/ (app 2.0 switches to the same module later), native/, docs/security.md, the calculation (js/engine.js, js/norms.js, js/plan.js, js/report.js).

## 1. js/store.js (FireStore)

A UMD module like the other js/ files (browser global and CommonJS for Node tests).

- Backend interface (async get, put, delete, keys, per store name) with two implementations: IndexedDB for the browser and an in-memory one for tests. All logic (migration, dirty tracking, file format) is tested through the in-memory backend; the IndexedDB backend stays thin.
- Database: the same name as now (`'firecalc' + SUFFIX`), version 2. Stores: `img` (exists: keep keys and contents untouched), `objects` (key: object id), `meta` (key `state`: `{ schema: 2, currentId, options, ui }`). `onupgradeneeded` switches on `oldVersion` so that 0 to 2 and 1 to 2 both work and a later version adds one more step (today raising the version would break opening, js/app.js comment near `IMG`).
- Migration: when `objects` is empty on start, read localStorage `firecalc.store.v2` (and the old `firecalc.state.v1`, as `loadStore` does now), write the objects, then rename the localStorage keys to `<key>.migrated` (keep the data, never delete) and stop writing localStorage. Corrupt JSON: keep the `.bad` copy as now.
- Saving: write only changed objects (dirty ids from the places that call `save()` now, or a cheap per-object comparison), delete the record of a deleted object, debounce 250 ms, flush at once on `visibilitychange` (hidden) and `pagehide` (exists now: keep it). Any write error (QuotaExceededError and others) sets the persistent `storeError` message as now.
- Fallback: if IndexedDB is missing or fails to open, work on localStorage exactly as today and show once: «Хранилище браузера недоступно, данные сохраняются в ограниченной памяти. Сохраните резервную копию.»
- Start: loading becomes asynchronous. Keep the existing boot screen until the data is loaded, no flash of an empty list, no second render of a blank object.
- Where the app shows that data is protected from cleanup (`persisted`), also show used space from `navigator.storage.estimate()` when available: «Занято: 12,4 МБ».

## 2. Object file

- Buttons: «Сохранить в файл» among the current object's actions; «Открыть файл» next to «Новый объект» in the objects list.
- Format: JSON, extension `.flan`, MIME `application/json`: `{ format: 'flan-object', version: 1, app: '<version>-<build>' from FIRECALC_CONFIG, saved: ISO date, objects: [ ... ], images: { key: dataURL } }`. Only the images referenced by `blueprint.img` of the included floors.
- File name: «<название объекта или Объект>-ДД.ММ.ГГГГ.flan» through `safeName` in js/platform.js.
- Saving goes through js/platform.js (Windows: save dialog; Android: share sheet as for PDF; site: download). Add a generic `saveText`/`saveFile` call if needed; `savePdf` keeps working as is. On Windows the desktop bridge may accept only some extensions: the owner adds `.flan` there, do not touch native/.
- Opening: `<input type="file" accept=".flan,.json,application/json">`. Validate fully before changing any state: size up to 50 MB; `format` and `version` (newer version: refuse); `objects` is an array of 1 to 500; every object goes through `adoptObject` (new ids, so an opened file never overwrites an existing object; unknown fields are dropped there); images: only `data:image/png;base64,` or `data:image/jpeg;base64,` strings up to 15 MB each, stored under new keys with `blueprint.img` remapped.
- Messages per docs/style.md: «Файл не открыт: это не файл объекта flan.», «Файл не открыт: он повреждён или сохранён более новой версией приложения.», after success «Объект открыт из файла» and the object is opened.

## 3. Backup

- «Сохранить резервную копию»: all objects, same format with `format: 'flan-backup'`, file «flan-копия-ДД.ММ.ГГГГ.flan».
- «Восстановить из копии»: adds every object from the file as a new object, never deletes or overwrites, then «Добавлено объектов: N».
- Either button opens either kind of file (detect by `format`). Put both in the settings or the objects list, where the existing data notices are.

## 4. Tests

- node --test with the in-memory backend and a fake localStorage: migration from v2 and from v1; `.migrated` keys; dirty-only writes; delete; upgrade from a version 1 database (only `img`); fallback when the backend throws; corrupt JSON.
- File format: round trip (save, then open: same contents, new ids, images remapped); refuses a wrong `format`, a newer `version`, more than 500 objects, an oversized file, a non-image data URL, a `javascript:` or `<script` string in an image field.
- tools/check-ui.js, in the browser: add a room, reload, the room is there and the localStorage key is absent or `.migrated`; start with a prefilled localStorage and see the objects migrated; save to file and open it again (intercept the download or call the app methods); the existing 179 checks still pass.
- sw.js ASSETS gets js/store.js; index.html loads it before js/app.js.

## Gates

`npm test` (only the build stamp test may fail, see common.md), `node tools/check-ui.js`, `node tools/check-pwa.js`: all pass. Commit after each working step (store module, migration, file, backup, tests) with short Russian messages. Final report per common.md, with the check counts before and after.
