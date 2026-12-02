<template>
  <div class="sheet-body">
    <div class="app-field">
      <input
        v-model.trim="query"
        type="search"
        class="app-input"
        :placeholder="t('roomSheet.purposeSearchPlaceholder')"
        :aria-label="t('roomSheet.purposeSearchPlaceholder')"
        data-testid="purpose-search"
      />
    </div>

    <div v-if="!filteredGroups.length" class="empty-state">
      <p class="empty-state__text">{{ t('roomSheet.purposeEmpty') }}</p>
    </div>

    <div v-for="group in filteredGroups" :key="group.group" class="section-block">
      <div class="purpose-group-title">{{ group.group }}</div>
      <div class="app-list">
        <button
          v-for="item in group.items"
          :key="item.id"
          type="button"
          class="app-row"
          :class="{ 'app-row--selected': selectedId === item.id }"
          :data-testid="'purpose-option-' + item.id"
          @click="emit('select', item.id)"
        >
          <span class="app-row__main">
            <span class="app-row__title">{{ item.label }}</span>
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { presets, type PurposeGroup } from '@/engine';

defineProps<{
  selectedId: string;
}>();

const emit = defineEmits<{
  (e: 'select', purposeId: string): void;
}>();

const { t } = useI18n();
const query = ref('');

function fold(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е');
}

const filteredGroups = computed<PurposeGroup[]>(() => {
  const q = fold(query.value).trim();
  if (!q) return presets.PURPOSE_GROUPS;
  return presets.PURPOSE_GROUPS.map((g) => {
    const items =
      fold(g.group).indexOf(q) >= 0
        ? g.items
        : g.items.filter(
            (item) => fold(item.label).indexOf(q) >= 0 || fold(item.short).indexOf(q) >= 0,
          );
    return { group: g.group, items };
  }).filter((g) => g.items.length > 0);
});
</script>

<style scoped>
.purpose-group-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}
</style>
