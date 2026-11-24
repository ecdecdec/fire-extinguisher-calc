<template>
  <ion-page data-testid="screen-object">
    <ion-header>
      <ion-toolbar>
        <ion-buttons v-if="!isDesktop" slot="start">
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
        <ion-title>{{
          obj ? obj.building.name || t('object.title') : t('object.title')
        }}</ion-title>
        <ion-buttons v-if="isDesktop && obj" slot="end">
          <button
            type="button"
            class="toolbar-text-btn"
            data-testid="open-result-btn"
            @click="openResult"
          >
            {{ t('object.openResult') }}
          </button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div v-if="!obj" class="screen-pad">
        <div class="empty-state">
          <p class="empty-state__title">{{ t('object.notFoundTitle') }}</p>
          <p class="empty-state__text">{{ t('object.notFoundText') }}</p>
          <ion-button fill="outline" @click="goBack">
            {{ t('object.backToObjects') }}
          </ion-button>
        </div>
      </div>

      <div v-else class="screen-pad">
        <div class="desktop-split-grid" :class="{ 'desktop-split-grid--two': isDesktop }">
          <div class="section-block">
            <label class="app-field">
              <span class="app-field__label">{{ t('object.nameLabel') }}</span>
              <input
                v-model.trim="obj.building.name"
                type="text"
                class="app-input"
                :placeholder="t('object.namePlaceholder')"
                data-testid="object-name-input"
              />
            </label>

            <label class="app-field">
              <span class="app-field__label">{{ t('object.addressLabel') }}</span>
              <input
                v-model.trim="obj.building.address"
                type="text"
                class="app-input"
                :placeholder="t('object.addressPlaceholder')"
                data-testid="object-address-input"
              />
            </label>

            <div class="app-field">
              <span class="app-field__label">{{ t('object.kindLabel') }}</span>
              <ion-segment
                :value="obj.building.kind"
                data-testid="kind-segment"
                @ion-change="onKindChange"
              >
                <ion-segment-button value="public" data-testid="kind-public">
                  <ion-label>{{ t('object.kinds.public') }}</ion-label>
                </ion-segment-button>
                <ion-segment-button value="industrial" data-testid="kind-industrial">
                  <ion-label>{{ t('object.kinds.industrial') }}</ion-label>
                </ion-segment-button>
                <ion-segment-button value="warehouse" data-testid="kind-warehouse">
                  <ion-label>{{ t('object.kinds.warehouse') }}</ion-label>
                </ion-segment-button>
              </ion-segment>
              <span class="app-field__hint">
                {{
                  obj.building.kind === 'public'
                    ? t('object.kindHintPublic')
                    : t('object.kindHintOther')
                }}
              </span>
            </div>

            <div class="auto-row">
              <div class="auto-row__text">
                <div class="auto-row__title">{{ t('object.autoSuppressionAll') }}</div>
                <div class="muted-text">{{ t('object.autoSuppressionHint') }}</div>
              </div>
              <ion-toggle
                :checked="obj.building.autoSuppressionAll"
                :aria-label="t('object.autoSuppressionAll')"
                data-testid="object-auto-toggle"
                @ion-change="onAutoAllToggle"
              />
            </div>

            <div class="section-block">
              <h2 class="section-heading">{{ t('object.floorsTitle') }}</h2>

              <div class="app-list" data-testid="floors-list">
                <div
                  v-for="(floor, idx) in obj.floors"
                  :key="floor.id"
                  class="floor-item"
                  :data-testid="'floor-item-' + floor.id"
                >
                  <button
                    type="button"
                    class="floor-item__open"
                    :data-testid="'floor-open-' + idx"
                    @click="openFloor(floor.id)"
                  >
                    <span class="app-row__title">{{ floor.name }}</span>
                    <span class="app-row__meta">
                      {{
                        t('object.floorMeta', {
                          rooms: floorRoomCount(floor),
                          area: formatNumber(floorTotalArea(floor)),
                        })
                      }}
                    </span>
                    <span class="floor-item__need">{{ floorNeedText(idx) }}</span>
                  </button>

                  <button
                    v-if="obj.floors.length > 1"
                    type="button"
                    class="icon-btn icon-btn--danger"
                    :aria-label="t('object.deleteFloor') + ': ' + floor.name"
                    :data-testid="'floor-delete-' + idx"
                    @click.stop="onDeleteFloor(floor.id)"
                  >
                    <AppIcon name="delete" :size="20" />
                  </button>

                  <span class="floor-item__chev" aria-hidden="true">
                    <AppIcon name="chevron_right" :size="20" />
                  </span>
                </div>
              </div>

              <ion-button
                expand="block"
                fill="outline"
                data-testid="add-floor-btn"
                @click="onAddFloor"
              >
                <AppIcon name="add" :size="20" />
                <span class="btn-gap">{{ t('object.addFloor') }}</span>
              </ion-button>
            </div>
          </div>

          <div v-if="isDesktop" class="desktop-result-panel">
            <ResultPanel :object-id="obj.id" />
          </div>
        </div>
      </div>
    </ion-content>

    <ion-footer v-if="!isDesktop && obj">
      <ion-toolbar>
        <div class="footer-cta">
          <div v-if="totalsLine" class="footer-cta__summary">
            {{ t('object.resultBadge', { summary: totalsLine }) }}
          </div>
          <ion-button expand="block" data-testid="to-result-btn" @click="openResult">
            {{ t('object.toResult') }}
          </ion-button>
        </div>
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
  IonToggle,
  IonToolbar,
  useIonRouter,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import ResultPanel from '@/components/ResultPanel.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { useInspectionStore } from '@/stores/inspection';
