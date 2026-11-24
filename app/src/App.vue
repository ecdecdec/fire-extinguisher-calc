<template>
  <ion-app>
    <div v-if="store.storeError" class="storage-banner" role="alert" data-testid="storage-error">
      <AppIcon name="warning" :size="20" />
      <span>{{ t(store.storeError) }}</span>
    </div>

    <ion-split-pane content-id="main-content" when="(min-width: 1024px)" :disabled="!isDesktop">
      <ion-menu
        content-id="main-content"
        :disabled="!isDesktop"
        :swipe-gesture="false"
        data-testid="desktop-sidebar"
      >
        <template v-if="isDesktop">
          <ion-header>
            <ion-toolbar>
              <ion-title>{{ t('objects.title') }}</ion-title>
              <ion-buttons slot="end">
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
            <div class="screen-pad">
              <ObjectsListContent
                :selected-id="activeObjectId"
                @select="openObject"
                @open-example="openExample"
                @deleted="onObjectDeleted"
              />
            </div>
          </ion-content>

          <ion-footer>
            <ion-toolbar>
              <ion-button expand="block" data-testid="new-object-btn" @click="onNewObject">
                <AppIcon name="add" :size="20" />
                <span class="sidebar-btn-gap">{{ t('objects.newObject') }}</span>
              </ion-button>
            </ion-toolbar>
          </ion-footer>
        </template>
      </ion-menu>

      <div id="main-content" class="ion-page">
        <ion-router-outlet />
      </div>
    </ion-split-pane>

    <div
      v-if="toast.current"
      class="app-toast"
      role="status"
      aria-live="polite"
      data-testid="app-toast"
    >
      <span>{{ toast.current.message }}</span>
      <button
        v-if="toast.current.undoFn"
        type="button"
        class="app-toast__undo"
        data-testid="toast-undo"
        @click="toast.triggerUndo"
      >
        {{ toast.current.undoLabel }}
      </button>
    </div>
  </ion-app>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  IonApp,
  IonButton,
  IonButtons,
  IonContent,
  IonFooter,
  IonHeader,
  IonMenu,
  IonRouterOutlet,
  IonSplitPane,
  IonTitle,
  IonToolbar,
  useBackButton,
  useIonRouter,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import ObjectsListContent from '@/components/ObjectsListContent.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { handleOverlayEscape } from '@/composables/useOverlayBack';
import { useInspectionStore } from '@/stores/inspection';
import { useToastStore } from '@/stores/toast';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const ionRouter = useIonRouter();
const store = useInspectionStore();
const toast = useToastStore();
const isDesktop = useIsDesktop();

const activeObjectId = computed(() => {
  const paramId = typeof route.params.id === 'string' ? route.params.id : '';
  if (paramId) return paramId;
  return store.currentObject ? store.currentObject.id : '';
});

watch(
  () => route.params.id,
  (id) => {
    if (typeof id === 'string' && id) {
      store.selectObject(id);
    }
  },
  { immediate: true },
);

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

function onObjectDeleted(id: string): void {
  if (typeof route.params.id === 'string' && route.params.id === id) {
    if (store.currentObject) {
      router.replace('/objects/' + encodeURIComponent(store.currentObject.id));
    } else {
      router.replace('/objects');
    }
  }
}

function openNorms(): void {
  router.push('/norms');
}

function openSettings(): void {
  router.push('/settings');
}

function goUpOneLevel(): boolean {
  const name = String(route.name || '');
  const id = typeof route.params.id === 'string' ? route.params.id : '';

  if ((name === 'floor' || name === 'result') && id) {
    const parentPath = '/objects/' + encodeURIComponent(id);
    ionRouter.navigate(parentPath, 'back', 'replace');
    return true;
  }

  if (name === 'object') {
    if (!isDesktop.value) {
      ionRouter.navigate('/objects', 'back', 'replace');
      return true;
    }
    return false;
  }

  if (name === 'norms' || name === 'settings') {
    const fallback =
      isDesktop.value && store.currentObject
        ? '/objects/' + encodeURIComponent(store.currentObject.id)
        : '/objects';
    ionRouter.navigate(fallback, 'back', 'replace');
    return true;
  }

  return false;
}

useBackButton(100, () => {
  if (handleOverlayEscape()) return;
  goUpOneLevel();
});

function onKeyDown(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape') return;
  if (handleOverlayEscape()) {
    ev.preventDefault();
    return;
  }
  if (goUpOneLevel()) {
    ev.preventDefault();
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
  }
});

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onKeyDown);
  }
});
</script>

<style scoped>
.sidebar-btn-gap {
  margin-left: 8px;
}
</style>
