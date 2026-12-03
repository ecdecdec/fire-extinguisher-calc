# Справка по информационной безопасности

Документ предназначен для подразделений информационной безопасности и ИТ ДЧС РК. Описывает архитектуру хранения данных, меры изоляции от сети, разрешения, порядок подписи сборок, состав сторонних компонентов и проверку целостности выпусков приложения flan, прежнее название «Огнетушители» (расчёт первичных средств пожаротушения по Приложению 3 к Правилам пожарной безопасности РК, приказ МЧС РК № 55, и СТ РК 1487-2006).

Приложение поставляется из единой кодовой базы в трёх вариантах: приложение для Windows (Electron), приложение для Android (Capacitor) и веб-приложение для внутреннего сервера ведомства (PWA). Все варианты работают автономно, без подключения к интернету.

## 1. Какие данные хранит приложение и где

Приложение хранит только данные проверок, введённые инспектором:
- реквизиты объекта контроля (наименование, адрес, собственник, ФИО и должность исполнителя, дата);
- перечень этажей и помещений (назначения, площади, категории, классы пожара);
- отметки огнетушителей и знаков на схемах этажей;
- загруженные изображения планов этажей;
- сформированные PDF-отчёты в папке, выбранной пользователем при сохранении.

Учётные записи, пароли, токены авторизации, журналы телеметрии и диагностические отчёты в приложении отсутствуют.

Места хранения по платформам:

| Платформа | Где хранятся данные | Особенности |
|---|---|---|
| Windows, установщик (`flan-Setup-<версия>.exe`) | `%APPDATA%\Огнетушители\` (профиль текущего пользователя Windows; папка сохранила прежнее название приложения, чтобы после переименования в flan открывались ранее сохранённые объекты) | Хранилище Chromium (`localStorage` ключ `firecalc.store.v2`, база `IndexedDB` `firecalc` с изображениями планов) и файл состояния окна `window-state.json` в той же папке. Изолировано по учётным записям Windows, сохраняется при обновлении поверх старой версии. |
| Windows, переносная версия (`flan-<версия>-portable.exe`) | Папка `Огнетушители-данные` рядом с исполняемым файлом | Задаётся через переменную среды `PORTABLE_EXECUTABLE_DIR` до запуска окна. Служебные данные переносятся вместе со съёмным носителем и не остаются в `%APPDATA%` рабочего места. Оболочка `portable` распаковывает исполняемые файлы движка во временную папку `%TEMP%` на время работы. |
| Android (`flan-<версия>.apk`) | Закрытая память приложения `/data/data/kz.firecalc.app/` | Хранилище WebView (`localStorage`, `IndexedDB`) и временная папка кэша `CACHE` для передачи PDF в системное меню «Поделиться». Резервное копирование в облако Google и системный перенос на другое устройство отключены в манифесте (`allowBackup="false"`, `fullBackupContent="false"`, `data_extraction_rules.xml`). |
| Сайт / PWA (внутренний HTTPS-сервер или браузер) | Профиль браузера текущего пользователя | `localStorage`, `IndexedDB`, кэш `CacheStorage` (`firecalc-<версия>` для статических файлов приложения, `firecalc-inbox` для входящих изображений через «Поделиться»). |

В сборках для Windows и Android адрес публикации `publicUrl` в `js/config.js` по умолчанию пуст: кнопка «Ссылка на этот расчёт» скрыта, QR-код со ссылкой в PDF не формируется.

## 2. Отсутствие сетевого обмена и меры изоляции

В коде приложения нет телеметрии, систем аналитики, автоматического обновления, обращений к внешним серверам, CDN или внешним моделям ИИ. Все скрипты, библиотеки (Vue, pdfmake), шрифты (IBM Plex, Tinos) и тексты нормативных документов встроены в состав приложения. Распознавание планов этажей выполняется локально на устройстве в фоновом потоке (Web Worker).

### Windows (Electron)

Изоляция обеспечивается на уровне основного процесса (`native/desktop/main.js`) и параметров сборки (`native/desktop/after-pack.js`, `native/package.json`):
- **Блокировка сетевых запросов**: фильтр `session.defaultSession.webRequest.onBeforeRequest` разрешает только локальную схему приложения `app://firecalc/`, `data:` и `blob:`. Все запросы по `http://`, `https://`, `ws://`, `wss://` и иным протоколам отменяются.
- **Отключение фоновой сети Chromium**: передаётся флаг `--disable-background-networking`, отключающий фоновые обращения движка. Проверка орфографии отключена (`spellcheck: false`), загрузка словарей не выполняется.
- **Запрет переходов и внешних ссылок**: `setWindowOpenHandler` отклоняет открытие любых новых окон (`action: 'deny'`), `will-navigate` блокирует переход за пределы `app://firecalc/`, системный браузер не запускается.
- **Политика содержимого (CSP)**: каждый ответ локального протокола `app://` содержит заголовок `Content-Security-Policy`:
  `default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
  Директива `'unsafe-eval'` требуется текущей версии 1.x для компиляции шаблонов Vue во время работы и исключается при переходе на предварительно собранные шаблоны в версии 2.0.
- **Изоляция окна**: заданы `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `navigateOnDragDrop: false`, `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`. Инструменты разработчика (`devTools`) и перезагрузка страницы отключены в собранном выпуске.
- **Защита протокола `app://`**: принимается только узел `firecalc`, путь нормализуется, выход за пределы каталога `www` и обращение к каталогам возвращают код 404 с заголовком CSP.
- **Предохранители Electron (Fuses)**: при сборке через `@electron/fuses` в исполняемом файле `flan.exe` выставляются:
  - `RunAsNode`: выключен (переменная `ELECTRON_RUN_AS_NODE=1` не превращает EXE в интерпретатор Node.js);
  - `EnableNodeOptionsEnvironmentVariable`: выключен (`NODE_OPTIONS` игнорируется);
  - `EnableNodeCliInspectArguments`: выключен (ключи `--inspect` для Node.js игнорируются);
  - `GrantFileProtocolExtraPrivileges`: выключен (страницы по `file://` не получают особых прав, приложение этот адрес не использует);
  - `OnlyLoadAppFromAsar`: включён (код загружается только из архива `app.asar`);
  - `EnableEmbeddedAsarIntegrityValidation`: включён (при запуске проверяется контрольная сумма заголовка `app.asar`, встроенная `electron-builder` в ресурс PE `INTEGRITY/ELECTRONASAR`).
