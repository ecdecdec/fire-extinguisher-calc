<template>
  <ion-modal
    :key="isDesktop ? 'dialog' : 'sheet'"
    class="room-modal"
    :is-open="isOpen"
    :breakpoints="isDesktop ? undefined : [0, 0.75, 0.96]"
    :initial-breakpoint="isDesktop ? undefined : 0.96"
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

      <RoomPurposePicker
        v-if="pickingPurpose"
        class="sheet-body"
        :selected-id="room.purpose"
        @select="selectPurpose"
      />

      <div v-else class="sheet-body">
        <RoomBasics
          :room="room"
          @update="(patch) => emit('update', patch)"
          @pick-purpose="pickingPurpose = true"
        />
        <RoomFireFields
          :room="room"
          :building-kind="buildingKind"
          :auto-suppression-all="autoSuppressionAll"
          @update="(patch) => emit('update', patch)"
        />

        <div class="sheet-danger-zone">
          <ion-button
            expand="block"
            fill="outline"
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
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { IonButton, IonModal } from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from './AppIcon.vue';
import RoomBasics from './room/RoomBasics.vue';
import RoomFireFields from './room/RoomFireFields.vue';
import RoomPurposePicker from './room/RoomPurposePicker.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { presets, type BuildingKind, type RoomData } from '@/engine';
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
const isDesktop = useIsDesktop();

const pickingPurpose = ref(false);

let unregisterOverlay: (() => void) | null = null;
let hasPushedHistory = false;

watch(
  () => [props.isOpen, props.room ? props.room.id : ''] as const,
  ([open]) => {
    if (open && props.room) {
      pickingPurpose.value = false;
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

function onDeleteClick(): void {
  if (!props.room) return;
  const id = props.room.id;
  closeSheet();
  emit('delete', id);
}
</script>

<style scoped>
/* Компьютер: окно по центру вместо нижней панели без ручки */
@media (min-width: 1024px) {
  .room-modal {
    --width: 560px;
    --height: min(720px, 90vh);
    --border-radius: 8px;
  }
}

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

.sheet-danger-zone {
  padding-top: 8px;
  border-top: 1px solid var(--app-border-subtle);
}

.btn-gap {
  margin-left: 8px;
}
</style>
