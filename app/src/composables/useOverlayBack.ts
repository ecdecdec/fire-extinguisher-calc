// Координация закрытия нижних панелей (ion-modal) по кнопке «Назад» (history popstate)
// и клавише Escape на компьютере.

type CloseHandler = () => boolean;

const handlers: CloseHandler[] = [];

export function registerBackOverlay(handler: CloseHandler): () => void {
  handlers.push(handler);
  return () => {
    const idx = handlers.lastIndexOf(handler);
    if (idx >= 0) handlers.splice(idx, 1);
  };
}

export function hasOpenOverlay(): boolean {
  return handlers.length > 0;
}

// Вызывает верхний обработчик закрытия. Возвращает true, если панель была закрыта.
export function handleOverlayEscape(): boolean {
  for (let i = handlers.length - 1; i >= 0; i -= 1) {
    if (handlers[i]()) return true;
  }
  return false;
}

export function pushSheetHistory(tag: string): void {
  if (typeof window === 'undefined' || !window.history) return;
  try {
    const current =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    window.history.pushState({ ...current, __sheet: tag }, '');
  } catch {
    // В ограниченной среде history.pushState может быть недоступен.
  }
}

export function popSheetHistoryIfActive(tag: string): void {
  if (typeof window === 'undefined' || !window.history) return;
  const st = window.history.state as Record<string, unknown> | null;
  if (st && st.__sheet === tag) {
    try {
      window.history.back();
    } catch {
      // Игнорируем ошибку навигации.
    }
  }
}

export function isSheetHistoryActive(tag: string): boolean {
  if (typeof window === 'undefined' || !window.history) return false;
  const st = window.history.state as Record<string, unknown> | null;
  return !!(st && st.__sheet === tag);
}
