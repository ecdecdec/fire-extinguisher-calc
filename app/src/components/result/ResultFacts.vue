<template>
  <div class="section-block">
    <h3 class="section-heading">{{ t('result.installedTitle') }}</h3>
    <p v-if="!calc.check" class="muted-text">{{ t('result.installedHint') }}</p>
    <p v-if="hasPlanFloors" class="muted-text">{{ t('result.installedFromPlan') }}</p>

    <div class="fact-floors">
      <div
        v-for="fr in checkFloors"
        :key="fr.id"
        class="app-card fact-floor-card"
        :data-testid="'fact-floor-' + fr.id"
      >
        <div class="fact-floor-card__head">{{ fr.name }}</div>

        <div class="fact-agent-row">
          <div class="fact-agent-row__label">
            <span>{{ t('result.powderShort') }}</span>
            <span class="muted-text">
              {{ t('result.colRequired') }}:
              <strong class="mono-inline">{{ fr.portable.powder }}</strong><template
                v-if="fr.check && fr.check.deficitOP > 0"
                >,
                <span class="status-text--bad">
                  {{ t('result.colDeficit') }}: {{ fr.check.deficitOP }}
                </span></template
              >
            </span>
          </div>
          <span v-if="fr.fromPlan" class="fact-from-plan">
            {{ fr.check ? fr.check.installedOP : 0 }}
          </span>
          <NumberStepper
            v-else
            :model-value="floorInput(fr.id).installedOP"
            :min="0"
            :max="999"
            :allow-empty="true"
            :group-label="t('result.powderShort') + ', ' + fr.name"
            :decrease-label="t('result.decreaseOp', { floor: fr.name })"
            :increase-label="t('result.increaseOp', { floor: fr.name })"
            :test-id="'fact-op-' + fr.id"
            @update:model-value="(val) => emit('set-installed', fr.id, 'installedOP', val)"
          />
        </div>

        <div class="fact-agent-row">
          <div class="fact-agent-row__label">
            <span>{{ t('result.co2Short') }}</span>
            <span class="muted-text">
              {{ t('result.colRequired') }}:
              <strong class="mono-inline">{{ fr.portable.co2 }}</strong><template
                v-if="fr.check && fr.check.deficitOU > 0"
                >,
                <span class="status-text--bad">
                  {{ t('result.colDeficit') }}: {{ fr.check.deficitOU }}
                </span></template
              >
            </span>
          </div>
          <span v-if="fr.fromPlan" class="fact-from-plan">
            {{ fr.check ? fr.check.installedOU : 0 }}
          </span>
          <NumberStepper
            v-else
            :model-value="floorInput(fr.id).installedOU"
            :min="0"
            :max="999"
            :allow-empty="true"
            :group-label="t('result.co2Short') + ', ' + fr.name"
            :decrease-label="t('result.decreaseOu', { floor: fr.name })"
            :increase-label="t('result.increaseOu', { floor: fr.name })"
            :test-id="'fact-ou-' + fr.id"
            @update:model-value="(val) => emit('set-installed', fr.id, 'installedOU', val)"
          />
        </div>
      </div>
    </div>

    <div
      v-if="calc.check"
      class="verdict"
      :class="verdictBad ? 'verdict--bad' : 'verdict--ok'"
      data-testid="result-verdict"
    >
      <div class="verdict__head">
        <AppIcon :name="verdictBad ? 'error' : 'check_circle'" :size="22" />
        <strong data-testid="result-verdict-title">
          {{ verdictBad ? t('result.verdictBad') : t('result.verdictOk') }}
        </strong>
      </div>
      <div class="verdict__text">{{ verdictText }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '../AppIcon.vue';
import NumberStepper from '../NumberStepper.vue';
import type { AuditResult, CalcResult, FloorCalcResult, FloorData } from '@/engine';

const props = defineProps<{
  calc: CalcResult;
  audit: AuditResult;
  checkFloors: FloorCalcResult[];
  floors: FloorData[];
}>();

const emit = defineEmits<{
  (e: 'set-installed', floorId: string, field: 'installedOP' | 'installedOU', value: number): void;
}>();

const { t } = useI18n();

const hasPlanFloors = computed(() => props.calc.floors.some((f) => f.fromPlan));

const verdictBad = computed(
  () => !!(props.calc.check && (!props.calc.check.ok || props.audit.status === 'bad')),
);

const verdictText = computed(() => {
  const c = props.calc.check;
  if (!c) return '';
  if (c.ok && props.audit.status === 'bad') return t('result.verdictPlacementIssue');
  return c.text;
});

function floorInput(floorId: string): Pick<FloorData, 'installedOP' | 'installedOU'> {
  const found = props.floors.find((f) => f.id === floorId);
  return found || { installedOP: '', installedOU: '' };
}
</script>

<style scoped>
.fact-floors {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fact-floor-card__head {
  padding: 10px 16px;
  background: var(--app-surface);
  border-bottom: 1px solid var(--app-border-subtle);
  font-weight: 600;
  font-size: 16px;
}

.fact-agent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--app-border-subtle);
}

.fact-agent-row:last-child {
  border-bottom: 0;
}

.fact-agent-row__label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.fact-from-plan {
  font-variant-numeric: tabular-nums;
  font-size: 18px;
  font-weight: 600;
  padding: 4px 12px;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--app-radius);
  background: var(--app-surface);
}

.mono-inline {
  font-variant-numeric: tabular-nums;
}

/* Заключение: цветом выделены только заголовок и левая полоса, заливки нет */
.verdict {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
  border: 1px solid var(--app-border-subtle);
  border-left-width: 4px;
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
  font-size: 15px;
  color: var(--app-ink);
}

.verdict--ok {
  border-left-color: var(--app-green);
}

.verdict--bad {
  border-left-color: var(--app-red);
}

.verdict__head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 17px;
}

.verdict--ok .verdict__head {
  color: var(--app-green-ink);
}

.verdict--bad .verdict__head {
  color: var(--app-red-ink);
}
</style>
