<template>
  <span
    class="app-icon"
    :style="{ width: size + 'px', height: size + 'px' }"
    aria-hidden="true"
    v-html="svgMarkup"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { ICON_SVGS, type IconName } from '@/assets/icons';

const props = withDefaults(
  defineProps<{
    name: IconName;
    size?: number;
  }>(),
  {
    size: 24,
  },
);

const svgMarkup = computed(() => ICON_SVGS[props.name]);
</script>

<style scoped>
.app-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  line-height: 0;
}

.app-icon :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
</style>
