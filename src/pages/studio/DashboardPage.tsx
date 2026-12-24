import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Copy,
  Edit3,
  Film,
  History,
  Library,
  Loader2,
  Music,
  PenTool,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import {
  ConflictResolutionModal,
  ProjectSyncStatusInline,
  ProjectVersionsModal,
} from '../../components/ProjectSyncControls';
import { useAuth } from '../../context/AuthContext';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { useProviderData } from '../../hooks/useProviderData';
import {
  classifyProjectDomain,
  getWorkspaceRouteForProject,
  type WorkspaceDomain,
} from '../../lib/workspaceDomains';
import type { StoryProject } from '../../types/storyframe';

export function DashboardPage() {
  const { profile, user } = useAuth();
  const {
    projects,
    videoProjects,
    bookProjects,
    musicProjects,
    loadingProjects,
    loadingMoreProjects,
    hasMoreProjects,
    loadMoreProjects,
    setActiveProjectForDomain,
    duplicateProject,
    renameProject,
    removeProject,
  } = useProjects();
  const { confirm, notify } = useToast();
  const navigate = useNavigate();
  const { vaultStatuses } = useProviderData();

  const [search, setSearch] = useState('');
  const [filterDomain, setFilterDomain] = useState<'all' | WorkspaceDomain>('all');
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'words'>('recent');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [conflictProjectId, setConflictProjectId] = useState<string | null>(null);
  const [versionsProject, setVersionsProject] = useState<StoryProject | null>(null);

  const filtered = projects
    .filter((p) => {
      const domain = classifyProjectDomain(p);
      const matchesDomain = filterDomain === 'all' || domain === filterDomain;
      const matchesSearch =
        !search.trim() ||
        p.title.toLowerCase().includes(search.toLowerCase()) ||
        (p.summary || '').toLowerCase().includes(search.toLowerCase());
      return matchesDomain && matchesSearch;
    })
    .sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'words') return (b.wordCount || 0) - (a.wordCount || 0);
      return 0;
    });

  const handleOpenProject = (proj: StoryProject) => {
    const domain = classifyProjectDomain(proj);
    setActiveProjectForDomain(domain, proj);
    navigate(getWorkspaceRouteForProject(proj));
  };

  const handleDelete = async (proj: StoryProject) => {
    const ok = await confirm({
      title: 'Delete project?',
      message: `"${proj.title}" and its cached media will be permanently removed from your workspace.`,
      confirmLabel: 'Delete Project',
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeProject(proj.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete project.', 'error');
    }
  };

  const startRename = (proj: StoryProject) => {
    setRenamingId(proj.id);
    setRenameValue(proj.title);
  };

  const submitRename = async (projId: string) => {
    if (!renameValue.trim()) {
      setRenamingId(null);
      return;
    }
    try {
      await renameProject(projId, renameValue);
      setRenamingId(null);
    } catch {
      // Rename error is reported cleanly by ProjectContext; keep edit open so user can retry
    }
  };

  const workspaces = [
    {
      label: 'Video',
      to: '/app/video/story',
      icon: Film,
      desc: 'Create a story, edit the script, manage visual scenes, add narration, and export MP4.',
      count: videoProjects.length,
    },
    {
      label: 'Book',
      to: '/app/book',
      icon: BookOpen,
      desc: 'Write your story, design illustrated pages, preview spreads, and export PDF or DOCX.',
      count: bookProjects.length,
    },
    {
      label: 'Music',
      to: '/app/music',
      icon: Music,
      desc: 'Compose music with the built-in synth or upload audio, trim & edit, and download WAV.',
      count: musicProjects.length,
    },
  ];

  const verifiedByokCount = vaultStatuses.filter((v) => v.verified).length;

  return (
    <StudioLayout title="Dashboard">
      <div className="space-y-8">
        {/* Welcome Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
              Welcome back, {profile?.displayName || user?.email?.split('@')[0] || 'Creator'}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Choose a dedicated workspace below — Video, Book, and Music stay completely independent.
            </p>
          </div>
          <Link
            to="/app/video/story"
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>New Video</span>
          </Link>
        </div>

        {/* Three Dedicated Workspaces */}
        <section className="grid md:grid-cols-3 gap-4" aria-label="Creative workspaces">
          {workspaces.map((ws) => {
            const Icon = ws.icon;
            return (
              <Link
                key={ws.label}
                to={ws.to}
                className="group rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 hover:border-indigo-500/60 transition-colors flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="p-2.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                      <Icon className="w-5 h-5" />
                    </div>
                    <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                      {ws.count} {ws.count === 1 ? 'project' : 'projects'}
                    </span>
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                      {ws.label}
                    </h2>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {ws.desc}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                  Open {ws.label} Workspace →
                </span>
              </Link>
            );
          })}
        </section>

        {/* Hairline Summary Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border-y border-slate-200 dark:border-[#242B3D] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-[#242B3D]">
          <div className="py-4 px-2 sm:px-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Video Projects</div>
            <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
              {videoProjects.length}
            </div>
          </div>
          <div className="py-4 px-2 sm:px-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Book Projects</div>
            <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
              {bookProjects.length}
            </div>
          </div>
          <div className="py-4 px-2 sm:px-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Music Tracks</div>
            <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
              {musicProjects.length}
            </div>
          </div>
          <div className="py-4 px-2 sm:px-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Optional BYOK Keys</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
                {verifiedByokCount}
              </span>
              <Link
                to="/app/vault"
                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
              >
                Providers
              </Link>
            </div>
          </div>
        </div>

        {/* Recent Projects */}
        <section className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Your Projects
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search projects..."
                  className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-white"
                />
              </div>
              <select
                value={filterDomain}
                onChange={(e) => setFilterDomain(e.target.value as 'all' | WorkspaceDomain)}
                aria-label="Filter by workspace"
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-white"
              >
                <option value="all">All workspaces</option>
                <option value="video">Video</option>
                <option value="book">Book</option>
                <option value="music">Music</option>
              </select>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'recent' | 'title' | 'words')}
                aria-label="Sort projects"
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-white"
              >
                <option value="recent">Recent</option>
                <option value="title">Title A–Z</option>
                <option value="words">Word count</option>
              </select>
            </div>
          </div>

          {loadingProjects ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-36 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] animate-pulse"
                />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-10 text-center">
              <PenTool className="w-7 h-7 text-slate-400 mx-auto" />
              <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
                {projects.length === 0 ? 'No projects yet' : 'No matching projects'}
              </h3>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                {projects.length === 0
                  ? 'Start a Video, Book, or Music project using the cards above.'
                  : 'Try clearing your search or switching workspace filter.'}
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filtered.map((proj) => {
                const domain = classifyProjectDomain(proj);
                const bookChaptersCount = proj.bookChapters?.length || proj.sceneCount || (proj.comicPages || []).length;
                return (
                  <div
                    key={proj.id}
                    className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num capitalize truncate">
                          {domain} · {domain === 'music' ? 'audio track' : `${proj.wordCount} words`}
                          {domain === 'video' ? ` · ${proj.sceneCount} scenes` : ''}
                          {domain === 'book' ? ` · ${bookChaptersCount} ch` : ''}
                        </div>
                        <ProjectSyncStatusInline
                          projectId={proj.id}
                          onOpenConflict={setConflictProjectId}
                        />
                      </div>
                      {renamingId === proj.id ? (
                        <div className="mt-2 flex items-center gap-2">
                          <input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && void submitRename(proj.id)}
                            autoFocus
                            className="flex-1 px-2.5 py-1 text-sm rounded border border-indigo-500 bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            onClick={() => void submitRename(proj.id)}
                            className="px-2.5 py-1 text-xs font-medium rounded bg-indigo-600 text-white"
                          >
                            Save
                          </button>
                        </div>
                      ) : (
                        <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white line-clamp-1">
                          {proj.title}
                        </h3>
                      )}
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                        {proj.summary || 'No summary added.'}
                      </p>
                    </div>

                    <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-[#242B3D]">
                      <button
                        type="button"
                        onClick={() => handleOpenProject(proj)}
                        className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        Open in {domain.charAt(0).toUpperCase() + domain.slice(1)}
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setVersionsProject(proj)}
                          aria-label="Snapshot history"
                          title="Snapshot history"
                          className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <History className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => startRename(proj)}
                          aria-label="Rename project"
                          className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void duplicateProject(proj).catch((err) =>
                              notify(err instanceof Error ? err.message : 'Duplication failed.', 'error'),
                            )
                          }
                          aria-label="Duplicate project"
                          className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(proj)}
                          aria-label="Delete project"
                          className="p-1.5 rounded-md text-slate-500 hover:text-rose-500 hover:bg-rose-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {hasMoreProjects && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                disabled={loadingMoreProjects}
                onClick={() => void loadMoreProjects()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50"
              >
                {loadingMoreProjects ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>{loadingMoreProjects ? 'Loading more...' : 'Load More Projects'}</span>
              </button>
            </div>
          )}
        </section>

        {/* Quiet Footer Strip */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-2.5">
            <Library className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>
              AI Horde (free images, 20/day), Free Neural TTS (narration), and the built-in Music Synth require zero API keys.
            </span>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <Link to="/app/media" className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap">
              Media Library
            </Link>
            <Link to="/app/vault" className="font-medium text-slate-700 dark:text-slate-300 hover:underline whitespace-nowrap">
              Provider Settings
            </Link>
          </div>
        </div>
      </div>
      <ConflictResolutionModal
        projectId={conflictProjectId}
        onClose={() => setConflictProjectId(null)}
      />
      <ProjectVersionsModal
        project={versionsProject}
        onClose={() => setVersionsProject(null)}
      />
    </StudioLayout>
  );
}
