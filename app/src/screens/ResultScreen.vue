<template>
  <ion-page data-testid="screen-result">
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start">
          <button
            type="button"
            class="icon-btn"
            :aria-label="t('app.back')"
            data-testid="back-btn"
            @click="goBack"
          >
            <AppIcon name="arrow_back" :size="24" />
          </button>
        </ion-buttons>
        <ion-title>{{ t('result.title') }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div class="screen-pad result-screen-wrap">
        <div v-if="!obj" class="empty-state">
          <p class="empty-state__title">{{ t('object.notFoundTitle') }}</p>
          <p class="empty-state__text">{{ t('object.notFoundText') }}</p>
          <ion-button fill="outline" @click="goBack">
            {{ t('object.backToObjects') }}
          </ion-button>
        </div>

        <ResultPanel v-else :object-id="obj.id" :show-report-button="true" />
      </div>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonPage,
  IonTitle,
  IonToolbar,
  useIonRouter,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import ResultPanel from '@/components/ResultPanel.vue';
import { useInspectionStore } from '@/stores/inspection';

const { t } = useI18n();
const route = useRoute();
const ionRouter = useIonRouter();
const store = useInspectionStore();

const objectId = ref<string>(typeof route.params.id === 'string' ? route.params.id : '');
watch(
  () => route.params.id,
  (id) => {
    if (typeof id === 'string' && id) objectId.value = id;
  },
);
const obj = computed(() => store.getObjectById(objectId.value));

function goBack(): void {
  if (objectId.value && obj.value) {
    ionRouter.navigate('/objects/' + encodeURIComponent(objectId.value), 'back', 'replace');
  } else {
    ionRouter.navigate('/objects', 'back', 'replace');
  }
}
</script>

<style scoped>
.result-screen-wrap {
  max-width: 820px;
}
</style>
