<template>
  <div class="room-fire">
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
            v-for="cls in fireClassIds"
            :key="cls"
            type="button"
            class="app-chip"
            :class="{ 'app-chip--active': room.classes.indexOf(cls) >= 0 }"
            :aria-pressed="room.classes.indexOf(cls) >= 0"
            :data-testid="'fire-class-' + cls"
            @click="toggleFireClass(cls)"
          >
            {{ cls }}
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
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { IonToggle } from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import { norms, type BuildingKind, type CategoryId, type FireClass, type RoomData } from '@/engine';

const props = defineProps<{
  room: RoomData;
  buildingKind: BuildingKind;
  autoSuppressionAll: boolean;
}>();

const emit = defineEmits<{
  (e: 'update', patch: Partial<RoomData>): void;
}>();

const { t } = useI18n();

const showCategoryAndClasses = computed(() => !props.room.t5 && props.buildingKind !== 'public');

const categoryList = computed(() =>
  (Object.keys(norms.CATEGORIES) as CategoryId[]).map((id) => {
    const c = norms.CATEGORIES[id];
    return {
      id,
      long: id === 'PUB' ? t('roomSheet.categoryPublic') : c.label + ': ' + c.name,
    };
  }),
);

const fireClassIds = computed(() => Object.keys(norms.FIRE_CLASSES) as FireClass[]);

function onCategoryChange(ev: Event): void {
  emit('update', { category: (ev.target as HTMLSelectElement).value as CategoryId, forceType: '' });
}

function toggleFireClass(cls: FireClass): void {
  const next = props.room.classes.slice();
  const idx = next.indexOf(cls);
  if (idx >= 0) next.splice(idx, 1);
  else next.push(cls);
  emit('update', { classes: next, forceType: '' });
}

function onSensitiveToggle(ev: CustomEvent<{ checked: boolean }>): void {
  emit('update', { sensitive: !!ev.detail.checked, forceType: '' });
}

function onAutoToggle(ev: CustomEvent<{ checked: boolean }>): void {
  if (props.autoSuppressionAll) return;
  emit('update', { autoSuppression: !!ev.detail.checked });
}
</script>

<style scoped>
.room-fire {
  display: flex;
  flex-direction: column;
  gap: 16px;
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
</style>
