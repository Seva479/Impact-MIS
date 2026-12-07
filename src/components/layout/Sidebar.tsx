import React from 'react';
import {
  Building2,
  LayoutDashboard,
  Users,
  FolderKanban,
  FileSpreadsheet,
  Smartphone,
  CheckSquare,
  Wallet,
  BarChart3,
  LogOut,
  Settings,
  X,
  Leaf,
  Languages,
} from 'lucide-react';
import { FINANCE_ROLES, LEADERSHIP_ROLES, type AuthUser } from '../../types/mis';
import { useI18n } from '../../lib/i18n';
import { PWAInstallButton } from '../pwa/PWAInstallButton';

export type AppRoute =
  | 'super-admin'
  | 'dashboard'
  | 'field-collect'
  | 'approvals'
  | 'projects'
  | 'forms'
  | 'finance'
  | 'reports'
  | 'staff'
  | 'ngo-profile';

interface NavDef {
  id: AppRoute;
  labelKey: string;
  fallbackLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: (u: AuthUser) => boolean;
}

export const NAV_ITEMS: NavDef[] = [
  {
    id: 'super-admin',
    labelKey: 'nav.super-admin',
    fallbackLabel: 'NGO Tenants',
    icon: Building2,
    visible: (u) => u.role === 'SUPER_ADMIN',
  },
  {
    id: 'dashboard',
    labelKey: 'nav.dashboard',
    fallbackLabel: 'MIS Dashboard',
    icon: LayoutDashboard,
    visible: (u) => u.role !== 'SUPER_ADMIN',
  },
  {
    id: 'field-collect',
    labelKey: 'nav.field-collect',
    fallbackLabel: 'Field Collect',
    icon: Smartphone,
    visible: (u) => u.role !== 'SUPER_ADMIN',
  },
  {
    id: 'approvals',
    labelKey: 'nav.approvals',
    fallbackLabel: 'Approvals Queue',
    icon: CheckSquare,
    visible: (u) =>
      u.role !== 'SUPER_ADMIN' &&
      (u.isReportingOfficer || u.role === 'NGO_ADMIN' || u.role === 'DIRECTOR'),
  },
  {
    id: 'projects',
    labelKey: 'nav.projects',
    fallbackLabel: 'Projects & Areas',
    icon: FolderKanban,
    visible: (u) => u.role !== 'SUPER_ADMIN',
  },
  {
    id: 'forms',
    labelKey: 'nav.forms',
    fallbackLabel: 'Custom Forms',
    icon: FileSpreadsheet,
    visible: (u) => LEADERSHIP_ROLES.includes(u.role),
  },
  {
    id: 'finance',
    labelKey: 'nav.finance',
    fallbackLabel: 'Finance & Grants',
    icon: Wallet,
    visible: (u) => FINANCE_ROLES.includes(u.role),
  },
  {
    id: 'reports',
    labelKey: 'nav.reports',
    fallbackLabel: 'Reports & Analytics',
    icon: BarChart3,
    visible: (u) => u.role !== 'SUPER_ADMIN',
  },
  {
    id: 'staff',
    labelKey: 'nav.staff',
    fallbackLabel: 'Staff & RBAC',
    icon: Users,
    visible: (u) => u.role === 'NGO_ADMIN',
  },
  {
    id: 'ngo-profile',
    labelKey: 'nav.ngo-profile',
    fallbackLabel: 'NGO Profile',
    icon: Settings,
    visible: (u) => u.role === 'NGO_ADMIN',
  },
];

export const Sidebar: React.FC<{
  user: AuthUser;
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}> = ({ user, activeRoute, onNavigate, onLogout, mobileOpen, onCloseMobile }) => {
  const { lang, setLang, t } = useI18n();
  const visibleItems = NAV_ITEMS.filter((i) => i.visible(user));

  const sidebarBody = (
    <div className="flex h-full w-64 flex-col bg-emerald-950 text-emerald-50 border-r border-emerald-900 shadow-lg">
      <div className="flex items-center justify-between border-b border-emerald-900/80 px-5 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          {user.organizationLogoUrl ? (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white p-1 ring-1 ring-emerald-400/40 shadow-xs overflow-hidden">
              <img
                src={user.organizationLogoUrl}
                alt={user.organizationName ?? 'NGO Logo'}
                className="h-full w-full object-contain"
              />
            </div>
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 ring-1 ring-emerald-400/35 text-emerald-300">
              <Leaf className="h-5 w-5" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-[11px] font-semibold tracking-wider text-emerald-400">
              {user.role === 'SUPER_ADMIN' ? 'Super Admin' : 'NGO Workspace'}
            </div>
            <h2 className="mt-0.5 truncate text-sm font-bold text-white">
              {user.organizationName ?? 'ImpactMIS Global'}
            </h2>
          </div>
        </div>
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={onCloseMobile}
          className="md:hidden p-2 text-emerald-300 hover:text-white"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Multilingual Toggle (English / Marathi) */}
      <div className="px-4 pt-3 pb-1">
        <div
          role="group"
          aria-label="Language switcher"
          className="flex items-center justify-between gap-2 rounded-xl bg-emerald-900/60 border border-emerald-800/80 p-1"
        >
          <span className="inline-flex items-center gap-1.5 pl-2 text-[11px] font-medium text-emerald-300 whitespace-nowrap">
            <Languages className="h-3.5 w-3.5" />
            {lang === 'mr' ? 'भाषा' : 'Lang'}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setLang('en')}
              aria-pressed={lang === 'en'}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                lang === 'en'
                  ? 'bg-emerald-400 text-emerald-950'
                  : 'text-emerald-200 hover:text-white'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLang('mr')}
              aria-pressed={lang === 'mr'}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                lang === 'mr'
                  ? 'bg-emerald-400 text-emerald-950'
                  : 'text-emerald-200 hover:text-white'
              }`}
            >
              मराठी
            </button>
          </div>
        </div>
      </div>

      <nav aria-label="Primary navigation" className="flex-1 space-y-1 overflow-y-auto p-3">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = activeRoute === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigate(item.id);
                onCloseMobile();
              }}
              className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-all whitespace-nowrap ${
                active
                  ? 'bg-emerald-800/90 text-white shadow-sm ring-1 ring-emerald-500/40'
                  : 'text-emerald-100/80 hover:bg-emerald-900/70 hover:text-white'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? 'text-emerald-300' : 'text-emerald-400/80'
                }`}
              />
              <span className="truncate">{t(item.labelKey, item.fallbackLabel)}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-emerald-900/80 p-4 space-y-3 bg-emerald-950/60">
        <PWAInstallButton />
        <div className="rounded-xl bg-emerald-900/50 border border-emerald-800/70 px-3 py-2.5 min-w-0">
          <p className="truncate text-sm font-semibold text-white">{user.fullName}</p>
          <p className="truncate text-xs text-emerald-300/90 mt-0.5">
            {user.role.replaceAll('_', ' ')}
            {user.isReportingOfficer ? ' · Officer' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-800 bg-emerald-900/60 px-3 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-800 hover:text-white transition-colors min-h-[40px]"
        >
          <LogOut className="h-3.5 w-3.5 text-emerald-300" />
          {t('common.signOut', 'Sign Out')}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden md:block shrink-0 h-screen sticky top-0">{sidebarBody}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-emerald-950/60 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{sidebarBody}</div>
        </div>
      )}
    </>
  );
};
