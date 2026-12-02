<template>
  <div class="room-basics">
    <label class="app-field">
      <span class="app-field__label">{{ t('roomSheet.nameLabel') }}</span>
      <input
        :value="room.name"
        type="text"
        class="app-input"
        :placeholder="presets.shortName(room.purpose)"
        data-testid="room-name-input"
        @input="onNameInput"
        @change="onNameCommitted"
        @keydown.enter="onNameCommitted"
      />
    </label>

    <div class="app-field">
      <span class="app-field__label">{{ t('roomSheet.purposeLabel') }}</span>
      <button
        type="button"
        class="purpose-trigger"
        data-testid="room-purpose-trigger"
        @click="emit('pick-purpose')"
      >
        <span class="purpose-trigger__text">{{ currentPurposeLabel }}</span>
        <AppIcon name="chevron_right" :size="20" />
      </button>
    </div>

    <label v-if="needsArea" class="app-field">
      <span class="app-field__label">{{ t('roomSheet.areaLabel') }}</span>
      <input
        :value="areaText"
        type="text"
        inputmode="decimal"
        autocomplete="off"
        class="app-input app-input--num"
        :placeholder="t('roomSheet.areaPlaceholder')"
        data-testid="room-area-input"
        @input="onAreaInput"
        @blur="onAreaBlur"
      />
      <span class="app-field__hint">{{ t('roomSheet.areaHint') }}</span>
    </label>

    <div class="sheet-row-between">
      <span class="app-field__label">{{ t('roomSheet.countLabel') }}</span>
      <NumberStepper
        :model-value="room.count"
        :min="1"
        :max="999"
        :group-label="t('roomSheet.countLabel')"
        :decrease-label="t('roomSheet.decreaseCount')"
        :increase-label="t('roomSheet.increaseCount')"
        test-id="room-count"
        @update:model-value="(val) => emit('update', { count: val })"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '../AppIcon.vue';
import NumberStepper from '../NumberStepper.vue';
import { presets, parseDecimalInput, roomNeedsArea, type RoomData } from '@/engine';
import { useToastStore } from '@/stores/toast';

const props = defineProps<{
  room: RoomData;
}>();

const emit = defineEmits<{
  (e: 'update', patch: Partial<RoomData>): void;
  (e: 'pick-purpose'): void;
}>();

const { t } = useI18n();
const toast = useToastStore();

function formatAreaForInput(value: number | string | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  return String(value).replace('.', ',');
}

const areaText = ref(formatAreaForInput(props.room.area));

const needsArea = computed(() => roomNeedsArea(props.room));

const currentPurposeLabel = computed(() => {
  const item = presets.BY_ID[props.room.purpose] || presets.BY_ID.custom;
  return item ? item.label : props.room.purpose;
});

function onNameInput(ev: Event): void {
  emit('update', { name: (ev.target as HTMLInputElement).value });
}

// Угадывание назначения по введённому названию (как onName в js/app.js).
function onNameCommitted(ev?: Event): void {
  const room = props.room;
  const rawName = ev && ev.target ? (ev.target as HTMLInputElement).value : room.name;
  const trimmedName = rawName.trim();
  if (trimmedName !== room.name) {
    emit('update', { name: trimmedName });
  }
  if (room.purposeSet || room.t5) return;
  const guess = presets.guessPurpose(trimmedName);
  if (!guess || guess === room.purpose) return;
  const before: Partial<RoomData> = {
    purpose: room.purpose,
    t5: room.t5,
    t5Alt: room.t5Alt,
    category: room.category,
    classes: room.classes.slice(),
    sensitive: room.sensitive,
    forceType: room.forceType,
  };
  const applied = presets.applyPurpose({ ...room }, guess);
  emit('update', {
    purpose: applied.purpose,
    t5: applied.t5,
    t5Alt: applied.t5Alt,
    category: applied.category,
    classes: applied.classes ? applied.classes.slice() : [],
    sensitive: applied.sensitive,
    forceType: applied.forceType,
  });
  const label = presets.BY_ID[guess] ? presets.BY_ID[guess].label : guess;
  toast.show(
    t('roomSheet.purposeGuessed', { name: trimmedName, label }),
    () => {
      emit('update', { ...before, purposeSet: true });
    },
    t('common.undo'),
  );
}

// Площадь: принимает и запятую, и точку.
function onAreaInput(ev: Event): void {
  const raw = (ev.target as HTMLInputElement).value;
  areaText.value = raw;
  const trimmed = raw.trim();
  if (!trimmed) {
    emit('update', { area: '' });
    return;
  }
  const parsed = parseDecimalInput(trimmed);
  if (parsed > 0) {
    emit('update', { area: parsed });
  }
}

function onAreaBlur(): void {
  const parsed = parseDecimalInput(areaText.value);
  if (parsed > 0) {
    emit('update', { area: parsed });
    areaText.value = formatAreaForInput(parsed);
  } else {
    emit('update', { area: '' });
    areaText.value = '';
  }
}
</script>

<style scoped>
.room-basics {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.purpose-trigger {
  width: 100%;
  min-height: var(--app-control-height);
  padding: 8px 12px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
  color: var(--app-ink);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 16px;
  text-align: left;
  cursor: pointer;
}

.purpose-trigger__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
}
</style>
