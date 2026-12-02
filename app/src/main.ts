import { createApp, watch } from 'vue';
import { createPinia } from 'pinia';
import { IonicVue } from '@ionic/vue';

import '@ionic/vue/css/core.css';
import '@ionic/vue/css/normalize.css';
import '@ionic/vue/css/structure.css';
import '@ionic/vue/css/typography.css';
import '@ionic/vue/css/padding.css';
import '@ionic/vue/css/palettes/dark.system.css';

import '@/theme/variables.css';
import '@/theme/app.css';

import App from './App.vue';
import router from './router';
import { i18n, setAppLocale } from './i18n';
import { useInspectionStore } from './stores/inspection';

const app = createApp(App);
const pinia = createPinia();

app.use(IonicVue, {
  mode: 'md',
});
app.use(pinia);
app.use(router);
app.use(i18n);

const store = useInspectionStore(pinia);
store.init();
setAppLocale(store.locale);

watch(
  () => store.locale,
  (next) => {
    setAppLocale(next);
  },
);

router.isReady().then(() => {
  app.mount('#app');
});
