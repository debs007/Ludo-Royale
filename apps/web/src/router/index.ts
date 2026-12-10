import { createRouter, createWebHistory } from 'vue-router';
import { useAuth } from '@/stores/auth';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/splash', name: 'splash', component: () => import('@/views/SplashView.vue'), meta: { bare: true, public: true } },
    { path: '/auth', name: 'auth', component: () => import('@/views/AuthView.vue'), meta: { bare: true, public: true } },
    { path: '/', name: 'home', component: () => import('@/views/HomeView.vue'), meta: { tab: 'home' } },
    { path: '/play', name: 'play', component: () => import('@/views/PlayView.vue'), meta: { tab: 'play' } },
    { path: '/matchmaking', name: 'matchmaking', component: () => import('@/views/MatchmakingView.vue'), meta: { bare: true } },
    { path: '/game/:id', name: 'game', component: () => import('@/views/GameView.vue'), meta: { bare: true } },
    { path: '/tournaments', name: 'tournaments', component: () => import('@/views/TournamentsView.vue'), meta: { tab: 'tournaments' } },
    { path: '/tournaments/:id', name: 'tournament', component: () => import('@/views/TournamentDetailView.vue'), meta: { tab: 'tournaments' } },
    { path: '/leaderboard', name: 'leaderboard', component: () => import('@/views/LeaderboardView.vue'), meta: { tab: 'leaderboard' } },
    { path: '/profile', name: 'profile', component: () => import('@/views/ProfileView.vue'), meta: { tab: 'profile' } },
    { path: '/wallet', name: 'wallet', component: () => import('@/views/WalletView.vue'), meta: { tab: 'profile' } },
    { path: '/wallet/recharge', name: 'recharge', component: () => import('@/views/RechargeView.vue'), meta: { tab: 'profile' } },
    { path: '/notifications', name: 'notifications', component: () => import('@/views/NotificationsView.vue'), meta: { tab: 'home' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

let booted = false;
router.beforeEach(async (to) => {
  // Every cold start goes through the splash (session restore + config).
  if (!booted && to.name !== 'splash') {
    booted = true;
    return { name: 'splash', query: { next: to.fullPath } };
  }
  booted = true;
  const auth = useAuth();
  if (!to.meta.public && !auth.signedIn) return { name: 'auth', query: { next: to.fullPath } };
  return true;
});

export default router;