import { useToastStore } from '@/stores/toast';
import {
  calculateObject,
  engine,
  floorRoomCount,
  floorTotalArea,
  formatNumber,
  type BuildingKind,
} from '@/engine';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const ionRouter = useIonRouter();
const store = useInspectionStore();
const toast = useToastStore();
const isDesktop = useIsDesktop();

const latchedObjectId = ref<string>(typeof route.params.id === 'string' ? route.params.id : '');
watch(
  () => route.params.id,
  (id) => {
    if (typeof id === 'string' && id) {
      latchedObjectId.value = id;
    }
  },
);
const obj = computed(() => store.getObjectById(latchedObjectId.value));

const calcResult = computed(() => {
  if (!obj.value) return null;
  return calculateObject(obj.value, store.options);
});

const totalsLine = computed(() => {
  if (!calcResult.value || !calcResult.value.totals.length) return '';
  return calcResult.value.totals
    .map((item) => item.count + ' × ' + item.code + (item.charge === 'D' ? ' (D)' : ''))
    .join(', ');
});

function floorNeedText(floorIndex: number): string {
  if (!calcResult.value) return t('object.floorNeedEmpty');
  const fr = calcResult.value.floors[floorIndex];
  if (!fr || !fr.units.length) return t('object.floorNeedEmpty');
  const map = new Map<string, number>();
  for (const u of fr.units) {
    for (const l of u.lines) {
      const label = engine.lineTitle(l);
      map.set(label, (map.get(label) || 0) + l.count);
    }
  }
  if (!map.size) return t('common.notRequired');
  return Array.from(map.entries())
    .map(([code, count]) => count + ' × ' + code)
    .join(', ');
}

function goBack(): void {
  ionRouter.navigate('/objects', 'back', 'replace');
}

function onKindChange(ev: CustomEvent<{ value?: string | number }>): void {
  if (!obj.value) return;
  const val = String(ev.detail.value || '');
  if (val === 'public' || val === 'industrial' || val === 'warehouse') {
    store.setBuildingKind(obj.value.id, val as BuildingKind);
  }
}

function onAutoAllToggle(ev: CustomEvent<{ checked: boolean }>): void {
  if (!obj.value) return;
  obj.value.building.autoSuppressionAll = !!ev.detail.checked;
}

function openFloor(floorId: string): void {
  if (!obj.value) return;
  router.push(
    '/objects/' + encodeURIComponent(obj.value.id) + '/floor/' + encodeURIComponent(floorId),
  );
}

function onAddFloor(): void {
  if (!obj.value) return;
  store.addFloor(obj.value.id);
}

function onDeleteFloor(floorId: string): void {
  if (!obj.value) return;
  const currentObjectId = obj.value.id;
  const res = store.deleteFloor(currentObjectId, floorId);
  if (!res) return;
  toast.show(
    t('object.floorDeleted', { name: res.removed.name }),
    () => {
      store.restoreFloor(currentObjectId, res.removed, res.index);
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
.auto-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 56px;
  padding: 12px 16px;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
}

.auto-row__text {
  flex: 1 1 auto;
  min-width: 0;
}

.auto-row__title {
  font-size: 16px;
  font-weight: 500;
  color: var(--app-ink);
}

.floor-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 12px;
  border-bottom: 1px solid var(--app-border-subtle);
  background: var(--app-surface-elevated);
}

.floor-item:last-child {
  border-bottom: 0;
}

.floor-item__open {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 64px;
  padding: 12px 16px;
  border: 0;
  background: transparent;
  color: var(--app-ink);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
}

.floor-item__need {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-ink);
}

.floor-item__chev {
  color: var(--app-ink-secondary);
  display: inline-flex;
  align-items: center;
}

.toolbar-text-btn {
  min-height: var(--app-control-height);
  padding: 0 12px;
  border: 0;
  border-radius: var(--app-radius);
  background: transparent;
  color: var(--ion-color-primary);
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}

.footer-cta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.footer-cta__summary {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-ink);
  text-align: center;
}

.btn-gap {
  margin-left: 8px;
}
</style>
