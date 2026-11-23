<template>
  <div class="stepper" role="group" :aria-label="groupLabel">
    <button
      type="button"
      class="icon-btn icon-btn--bordered stepper__btn"
      :disabled="disabled || numericValue <= min"
      :aria-label="decreaseLabel"
      :data-testid="testId ? testId + '-dec' : undefined"
      @click="decrement"
    >
      <AppIcon name="remove" :size="20" />
    </button>
    <span
      class="stepper__val"
      :data-testid="testId ? testId + '-val' : undefined"
      aria-live="polite"
    >
      {{ displayText }}
    </span>
    <button
      type="button"
      class="icon-btn icon-btn--bordered stepper__btn"
      :disabled="disabled || numericValue >= max"
      :aria-label="increaseLabel"
      :data-testid="testId ? testId + '-inc' : undefined"
      @click="increment"
    >
      <AppIcon name="add" :size="20" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from './AppIcon.vue';

const props = withDefaults(
  defineProps<{
    modelValue: number | string;
    min?: number;
    max?: number;
    allowEmpty?: boolean;
    disabled?: boolean;
    groupLabel?: string;
    decreaseLabel: string;
    increaseLabel: string;
    testId?: string;
  }>(),
  {
    min: 0,
    max: 999,
    allowEmpty: false,
    disabled: false,
    groupLabel: '',
    testId: '',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number): void;
}>();

const isEmpty = computed(
  () => props.modelValue === '' || props.modelValue === null || props.modelValue === undefined,
);

const numericValue = computed(() => {
  if (isEmpty.value) return props.min;
  const n = Math.round(Number(String(props.modelValue).replace(',', '.')));
  return Number.isFinite(n) ? Math.max(props.min, Math.min(props.max, n)) : props.min;
});

const displayText = computed(() => {
  if (props.allowEmpty && isEmpty.value) return '-';
  return String(numericValue.value);
});

function decrement(): void {
  if (props.disabled) return;
  if (props.allowEmpty && isEmpty.value) {
    emit('update:modelValue', props.min);
    return;
  }
  const next = Math.max(props.min, numericValue.value - 1);
  emit('update:modelValue', next);
}

function increment(): void {
  if (props.disabled) return;
  const base = props.allowEmpty && isEmpty.value ? 0 : numericValue.value;
  const next = Math.min(props.max, base + 1);
  emit('update:modelValue', next);
}
</script>

<style scoped>
.stepper {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.stepper__val {
  min-width: 36px;
  text-align: center;
  font-family: var(--app-mono-font);
  font-variant-numeric: tabular-nums;
  font-size: 16px;
  font-weight: 600;
  color: var(--app-ink);
}
</style>
