# Задание: CSP для сайта и Android, Android без доступа к сети (п. 5.3 плана)

Model: Gemini 4 Neon (High). Branch: csp-android. Read docs/briefs/common.md, AGENTS.md, docs/plan.md (Б5.3 to Б5.5, 5.3) and docs/audit/offline.md first.

## Why

The app must not be able to reach the network on any platform; the information-security service asks for proof, not a promise. The Windows app already gets a Content-Security-Policy header and blocks requests (another branch). The site (PWA) and the Android app have no CSP, and the APK still asks for the INTERNET permission.

## 1. CSP in index.html

- Add `<meta http-equiv="Content-Security-Policy">` with the same policy the Windows app sends: `default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'`. `frame-ancestors` is ignored in a meta tag: leave it out and say so in a short comment. `'unsafe-eval'` stays because the current app compiles Vue templates at runtime and the OCR uses WebAssembly; the comment says app 2.0 removes it.
- Find everything the policy breaks: the recognition worker, the OCR (vendor/tesseract: workers, wasm, language data), PDF generation (pdfmake, fonts as data), the example plan, the report QR code, the service worker, the norms library loaded later. Fix by moving code into files, never by loosening the policy. If something truly needs more, stop and explain in the report.
- tests/pwa.test.js: the meta exists; no `http:` or `https:` source anywhere in it; `default-src 'self'`; `object-src 'none'`; `connect-src` has no remote host.
- tools/check-ui.js and tools/check-pwa.js: listen for `securitypolicyviolation` (and CSP console errors) during the whole run and fail on any. `node tools/check-ocr-browser.js` must pass too.

## 2. Android (native/android)

- Remove the INTERNET permission. Capacitor serves the app from https://localhost inside the process (WebViewAssetLoader), so the page itself does not need it; live reload needs it, we do not use live reload. Plugin libraries may add INTERNET back through the manifest merger: declare `<uses-permission android:name="android.permission.INTERNET" tools:node="remove" />` (with `xmlns:tools`) so the final APK has none. If native/node_modules has the Capacitor 8 sources, check what in them needs INTERNET and report.
- Turn off Safe Browsing (it sends page addresses to Google): `<meta-data android:name="android.webkit.WebView.EnableSafeBrowsing" android:value="false" />` in `<application>`.
- tests/android-config.test.js: INTERNET is removed with `tools:node="remove"`, Safe Browsing off, cleartext traffic off, backup off.
- Do not build the APK (no network) and do not touch the signing key. The owner checks on a phone: at the end of the report write a short check scenario (install over the old version, data kept; open; take a plan photo; recognize; save PDF; share PDF; the same in airplane mode).

## Not in this job

native/desktop (Windows), docs/security.md (the owner merges it with the Windows branch), app/.

## Gates

`npm test` (only the build stamp test may fail, see common.md), `node tools/check-ui.js`, `node tools/check-pwa.js`, `node tools/check-ocr-browser.js`: all pass. Commit after each working step with short Russian messages. Final report per common.md.
