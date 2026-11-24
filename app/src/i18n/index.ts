import { createI18n } from 'vue-i18n';
import ru, { type MessageSchema } from './ru';
import kk from './kk';
import type { AppLocale } from '@/engine';

export function createAppI18n(initialLocale: AppLocale = 'ru') {
  return createI18n({
    legacy: false as const,
    locale: initialLocale,
    fallbackLocale: 'ru',
    messages: {
      ru,
      kk,
    } as Record<AppLocale, MessageSchema>,
  });
}

export const i18n = createAppI18n('ru');

export function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function setAppLocale(locale: AppLocale): void {
  const next: AppLocale = locale === 'kk' ? 'kk' : 'ru';
  i18n.global.locale.value = next;
  applyDocumentLang(next);
}

export { ru, kk };
