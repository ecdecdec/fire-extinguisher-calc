# Задание: исправления store-idb, раунд 1

Model: Gemini 4 Neon (XHigh). Branch: store-idb-fix. It already contains the work of docs/briefs/store-idb.md and the current main (CSP in index.html; tools/check-ui.js and tools/check-pwa.js fail on any CSP violation). Read docs/briefs/common.md, AGENTS.md and docs/briefs/store-idb.md first. Change only js/store.js, js/app.js, tests/store.test.js, tests/ui-smoke.html. Do not touch native/, app/, docs/.

Losing or hiding an inspector's saved objects is the worst possible outcome. Two findings of the owner's review:

## 1. Newer data left in localStorage must not become invisible

`load()` ignores localStorage whenever the IndexedDB `objects` store is not empty (js/store.js, `load`). After a successful migration the localStorage keys are renamed to `.migrated`, so a key that is still there next to a non-empty IndexedDB means one of two things: the migration wrote only part of the objects and failed (then the session ran on localStorage), or a later session could not open IndexedDB and saved in the localStorage fallback. In both cases localStorage holds the newer data, and today the next start shows the older IndexedDB contents instead.

- On load, if `firecalc.store.v2` (or the v1 key) is still present with objects and IndexedDB is not empty: merge. Every localStorage object is written to IndexedDB (same id: the localStorage version wins; objects only in IndexedDB stay), currentId, options and ui from localStorage win, then the key is renamed.
- `renameToMigrated` never overwrites an existing `<key>.migrated`: use a new name such as `<key>.migrated.<ДДММГГГГ-ччмм>` so every older copy is kept.
- The first migration writes all objects and the meta record in one IndexedDB transaction: add a batch call (for example `putMany(storeName, entries)`) to the backend interface, implemented by both backends, so a failure leaves nothing half-written.
- Tests: migration fails half way, then reload: all objects visible; a fallback session saves to localStorage, then IndexedDB opens again: the changes and new objects from that session are visible, nothing from IndexedDB is lost; an existing `.migrated` key is kept.

## 2. Keep fields of the app's own data

`adoptObject` in js/store.js keeps only listed fields of the object, building, floor, plan and room. That is right for files and share links (untrusted input), but for the app's own data a field that the app adds later would silently disappear on every load.

- When reading the app's own data (IndexedDB load and localStorage migration), keep unknown fields at every level (object, building, floor, plan, room) and normalize the known fields as now. Keep the strict list only for imports with `newId` (files, share links). Unknown keys named `__proto__`, `constructor` or `prototype` are never copied.
- Tests: an unknown field on a room, a floor, the plan, the building and the object survives an IndexedDB load and a localStorage migration, and is dropped when the object comes from a file.

## Gates

`npm test` (the build stamp test may fail, see common.md; the two timing tests in tests/seg-clean.test.js and tests/vision-geom.test.js may fail only under heavy CPU load: rerun them alone), `node tools/check-ui.js` (197 or more, all pass, no CSP violations), `node tools/check-pwa.js`. Commit after each of the two parts with short Russian messages. Final report per common.md.
