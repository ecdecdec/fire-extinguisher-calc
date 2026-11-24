<template>
  <ion-page data-testid="screen-floor">
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start">
          <button
            type="button"
            class="icon-btn"
            :aria-label="t('app.back')"
            data-testid="back-btn"
            @click="goBack"
          >
            <AppIcon name="arrow_back" :size="24" />
          </button>
        </ion-buttons>
        <ion-title>{{ floor ? floor.name : t('floor.title') }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div v-if="!obj || !floor" class="screen-pad">
        <div class="empty-state">
          <p class="empty-state__title">{{ t('floor.notFoundTitle') }}</p>
          <p class="empty-state__text">{{ t('floor.notFoundText') }}</p>
          <ion-button fill="outline" @click="goBack">
            {{ t('floor.backToObject') }}
          </ion-button>
        </div>
      </div>

      <div v-else class="screen-pad">
        <div class="desktop-split-grid" :class="{ 'desktop-split-grid--two': isDesktop }">
          <div class="section-block">
            <label class="app-field">
              <span class="app-field__label">{{ t('floor.nameLabel') }}</span>
              <input
                v-model.trim="floor.name"
                type="text"
                class="app-input"
                data-testid="floor-name-input"
              />
            </label>

            <ion-segment
              :value="activeTab"
              data-testid="floor-segment"
              @ion-change="onSegmentChange"
            >
              <ion-segment-button value="rooms" data-testid="tab-rooms">
                <ion-label>{{ t('floor.segmentRooms') }}</ion-label>
              </ion-segment-button>
              <ion-segment-button value="scheme" data-testid="tab-scheme">
                <ion-label>{{ t('floor.segmentScheme') }}</ion-label>
              </ion-segment-button>
            </ion-segment>

            <template v-if="activeTab === 'rooms'">
              <div v-if="!floor.rooms.length" class="empty-state">
                <p class="empty-state__text">{{ t('floor.emptyRooms') }}</p>
              </div>

              <div v-else class="app-list" data-testid="rooms-list">
                <button
                  v-for="(room, idx) in floor.rooms"
                  :key="room.id"
                  type="button"
                  class="app-row"
                  :data-testid="'room-row-' + idx"
                  @click="openRoom(room.id)"
                >
                  <span class="app-row__main">
                    <span class="app-row__title">
                      {{ room.name || presets.shortName(room.purpose) }}
                    </span>
                    <span class="app-row__meta">{{ roomMeta(room) }}</span>
                  </span>
                  <span class="app-row__end">
                    <span v-if="roomCount(room) > 1" class="room-count-text">
                      {{ t('floor.countPrefix', { count: roomCount(room) }) }}
                    </span>
                    <AppIcon name="chevron_right" :size="20" class="row-chev" />
                  </span>
                </button>
              </div>

              <ion-button
                expand="block"
                fill="outline"
                data-testid="add-room-btn"
                @click="onAddRoom()"
              >
                <AppIcon name="add" :size="20" />
                <span class="btn-gap">{{ t('floor.addRoom') }}</span>
              </ion-button>

              <div class="section-block">
                <div class="quick-heading">{{ t('floor.quickAddTitle') }}</div>
                <div class="chip-row" data-testid="quick-add-chips">
                  <button
                    v-for="purposeId in quickPurposes"
                    :key="purposeId"
                    type="button"
                    class="app-chip"
                    :data-testid="'quick-add-' + purposeId"
                    @click="onAddRoom(purposeId)"
                  >
                    <AppIcon name="add" :size="18" />
                    <span>{{ presets.shortName(purposeId) }}</span>
                  </button>
                </div>
              </div>
            </template>

            <FloorSchemePreview
              v-else
              :floor="floor"
              :building="obj.building"
              :floor-index="floorIndex"
            />
          </div>

          <div v-if="isDesktop" class="desktop-result-panel">
            <ResultPanel :object-id="obj.id" />
          </div>
        </div>
      </div>

      <RoomSheet
        v-if="obj && floor"
        :is-open="!!editingRoom"
        :room="editingRoom"
        :building-kind="obj.building.kind"
        :auto-suppression-all="obj.building.autoSuppressionAll"
        @close="closeRoomSheet"
        @update="onUpdateRoom"
        @delete="onDeleteRoom"
      />
    </ion-content>

    <ion-footer v-if="!isDesktop && obj && floor">
      <ion-toolbar>
        <ion-button expand="block" data-testid="to-result-btn" @click="openResult">
          {{ t('floor.toResult') }}
        </ion-button>
      </ion-toolbar>
    </ion-footer>
  </ion-page>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonFooter,
  IonHeader,
  IonLabel,
  IonPage,
  IonSegment,
  IonSegmentButton,
  IonTitle,
  IonToolbar,
  useIonRouter,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import FloorSchemePreview from '@/components/FloorSchemePreview.vue';
import ResultPanel from '@/components/ResultPanel.vue';
import RoomSheet from '@/components/RoomSheet.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { useInspectionStore } from '@/stores/inspection';
import { useToastStore } from '@/stores/toast';
import {
  engine,
  formatNumber,
  norms,
  parseDecimalInput,
  presets,
  roomNeedsArea,
  type RoomData,
} from '@/engine';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const ionRouter = useIonRouter();
const store = useInspectionStore();
const toast = useToastStore();
const isDesktop = useIsDesktop();

const activeTab = ref<'rooms' | 'scheme'>('rooms');
const editingRoomId = ref<string>('');

const objectId = ref<string>(typeof route.params.id === 'string' ? route.params.id : '');
const floorId = ref<string>(typeof route.params.floorId === 'string' ? route.params.floorId : '');

watch(
  () => [route.params.id, route.params.floorId] as const,
  ([id, fId]) => {
    if (typeof id === 'string' && id) objectId.value = id;
    if (typeof fId === 'string' && fId) floorId.value = fId;
  },
);

const obj = computed(() => store.getObjectById(objectId.value));
const floorIndex = computed(() => {
  if (!obj.value) return -1;
  return obj.value.floors.findIndex((f) => f.id === floorId.value);
});
const floor = computed(() => {
  if (!obj.value || floorIndex.value < 0) return null;
  return obj.value.floors[floorIndex.value];
});

const editingRoom = computed<RoomData | null>(() => {
  if (!floor.value || !editingRoomId.value) return null;
  return floor.value.rooms.find((r) => r.id === editingRoomId.value) || null;
});

const quickPurposes = computed<string[]>(() => {
  if (!obj.value) return presets.BUILDING_KINDS[0].quick;
  const kind = obj.value.building.kind;
  const def = presets.BUILDING_KINDS.find((k) => k.id === kind);
  return def ? def.quick : presets.BUILDING_KINDS[0].quick;
});

function roomCount(room: RoomData): number {
  return engine.countOf(room);
}

function roomMeta(room: RoomData): string {
  const parts: string[] = [];
  if (!roomNeedsArea(room)) {
    parts.push(t('floor.areaNotNeeded'));
  } else {
    const area = parseDecimalInput(room.area);
    parts.push(area > 0 ? formatNumber(area) + '\u00A0' + t('common.sqm') : t('floor.areaMissing'));
  }

  if (obj.value && obj.value.building.kind !== 'public' && !room.t5 && room.category !== 'PUB') {
    const catDef = norms.CATEGORIES[room.category];
    if (catDef) parts.push(t('floor.roomCategoryShort', { cat: catDef.label }));
  }

  if (!room.t5 && room.sensitive) {
    parts.push(t('floor.roomSensitiveShort'));
  }

  if (room.autoSuppression || (obj.value && obj.value.building.autoSuppressionAll)) {
    parts.push(t('floor.roomAutoShort'));
  }

  return parts.join(', ');
}

function goBack(): void {
  if (objectId.value) {
    ionRouter.navigate('/objects/' + encodeURIComponent(objectId.value), 'back', 'replace');
  } else {
    ionRouter.navigate('/objects', 'back', 'replace');
  }
}

function onSegmentChange(ev: CustomEvent<{ value?: string | number }>): void {
  activeTab.value = ev.detail.value === 'scheme' ? 'scheme' : 'rooms';
}

function openRoom(roomId: string): void {
  editingRoomId.value = roomId;
}

function closeRoomSheet(): void {
  editingRoomId.value = '';
}

function onUpdateRoom(patch: Partial<RoomData>): void {
  if (!editingRoom.value) return;
  Object.assign(editingRoom.value, patch);
}

function onAddRoom(purposeId?: string): void {
  if (!obj.value || !floor.value) return;
  const created = store.addRoom(obj.value.id, floor.value.id, purposeId);
  if (created) {
    editingRoomId.value = created.id;
  }
}

function onDeleteRoom(roomId: string): void {
  if (!obj.value || !floor.value) return;
  const currentObjId = obj.value.id;
  const currentFloorId = floor.value.id;
  const res = store.deleteRoom(currentObjId, currentFloorId, roomId);
  if (!res) return;
  const label = res.removed.name || presets.shortName(res.removed.purpose);
  toast.show(
    t('floor.roomDeleted', { name: label }),
    () => {
      store.restoreRoom(currentObjId, currentFloorId, res.removed, res.index);
    },
    t('common.undo'),
  );
}

function openResult(): void {
  if (!obj.value) return;
  router.push('/objects/' + encodeURIComponent(obj.value.id) + '/result');
}
</script>

<style scoped>
.quick-heading {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}

.room-count-text {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--app-ink-secondary);
}

.row-chev {
  color: var(--app-ink-secondary);
}

.btn-gap {
  margin-left: 8px;
}
</style>
