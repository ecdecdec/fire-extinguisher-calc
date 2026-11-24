# Приложение 2.0 (фаза A)

Новое приложение на Vite, Vue 3, TypeScript, Ionic Vue 8, Pinia и vue-i18n.
Использует расчётное ядро из `../js/*.js` без изменений и хранит данные в том же ключе `localStorage` (`firecalc.store.v2`), что и версия 1.x.

## Команды

Запускаются из корня репозитория:

- `npm run app:dev`: сервер разработки Vite (`app/` как корень).
- `npm run app:build`: сборка в каталог `dist/`.
- `npm run app:preview`: локальный просмотр собранного приложения из `dist/`.
- `npm run lint`: проверка ESLint (Vue + TypeScript).
- `npm run format`: форматирование Prettier.
- `npm run typecheck`: проверка типов (`vue-tsc --noEmit`).
- `npm run test:unit`: модульные и компонентные тесты Vitest.
- `npm test`: существующие тесты расчётного ядра и сканера (`node --test`).
- `npm run check`: единый прогон (`lint`, `typecheck`, `test`, `test:unit`).
- `npm run test:e2e`: сквозные тесты Playwright на установленном Microsoft Edge (`phone` 412 × 915 и `desktop` 1366 × 900) со снятием скриншотов в `app/e2e/screenshots/`.

## Работа без сети

Все скрипты, стили, таблицы норм и SVG-иконки (Material Symbols, Apache-2.0) входят в локальную сборку `dist/`. Внешние сетевые запросы запрещены и проверяются в E2E-тестах.
