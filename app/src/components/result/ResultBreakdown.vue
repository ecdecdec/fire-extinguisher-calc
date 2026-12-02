<template>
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
</template>

<script setup lang="ts">
import { reactive } from 'vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '../AppIcon.vue';
import { engine, type CalcUnit, type FloorCalcResult } from '@/engine';

defineProps<{
  checkFloors: FloorCalcResult[];
}>();

const { t } = useI18n();

const openUnits = reactive<Record<string, boolean>>({});

function toggleUnit(id: string): void {
  openUnits[id] = !openUnits[id];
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
  if (u.areaLabel) parts.push(u.areaLabel + ' ' + t('common.sqm'));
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
</script>

<style scoped>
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
  font-size: 15px;
}

.step-row__ref {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink-secondary);
}
</style>
