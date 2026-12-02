<template>
  <ion-page data-testid="screen-objects">
    <ion-header>
      <ion-toolbar>
        <ion-title>{{ isDesktop ? t('app.name') : t('objects.title') }}</ion-title>
        <ion-buttons v-if="!isDesktop" slot="end">
          <button
            type="button"
            class="icon-btn"
            :aria-label="t('nav.norms')"
            :title="t('nav.norms')"
            data-testid="nav-norms"
            @click="openNorms"
          >
            <AppIcon name="menu_book" :size="22" />
          </button>
          <button
            type="button"
            class="icon-btn"
            :aria-label="t('nav.settings')"
            :title="t('nav.settings')"
            data-testid="nav-settings"
            @click="openSettings"
          >
            <AppIcon name="settings" :size="22" />
          </button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div v-if="!isDesktop" class="screen-pad screen-pad--with-fab">
        <ObjectsListContent @select="openObject" @open-example="openExample" />
      </div>

      <div v-else class="screen-pad desktop-placeholder" data-testid="desktop-empty-pane">
        <div class="empty-state">
          <p class="empty-state__title">{{ t('app.fullName') }}</p>
          <p class="empty-state__text">{{ t('app.selectObjectPrompt') }}</p>
        </div>
      </div>

      <ion-fab v-if="!isDesktop" slot="fixed" vertical="bottom" horizontal="end">
        <button
          type="button"
          class="extended-fab"
          data-testid="new-object-btn"
          @click="onNewObject"
        >
          <AppIcon name="add" :size="22" />
          <span>{{ t('objects.newObject') }}</span>
        </button>
      </ion-fab>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import {
  IonButtons,
  IonContent,
  IonFab,
  IonHeader,
  IonPage,
  IonTitle,
  IonToolbar,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import ObjectsListContent from '@/components/ObjectsListContent.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { useInspectionStore } from '@/stores/inspection';

const { t } = useI18n();
const router = useRouter();
const store = useInspectionStore();
const isDesktop = useIsDesktop();

function openObject(id: string): void {
  store.selectObject(id);
  router.push('/objects/' + encodeURIComponent(id));
}

function onNewObject(): void {
  const obj = store.createObject();
  router.push('/objects/' + encodeURIComponent(obj.id));
}

function openExample(key: string): void {
  const obj = store.openExample(key);
  if (!obj) return;
  router.push('/objects/' + encodeURIComponent(obj.id));
}

function openNorms(): void {
  router.push('/norms');
}

function openSettings(): void {
  router.push('/settings');
}
</script>

<style scoped>
.desktop-placeholder {
  max-width: 560px;
  margin: 48px auto;
}

.extended-fab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 56px;
  padding: 0 20px 0 16px;
  border: 0;
  border-radius: 16px;
  background: var(--ion-color-primary);
  color: var(--ion-color-primary-contrast);
  font-family: var(--ion-font-family);
  font-size: 16px;
  font-weight: 500;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.2);
  cursor: pointer;
}
</style>
