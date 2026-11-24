<template>
  <ion-modal
    :is-open="isOpen"
    :breakpoints="[0, 0.75, 0.96]"
    :initial-breakpoint="0.96"
    :keyboard-close="false"
    data-testid="room-sheet"
    @did-dismiss="onModalDidDismiss"
  >
    <div v-if="room" class="sheet-wrap">
      <div class="sheet-header">
        <button
          v-if="pickingPurpose"
          type="button"
          class="icon-btn"
          :aria-label="t('app.back')"
          data-testid="purpose-back"
          @click="pickingPurpose = false"
        >
          <AppIcon name="arrow_back" :size="24" />
        </button>
        <h2 class="sheet-header__title">
          {{ pickingPurpose ? t('roomSheet.purposeSelect') : t('roomSheet.title') }}
        </h2>
        <button
          type="button"
          class="sheet-done-btn"
          data-testid="room-sheet-close"
          @click="closeSheet"
        >
          {{ t('common.done') }}
        </button>
      </div>

      <!-- Подэкран выбора назначения с поиском -->
      <div v-if="pickingPurpose" class="sheet-body">
        <div class="app-field">
          <input
            v-model.trim="purposeQuery"
            type="search"
            class="app-input"
            :placeholder="t('roomSheet.purposeSearchPlaceholder')"
            :aria-label="t('roomSheet.purposeSearchPlaceholder')"
            data-testid="purpose-search"
          />
        </div>

        <div v-if="!filteredPurposeGroups.length" class="empty-state">
          <p class="empty-state__text">{{ t('roomSheet.purposeEmpty') }}</p>
        </div>

        <div v-for="group in filteredPurposeGroups" :key="group.group" class="section-block">
          <div class="purpose-group-title">{{ group.group }}</div>
          <div class="app-list">
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              class="app-row"
              :class="{ 'app-row--selected': room.purpose === item.id }"
              :data-testid="'purpose-option-' + item.id"
              @click="selectPurpose(item.id)"
            >
              <span class="app-row__main">
                <span class="app-row__title">{{ item.label }}</span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <!-- Основная форма редактирования помещения -->
      <div v-else class="sheet-body">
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
            @click="openPurposePicker"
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
            @update:model-value="onCountChange"
          />
        </div>

        <template v-if="showCategoryAndClasses">
          <label class="app-field">
            <span class="app-field__label">{{ t('roomSheet.categoryLabel') }}</span>
            <select
              :value="room.category"
              class="app-select"
              data-testid="room-category-select"
              @change="onCategoryChange"
            >
              <option v-for="cat in categoryList" :key="cat.id" :value="cat.id">
                {{ cat.long }}
              </option>
            </select>
          </label>

          <div class="app-field">
            <span class="app-field__label">{{ t('roomSheet.fireClassesLabel') }}</span>
            <div class="chip-row">
              <button
                v-for="cls in fireClassList"
                :key="cls.id"
                type="button"
                class="app-chip"
                :class="{ 'app-chip--active': room.classes.indexOf(cls.id) >= 0 }"
                :aria-pressed="room.classes.indexOf(cls.id) >= 0"
                :data-testid="'fire-class-' + cls.id"
                @click="toggleFireClass(cls.id)"
              >
                {{ cls.id }}
              </button>
            </div>
            <span class="app-field__hint">{{ t('roomSheet.fireClassesHint') }}</span>
          </div>
        </template>

        <div v-if="room.t5" class="notice-box">
          {{ t('roomSheet.table5Note') }}
        </div>

        <div v-if="!room.t5" class="toggle-row">
          <div class="toggle-row__text">
            <div class="toggle-row__title">{{ t('roomSheet.sensitiveLabel') }}</div>
            <div class="muted-text">{{ t('roomSheet.sensitiveHint') }}</div>
          </div>
          <ion-toggle
            :checked="room.sensitive"
            :aria-label="t('roomSheet.sensitiveLabel')"
            data-testid="room-sensitive-toggle"
            @ion-change="onSensitiveToggle"
          />
        </div>

        <div class="toggle-row">
          <div class="toggle-row__text">
            <div class="toggle-row__title">{{ t('roomSheet.autoSuppressionLabel') }}</div>
            <div class="muted-text">
              {{
                autoSuppressionAll
                  ? t('roomSheet.autoSuppressionAllHint')
                  : t('roomSheet.autoSuppressionHint')
              }}
            </div>
          </div>
          <ion-toggle
            :checked="autoSuppressionAll || room.autoSuppression"
            :disabled="autoSuppressionAll"
            :aria-label="t('roomSheet.autoSuppressionLabel')"
            data-testid="room-auto-toggle"
            @ion-change="onAutoToggle"
          />
        </div>

        <div class="sheet-danger-zone">
          <ion-button
            expand="block"
            fill="outline"
            color="danger"
            data-testid="room-delete-btn"
            @click="onDeleteClick"
          >
            <AppIcon name="delete" :size="20" />
            <span class="btn-gap">{{ t('roomSheet.deleteRoom') }}</span>
          </ion-button>
        </div>
      </div>
    </div>
  </ion-modal>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { IonButton, IonModal, IonToggle } from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from './AppIcon.vue';
