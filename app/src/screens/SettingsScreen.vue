<template>
  <ion-page data-testid="screen-settings">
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
        <ion-title>{{ t('settings.title') }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div class="screen-pad settings-wrap">
        <section class="section-block">
          <h2 class="section-heading">{{ t('settings.languageTitle') }}</h2>
          <ion-segment
            :value="store.locale"
            data-testid="language-segment"
            @ion-change="onLanguageChange"
          >
            <ion-segment-button value="ru" data-testid="lang-ru">
              <ion-label>{{ t('settings.languageRu') }}</ion-label>
            </ion-segment-button>
            <ion-segment-button value="kk" data-testid="lang-kk">
              <ion-label>{{ t('settings.languageKk') }}</ion-label>
            </ion-segment-button>
          </ion-segment>
        </section>

        <section class="section-block">
          <h2 class="section-heading">{{ t('settings.profileTitle') }}</h2>
          <p class="muted-text settings-hint">{{ t('settings.profileHint') }}</p>

          <label class="app-field">
            <span class="app-field__label">{{ t('settings.profileName') }}</span>
            <input
              :value="store.profile.name"
              type="text"
              class="app-input"
              :placeholder="t('settings.profileNamePlaceholder')"
              data-testid="profile-name"
              @input="onProfileField('name', $event)"
            />
          </label>

          <label class="app-field">
            <span class="app-field__label">{{ t('settings.profilePosition') }}</span>
            <input
              :value="store.profile.position"
              type="text"
              class="app-input"
              :placeholder="t('settings.profilePositionPlaceholder')"
              data-testid="profile-position"
              @input="onProfileField('position', $event)"
            />
          </label>

          <label class="app-field">
            <span class="app-field__label">{{ t('settings.profileDepartment') }}</span>
            <input
              :value="store.profile.department"
              type="text"
              class="app-input"
              :placeholder="t('settings.profileDepartmentPlaceholder')"
              data-testid="profile-department"
              @input="onProfileField('department', $event)"
            />
          </label>
        </section>

        <section class="section-block">
          <h2 class="section-heading">{{ t('settings.aboutTitle') }}</h2>
          <div class="app-card about-card" data-testid="settings-about">
            <div class="about-row">
              <span class="about-row__title">{{ t('settings.aboutAppName') }}</span>
            </div>
            <div class="about-row">
              <span class="muted-text">{{ t('settings.aboutVersionLabel') }}</span>
              <span class="about-row__val" data-testid="app-version">{{ appVersion }}</span>
            </div>
            <div class="about-row about-row--col">
              <span class="muted-text">{{ t('settings.aboutNormsLabel') }}</span>
              <span>{{ t('settings.aboutNormsValue') }}</span>
            </div>
          </div>
        </section>
      </div>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import {
  IonButtons,
  IonContent,
  IonHeader,
  IonLabel,
  IonPage,
  IonSegment,
  IonSegmentButton,
  IonTitle,
  IonToolbar,
  useIonRouter,
} from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import AppIcon from '@/components/AppIcon.vue';
import { useIsDesktop } from '@/composables/useMediaQuery';
import { setAppLocale } from '@/i18n';
import { useInspectionStore } from '@/stores/inspection';
import type { AppLocale, InspectorProfile } from '@/engine';

const { t } = useI18n();
const ionRouter = useIonRouter();
const store = useInspectionStore();
const isDesktop = useIsDesktop();

const appVersion = __APP_VERSION__;

function goBack(): void {
  const fallback =
    isDesktop.value && store.currentObject
      ? '/objects/' + encodeURIComponent(store.currentObject.id)
      : '/objects';
  ionRouter.navigate(fallback, 'back', 'replace');
}

function onLanguageChange(ev: CustomEvent<{ value?: string | number }>): void {
  const next: AppLocale = ev.detail.value === 'kk' ? 'kk' : 'ru';
  store.setLocale(next);
  setAppLocale(next);
  store.saveNow();
}

function onProfileField(field: keyof InspectorProfile, ev: Event): void {
  const target = ev.target as HTMLInputElement;
  store.updateProfile({ [field]: target.value });
}
</script>

<style scoped>
.settings-wrap {
  max-width: 640px;
}

.settings-hint {
  margin: 0;
}

.about-card {
  display: flex;
  flex-direction: column;
}

.about-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--app-border-subtle);
  font-size: 15px;
}

.about-row:last-child {
  border-bottom: 0;
}

.about-row--col {
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.about-row__title {
  font-size: 16px;
  font-weight: 600;
  color: var(--app-ink);
}

.about-row__val {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
