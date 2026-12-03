import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'app/e2e/screenshots');
const PKG_VERSION = (
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

function isAllowedOfflineUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('about:')) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

async function saveScreenShot(page: Page, projectName: string, fileName: string): Promise<void> {
  const dir = path.join(SCREENSHOTS_DIR, projectName);
  fs.mkdirSync(dir, { recursive: true });
  // Ждём завершения анимации перехода Ionic (~300 мс), чтобы в кадр не попадал предыдущий экран.
  await page.waitForTimeout(550);
  // Прокручиваем все области содержимого к началу: снимок всегда от верха страницы.
  await page.evaluate(() => {
    document.querySelectorAll('ion-content').forEach((c) => {
      (c as HTMLElement & { scrollToTop?: (ms: number) => void }).scrollToTop?.(0);
    });
  });
  await page.waitForTimeout(100);
  await page.screenshot({
    path: path.join(dir, fileName),
    fullPage: true,
  });
}

test.describe('приложение 2.0', () => {
  let externalRequests: string[] = [];
  let pageErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    externalRequests = [];
    pageErrors = [];

    page.on('request', (req) => {
      const url = req.url();
      if (!isAllowedOfflineUrl(url)) {
        externalRequests.push(url);
      }
    });

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem('__e2e_reset')) {
        window.localStorage.clear();
        window.sessionStorage.setItem('__e2e_reset', '1');
      }
    });
  });

  test.afterEach(async () => {
    expect(externalRequests, 'Не должно быть сетевых запросов вне localhost').toEqual([]);
    expect(pageErrors, 'Не должно быть неперехваченных ошибок на странице').toEqual([]);
  });

  test('создание объекта, добавление трёх помещений и проверка итогов', async ({ page }, info) => {
    const isPhone = info.project.name === 'phone';
    await page.goto('/');

    // Создаём новый объект
    await page.getByTestId('new-object-btn').click();
    await expect(page.getByTestId('screen-object')).toBeVisible();

    await page.getByTestId('object-name-input').fill('Школа № 12');
    await page.getByTestId('object-address-input').fill('г. Астана, ул. Абая, 15');

    // Открываем 1 этаж
    await page.getByTestId('floor-open-0').click();
    await expect(page.getByTestId('screen-floor')).toBeVisible();

    // Помещение 1 (существующая строка): вводим площадь с запятой
    await page.getByTestId('room-row-0').click();
    await expect(page.getByTestId('room-name-input')).toBeVisible();
    await page.getByTestId('room-name-input').fill('Кабинет директора');
    await page.getByTestId('room-area-input').fill('250,5');
    await page.getByTestId('room-sheet-close').click();
    await expect(page.getByTestId('room-name-input')).toBeHidden();

    // Помещение 2 (быстрое добавление коридора): вводим площадь с точкой
    await page.getByTestId('quick-add-corridor').click();
    await expect(page.getByTestId('room-area-input')).toBeVisible();
    await page.getByTestId('room-area-input').fill('150.5');
    await page.getByTestId('room-sheet-close').click();
    await expect(page.getByTestId('room-area-input')).toBeHidden();

    // Помещение 3 (серверная): углекислотный огнетушитель
    await page.getByTestId('quick-add-server').click();
    await expect(page.getByTestId('room-area-input')).toBeVisible();
    await page.getByTestId('room-area-input').fill('20');
    await page.getByTestId('room-sheet-close').click();
    await expect(page.getByTestId('room-area-input')).toBeHidden();

    // На телефоне переходим на экран «Итог»; на компьютере итог уже виден рядом с помещениями
    const resultScope = isPhone
      ? page.getByTestId('screen-result')
      : page.getByTestId('screen-floor');
    if (isPhone) {
      await page.getByTestId('screen-floor').getByTestId('to-result-btn').click();
      await expect(resultScope).toBeVisible();
    }

    // 250,5 + 150,5 = 401 м² -> ceil(401 * 4 / 800) = 3 × ОП-5; серверная 20 м² -> 1 × ОУ-3
    await expect(resultScope.getByTestId('total-ОП-5')).toContainText('3');
    await expect(resultScope.getByTestId('total-ОУ-3')).toContainText('1');
  });

  test('пример business даёт те же итоги, что старое приложение (6 × ОП-5, 1 × ОУ-3)', async ({
    page,
  }, info) => {
    const isPhone = info.project.name === 'phone';
    await page.goto('/');

    await page.getByTestId('open-example-business').click();
    const objectScreen = page.getByTestId('screen-object');
    await expect(objectScreen).toBeVisible();

    const resultScope = isPhone ? page.getByTestId('screen-result') : objectScreen;
    if (isPhone) {
      await objectScreen.getByTestId('to-result-btn').click();
      await expect(resultScope).toBeVisible();
    }

    await expect(resultScope.getByTestId('total-ОП-5')).toContainText('6');
    await expect(resultScope.getByTestId('total-ОУ-3')).toContainText('1');
    await expect(resultScope.getByTestId('result-verdict')).toContainText('Не соответствует');
    await expect(resultScope.getByTestId('result-violations')).toBeVisible();
  });

  test('объект с достаточным числом огнетушителей: зелёный вердикт «Соответствует»', async ({
    page,
  }, info) => {
    const project = info.project.name;
    const isPhone = project === 'phone';
    await page.goto('/');

    await page.getByTestId('new-object-btn').click();
    await page.getByTestId('object-name-input').fill('Склад готовой продукции');
    await page.getByTestId('floor-open-0').click();
    await page.getByTestId('room-row-0').click();
    await page.getByTestId('room-area-input').fill('30');
    await page.getByTestId('room-sheet-close').click();
    await expect(page.getByTestId('room-name-input')).toBeHidden();

    if (!isPhone) {
      // Окно помещения на компьютере: диалог без ручки нижней панели
      await page.getByTestId('room-row-0').click();
      await expect(page.getByTestId('room-name-input')).toBeVisible();
      await expect(page.locator('ion-modal .modal-handle')).toHaveCount(0);
      await page.getByTestId('room-sheet-close').click();
      await expect(page.getByTestId('room-name-input')).toBeHidden();
    }

    const scope = isPhone ? page.getByTestId('screen-result') : page.getByTestId('screen-floor');
    if (isPhone) {
      await page.getByTestId('screen-floor').getByTestId('to-result-btn').click();
      await expect(scope).toBeVisible();
    }

    const inc = scope.locator('[data-testid^="fact-op-"][data-testid$="-inc"]');
    await inc.click();
    await inc.click();
    await inc.click();

    const title = scope.getByTestId('result-verdict-title');
    await expect(title).toHaveText('Соответствует');
    await expect(title).toHaveCSS('color', 'rgb(0, 131, 81)');
    await saveScreenShot(page, project, 'result-compliant.png');
  });

  test('переключение языка на Қазақша и обратно с сохранением', async ({ page }) => {
    await page.goto('/');

    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('screen-settings')).toBeVisible();
    await expect(page.getByTestId('app-version')).toHaveText(PKG_VERSION);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');

    await page.getByTestId('lang-kk').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'kk');

    const storedAfterKk = await page.evaluate(() => {
      const raw = window.localStorage.getItem('firecalc.store.v2');
      return raw ? JSON.parse(raw).ui.locale : null;
    });
    expect(storedAfterKk).toBe('kk');

    // После перезагрузки выбранный язык сохраняется
    await page.reload();
    await expect(page.getByTestId('screen-settings')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'kk');

    await page.getByTestId('lang-ru').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');

    const storedAfterRu = await page.evaluate(() => {
      const raw = window.localStorage.getItem('firecalc.store.v2');
      return raw ? JSON.parse(raw).ui.locale : null;
    });
    expect(storedAfterRu).toBe('ru');
  });

  test('кнопка Назад (Escape на компьютере) закрывает карточку помещения и поднимается на уровень выше', async ({
    page,
  }, info) => {
    const isPhone = info.project.name === 'phone';
    await page.goto('/');

    await page.getByTestId('open-example-business').click();
    await expect(page.getByTestId('screen-object')).toBeVisible();

    await page.getByTestId('floor-open-0').click();
    await expect(page.getByTestId('screen-floor')).toBeVisible();

    await page.getByTestId('room-row-0').click();
    await expect(page.getByTestId('room-name-input')).toBeVisible();

    if (isPhone) {
      // Первое нажатие Назад закрывает панель помещения, оставляя экран этажа
      await page.goBack();
      await expect(page.getByTestId('room-name-input')).toBeHidden();
      await expect(page.getByTestId('screen-floor')).toBeVisible();

      // Второе нажатие Назад поднимается на экран объекта
      await page.goBack();
      await expect(page.getByTestId('screen-object')).toBeVisible();

      // Третье нажатие Назад поднимается на список объектов
      await page.goBack();
      await expect(page.getByTestId('screen-objects')).toBeVisible();
    } else {
      // Первое нажатие Escape закрывает панель помещения, оставляя экран этажа
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('room-name-input')).toBeHidden();
      await expect(page.getByTestId('screen-floor')).toBeVisible();

      // Второе нажатие Escape поднимается на экран объекта
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('screen-object')).toBeVisible();
    }
  });

  test('базовые скриншоты всех экранов', async ({ page }, info) => {
    const project = info.project.name;
    const isPhone = project === 'phone';
    await page.goto('/');
    await expect(page.getByTestId('screen-objects')).toBeVisible();

    // На компьютере сразу снимаем начальный двухколоночный экран «Объекты»
    if (!isPhone) {
      await saveScreenShot(page, project, 'objects.png');
    }

    // Заполняем профиль инспектора и снимаем Настройки
    await page.getByTestId('nav-settings').click();
    const settingsScreen = page.getByTestId('screen-settings');
    await expect(settingsScreen).toBeVisible();
    await settingsScreen.getByTestId('profile-name').fill('Ахметов Б. С.');
    await settingsScreen.getByTestId('profile-position').fill('Старший инженер');
    await settingsScreen.getByTestId('profile-department').fill('УЧС г. Астаны');
    await saveScreenShot(page, project, 'settings.png');

    // Снимаем Нормы
    await settingsScreen.getByTestId('back-btn').click();
    await page.getByTestId('nav-norms').click();
    const normsScreen = page.getByTestId('screen-norms');
    await expect(normsScreen).toBeVisible();
    await saveScreenShot(page, project, 'norms.png');

    // Возвращаемся и открываем пример business (для наглядного списка объектов и расчёта)
    await normsScreen.getByTestId('back-btn').click();
    await page.getByTestId('open-example-business').click();
    const objectScreen = page.getByTestId('screen-object');
    await expect(objectScreen).toBeVisible();
    await saveScreenShot(page, project, 'object.png');

    // На телефоне возвращаемся к списку объектов, чтобы снять заполненный список с вердиктом и FAB
    if (isPhone) {
      await objectScreen.getByTestId('back-btn').click();
      await expect(page.getByTestId('screen-objects')).toBeVisible();
      await saveScreenShot(page, project, 'objects.png');
      await page.locator('[data-testid^="object-open-"]').first().click();
      await expect(objectScreen).toBeVisible();
    }

    // Снимаем Этаж (Помещения), панель помещения и Схему
    await objectScreen.getByTestId('floor-open-0').click();
    const floorScreen = page.getByTestId('screen-floor');
    await expect(floorScreen).toBeVisible();
    await saveScreenShot(page, project, 'floor-rooms.png');

    await floorScreen.getByTestId('room-row-0').click();
    await expect(page.getByTestId('room-name-input')).toBeVisible();
    await saveScreenShot(page, project, 'floor-room-sheet.png');
    await page.getByTestId('room-sheet-close').click();
    await expect(page.getByTestId('room-name-input')).toBeHidden();

    await floorScreen.getByTestId('tab-scheme').click();
    await expect(floorScreen.getByTestId('scheme-readonly-svg')).toBeVisible();
    await saveScreenShot(page, project, 'floor-scheme.png');

    // Снимаем отдельный экран Итог
    if (isPhone) {
      await floorScreen.getByTestId('to-result-btn').click();
    } else {
      await floorScreen.getByTestId('back-btn').click();
      await expect(objectScreen).toBeVisible();
      await objectScreen.getByTestId('open-result-btn').click();
    }
    const resultScreen = page.getByTestId('screen-result');
    await expect(resultScreen).toBeVisible();
    await saveScreenShot(page, project, 'result.png');
  });
});
