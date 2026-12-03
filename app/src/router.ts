import { createRouter, createWebHashHistory } from '@ionic/vue-router';
import type { RouteRecordRaw } from 'vue-router';

import ObjectsScreen from '@/screens/ObjectsScreen.vue';

export const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/objects',
  },
  {
    path: '/objects',
    name: 'objects',
    component: ObjectsScreen,
  },
  {
    path: '/objects/:id',
    name: 'object',
    component: () => import('@/screens/ObjectScreen.vue'),
  },
  {
    path: '/objects/:id/floor/:floorId',
    name: 'floor',
    component: () => import('@/screens/FloorScreen.vue'),
  },
  {
    path: '/objects/:id/result',
    name: 'result',
    component: () => import('@/screens/ResultScreen.vue'),
  },
  {
    path: '/norms',
    name: 'norms',
    component: () => import('@/screens/NormsScreen.vue'),
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/screens/SettingsScreen.vue'),
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/objects',
  },
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

export default router;