import NumberStepper from './NumberStepper.vue';
import {
  norms,
  presets,
  parseDecimalInput,
  roomNeedsArea,
  type BuildingKind,
  type CategoryId,
  type FireClass,
  type PurposeGroup,
  type RoomData,
} from '@/engine';
import { useToastStore } from '@/stores/toast';
import {
  isSheetHistoryActive,
  popSheetHistoryIfActive,
  pushSheetHistory,
  registerBackOverlay,
} from '@/composables/useOverlayBack';

const SHEET_HISTORY_TAG = 'room-sheet';

const props = defineProps<{
  isOpen: boolean;
  room: RoomData | null;
  buildingKind: BuildingKind;
  autoSuppressionAll: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'update', patch: Partial<RoomData>): void;
  (e: 'delete', roomId: string): void;
}>();

const { t } = useI18n();
const toast = useToastStore();

const pickingPurpose = ref(false);
const purposeQuery = ref('');
const areaText = ref('');

let unregisterOverlay: (() => void) | null = null;
let hasPushedHistory = false;

function formatAreaForInput(value: number | string | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  return String(value).replace('.', ',');
}

watch(
  () => [props.isOpen, props.room ? props.room.id : ''] as const,
  ([open]) => {
    if (open && props.room) {
      pickingPurpose.value = false;
      purposeQuery.value = '';
      areaText.value = formatAreaForInput(props.room.area);
      if (!hasPushedHistory && !isSheetHistoryActive(SHEET_HISTORY_TAG)) {
        pushSheetHistory(SHEET_HISTORY_TAG);
        hasPushedHistory = true;
      }
      if (!unregisterOverlay) {
        unregisterOverlay = registerBackOverlay(handleBackAction);
      }
    } else if (!open) {
      cleanupOverlay();
    }
  },
  { immediate: true },
);

function cleanupOverlay(): void {
  if (unregisterOverlay) {
    unregisterOverlay();
    unregisterOverlay = null;
  }
}

function handleBackAction(): boolean {
  if (!props.isOpen) return false;
  if (pickingPurpose.value) {
    pickingPurpose.value = false;
    return true;
  }
  closeSheet();
  return true;
}

function closeSheet(): void {
  if (!props.isOpen) return;
  pickingPurpose.value = false;
  cleanupOverlay();
  emit('close');
  if (hasPushedHistory) {
    hasPushedHistory = false;
    popSheetHistoryIfActive(SHEET_HISTORY_TAG);
  }
}

function onModalDidDismiss(): void {
  if (props.isOpen) {
    pickingPurpose.value = false;
    cleanupOverlay();
    emit('close');
    if (hasPushedHistory) {
      hasPushedHistory = false;
      popSheetHistoryIfActive(SHEET_HISTORY_TAG);
    }
  }
}

function onPopState(): void {
  if (props.isOpen && hasPushedHistory && !isSheetHistoryActive(SHEET_HISTORY_TAG)) {
    hasPushedHistory = false;
    pickingPurpose.value = false;
    cleanupOverlay();
    emit('close');
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('popstate', onPopState);
  }
});

onUnmounted(() => {
  cleanupOverlay();
  if (typeof window !== 'undefined') {
    window.removeEventListener('popstate', onPopState);
  }
});

const needsArea = computed(() => (props.room ? roomNeedsArea(props.room) : true));

const showCategoryAndClasses = computed(
  () => !!props.room && !props.room.t5 && props.buildingKind !== 'public',
);

const currentPurposeLabel = computed(() => {
  if (!props.room) return '';
  const item = presets.BY_ID[props.room.purpose] || presets.BY_ID.custom;
  return item ? item.label : props.room.purpose;
});

const categoryList = computed(() =>
  (Object.keys(norms.CATEGORIES) as CategoryId[]).map((id) => {
    const c = norms.CATEGORIES[id];
    return {
      id,
      long: id === 'PUB' ? t('roomSheet.categoryPublic') : c.label + ': ' + c.name,
    };
  }),
);

