import { beforeEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ObjectsListContent from './ObjectsListContent.vue';
import { createAppI18n } from '@/i18n';
import { useInspectionStore } from '@/stores/inspection';
import { useToastStore } from '@/stores/toast';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : null),
    key: (i: number) => Array.from(data.keys())[i] || null,
    removeItem: (k: string) => {
      data.delete(k);
    },
    setItem: (k: string, v: string) => {
      data.set(k, String(v));
    },
  };
}

function mountList(count: number) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useInspectionStore();
  store.init(memoryStorage());
  for (let i = 0; i < count; i += 1) {
    store.createObject().building.name = 'Объект ' + (i + 1);
  }
  const wrapper = mount(ObjectsListContent, {
    global: { plugins: [pinia, createAppI18n('ru')] },
  });
  return { wrapper, store, toast: useToastStore() };
}

describe('список объектов', () => {
  beforeEach(() => {
    window.history.replaceState({}, '');
  });

  it('поиск не показывается при 8 объектах и появляется при 9', async () => {
    const eight = mountList(8);
    expect(eight.wrapper.find('[data-testid="objects-search"]').exists()).toBe(false);
    eight.wrapper.unmount();

    const nine = mountList(9);
    expect(nine.wrapper.find('[data-testid="objects-search"]').exists()).toBe(true);
  });

  it('поиск отбирает объекты по названию', async () => {
    const { wrapper } = mountList(9);
    await wrapper.find('[data-testid="objects-search"]').setValue('объект 3');
    expect(wrapper.findAll('[data-testid^="object-item-"]')).toHaveLength(1);
  });

  it('удаление объекта показывает сообщение, «Отменить» возвращает объект на место', async () => {
    const { wrapper, store, toast } = mountList(3);
    // createObject ставит новый объект первым: порядок «Объект 3», «Объект 2», «Объект 1»
    const names = () => store.objects.map((o) => o.building.name);
    expect(names()).toEqual(['Объект 3', 'Объект 2', 'Объект 1']);
    const middleId = store.objects[1].id;

    await wrapper.find('[data-testid="object-delete-' + middleId + '"]').trigger('click');
    expect(names()).toEqual(['Объект 3', 'Объект 1']);
    expect(toast.current).not.toBeNull();
    expect(toast.current?.message).toContain('Объект 2');

    toast.triggerUndo();
    expect(names()).toEqual(['Объект 3', 'Объект 2', 'Объект 1']);
    expect(store.currentId).toBe(middleId);
    expect(toast.current).toBeNull();
  });
});
