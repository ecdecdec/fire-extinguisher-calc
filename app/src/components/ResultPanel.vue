<template>
  <div v-if="obj" class="result-panel" data-testid="result-panel">
    <section class="section-block">
      <h2 class="section-heading">{{ t('result.requiredTitle') }}</h2>

      <div v-if="!calc.totals.length" class="empty-state" data-testid="result-empty">
        <p class="empty-state__title">{{ t('result.emptyTitle') }}</p>
        <p class="empty-state__text">{{ t('result.emptyText') }}</p>
      </div>

      <template v-else>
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

        <!-- Сверка с фактом по этажам -->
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
                  :model-value="floorInputById(fr.id).installedOP"
                  :min="0"
                  :max="999"
                  :allow-empty="true"
                  :group-label="t('result.powderShort') + ', ' + fr.name"
                  :decrease-label="t('result.decreaseOp', { floor: fr.name })"
                  :increase-label="t('result.increaseOp', { floor: fr.name })"
                  :test-id="'fact-op-' + fr.id"
                  @update:model-value="(val) => setInstalled(fr.id, 'installedOP', val)"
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
                  :model-value="floorInputById(fr.id).installedOU"
                  :min="0"
                  :max="999"
                  :allow-empty="true"
                  :group-label="t('result.co2Short') + ', ' + fr.name"
                  :decrease-label="t('result.decreaseOu', { floor: fr.name })"
                  :increase-label="t('result.increaseOu', { floor: fr.name })"
                  :test-id="'fact-ou-' + fr.id"
                  @update:model-value="(val) => setInstalled(fr.id, 'installedOU', val)"
                />
              </div>
            </div>
          </div>

          <!-- Заключение -->
          <div
            v-if="calc.check"
            class="notice-box"
            :class="verdictBad ? 'notice-box--bad' : 'notice-box--ok'"
            data-testid="result-verdict"
          >
            <div class="verdict-head">
              <AppIcon
                :name="verdictBad ? 'error' : 'check_circle'"
                :size="22"
                :class="verdictBad ? 'verdict-ic--bad' : 'verdict-ic--ok'"
              />
              <strong>
                {{ verdictBad ? t('result.verdictBad') : t('result.verdictOk') }}
              </strong>
            </div>
            <div>{{ verdictText }}</div>
          </div>
        </div>

        <!-- Нарушения (место, выявлено, мера, норма на отдельных строках) -->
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
                <span>{{ violationPlaceText(item) }}</span>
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

        <!-- Предупреждения -->
        <div v-if="calc.warnings.length" class="section-block">
          <h3 class="section-heading">{{ t('result.warningsTitle') }}</h3>
          <div class="notice-box">
            <ul class="warnings-ul">
              <li v-for="(w, wi) in calc.warnings" :key="wi">{{ w }}</li>
            </ul>
          </div>
        </div>

        <!-- Расчёт по этажам (раскрываемый) -->
        <div class="section-block">
          <h3 class="section-heading">{{ t('result.breakdownTitle') }}</h3>
          <div v-for="fr in checkFloors" :key="'bd-' + fr.id" class="app-card breakdown-floor">
            <div class="breakdown-floor__head">
              <span>{{ fr.name }}</span>
              <span class="muted-text">{{ floorSummaryText(fr) }}</span>
            </div>

            <div v-for="u in fr.units" :key="u.id" class="unit-block">
              <button
                type="button"
                class="unit-trigger"
                :aria-expanded="!!openUnits[u.id]"
                :data-testid="'unit-toggle-' + u.id"
                @click="toggleUnit(u.id)"
              >
                <div class="unit-trigger__left">
                  <div class="unit-trigger__title">{{ u.title }}</div>
                  <div class="muted-text">{{ unitMeta(u) }}</div>
                </div>
                <div class="unit-trigger__right">
                  <div class="unit-lines">
                    <span v-for="(l, li) in u.lines" :key="li" class="unit-line-val">
                      {{ l.count }} × {{ engine.lineTitle(l) }}
                    </span>
                    <span v-if="!u.lines.length" class="muted-text">
                      {{ t('common.notRequired') }}
                    </span>
                  </div>
                  <AppIcon
                    name="expand_more"
                    :size="20"
                    class="unit-chevron"
                    :class="{ 'unit-chevron--open': !!openUnits[u.id] }"
                  />
                </div>
              </button>

              <div v-if="openUnits[u.id]" class="unit-details">
                <div v-if="u.matrix && u.matrix.rows.length" class="matrix-block">
                  <div class="muted-text">{{ matrixCaption(u) }}</div>
                  <div class="num-table-wrap">
                    <table class="num-table">
                      <thead>
                        <tr>
                          <th>{{ t('result.matrixClassCol') }}</th>
                          <th v-for="col in u.matrix.columns" :key="col.id">{{ col.code }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="row in u.matrix.rows" :key="row.cls">
                          <td>{{ row.cls }}</td>
                          <td
                            v-for="(cell, ci) in row.cells"
                            :key="ci"
                            :class="{ 'cell-chosen': cell.chosen }"
                          >
                            {{ cell.mark === '-' ? '–' : cell.n + ' ' + cell.mark }}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <div class="muted-text">{{ t('result.table1Legend') }}</div>
                </div>

                <div class="steps-list">
                  <div v-for="(st, si) in u.steps" :key="si" class="step-row">
                    <div class="step-row__ref">{{ st.ref }}</div>
                    <div>{{ st.text }}</div>
                  </div>
                </div>

                <div v-for="(note, ni) in u.notes" :key="'note-' + ni" class="muted-text">
                  {{ note }}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div v-if="showReportButton" class="report-cta">
          <ion-button expand="block" disabled data-testid="generate-report-btn">
            <AppIcon name="description" :size="20" />
            <span class="btn-gap">{{ t('result.generateReport') }}</span>
          </ion-button>
          <span class="muted-text">{{ t('result.reportPhaseHint') }}</span>
        </div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import { IonButton } from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from './AppIcon.vue';
import NumberStepper from './NumberStepper.vue';
import { useInspectionStore } from '@/stores/inspection';
import {
  auditObject,
  engine,
  formatNumber,
  totalSignIcon,
  type AuditFinding,
  type CalcUnit,
  type FloorCalcResult,
  type FloorData,
} from '@/engine';

const props = withDefaults(
  defineProps<{
    objectId: string;
    showReportButton?: boolean;
  }>(),
  {
    showReportButton: true,
  },
);

const { t } = useI18n();
const store = useInspectionStore();

const openUnits = reactive<Record<string, boolean>>({});

const obj = computed(() => store.getObjectById(props.objectId));

const computedAudit = computed(() => {
  if (!obj.value) return null;
  return auditObject(obj.value, undefined, store.options);
});

const calc = computed(() => {
  if (computedAudit.value) return computedAudit.value.result;
  return engine.calculate({ building: { kind: 'public' }, floors: [] }, store.options);
});

const audit = computed(() => {
  if (computedAudit.value) return computedAudit.value.audit;
  return { floors: [], findings: [], checked: 0, total: 0, status: 'none' as const };
});

const checkFloors = computed(() => calc.value.floors.filter((f) => f.units.length > 0));

const hasPlanFloors = computed(() => calc.value.floors.some((f) => f.fromPlan));

const verdictBad = computed(
  () => !!(calc.value.check && (!calc.value.check.ok || audit.value.status === 'bad')),
);

const verdictText = computed(() => {
  const c = calc.value.check;
  if (!c) return '';
  if (c.ok && audit.value.status === 'bad') return t('result.verdictPlacementIssue');
  return c.text;
});

const summaryText = computed(() => {
  const s = calc.value.summary;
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

function floorInputById(floorId: string): Pick<FloorData, 'installedOP' | 'installedOU'> {
  if (!obj.value) return { installedOP: '', installedOU: '' };
  const found = obj.value.floors.find((f) => f.id === floorId);
  return found || { installedOP: '', installedOU: '' };
}

function setInstalled(floorId: string, field: 'installedOP' | 'installedOU', value: number): void {
  if (!obj.value) return;
  const floor = obj.value.floors.find((f) => f.id === floorId);
  if (!floor) return;
  floor[field] = value;
}

function violationPlaceText(item: AuditFinding): string {
  return item.place ? item.floor + ', ' + item.place : item.floor;
}

function floorSummaryText(fr: FloorCalcResult): string {
  const p = fr.portable;
  const n = p.powder + p.co2 + p.other;
  const portableWord = engine.plural(
    n,
    t('result.floorPortableOne'),
    t('result.floorPortableMany'),
    t('result.floorPortableMany'),
  );
  const parts = [n + ' ' + portableWord];
  if (fr.wheeled) {
    const wheeledWord = engine.plural(
      fr.wheeled,
      t('result.floorWheeledOne'),
      t('result.floorWheeledMany'),
      t('result.floorWheeledMany'),
    );
    parts.push(fr.wheeled + ' ' + wheeledWord);
  }
  return parts.join(', ');
}

function unitMeta(u: CalcUnit): string {
  if (u.kind === 'floorMin') {
    return u.byRules ? t('result.unitFloorMinRules') : t('result.unitFloorMinOpt');
  }
  const parts: string[] = [];
  if (u.pooled) {
    parts.push(
      u.roomCount +
        ' ' +
        engine.plural(
          u.roomCount,
          t('result.unitRoomsOne'),
          t('result.unitRoomsFew'),
          t('result.unitRoomsMany'),
        ),
    );
  }
  if (u.areaLabel) parts.push(u.areaLabel + '\u00A0' + t('common.sqm'));
  if (u.kind === 'table5') parts.push(t('result.unitTable5'));
  else if (u.kind === 'exempt') parts.push(t('result.unitExempt'));
  else {
    parts.push(
      u.category === 'PUB'
        ? t('result.unitPublic')
        : t('result.unitCategory', { category: u.categoryLabel }),
    );
    parts.push(
      u.classes.length > 1
        ? t('result.unitClassMany', { classes: u.classes.join(', ') })
        : t('result.unitClassOne', { classes: u.classes.join(', ') }),
    );
  }
  return parts.join(', ');
}

function matrixCaption(u: CalcUnit): string {
  if (!u.matrix || !u.matrix.rows.length) return '';
  const rows = u.matrix.rows;
  const mixed = rows.some((r) => r.fallback || r.area !== rows[0].area);
  if (mixed) return t('result.table1MatrixMixed');
  return t('result.table1MatrixCaption', { row: rows[0].rowTitle, area: rows[0].area });
}

function toggleUnit(id: string): void {
  openUnits[id] = !openUnits[id];
}
</script>

<style scoped>
.result-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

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
  font-size: 14px;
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
  font-size: 14px;
  color: var(--app-ink-secondary);
}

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
  font-size: 15px;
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

.verdict-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
}

.verdict-ic--ok {
  color: var(--app-green);
}

.verdict-ic--bad {
  color: var(--app-red);
}

@media (prefers-color-scheme: dark) {
  .verdict-ic--ok,
  .verdict-ic--bad {
    color: #ffffff;
  }
}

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
  font-size: 13px;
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

.breakdown-floor__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  background: var(--app-surface);
  border-bottom: 1px solid var(--app-border-subtle);
  font-weight: 600;
}

.unit-block {
  border-bottom: 1px solid var(--app-border-subtle);
}

.unit-block:last-child {
  border-bottom: 0;
}

.unit-trigger {
  width: 100%;
  min-height: 56px;
  padding: 12px 16px;
  border: 0;
  background: transparent;
  color: var(--app-ink);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  cursor: pointer;
}

.unit-trigger__left {
  flex: 1 1 auto;
  min-width: 0;
}

.unit-trigger__title {
  font-size: 15px;
  font-weight: 500;
}

.unit-trigger__right {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.unit-lines {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.unit-line-val {
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
}

.unit-chevron {
  transition: transform 150ms ease;
}

.unit-chevron--open {
  transform: rotate(180deg);
}

.unit-details {
  padding: 0 16px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-top: 1px solid var(--app-border-subtle);
  background: var(--app-surface);
}

.matrix-block {
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.steps-list {
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 14px;
}

.step-row__ref {
  font-size: 13px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}

.report-cta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.btn-gap {
  margin-left: 8px;
}
</style>