- **Запрет отладочных ключей**: при передаче `--remote-debugging-port`, `--remote-debugging-pipe`, `--inspect*` или `--js-flags` собранное приложение завершается до открытия окна с кодом возврата 2 (исключение делается только при явной переменной `FIRECALC_ALLOW_DEBUG=1`). Переменная нужна для проверки сборки (`tools/check-desktop.js`) и обслуживания: она разрешает подключение отладчика по сети к окну приложения, поэтому на рабочих местах её задавать не нужно.
- **Отсутствие автообновления**: модуль `electron-updater` не подключён, сборка идёт с флагом `--publish never`.

Автоматическая проверка всех перечисленных мер на собранном файле выполняется командой `node tools/check-desktop.js`.

### Android (Capacitor)

- Все файлы интерфейса и расчёта упакованы внутрь APK (`assets/public/`) и отдаются встроенным локальным обработчиком Capacitor (`https://localhost`).
- В `native/android/app/src/main/AndroidManifest.xml` запрещены незашифрованный трафик (`android:usesCleartextTraffic="false"`), резервное копирование (`android:allowBackup="false"`, `android:fullBackupContent="false"`) и облачный/локальный перенос данных для Android 12+ (`android:dataExtractionRules="@xml/data_extraction_rules"`).
- В `native/capacitor.config.json` отключены смешанное содержимое (`allowMixedContent: false`) и удалённая отладка WebView (`webContentsDebuggingEnabled: false`).
- `FileProvider` (`exported="false"`, `res/xml/file_paths.xml`) открывает доступ только к собственной временной папке кэша приложения (`<cache-path>`).
- Разрешения `android.permission.INTERNET` у приложения нет: в манифесте оно снято с `tools:node="remove"`, поэтому его не добавляют и подключаемые библиотеки. Проверка собранного APK: `aapt2 dump permissions <apk>` (в списке только служебное `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` библиотеки AndroidX, оно действует внутри приложения).
- Safe Browsing во WebView выключен (`android.webkit.WebView.EnableSafeBrowsing=false`): иначе WebView отправлял бы адреса страниц в Google.
- Страница содержит ту же политику CSP, что приложение для Windows (мета-тег в `index.html`), без директивы `frame-ancestors`, которую браузеры в мета-теге не применяют.

### Сайт (PWA во внутренней сети)

