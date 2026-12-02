<template>
  <div class="section-block">
    <div v-if="audit.findings.length" class="section-block" data-testid="result-violations">
      <h3 class="section-heading">{{ t('result.violationsTitle') }}</h3>
      <ol class="violations-list">
        <li
          v-for="(item, idx) in audit.findings"
          :key="idx"
          class="violation-card"
          :class="item.level === 'bad' ? 'violation-card--bad' : 'violation-card--warn'"
        >
          <div class="violation-line">
            <span class="violation-line__label">{{ t('result.violationPlace') }}:</span>
            <span>{{ placeText(item) }}</span>
          </div>
          <div class="violation-line">
            <span class="violation-line__label">{{ t('result.violationFinding') }}:</span>
            <span>{{ item.what }}</span>
          </div>
          <div v-if="item.action" class="violation-line">
            <span class="violation-line__label">{{ t('result.violationMeasure') }}:</span>
            <span>{{ item.action }}.</span>
          </div>
          <div class="violation-line">
            <span class="violation-line__label">{{ t('result.violationNorm') }}:</span>
            <span>
              {{ item.level === 'warn' ? item.ref + ', ' + t('result.checkOnSite') : item.ref }}
            </span>
          </div>
        </li>
      </ol>
    </div>

    <div v-if="warnings.length" class="section-block">
      <h3 class="section-heading">{{ t('result.warningsTitle') }}</h3>
      <div class="notice-box">
        <ul class="warnings-ul">
          <li v-for="(w, wi) in warnings" :key="wi">{{ w }}</li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AuditFinding, AuditResult } from '@/engine';

defineProps<{
  audit: AuditResult;
  warnings: string[];
}>();

const { t } = useI18n();

function placeText(item: AuditFinding): string {
  return item.place ? item.floor + ', ' + item.place : item.floor;
}
</script>

<style scoped>
.violations-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.violation-card {
  padding: 12px 16px;
  border: 1px solid var(--app-border-subtle);
  border-left-width: 4px;
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 15px;
}

.violation-card--bad {
  border-left-color: var(--app-red);
}

.violation-card--warn {
  border-left-color: var(--app-border);
}

.violation-line {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.violation-line__label {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}

.warnings-ul {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
