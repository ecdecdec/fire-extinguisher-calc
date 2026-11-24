import { beforeEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import RoomSheet from './RoomSheet.vue';
import { createAppI18n } from '@/i18n';
import { newRoom } from '@/stores/inspection';
import type { BuildingKind, RoomData } from '@/engine';

function mountSheet(room: RoomData, buildingKind: BuildingKind = 'public') {
  const pinia = createPinia();
  setActivePinia(pinia);
  const i18n = createAppI18n('ru');

  return mount(RoomSheet, {
    props: {
      isOpen: true,
      room,
      buildingKind,
      autoSuppressionAll: false,
      onUpdate: (patch: Partial<RoomData>) => {
        Object.assign(room, patch);
      },
    },
    global: {
      plugins: [pinia, i18n],
      stubs: {
        IonModal: {
          props: ['isOpen'],
          template: '<div v-if="isOpen" data-testid="room-sheet-stub"><slot /></div>',
        },
        IonButton: {
          template: '<button type="button" v-bind="$attrs"><slot /></button>',
        },
        IonToggle: {
          props: ['checked', 'disabled'],
          template: '<input type="checkbox" :checked="checked" :disabled="disabled" />',
        },
      },
    },
  });
}

describe('карточка помещения (RoomSheet)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '');
  });

  it('принимает десятичную площадь с запятой и с точкой', async () => {
    const room = reactive(newRoom('office'));
    const wrapper = mountSheet(room);

    const input = wrapper.get('[data-testid="room-area-input"]');

    await input.setValue('24,5');
    expect(room.area).toBe(24.5);

    await input.setValue('137.25');
    expect(room.area).toBe(137.25);

    await input.trigger('blur');
    expect((input.element as HTMLInputElement).value).toBe('137,25');

    await input.setValue('');
    expect(room.area).toBe('');
  });

  it('подбирает назначение по введённому названию помещения', async () => {
    const room = reactive(newRoom('office'));
    const wrapper = mountSheet(room);

    const nameInput = wrapper.get('[data-testid="room-name-input"]');
    await nameInput.setValue('Серверная 2');
    await nameInput.trigger('change');

    expect(room.purpose).toBe('server');
    expect(room.sensitive).toBe(true);
  });

  it('показывает категорию и классы пожара только для необщественных зданий', () => {
    const pubRoom = reactive(newRoom('office'));
    const pubWrapper = mountSheet(pubRoom, 'public');
    expect(pubWrapper.find('[data-testid="room-category-select"]').exists()).toBe(false);

    const indRoom = reactive(newRoom('workshop'));
    const indWrapper = mountSheet(indRoom, 'industrial');
    expect(indWrapper.find('[data-testid="room-category-select"]').exists()).toBe(true);
    expect(indWrapper.find('[data-testid="fire-class-A"]').exists()).toBe(true);
  });
});
