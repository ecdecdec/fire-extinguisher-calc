import { ref, onMounted, onUnmounted, type Ref } from 'vue';

export function useIsDesktop(): Ref<boolean> {
  const query = '(min-width: 1024px)';
  const matches = ref<boolean>(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  let mql: MediaQueryList | null = null;
  function onChange(e: MediaQueryListEvent): void {
    matches.value = e.matches;
  }

  onMounted(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    mql = window.matchMedia(query);
    matches.value = mql.matches;
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
    }
  });

  onUnmounted(() => {
    if (mql && typeof mql.removeEventListener === 'function') {
      mql.removeEventListener('change', onChange);
    }
  });

  return matches;
}
