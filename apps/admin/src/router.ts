import { createRouter, createWebHistory } from 'vue-router';
import { useSession } from '@/stores/session';

export const NAV = [
  { path: '/', name: 'Dashboard', perm: 'dashboard.view', icon: '◧' },
  { path: '/users', name: 'Players', perm: 'users.view', icon: '☺' },
  { path: '/recharge', name: 'Recharges', perm: 'recharge.manage', icon: '₹' },
  { path: '/bots', name: 'Bots', perm: 'bots.view', icon: '⚙' },
  { path: '/bots/import', name: 'Bot CSV import', perm: 'bots.manage', icon: '⇪' },
  { path: '/categories', name: 'Tables & practice', perm: 'categories.manage', icon: '▦' },
  { path: '/matches', name: 'Matches', perm: 'matches.view', icon: '⚄' },
  { path: '/tournaments', name: 'Tournaments', perm: 'tournaments.view', icon: '♛' },
  { path: '/content', name: 'Banners & news', perm: 'content.manage', icon: '✎' },
  { path: '/settings', name: 'Game config', perm: 'settings.manage', icon: '⚑' },
  { path: '/reports', name: 'Reports', perm: 'reports.view', icon: '▤' },
  { path: '/admins', name: 'Admins & roles', perm: 'admins.manage', icon: '⚿' },
  { path: '/audit', name: 'Audit log', perm: 'audit.view', icon: '☰' },
];

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('@/views/DashboardView.vue'), meta: { perm: 'dashboard.view' } },
    { path: '/users', component: () => import('@/views/UsersView.vue'), meta: { perm: 'users.view' } },
    { path: '/users/:id', component: () => import('@/views/UserDetailView.vue'), meta: { perm: 'users.view' } },
    { path: '/recharge', component: () => import('@/views/RechargeView.vue'), meta: { perm: 'recharge.manage' } },
    { path: '/bots', component: () => import('@/views/BotsView.vue'), meta: { perm: 'bots.view' } },
    { path: '/bots/import', component: () => import('@/views/BotImportView.vue'), meta: { perm: 'bots.manage' } },
    { path: '/categories', component: () => import('@/views/CategoriesView.vue'), meta: { perm: 'categories.manage' } },
    { path: '/matches', component: () => import('@/views/MatchesView.vue'), meta: { perm: 'matches.view' } },
    { path: '/matches/:id', component: () => import('@/views/MatchDetailView.vue'), meta: { perm: 'matches.view' } },
    { path: '/tournaments', component: () => import('@/views/TournamentsView.vue'), meta: { perm: 'tournaments.view' } },
    { path: '/tournaments/new', component: () => import('@/views/TournamentFormView.vue'), meta: { perm: 'tournaments.manage' } },
    { path: '/tournaments/:id/edit', component: () => import('@/views/TournamentFormView.vue'), meta: { perm: 'tournaments.manage' } },
    { path: '/tournaments/:id', component: () => import('@/views/TournamentDetailView.vue'), meta: { perm: 'tournaments.view' } },
    { path: '/content', component: () => import('@/views/ContentView.vue'), meta: { perm: 'content.manage' } },
    { path: '/settings', component: () => import('@/views/SettingsView.vue'), meta: { perm: 'settings.manage' } },
    { path: '/reports', component: () => import('@/views/ReportsView.vue'), meta: { perm: 'reports.view' } },
    { path: '/admins', component: () => import('@/views/AdminsView.vue'), meta: { perm: 'admins.manage' } },
    { path: '/audit', component: () => import('@/views/AuditView.vue'), meta: { perm: 'audit.view' } },
    { path: '/:p(.*)*', redirect: '/' },
  ],
});

let restored = false;
router.beforeEach(async (to) => {
  const s = useSession();
  if (!restored) {
    restored = true;
    await s.restore();
  }
  if (to.meta.public) return true;
  if (!s.me) return { path: '/login', query: { next: to.fullPath } };
  const perm = to.meta.perm as string | undefined;
  if (perm && !s.can(perm)) {
    const first = NAV.find((n) => s.can(n.perm));
    return first && first.path !== to.path ? first.path : false;
  }
  return true;
});

export default router;