- `index.html` содержит политику CSP (та же, что в приложении для Windows): скрипты, стили, картинки, шрифты, фоновые потоки и запросы только с адреса самого сайта, `data:` и `blob:`. Проверки `tools/check-ui.js`, `tools/check-pwa.js` и `tools/check-ocr-browser.js` завершаются ошибкой при любом нарушении политики.
- Service Worker (`sw.js`) при первом открытии сохраняет все статические файлы приложения из списка `ASSETS` в `CacheStorage` и далее обслуживает их локально.
- Входящие изображения из меню «Поделиться» (`firecalc-inbox`) изолированы от основного кэша приложения и не отдаются как страницы или скрипты.
- При размещении на внутреннем сервере ведомства требуется HTTPS (с сертификатом внутреннего УЦ) и заголовки ответа: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-cache` для `sw.js`, `index.html` и `manifest.webmanifest`.

## 3. Разрешения и обоснование

### Windows
- Права администратора не требуются: установщик NSIS настроен на установку для текущего пользователя (`perMachine: false`), переносная версия работает без установки.
- Обработчики `setPermissionRequestHandler` и `setPermissionCheckHandler` разрешают только два права веб-среды: `clipboard-sanitized-write` (копирование результатов в буфер обмена) и `persistent-storage` (защита локального хранилища от очистки). Запросы камеры, микрофона, геолокации, уведомлений и прочих устройств отклоняются.
- Доступ страницы к ОС ограничен тремя вызовами в `native/desktop/preload.js` (`window.firecalcDesktop`): `saveFile` (запись файла только через системный диалог «Сохранить как» с ограничением размера до 80 МБ), `openFile` (открытие только файла, сохранённого в текущем сеансе), `print` (вызов системного диалога печати). Каждый обработчик отклоняет вызов, если нет данных об отправителе, если отправитель не главное окно или адрес кадра не начинается с `app://firecalc/`. `saveFile` принимает только имена `.pdf`, `.json` и `.flan` (файл объекта flan; имя очищается от разделителей путей и зарезервированных символов, ошибка записи возвращается странице как `{ saved: false, error }`). `openFile` открывает только файл `.pdf`, сохранённый в текущем сеансе. Переходы и перенаправления окна на адреса вне `app://firecalc/` блокируются.

### Android
- Сетевых разрешений нет: `android.permission.INTERNET` снято (см. раздел 2), система не даёт приложению доступа к сети.
- Разрешения `CAMERA`, `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, геолокация и доступ к контактам не запрашиваются. Выбор снимка плана и сохранение PDF выполняются через системные диалоги Android и временную выдачу прав `FileProvider` на конкретный файл.

### Сайт (PWA)
- Используются только штатные механизмы браузера внутри песочницы вкладки: `localStorage`, `IndexedDB`, `CacheStorage`, `navigator.storage.persist()` и локальный выбор файла пользователем.

## 4. Подпись сборок

### Android (APK)
Сборка выпуска подписывается ключом RSA 3072 бит (`firecalc-release.jks`, псевдоним `firecalc`, срок действия 10 000 дней). Ключ создаётся при первой сборке за пределами репозитория (`%LOCALAPPDATA%\firecalc-build\keys` или путь из переменной `FIRECALC_KEYS_DIR`) и никогда не включается в git.

Службе ИТ/ИБ необходимо хранить резервную копию каталога ключей (`firecalc-release.jks` и `keystore.properties`) в защищённом хранилище: обновление APK поверх установленной версии без потери сохранённых объектов возможно только при подписи тем же ключом. Отладочные сборки (`--debug`) к эксплуатации не допускаются.

### Windows (EXE)
Скрипт `tools/native.js windows` собирает `flan-Setup-<версия>.exe` и `flan-<версия>-portable.exe` без цифровой подписи (`CSC_IDENTITY_AUTO_DISCOVERY=false`). На рабочих станциях с включёнными SmartScreen, AppLocker или WDAC неподписанные файлы блокируются или требуют ручного подтверждения.

Порядок подписи сертификатом Authenticode (коммерческим или выданным внутренним УЦ ведомства):

1. Подпись во время сборки (`electron-builder`): задать переменные среды `CSC_LINK` (путь к файлу `.pfx` или `.p12`) и `CSC_KEY_PASSWORD` (пароль контейнера), убрать `CSC_IDENTITY_AUTO_DISCOVERY=false` и запустить сборку.
2. Подпись готовых файлов из `release/` утилитой `signtool.exe` из комплекта Windows SDK (работает в изолированном контуре без интернета):
   ```powershell
   signtool.exe sign /fd SHA256 /f cert.pfx /p <пароль> release\flan-Setup-1.0.1.exe release\flan-1.0.1-portable.exe
   signtool.exe verify /pa /v release\flan-Setup-1.0.1.exe
   signtool.exe verify /pa /v release\flan-1.0.1-portable.exe
   ```
   При наличии внутреннего сервера штампов времени добавить к команде подписи параметры `/tr http://<адрес-внутреннего-tsa> /td SHA256`.