const fireClassList = computed(() =>
  (Object.keys(norms.FIRE_CLASSES) as FireClass[]).map((id) => ({
    id,
    name: norms.FIRE_CLASSES[id].name,
  })),
);

const filteredPurposeGroups = computed<PurposeGroup[]>(() => {
  const q = purposeQuery.value.toLowerCase().replace(/ё/g, 'е').trim();
  if (!q) return presets.PURPOSE_GROUPS;
  return presets.PURPOSE_GROUPS.map((g) => {
    const groupMatch = g.group.toLowerCase().replace(/ё/g, 'е').indexOf(q) >= 0;
    const items = groupMatch
      ? g.items
      : g.items.filter((item) => {
          const lbl = item.label.toLowerCase().replace(/ё/g, 'е');
          const sh = item.short.toLowerCase().replace(/ё/g, 'е');
          return lbl.indexOf(q) >= 0 || sh.indexOf(q) >= 0;
        });
    return { group: g.group, items };
  }).filter((g) => g.items.length > 0);
});

function openPurposePicker(): void {
  purposeQuery.value = '';
  pickingPurpose.value = true;
}

function selectPurpose(purposeId: string): void {
  if (!props.room) return;
  const applied = presets.applyPurpose({ ...props.room }, purposeId);
  emit('update', {
    purpose: applied.purpose,
    t5: applied.t5,
    t5Alt: applied.t5Alt,
    category: applied.category,
    classes: applied.classes ? applied.classes.slice() : [],
    sensitive: applied.sensitive,
    forceType: applied.forceType,
    purposeSet: true,
  });
  pickingPurpose.value = false;
}

function onNameInput(ev: Event): void {
  const target = ev.target as HTMLInputElement;
  emit('update', { name: target.value });
}

// Угадывание назначения по введённому названию (как onName в js/app.js).
function onNameCommitted(ev?: Event): void {
  const room = props.room;
  if (!room) return;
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

// Обработка десятичной площади: принимает и запятую, и точку.
function onAreaInput(ev: Event): void {
  const target = ev.target as HTMLInputElement;
  const raw = target.value;
  areaText.value = raw;
  if (!props.room) return;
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
  if (!props.room) return;
  const parsed = parseDecimalInput(areaText.value);
  if (parsed > 0) {
    emit('update', { area: parsed });
    areaText.value = formatAreaForInput(parsed);
  } else {
    emit('update', { area: '' });
    areaText.value = '';
  }
}

function onCountChange(val: number): void {
  if (!props.room) return;
  emit('update', { count: val });
}

function onCategoryChange(ev: Event): void {
  if (!props.room) return;
  const target = ev.target as HTMLSelectElement;
  emit('update', { category: target.value as CategoryId, forceType: '' });
}

function toggleFireClass(cls: FireClass): void {
  if (!props.room) return;
  const nextClasses = props.room.classes.slice();
  const idx = nextClasses.indexOf(cls);
  if (idx >= 0) nextClasses.splice(idx, 1);
  else nextClasses.push(cls);
  emit('update', { classes: nextClasses, forceType: '' });
}

function onSensitiveToggle(ev: CustomEvent<{ checked: boolean }>): void {
  if (!props.room) return;
  emit('update', { sensitive: !!ev.detail.checked, forceType: '' });
}

function onAutoToggle(ev: CustomEvent<{ checked: boolean }>): void {
  if (!props.room || props.autoSuppressionAll) return;
  emit('update', { autoSuppression: !!ev.detail.checked });
}

function onDeleteClick(): void {
  if (!props.room) return;
  const id = props.room.id;
  closeSheet();
  emit('delete', id);
}
</script>

<style scoped>
.sheet-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--app-bg);
  color: var(--app-ink);
}

.sheet-header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 56px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--app-border-subtle);
  background: var(--app-surface-elevated);
}

.sheet-header__title {
  margin: 0;
  flex: 1 1 auto;
  font-size: 18px;
  font-weight: 600;
}

.sheet-done-btn {
  min-height: var(--app-control-height);
  padding: 0 12px;
  border: 0;
  border-radius: var(--app-radius);
  background: transparent;
  color: var(--ion-color-primary);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
}

.sheet-body {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px;
  padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px));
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

.purpose-group-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}

.sheet-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
}

.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 48px;
  padding: 8px 0;
  border-top: 1px solid var(--app-border-subtle);
}

.toggle-row__text {
  flex: 1 1 auto;
  min-width: 0;
}

.toggle-row__title {
  font-size: 16px;
  font-weight: 500;
  color: var(--app-ink);
}

.sheet-danger-zone {
  padding-top: 8px;
  border-top: 1px solid var(--app-border-subtle);
}

.btn-gap {
  margin-left: 8px;
}
</style>
