<template>
  <div v-if="obj" class="result-panel" data-testid="result-panel">
    <section class="section-block">
      <h2 class="section-heading">{{ t('result.requiredTitle') }}</h2>

      <div v-if="!calc.totals.length" class="empty-state" data-testid="result-empty">
        <p class="empty-state__title">{{ t('result.emptyTitle') }}</p>
        <p class="empty-state__text">{{ t('result.emptyText') }}</p>
      </div>

      <template v-else>
        <ResultTotals :calc="calc" />
        <ResultFacts
          :calc="calc"
          :audit="audit"
          :check-floors="checkFloors"
          :floors="obj.floors"
          @set-installed="setInstalled"
        />
        <ResultViolations :audit="audit" :warnings="calc.warnings" />
        <ResultBreakdown :check-floors="checkFloors" />
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import ResultBreakdown from './result/ResultBreakdown.vue';
import ResultFacts from './result/ResultFacts.vue';
import ResultTotals from './result/ResultTotals.vue';
import ResultViolations from './result/ResultViolations.vue';
import { useInspectionStore } from '@/stores/inspection';
import { auditObject, engine, type AuditResult, type CalcResult } from '@/engine';

// Итог по объекту: расчёт и проверка размещения считаются здесь один раз,
// части экрана получают готовые данные и сами ничего не считают.
const props = defineProps<{
  objectId: string;
}>();

const { t } = useI18n();
const store = useInspectionStore();

const obj = computed(() => store.getObjectById(props.objectId));

const computedAudit = computed(() => {
  if (!obj.value) return null;
  return auditObject(obj.value, undefined, store.options);
});

const calc = computed<CalcResult>(() => {
  if (computedAudit.value) return computedAudit.value.result;
  return engine.calculate({ building: { kind: 'public' }, floors: [] }, store.options);
});

const audit = computed<AuditResult>(() => {
  if (computedAudit.value) return computedAudit.value.audit;
  return { floors: [], findings: [], checked: 0, total: 0, status: 'none' };
});

const checkFloors = computed(() => calc.value.floors.filter((f) => f.units.length > 0));

function setInstalled(floorId: string, field: 'installedOP' | 'installedOU', value: number): void {
  if (!obj.value) return;
  const floor = obj.value.floors.find((f) => f.id === floorId);
  if (!floor) return;
  floor[field] = value;
}
</script>

<style scoped>
.result-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
</style>
