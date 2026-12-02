<template>
  <div class="objects-list-wrap">
    <div v-if="store.objects.length > 8" class="search-field">
      <div class="search-input-box">
        <AppIcon name="search" :size="20" class="search-input-box__ic" />
        <input
          v-model.trim="query"
          type="search"
          class="app-input search-input-box__in"
          :placeholder="t('objects.searchPlaceholder')"
          :aria-label="t('objects.searchPlaceholder')"
          data-testid="objects-search"
        />
      </div>
    </div>

    <div v-if="!filteredObjects.length" class="empty-state" data-testid="objects-empty">
      <p class="empty-state__title">{{ t('objects.emptyTitle') }}</p>
      <p class="empty-state__text">{{ t('objects.emptyText') }}</p>
    </div>

    <div v-else class="app-list" data-testid="objects-list">
      <div
        v-for="item in filteredObjects"
        :key="item.obj.id"
        class="object-item"
        :class="{ 'app-row--selected': selectedId === item.obj.id }"
        :data-testid="'object-item-' + item.obj.id"
      >
        <button
          type="button"
          class="object-item__open"
          :data-testid="'object-open-' + item.obj.id"
          @click="$emit('select', item.obj.id)"
        >
          <span class="app-row__title">
            {{ item.obj.building.name || t('common.unnamed') }}
          </span>
          <span v-if="item.obj.building.address" class="app-row__meta">
            {{ item.obj.building.address }}
          </span>
          <span class="app-row__meta">
            {{ formatIsoDate(item.obj.building.date) }},
            {{ t('objects.roomsCount', { count: item.verdict.roomsCount }) }}
          </span>
          <span class="object-item__verdict">
            <span
              v-if="item.verdict.status === 'ok'"
              class="status-flag status-flag--ok"
              data-testid="object-verdict-ok"
            >
              <AppIcon name="check_circle" :size="18" />
              {{ t('objects.verdictOk') }}
            </span>
            <span
              v-else-if="item.verdict.status === 'bad'"
              class="status-flag status-flag--bad"
              data-testid="object-verdict-bad"
            >
              <AppIcon name="error" :size="18" />
              {{ t('objects.verdictViolations', { count: item.verdict.violationCount }) }}
            </span>
            <span v-else class="muted-text">
              {{ t('objects.verdictNotChecked') }}
            </span>
          </span>
        </button>

        <button
          type="button"
          class="icon-btn"
          :aria-label="
            t('objects.deleteAria', { name: item.obj.building.name || t('common.unnamed') })
          "
          :data-testid="'object-delete-' + item.obj.id"
          @click.stop="onDelete(item.obj.id)"
        >
          <AppIcon name="delete" :size="20" />
        </button>
      </div>
    </div>

    <div class="section-block examples-section">
      <div class="examples-heading">{{ t('objects.examplesTitle') }}</div>
      <div class="chip-row">
        <button
          v-for="(ex, key) in presets.EXAMPLES"
          :key="key"
          type="button"
          class="app-chip"
          :data-testid="'open-example-' + key"
          @click="$emit('open-example', String(key))"
        >
          {{ ex.title }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AppIcon from './AppIcon.vue';
import { useInspectionStore } from '@/stores/inspection';
import { useToastStore } from '@/stores/toast';
import {
  computeObjectVerdict,
  formatIsoDate,
  presets,
  type InspectionObject,
  type ObjectVerdict,
} from '@/engine';

defineProps<{
  selectedId?: string;
}>();

const emit = defineEmits<{
  (e: 'select', id: string): void;
  (e: 'open-example', key: string): void;
  (e: 'deleted', id: string): void;
}>();

const { t } = useI18n();
const store = useInspectionStore();
const toast = useToastStore();

const query = ref('');

interface ObjectListEntry {
  obj: InspectionObject;
  verdict: ObjectVerdict;
}

const entries = computed<ObjectListEntry[]>(() =>
  store.objects.map((obj) => ({
    obj,
    verdict: computeObjectVerdict(obj, store.options),
  })),
);

const filteredObjects = computed(() => {
  const q = query.value.toLowerCase().replace(/ё/g, 'е').trim();
  if (!q) return entries.value;
  return entries.value.filter(({ obj }) => {
    const name = (obj.building.name || t('common.unnamed')).toLowerCase().replace(/ё/g, 'е');
    const addr = (obj.building.address || '').toLowerCase().replace(/ё/g, 'е');
    return name.indexOf(q) >= 0 || addr.indexOf(q) >= 0;
  });
});

function onDelete(id: string): void {
  const res = store.deleteObject(id);
  if (!res) return;
  const name = res.removed.building.name || t('common.unnamed');
  emit('deleted', id);
  toast.show(
    t('objects.deletedToast', { name }),
    () => {
      store.restoreObject(res.removed, res.index);
    },
    t('common.undo'),
  );
}
</script>

<style scoped>
.objects-list-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.search-input-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-input-box__ic {
  position: absolute;
  left: 12px;
  color: var(--app-ink-secondary);
  pointer-events: none;
}

.search-input-box__in {
  padding-left: 40px;
}

.object-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 8px;
  border-bottom: 1px solid var(--app-border-subtle);
  background: var(--app-surface-elevated);
}

.object-item:last-child {
  border-bottom: 0;
}

.object-item__open {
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

.object-item__verdict {
  margin-top: 4px;
  display: flex;
  align-items: center;
}

.examples-heading {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}
</style>
