import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Film,
  FolderKanban,
  HelpCircle,
  History,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Library,
  LogOut,
  Menu,
  Moon,
  Music,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  User,
  X,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { AdSlot } from './AdSlot';
import { CommandFinderModal } from './CommandFinderModal';
import {
  ConflictResolutionModal,
  LocalDraftUploadBanner,
  ProjectSyncStatusInline,
  ProjectVersionsModal,
} from './ProjectSyncControls';
import { WorkflowBar, VIDEO_WORKFLOW_ROUTE_SET } from './WorkflowBar';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useProjects } from '../context/ProjectContext';
import { useToast } from '../context/ToastContext';
import type { StoryProject } from '../types/storyframe';

interface NavGroup {
  label: string;
  items: Array<{
    label: string;
    to: string;
    matchPrefix?: string[];
    icon: React.ComponentType<{ className?: string }>;
  }>;
}

export function StudioLayout({
  title,
  children,
  rightPanel,
  domain,
  projectOverride,
  hideWorkflowBar = false,
}: {
  title: string;
  children: React.ReactNode;
  rightPanel?: React.ReactNode;
  domain?: 'video' | 'book' | 'music';
  projectOverride?: StoryProject | null;
  hideWorkflowBar?: boolean;
}) {
  const { user, profile, isAdmin, adminConfig, logout, resendVerificationEmail, refreshUserSession } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { activeVideoProject, activeBookProject, activeMusicProject, saveNow } = useProjects();
  const { notify } = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [conflictProjectId, setConflictProjectId] = useState<string | null>(null);
  const [versionsProject, setVersionsProject] = useState<StoryProject | null>(null);

  // Global Cmd/Ctrl + K quick finder
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinderOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Determine active workspace context strictly by route/domain so workspaces stay isolated
  const resolvedDomain: 'video' | 'book' | 'music' | null =
    domain ||
    (location.pathname.startsWith('/app/book') || location.pathname === '/app/comic'
      ? 'book'
      : location.pathname.startsWith('/app/music')
        ? 'music'
        : VIDEO_WORKFLOW_ROUTE_SET.has(location.pathname)
          ? 'video'
          : null);

  const headerProject =
    projectOverride !== undefined
      ? projectOverride
      : resolvedDomain === 'book'
        ? activeBookProject
        : resolvedDomain === 'music'
          ? activeMusicProject
          : resolvedDomain === 'video'
            ? activeVideoProject
            : null;

  const navGroups: NavGroup[] = [
    {
      label: 'Create',
      items: [
        {
          label: 'Video',
          to: '/app/video/story',
          matchPrefix: ['/app/video', '/app/create', '/app/document-to-story', '/app/editor', '/app/storyboard', '/app/images', '/app/audio', '/app/free-audio'],
          icon: Film,
        },
        {
          label: 'Book',
          to: '/app/book',
          matchPrefix: ['/app/book', '/app/comic'],
          icon: BookOpen,
        },
        {
          label: 'Music',
          to: '/app/music',
          matchPrefix: ['/app/music'],
          icon: Music,
        },
      ],
    },
    {
      label: 'Workspace',
      items: [
        { label: 'Dashboard', to: '/app', icon: LayoutDashboard },
        { label: 'My Projects', to: '/app/projects', icon: FolderKanban },
        { label: 'Templates', to: '/app/templates', icon: LayoutGrid },
        { label: 'Media Library', to: '/app/media', icon: Library },
      ],
    },
    {
      label: 'Account',
      items: [
        { label: 'Settings', to: '/app/settings', icon: Settings },
        { label: 'Provider Settings', to: '/app/vault', icon: KeyRound },
        { label: 'Account Profile', to: '/app/profile', icon: User },
        { label: 'Help & Feedback', to: '/app/help', icon: HelpCircle },
      ],
    },
  ];

  if (isAdmin) {
    navGroups.push({
      label: 'Administration',
      items: [{ label: 'Admin Panel', to: '/app/admin', icon: ShieldCheck }],
    });
  }

  const handleSignOut = async () => {
    await logout();
    navigate('/');
  };

  const handleResendVerification = async () => {
    try {
      await resendVerificationEmail();
      notify('Verification email sent. Check your inbox.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not send email.', 'error');
    }
  };

  const isNavItemActive = (item: NavGroup['items'][number]) => {
    if (item.matchPrefix && item.matchPrefix.length > 0) {
      return item.matchPrefix.some((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));
    }
    return location.pathname === item.to;
  };

  const showVideoWorkflowBar =
    !hideWorkflowBar && resolvedDomain === 'video' && VIDEO_WORKFLOW_ROUTE_SET.has(location.pathname);

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#141925] border-r border-slate-200 dark:border-[#242B3D]">
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-[#242B3D]">
        <Link
          to="/app"
          className="inline-flex items-center gap-2 text-sm font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap font-display"
        >
          <BrandLogo className="w-6 h-6 shrink-0" />
          <span>StoryFrame AI</span>
        </Link>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          aria-label="Close sidebar"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Quick Finder Trigger */}
      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={() => {
            setDrawerOpen(false);
            setFinderOpen(true);
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-600 transition-colors"
        >
          <span className="inline-flex items-center gap-2 truncate">
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span>Search...</span>
          </span>
          <span className="font-mono-num text-[10px] text-slate-400 shrink-0">Ctrl K</span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Studio navigation">
        {navGroups.map((group) => (
          <div key={group.label}>
            <div className="px-2.5 mb-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isNavItemActive(item);
                return (
                  <Link
                    key={item.label}
                    to={item.to}
                    onClick={() => setDrawerOpen(false)}
                    className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-slate-200 dark:border-[#242B3D] space-y-2.5">
        <AdSlot compact />
        <button
          type="button"
          onClick={handleSignOut}
          className="w-full flex items-center gap-2 px-2.5 py-2 text-[13px] font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232] transition-colors"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[var(--sf-canvas)] text-[var(--sf-text)]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 max-w-[85vw] h-full">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close overlay"
            onClick={() => setDrawerOpen(false)}
            className="flex-1 bg-slate-950/60"
          />
        </div>
      )}

      {/* Main Studio Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {adminConfig?.announcementEnabled && adminConfig.announcement && (
          <div className="bg-indigo-600 text-white text-xs text-center px-4 py-1.5 font-medium">
            {adminConfig.announcement}
          </div>
        )}

        {user && !user.emailVerified && (
          <div className="bg-amber-500/10 border-b border-amber-500/25 px-4 py-2 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              Verify your email ({user.email}) to activate cloud sync. Drafts remain saved locally in the meantime.
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleResendVerification}
                className="underline font-medium whitespace-nowrap"
              >
                Resend verification
              </button>
              <button
                type="button"
                onClick={() => void refreshUserSession()}
                className="px-2.5 py-1 rounded-md border border-amber-500/30 hover:bg-amber-500/20 font-medium whitespace-nowrap"
              >
                I verified
              </button>
            </div>
          </div>
        )}

        <LocalDraftUploadBanner />

        {/* Single-Row Top Studio Bar */}
        <header className="h-14 sticky top-0 z-30 border-b border-slate-200 dark:border-[#242B3D] bg-white/95 dark:bg-[#0B0F19]/95 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open studio navigation"
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 min-h-[40px] min-w-[40px] flex items-center justify-center"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex items-center gap-2 text-sm">
              <span className="text-slate-500 dark:text-slate-400 hidden sm:inline truncate">
                {title}
              </span>
              {headerProject && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden sm:inline">
                    /
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-white truncate max-w-[200px] sm:max-w-[320px]">
                    {headerProject.title}
                  </span>
                </>
              )}
              {!headerProject && (
                <span className="font-semibold text-slate-900 dark:text-white sm:hidden truncate">
                  {title}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFinderOpen(true)}
              aria-label="Quick search"
              className="md:hidden p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
            >
              <Search className="w-4 h-4" />
            </button>

            {headerProject && (
              <>
                <div className="hidden sm:flex items-center">
                  <ProjectSyncStatusInline
                    projectId={headerProject.id}
                    onOpenConflict={setConflictProjectId}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setVersionsProject(headerProject)}
                  title="Snapshot History & Restore"
                  aria-label="Snapshot History & Restore"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] whitespace-nowrap"
                >
                  <History className="w-3.5 h-3.5" />
                  <span className="hidden md:inline font-mono-num">v{headerProject.version || 1}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void saveNow('Manual snapshot', headerProject.id).catch(() => {})}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Save</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232] transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <Link
              to="/app/profile"
              className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] text-xs font-medium max-w-[150px]"
            >
              <span className="w-6 h-6 rounded-md bg-indigo-600 text-white flex items-center justify-center text-[11px] font-semibold shrink-0">
                {(profile?.displayName || user?.email || 'C').charAt(0).toUpperCase()}
              </span>
              <span className="truncate hidden sm:inline text-slate-700 dark:text-slate-200">
                {profile?.displayName || user?.email?.split('@')[0] || 'Creator'}
              </span>
            </Link>
          </div>
        </header>

        {/* Video-only Workflow Bar */}
        {showVideoWorkflowBar && <WorkflowBar activeProject={activeVideoProject} />}

        {/* Main Workspace Canvas */}
        <div className="flex-1 flex min-w-0">
          <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
            {children}
          </main>
          {rightPanel && (
            <aside className="hidden xl:block w-80 shrink-0 border-l border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5">
              {rightPanel}
            </aside>
          )}
        </div>
      </div>

      <CommandFinderModal open={finderOpen} onClose={() => setFinderOpen(false)} />
      <ConflictResolutionModal
        projectId={conflictProjectId}
        onClose={() => setConflictProjectId(null)}
      />
      <ProjectVersionsModal
        project={versionsProject}
        onClose={() => setVersionsProject(null)}
      />
    </div>
  );
}