## 5. Сторонние компоненты и лицензии

Все используемые компоненты распространяются по свободным лицензиям без ограничений на внутреннее служебное применение.

### Встроенные компоненты (папка `vendor/`, входят во все сборки)

| Компонент | Версия | Лицензия | Назначение |
|---|---|---|---|
| Vue (`vendor/vue.global.prod.js`) | 3.4.38 | MIT | Отрисовка интерфейса |
| pdfmake (`vendor/pdfmake.min.js`) | 0.2.10 | MIT | Формирование PDF-отчётов на устройстве |
| Шрифты IBM Plex Sans, IBM Plex Mono (`vendor/fonts/ibm-plex-*.woff2`) | 2018 (IBM Corp.) | SIL OFL 1.1 | Шрифты интерфейса |
| Шрифт Tinos (`vendor/fonts/Tinos-*.ttf`, `vendor/vfs_report.js`) | 2026 | SIL OFL 1.1 | Шрифт PDF-отчёта с поддержкой кириллицы и казахского алфавита |

Векторные знаки пожарной безопасности и эвакуации (`js/signs.js`) выполнены по ГОСТ 12.4.026-2015 / ISO 7010 (общественное достояние).

### Оболочка и средства сборки Windows (`native/package-lock.json`)

| Пакет | Версия | Лицензия | Этап |
|---|---|---|---|
| `electron` | 45.4.1 | MIT | Среда выполнения (лицензии `LICENSE.electron.txt` и `LICENSES.chromium.html` поставляются рядом с EXE) |
| `electron-builder` | 26.18.0 | MIT | Только сборка (в готовый пакет не входит) |
| `@electron/fuses` | 1.8.0 | MIT | Только сборка (переключение предохранителей в EXE) |

### Оболочка и средства сборки Android (`native/package-lock.json`, `native/android/variables.gradle`)

| Пакет / библиотека | Версия | Лицензия | Этап |
|---|---|---|---|
| `@capacitor/core` | 8.6.2 | MIT | Среда выполнения |
| `@capacitor/android` | 8.6.2 | MIT | Среда выполнения |
| `@capacitor/app` | 8.1.2 | MIT | Обработка системной кнопки «Назад» |
| `@capacitor/filesystem` | 8.1.5 | MIT | Запись PDF во временную папку |
| `@capacitor/share` | 8.0.3 | MIT | Передача PDF в системное меню «Поделиться» |
| `@capacitor/cli` | 8.6.2 | MIT | Только сборка |
| `androidx.appcompat` | 1.7.1 | Apache-2.0 | Системная оболочка Android |
| `androidx.activity` | 1.11.0 | Apache-2.0 | Жизненный цикл экрана |
| `androidx.core` | 1.17.0 | Apache-2.0 | Базовые вызовы Android |
| `androidx.fragment` | 1.8.9 | Apache-2.0 | Компоненты интерфейса Android |
| `androidx.coordinatorlayout` | 1.3.0 | Apache-2.0 | Разметка экрана |
| `androidx.core:core-splashscreen` | 1.2.0 | Apache-2.0 | Заставка при запуске |
| `androidx.webkit` | 1.14.0 | Apache-2.0 | Интерфейс WebView |
| `cordova-android` (слой совместимости Capacitor) | 14.0.1 | Apache-2.0 | Совместимость плагинов |

## 6. Проверка контрольных сумм и целостности выпуска

Перед передачей файлов выпуска в подразделения формируется перечень контрольных сумм SHA-256 и передаётся по отдельному каналу.

Расчёт контрольных сумм на Windows (PowerShell):
```powershell
Get-FileHash release\flan-*.exe, release\flan-*.apk -Algorithm SHA256 | Format-Table -AutoSize
```

Проверка одного файла штатной утилитой Windows:
```powershell
certutil -hashfile flan-Setup-1.0.1.exe SHA256
```

Проверка по файлу `SHA256SUMS.txt` на Linux / macOS:
```bash
sha256sum -c SHA256SUMS.txt
```

Проверка подписи и отпечатка сертификата Android APK (инструмент `apksigner` из Android Build-Tools):
```bash
apksigner verify --print-certs flan-1.0.1.apk
```
Отпечаток SHA-256 сертификата должен совпадать с эталонным отпечатком ключа выпуска подразделения ИТ/ИБ.

Проверка целостности статической сборки сайта и автоматическая проверка сборки Windows:
```powershell
node tools/build.js --check
node tools/check-desktop.js
```
