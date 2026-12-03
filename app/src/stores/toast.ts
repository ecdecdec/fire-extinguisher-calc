import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface AppToastState {
  id: number;
  message: string;
  undoLabel: string;
  undoFn: (() => void) | null;
}

export const useToastStore = defineStore('toast', () => {
  const current = ref<AppToastState | null>(null);
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function dismiss(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    current.value = null;
  }

  function show(message: string, undoFn?: () => void, undoLabel = 'Отменить'): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    seq += 1;
    current.value = {
      id: seq,
      message,
      undoLabel,
      undoFn: undoFn || null,
    };
    timer = setTimeout(
      () => {
        current.value = null;
        timer = null;
      },
      undoFn ? 7000 : 3500,
    );
  }

  function triggerUndo(): void {
    const fn = current.value ? current.value.undoFn : null;
    dismiss();
    if (fn) fn();
  }

  return {
    current,
    show,
    dismiss,
    triggerUndo,
  };
});
