<template>
  <div class="section-block">
    <div class="totals-list" data-testid="result-totals">
      <div
        v-for="item in calc.totals"
        :key="item.kind + '|' + item.code + '|' + item.charge"
        class="total-card"
        :data-testid="'total-' + item.code"
      >
        <span class="total-card__icon" aria-hidden="true" v-html="totalSignIcon(item, 32)" />
        <div class="total-card__info">
          <div class="total-card__code">{{ item.code }}</div>
          <div class="total-card__name">
            {{
              item.charge
                ? item.name + ', ' + t('result.powderCharge', { charge: item.charge })
                : item.name
            }}
          </div>
        </div>
        <div class="total-card__count">
          <span class="total-card__num">{{ item.count }}</span>
          <span class="total-card__unit">
            {{ item.kind === 'shield' ? t('common.kits') : t('common.pcs') }}
          </span>
        </div>
      </div>
    </div>

    <p class="muted-text" data-testid="result-summary">{{ summaryText }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatNumber, totalSignIcon, type CalcResult } from '@/engine';

const props = defineProps<{
  calc: CalcResult;
}>();

const { t } = useI18n();

const summaryText = computed(() => {
  const s = props.calc.summary;
  if (s.wheeled > 0) {
    return t('result.summaryWithWheeled', {
      portable: s.portable,
      wheeled: s.wheeled,
      rooms: s.rooms,
      area: formatNumber(s.area),
      floors: s.floors,
    });
  }
  return t('result.summaryLine', {
    portable: s.portable,
    rooms: s.rooms,
    area: formatNumber(s.area),
    floors: s.floors,
  });
});
</script>

<style scoped>
.totals-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.total-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
}

.total-card__icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.total-card__info {
  flex: 1 1 auto;
  min-width: 0;
}

.total-card__code {
  font-size: 16px;
  font-weight: 600;
  color: var(--app-ink);
}

.total-card__name {
  font-size: 15px;
  color: var(--app-ink-secondary);
}

.total-card__count {
  flex: 0 0 auto;
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.total-card__num {
  font-size: 24px;
  font-weight: 600;
  color: var(--app-ink);
}

.total-card__unit {
  font-size: 15px;
  color: var(--app-ink-secondary);
}
</style>
