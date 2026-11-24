<template>
  <ion-page data-testid="screen-norms">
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
        <ion-title>{{ t('norms.title') }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div class="screen-pad norms-wrap">
        <div class="search-input-box">
          <AppIcon name="search" :size="20" class="search-input-box__ic" />
          <input
            v-model.trim="query"
            type="search"
            class="app-input search-input-box__in"
            :placeholder="t('norms.searchPlaceholder')"
            :aria-label="t('norms.searchPlaceholder')"
            data-testid="norms-search"
          />
        </div>

        <p class="muted-text norms-intro">{{ t('norms.intro') }}</p>

        <section v-if="!query" class="app-card signs-card">
          <div class="signs-card__head">{{ t('norms.signsTitle') }}</div>
          <div class="signs-card__body">
            <p class="muted-text norms-intro">{{ t('norms.signsNote') }}</p>
            <div class="signs-list">
              <div v-for="signType in signs.MARKABLE" :key="signType" class="sign-row">
                <span
                  class="sign-row__icon"
                  aria-hidden="true"
                  v-html="signs.icon(signType, 28, UI_SIGN_FONT)"
                />
                <div class="sign-row__text">
                  <div class="sign-row__name">{{ signs.ITEMS[signType].name }}</div>
                  <div class="muted-text">{{ signs.SIGN_NAMES[signs.ITEMS[signType].sign] }}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div v-if="query && !filteredDocs.length" class="empty-state" data-testid="norms-empty">
          <p class="empty-state__text">{{ t('norms.empty') }}</p>
        </div>

        <details
          v-for="doc in filteredDocs"
          :key="doc.id"
          class="app-card norm-doc"
          :open="!!query"
          :data-testid="'norm-doc-' + doc.id"
        >
          <summary class="norm-doc__summary">
            <span class="norm-doc__short">{{ doc.short }}</span>
            <span class="norm-doc__title">{{ doc.title }}</span>
          </summary>

          <div class="norm-doc__body">
            <div class="muted-text">
              {{ t('norms.docMeta', { doc: doc.doc, status: doc.status }) }}
            </div>
            <p class="norm-doc__use">{{ doc.use }}</p>

            <div v-for="(item, idx) in doc.items" :key="idx" class="norm-item">
              <div class="norm-item__ref">{{ item.ref }}</div>
              <p
                v-for="(para, pi) in item.text || []"
                :key="pi"
                class="norm-item__p selectable-text"
              >
                {{ para }}
              </p>

              <div v-if="item.rows" class="num-table-wrap">
                <table class="num-table">
                  <thead v-if="item.head">
                    <tr>
                      <th v-for="h in item.head" :key="h">{{ h }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, ri) in item.rows" :key="ri">
                      <td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <p v-if="item.why" class="muted-text norm-item__why">{{ item.why }}</p>
            </div>
          </div>
        </details>
      </div>
    </ion-content>
  </ion-page>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import {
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
import { useIsDesktop } from '@/composables/useMediaQuery';
import { useInspectionStore } from '@/stores/inspection';
import { signs, UI_SIGN_FONT, type LibraryDoc } from '@/engine';
import { library } from '@/engine/lazy';

const { t } = useI18n();
const ionRouter = useIonRouter();
const store = useInspectionStore();
const isDesktop = useIsDesktop();

const query = ref('');

function normalize(value: string): string {
  return String(value).toLowerCase().replace(/ё/g, 'е');
}

const filteredDocs = computed<LibraryDoc[]>(() => {
  const q = normalize(query.value).trim();
  if (!q) return library;
  const has = (text: string): boolean => normalize(text).indexOf(q) >= 0;

  return library
    .map((doc) => {
      const headMatch = has(doc.title) || has(doc.short);
      const items = doc.items.filter(
        (it) =>
          headMatch ||
          has(it.ref) ||
          (it.text || []).some(has) ||
          (it.rows || []).some((row) => row.some(has)) ||
          (!!it.why && has(it.why)),
      );
      return items.length ? { ...doc, items } : null;
    })
    .filter((doc): doc is LibraryDoc => doc !== null);
});

function goBack(): void {
  const fallback =
    isDesktop.value && store.currentObject
      ? '/objects/' + encodeURIComponent(store.currentObject.id)
      : '/objects';
  ionRouter.navigate(fallback, 'back', 'replace');
}
</script>

<style scoped>
.norms-wrap {
  max-width: 820px;
}

.search-input-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-input-box__ic {
  position: absolute;
  left: 12px;
  color: var(--app-ink-secondary);
  pointer-events: none;
}

.search-input-box__in {
  padding-left: 40px;
}

.norms-intro {
  margin: 0;
}

.signs-card__head {
  padding: 12px 16px;
  background: var(--app-surface);
  border-bottom: 1px solid var(--app-border-subtle);
  font-size: 15px;
  font-weight: 600;
}

.signs-card__body {
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.signs-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sign-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.sign-row__icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sign-row__text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sign-row__name {
  font-size: 15px;
  font-weight: 500;
  color: var(--app-ink);
}

.norm-doc__summary {
  list-style: none;
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-height: 52px;
  padding: 12px 16px;
  cursor: pointer;
  background: var(--app-surface-elevated);
}

.norm-doc__summary::-webkit-details-marker {
  display: none;
}

.norm-doc__short {
  flex: 0 0 auto;
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink-secondary);
  min-width: 64px;
}

.norm-doc__title {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink);
}

.norm-doc__body {
  padding: 12px 16px 16px 16px;
  border-top: 1px solid var(--app-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.norm-doc__use {
  margin: 0;
  font-size: 15px;
  color: var(--app-ink);
}

.norm-item {
  padding-top: 10px;
  border-top: 1px solid var(--app-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.norm-item__ref {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-ink);
}

.norm-item__p {
  margin: 0;
  font-size: 15px;
  line-height: 1.5;
  color: var(--app-ink);
}

.norm-item__why {
  margin: 0;
}
</style>
