<template>
  <div class="scheme-wrap">
    <div class="notice-box" data-testid="scheme-phase-notice">
      <strong>{{ t('floor.schemePhaseNoticeTitle') }}</strong>
      <span class="muted-text">{{ t('floor.schemePhaseNotice') }}</span>
    </div>

    <div v-if="!scene.rects.length" class="empty-state">
      <p class="empty-state__text">{{ t('floor.schemeEmpty') }}</p>
    </div>

    <div v-else class="scheme-card">
      <div class="scheme-meta">
        <span>{{ t('floor.schemeReadonly') }}</span>
        <span v-if="scene.limits" class="muted-text">
          {{ t('floor.schemeLimits', { limits: scene.limits }) }}
        </span>
      </div>

      <svg
        class="scheme-svg"
        role="img"
        :aria-label="floor.name"
        :viewBox="viewBoxStr"
        data-testid="scheme-readonly-svg"
      >
        <template v-for="r in scene.rects" :key="r.key">
          <polygon
            v-if="r.poly"
            class="scheme-room"
            :class="{ 'scheme-room--sens': r.sensitive }"
            :points="polyPoints(r.poly)"
          >
            <title>{{ r.name }}</title>
          </polygon>
          <rect
            v-else
            class="scheme-room"
            :class="{
              'scheme-room--approx': r.approx,
              'scheme-room--sens': r.sensitive,
            }"
            :x="r.x"
            :y="r.y"
            :width="r.w"
            :height="r.h"
          >
            <title>{{ r.name }}</title>
          </rect>
        </template>

        <rect
          v-for="(g, gi) in gapRuns"
          :key="'gap-' + gi"
          class="scheme-gap"
          :x="g.x"
          :y="g.y"
          :width="g.w"
          :height="g.h"
        />

        <circle
          v-for="e in extMarks"
          :key="'ring-' + e.id"
          class="scheme-reach"
          :cx="e.x"
          :cy="e.y"
          :r="e.rect.limit"
        />

        <text
          v-for="lbl in labels"
          :key="'lbl-' + lbl.key"
          class="scheme-label"
          :x="lbl.x"
          :y="lbl.y"
          :font-size="lbl.size"
          :text-anchor="lbl.anchor"
        >
          {{ lbl.text }}
        </text>

        <g v-for="m in scene.ext" :key="'mark-' + m.id" v-html="renderMarkSvg(m)" />
      </svg>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  plan,
  presets,
  signs,
  UI_SIGN_FONT,
  type BuildingData,
  type FloorData,
  type ResolvedMark,
} from '@/engine';

const props = defineProps<{
  floor: FloorData;
  building: BuildingData;
  floorIndex: number;
}>();

const { t } = useI18n();

const preparedFloor = computed<FloorData>(() => ({
  ...props.floor,
  rooms: props.floor.rooms.map((r) => ({
    ...r,
    fallbackName: presets.shortName(r.purpose),
  })),
}));

const scene = computed(() => {
  const inst = plan.instances(preparedFloor.value, props.building, props.floorIndex);
  const rects = plan.layout(inst.list, props.floor.plan ? props.floor.plan.pos : null);
  return plan.scene(rects, props.floor.plan ? props.floor.plan.ext : []);
});

const view = computed(() => plan.view(scene.value.box));

const viewBoxStr = computed(() => {
  const v = view.value;
  return [v.x, v.y, v.w, v.h].join(' ');
});

const gapRuns = computed(() => plan.gaps(scene.value));

const extMarks = computed(() => scene.value.ext.filter((e) => e.isExt));

// Масштаб подписей и знаков пропорционально ширине поля зрения.
const unitPx = computed(() => {
  const w = view.value.w || 10;
  return w / 520;
});

const labels = computed(() => {
  const size = unitPx.value * 11;
  const pad = unitPx.value * 5;
  const out: { key: string; x: number; y: number; size: number; text: string; anchor: string }[] =
    [];
  for (const r of scene.value.rects) {
    const maxChars = Math.floor((r.w - 2 * pad) / (size * 0.58));
    if (r.h < size * 1.5 || maxChars < 3) continue;
    const text = r.name.length <= maxChars ? r.name : r.name.slice(0, maxChars - 1) + '…';
    if (r.poly && r.lx !== undefined && r.ly !== undefined) {
      out.push({ key: r.key, x: r.lx, y: r.ly + size * 0.35, size, text, anchor: 'middle' });
    } else {
      out.push({
        key: r.key,
        x: r.x + pad,
        y: r.y + pad + size * 0.8,
        size,
        text,
        anchor: 'start',
      });
    }
  }
  return out;
});

function polyPoints(poly: [number, number][]): string {
  return poly.map((p) => p[0] + ',' + p[1]).join(' ');
}

function renderMarkSvg(mark: ResolvedMark): string {
  const signSize = unitPx.value * 20;
  return signs.svgAt(mark.t, mark.x, mark.y, signSize, UI_SIGN_FONT);
}
</script>

<style scoped>
.scheme-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.scheme-card {
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--app-radius);
  background: var(--app-surface-elevated);
  overflow: hidden;
}

.scheme-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--app-border-subtle);
  font-size: 14px;
  font-weight: 500;
}

.scheme-svg {
  display: block;
  width: 100%;
  max-height: 460px;
  background: var(--app-bg);
}

.scheme-room {
  fill: var(--app-surface);
  stroke: var(--app-ink);
  stroke-width: 0.12;
  vector-effect: non-scaling-stroke;
}

.scheme-room--approx {
  stroke-dasharray: 4 3;
}

.scheme-room--sens {
  fill: var(--app-border-subtle);
}

.scheme-gap {
  fill: var(--app-red);
  fill-opacity: 0.2;
}

.scheme-reach {
  fill: none;
  stroke: var(--app-ink-secondary);
  stroke-width: 1px;
  stroke-dasharray: 4 3;
  vector-effect: non-scaling-stroke;
}

.scheme-label {
  fill: var(--app-ink);
  font-family: var(--ion-font-family);
}
</style>
