import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Flag,
  FolderKanban,
  HardDrive,
  History,
  KeyRound,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import {
  ConflictResolutionModal,
  ProjectSyncStatusInline,
  ProjectVersionsModal,
} from '../../components/ProjectSyncControls';
import { formatResetLabel } from '../../components/QuotaMeterBar';
import { useAuth } from '../../context/AuthContext';
import { useProjects } from '../../context/ProjectContext';
import { useTheme } from '../../context/ThemeContext';
import { useToast } from '../../context/ToastContext';
import { STARTER_TEMPLATES, TEMPLATE_CATEGORIES, type StoryTemplate } from '../../data/templatesAndExamples';
import { apiRequest } from '../../lib/apiClient';
import { exportStoryAsDocx, exportStoryAsPdf, exportStoryAsTxt } from '../../lib/exporters';
import { deleteMediaAsset, listAllMediaAssets, type StoredMediaAsset } from '../../lib/mediaDb';
import { submitModerationReport, submitUserFeedback } from '../../lib/projectService';
import {
  classifyProjectDomain,
  getWorkspaceRouteForDomain,
  type WorkspaceDomain,
} from '../../lib/workspaceDomains';
import type {
  ModelCapability,
  ProviderId,
  ProviderMetadata,
  QuotaSnapshot,
  StoryProject,
  VaultPublicStatus,
} from '../../types/storyframe';

export function MyProjectsPage() {
  const {
    projects,
    loadingProjects,
    loadingMoreProjects,
    hasMoreProjects,
    loadMoreProjects,
    setActiveProjectForDomain,
    createEmptyWorkspaceProject,
    duplicateProject,
    renameProject,
    removeProject,
  } = useProjects();
  const { confirm, notify } = useToast();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [filterDomain, setFilterDomain] = useState<'all' | WorkspaceDomain>('all');
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'words'>('recent');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [newDomain, setNewDomain] = useState<WorkspaceDomain>('video');
  const [localMedia, setLocalMedia] = useState<StoredMediaAsset[]>([]);
  const [conflictProjectId, setConflictProjectId] = useState<string | null>(null);
  const [versionsProject, setVersionsProject] = useState<StoryProject | null>(null);

  const loadLocalMedia = async () => {
    try {
      const assets = await listAllMediaAssets();
      setLocalMedia(assets);
    } catch {
      // IndexedDB unavailable
    }
  };

  useEffect(() => {
    void loadLocalMedia();
  }, []);

  const filtered = projects
    .filter((p) => {
      const domain = classifyProjectDomain(p);
      const matchDomain = filterDomain === 'all' || domain === filterDomain;
      const q = search.trim().toLowerCase();
      const matchSearch =
        !q || p.title.toLowerCase().includes(q) || (p.summary || '').toLowerCase().includes(q);
      return matchDomain && matchSearch;
    })
    .sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'words') return (b.wordCount || 0) - (a.wordCount || 0);
      return 0;
    });

  const handleOpen = (proj: StoryProject) => {
    const domain = classifyProjectDomain(proj);
    setActiveProjectForDomain(domain, proj);
    navigate(getWorkspaceRouteForDomain(domain));
  };

  const handleDelete = async (proj: StoryProject) => {
    const ok = await confirm({
      title: 'Delete project?',
      message: `"${proj.title}" and its saved scenes, chapters, and local media will be permanently removed from your account.`,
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

  const handleDeleteMedia = async (asset: StoredMediaAsset) => {
    const ok = await confirm({
      title: 'Remove cached media file?',
      message: `"${asset.name}" will be deleted from this browser's IndexedDB media store.`,
      confirmLabel: 'Delete File',
      destructive: true,
    });
    if (ok) {
      await deleteMediaAsset(asset.id);
      await loadLocalMedia();
      notify('Local media asset removed.', 'info');
    }
  };

  return (
    <StudioLayout title="My Projects">
      <div className="space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">My Projects</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Manage all stories, documents, comics, storyboards, and studio exports in one library.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value as WorkspaceDomain)}
              aria-label="New workspace project type"
              className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
            >
              <option value="video">Video Project</option>
              <option value="book">Book Project</option>
              <option value="music">Music Track</option>
            </select>
            <button
              type="button"
              onClick={async () => {
                const label = newDomain.charAt(0).toUpperCase() + newDomain.slice(1);
                const created = await createEmptyWorkspaceProject(newDomain, `New ${label}`);
                handleOpen(created);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Project
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search titles or summaries..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
            />
          </div>
          <select
            value={filterDomain}
            onChange={(e) => setFilterDomain(e.target.value as 'all' | WorkspaceDomain)}
            aria-label="Filter workspace"
            className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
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
            className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
          >
            <option value="recent">Sort: Last Updated</option>
            <option value="title">Sort: Title A–Z</option>
            <option value="words">Sort: Longest Draft</option>
          </select>
        </div>

        {loadingProjects ? (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-44 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-10 text-center">
            <FolderKanban className="w-8 h-8 text-slate-400 mx-auto" />
            <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
              {projects.length === 0 ? 'Your project library is empty' : 'No matching projects found'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Start by generating a story, uploading a document, or picking a starter template.
            </p>
            <div className="mt-5 flex justify-center gap-3">
              <Link to="/app/create" className="px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white">
                Create Story
              </Link>
              <Link to="/app/templates" className="px-4 py-2 text-sm font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D]">
                Browse Templates
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((proj) => (
              <div
                key={proj.id}
                className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num truncate">
                      {classifyProjectDomain(proj)} · {proj.wordCount} words · {proj.sceneCount}{' '}
                      {classifyProjectDomain(proj) === 'book' ? 'ch' : 'scenes'} · v{proj.version}
                    </div>
                    <ProjectSyncStatusInline
                      projectId={proj.id}
                      onOpenConflict={setConflictProjectId}
                    />
                  </div>
                  {renamingId === proj.id ? (
                    <div className="mt-2 flex gap-2">
                      <input
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter') {
                            try {
                              await renameProject(proj.id, renameValue);
                              setRenamingId(null);
                            } catch {
                              // Keep input open on error
                            }
                          }
                        }}
                        className="flex-1 px-2.5 py-1 text-sm rounded border border-indigo-500 bg-slate-50 dark:bg-[#0B0F19]"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await renameProject(proj.id, renameValue);
                            setRenamingId(null);
                          } catch {
                            // Keep input open on error
                          }
                        }}
                        className="px-2.5 py-1 text-xs rounded bg-indigo-600 text-white"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white truncate">
                      {proj.title}
                    </h3>
                  )}
                  <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                    {proj.summary || 'No summary added.'}
                  </p>
                </div>

                <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-[#242B3D]">
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => exportStoryAsTxt(proj)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                    >
                      <Download className="w-3 h-3" /> TXT
                    </button>
                    <button
                      type="button"
                      onClick={() => void exportStoryAsPdf(proj)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                    >
                      <Download className="w-3 h-3" /> PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void exportStoryAsDocx(proj)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                    >
                      <Download className="w-3 h-3" /> DOCX
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => handleOpen(proj)}
                      className="text-xs font-semibold text-blue-600 dark:text-cyan-400 hover:underline"
                    >
                      Open in Studio
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setVersionsProject(proj)}
                        aria-label="Snapshot history"
                        title="Snapshot history"
                        className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                      >
                        <History className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(proj.id);
                          setRenameValue(proj.title);
                        }}
                        aria-label="Rename"
                        className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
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
                        aria-label="Duplicate"
                        className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(proj)}
                        aria-label="Delete"
                        className="p-1.5 rounded text-slate-500 hover:text-rose-500 hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {hasMoreProjects && (
          <div className="flex justify-center">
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

        {/* IndexedDB Local Media Cache Inspector */}
        <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <HardDrive className="w-4 h-4 text-indigo-500" />
              <span>Local Browser Media Library ({localMedia.length} assets)</span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="text-slate-500">Stored locally in IndexedDB</span>
              <Link
                to="/app/media"
                className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
              >
                Open Media Library
              </Link>
            </div>
          </div>
          {localMedia.length === 0 ? (
            <p className="text-xs text-slate-500">
              No local artwork, narration WAV files, or music tracks cached yet.
            </p>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto">
              {localMedia.map((asset) => (
                <div
                  key={asset.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 dark:text-slate-100 truncate">{asset.name}</div>
                    <div className="text-[11px] text-slate-500 font-mono-num">
                      {asset.kind} · {asset.mimeType}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteMedia(asset)}
                    aria-label={`Delete ${asset.name}`}
                    className="p-1 text-slate-400 hover:text-rose-500 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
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

export function TemplatesPage() {
  const { createAndSelectProject } = useProjects();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [category, setCategory] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [creatingId, setCreatingId] = useState<string | null>(null);

  const filtered = STARTER_TEMPLATES.filter((t) => {
    const matchCat = category === 'All' || t.category === category;
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.summary.toLowerCase().includes(q) ||
      t.category.toLowerCase().includes(q);
    return matchCat && matchSearch;
  });

  const handleUseTemplate = async (tpl: StoryTemplate) => {
    setCreatingId(tpl.id);
    try {
      await createAndSelectProject({
        title: tpl.title,
        type: tpl.type,
        summary: tpl.summary,
        style: tpl.style,
        tone: tpl.tone,
        audience: tpl.audience,
        language: 'English',
        storyBody: tpl.storyBody,
        scenes: tpl.scenes,
        characters: [],
        comicPages: [],
      });
      notify(`Template "${tpl.title}" copied to your workspace.`, 'success');
      if (tpl.type === 'storyboard') navigate('/app/video/scenes');
      else if (tpl.type === 'comic') navigate('/app/book');
      else navigate('/app/video/edit');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create from template.', 'error');
    } finally {
      setCreatingId(null);
    }
  };

  return (
    <StudioLayout title="Templates">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Starter Templates</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Start with an editable story, educational explainer, comic script, or documentary structure.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
            />
          </div>
        </div>

        {/* Interactive Segmented Category Filter */}
        <div className="flex flex-wrap gap-1.5">
          {TEMPLATE_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                category === cat
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {filtered.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="text-xs text-cyan-600 dark:text-cyan-400 font-medium">
                  {tpl.category} · {tpl.type} · {tpl.audience}
                </div>
                <h2 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">
                  {tpl.title}
                </h2>
                <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {tpl.summary}
                </p>
                <div className="mt-3 p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F19] border border-slate-200 dark:border-[#242B3D] text-xs text-slate-600 dark:text-slate-300 line-clamp-3">
                  {tpl.storyBody}
                </div>
              </div>

              <button
                type="button"
                disabled={creatingId === tpl.id}
                onClick={() => void handleUseTemplate(tpl)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {creatingId === tpl.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LayoutGrid className="w-3.5 h-3.5" />}
                <span>Use Starter Template</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </StudioLayout>
  );
}

export function ApiKeyVaultPage() {
  const { user } = useAuth();
  const { confirm, notify } = useToast();

  const [providers, setProviders] = useState<ProviderMetadata[]>([]);
  const [models, setModels] = useState<ModelCapability[]>([]);
  const [statuses, setStatuses] = useState<VaultPublicStatus[]>([]);
  const [usageSnapshots, setUsageSnapshots] = useState<QuotaSnapshot[]>([]);
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  const [accountIds, setAccountIds] = useState<Record<string, string>>({});
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refreshVault = async () => {
    setRefreshing(true);
    try {
      const [reg, st, usage] = await Promise.all([
        apiRequest<{ providers: ProviderMetadata[]; models: ModelCapability[] }>('/api/providers/registry', {
          requireAuthToken: false,
        }),
        user
          ? apiRequest<{ statuses: VaultPublicStatus[] }>('/api/vault/status').catch(() => ({
              statuses: [] as VaultPublicStatus[],
            }))
          : Promise.resolve({ statuses: [] as VaultPublicStatus[] }),
        user
          ? apiRequest<{ snapshots: QuotaSnapshot[] }>('/api/providers/usage').catch(() => ({
              snapshots: [] as QuotaSnapshot[],
            }))
          : Promise.resolve({ snapshots: [] as QuotaSnapshot[] }),
      ]);
      setProviders(reg.providers);
      setModels(reg.models);
      setStatuses(st.statuses);
      setUsageSnapshots(usage.snapshots);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void refreshVault().catch(() => {});
  }, [user]);

  const handleSave = async (provider: ProviderId) => {
    const apiKey = (keyInputs[provider] || '').trim();
    if (apiKey.length < 8) {
      notify('Enter a valid API key (minimum 8 characters).', 'error');
      return;
    }
    setBusyProvider(provider);
    try {
      const res = await apiRequest<{ status: VaultPublicStatus }>('/api/vault/save', {
        method: 'POST',
        body: {
          provider,
          apiKey,
          accountId: accountIds[provider]?.trim() || undefined,
        },
      });
      setStatuses((prev) => {
        const exists = prev.some((s) => s.provider === provider);
        return exists ? prev.map((s) => (s.provider === provider ? res.status : s)) : [...prev, res.status];
      });
      setKeyInputs((prev) => ({ ...prev, [provider]: '' }));
      notify('API key encrypted on server. Click Test to verify it.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save API key.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleTest = async (provider: ProviderId) => {
    setBusyProvider(provider);
    try {
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        status: VaultPublicStatus;
        quota?: QuotaSnapshot;
      }>('/api/vault/test', {
        method: 'POST',
        body: { provider },
      });
      setStatuses((prev) => {
        const exists = prev.some((s) => s.provider === provider);
        return exists ? prev.map((s) => (s.provider === provider ? res.status : s)) : [...prev, res.status];
      });
      if (res.quota) {
        setUsageSnapshots((prev) => {
          const exists = prev.some((u) => u.provider === res.quota!.provider);
          return exists
            ? prev.map((u) => (u.provider === res.quota!.provider ? res.quota! : u))
            : [...prev, res.quota!];
        });
      }
      notify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Connection test failed.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleDelete = async (provider: ProviderId, name: string) => {
    const ok = await confirm({
      title: `Remove ${name} API key?`,
      message: `Your encrypted ${name} credential will be erased from the server vault immediately.`,
      confirmLabel: 'Delete Key',
      destructive: true,
    });
    if (!ok) return;
    setBusyProvider(provider);
    try {
      const res = await apiRequest<{ statuses: VaultPublicStatus[] }>(`/api/vault/${provider}`, {
        method: 'DELETE',
      });
      setStatuses(res.statuses);
      notify(`${name} key removed.`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to remove key.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  const scrollToCard = (providerId: ProviderId) => {
    document.getElementById(`vault-card-${providerId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const verifiedCount = statuses.filter((s) => s.verified).length;

  return (
    <StudioLayout title="API Key Vault">
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
              BYOK API Key Vault & Free-Tier Quotas
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300 max-w-3xl">
              AI Horde is enabled by default for free image generation with no API key required (up to 20 free anonymous images per day). Optionally connect your own free-tier API key from {providers.length || 12} supported providers below.
            </p>
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-3 py-2 max-w-3xl">
              Security notice: BYOK keys are encrypted with AES-256-GCM in server memory only and are never written to Firestore or browser storage. Saved keys reset when the server restarts.
            </p>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshVault()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] hover:bg-slate-100 dark:hover:bg-[#1C2232] whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh Usage</span>
          </button>
        </div>

        {/* Dedicated Usage & Rate Limits Table */}
        <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Provider Usage & Free Limit Tracker
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Shows live rate-limit headers where providers return them (Groq, OpenRouter, Mistral, GitHub Models) paired with tracked app-side usage meters.
              </p>
            </div>
            <div className="text-xs font-mono-num text-slate-600 dark:text-slate-300 whitespace-nowrap">
              {verifiedCount} BYOK keys verified · AI Horde free default active
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[780px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#242B3D] text-slate-500">
                  <th className="py-2.5 pr-4 font-medium">Provider</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Listed Free Limit</th>
                  <th className="py-2.5 pr-4 font-medium w-56">Completed / Quota</th>
                  <th className="py-2.5 pr-4 font-medium">Source</th>
                  <th className="py-2.5 pr-4 font-medium">Reset</th>
                  <th className="py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#242B3D]">
                {providers.map((prov) => {
                  const st = statuses.find((s) => s.provider === prov.id);
                  const snap = usageSnapshots.find((u) => u.provider === prov.id);
                  const pct = snap?.percentUsed ?? null;
                  const cooling = Boolean(snap?.cooldownUntil && Date.parse(snap.cooldownUntil) > Date.now());
                  const exhausted = cooling || (pct !== null && pct >= 100);
                  const approaching = !exhausted && pct !== null && pct >= 75;
                  const barCls = exhausted
                    ? 'bg-rose-500'
                    : approaching
                      ? 'bg-amber-500'
                      : 'bg-emerald-500';
                  const stateLabel = exhausted
                    ? cooling
                      ? 'Cooldown'
                      : 'Limit reached'
                    : approaching
                      ? 'Approaching'
                      : 'Nominal';
                  const stateCls = exhausted
                    ? 'text-rose-600 dark:text-rose-400'
                    : approaching
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400';

                  return (
                    <tr key={prov.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1C2232]/50">
                      <td className="py-3 pr-4">
                        <div className="font-semibold text-slate-900 dark:text-white">{prov.name}</div>
                        <div className="text-[11px] text-slate-500">{prov.categoryLabels[0]}</div>
                      </td>
                      <td className="py-3 pr-4 whitespace-nowrap">
                        {st?.verified ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            Verified · ••{st.last4}
                          </span>
                        ) : prov.id === 'aihorde' ? (
                          <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                            Free default (no key)
                          </span>
                        ) : prov.id === 'gemini' ? (
                          <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                            Server default
                          </span>
                        ) : prov.optionalKey ? (
                          <span className="text-slate-600 dark:text-slate-300">Optional key</span>
                        ) : st?.configured ? (
                          <span className="text-amber-600 dark:text-amber-400">Needs test</span>
                        ) : (
                          <span className="text-slate-500">Not connected</span>
                        )}
                      </td>
                      <td className="py-3 pr-4 font-mono-num text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {prov.limitSpec.summary}
                      </td>
                      <td className="py-3 pr-4">
                        {snap ? (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2 font-mono-num text-[11px]">
                              <span className="text-slate-800 dark:text-slate-100">
                                {snap.limit !== null
                                  ? `${snap.used.toLocaleString()} / ${snap.limit.toLocaleString()} ${snap.unit}`
                                  : `${snap.used.toLocaleString()} ${snap.unit}`}
                              </span>
                              <span className={`font-medium ${stateCls}`}>
                                {pct !== null ? `${pct.toFixed(pct < 10 ? 1 : 0)}%` : stateLabel}
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-[#242B3D] overflow-hidden">
                              {pct !== null ? (
                                <div
                                  className={`h-full rounded-full ${barCls}`}
                                  style={{ width: `${Math.max(pct > 0 ? 2 : 0, Math.min(100, pct))}%` }}
                                />
                              ) : (
                                <div
                                  className={`h-full rounded-full ${
                                    cooling ? 'bg-rose-500 w-full' : snap.used > 0 ? 'bg-cyan-500 w-1/4' : 'w-0'
                                  }`}
                                />
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 font-mono-num">0 used</span>
                        )}
                      </td>
                      <td className="py-3 pr-4 whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {snap?.source === 'live_header' ? 'Live header' : 'Tracked in app'}
                      </td>
                      <td className="py-3 pr-4 font-mono-num text-slate-500 whitespace-nowrap">
                        {cooling
                          ? formatResetLabel(snap?.cooldownUntil || null)?.replace('resets ', 'retry ') || 'Soon'
                          : formatResetLabel(snap?.resetAt || null) || '—'}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => scrollToCard(prov.id)}
                          className="text-xs font-medium text-blue-600 dark:text-cyan-400 hover:underline"
                        >
                          {st?.configured ? 'Manage' : 'Connect'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Note: Exact remaining quotas across external apps only appear when a provider returns HTTP rate-limit headers. For providers without quota headers (such as Cloudflare neuron estimates, Cohere trial calls, NVIDIA NIM, Z.AI, and Pollinations), StoryFrame AI tracks usage recorded through this workspace.
          </p>
        </div>

        {/* All Provider Connection Cards */}
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
          {providers.map((prov) => {
            const st = statuses.find((s) => s.provider === prov.id);
            const busy = busyProvider === prov.id;
            return (
              <div
                id={`vault-card-${prov.id}`}
                key={prov.id}
                className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col justify-between gap-4 scroll-mt-24"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-white">{prov.name}</h2>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {prov.limitSpec.summary} · {prov.categoryLabels.join(', ')}
                      </div>
                    </div>
                    <a
                      href={prov.keyPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-cyan-400 hover:underline shrink-0"
                    >
                      Key <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F19] border border-slate-200 dark:border-[#242B3D] text-xs space-y-1">
                    <div className="font-medium text-slate-800 dark:text-slate-200">
                      Status:{' '}
                      {st?.verified ? (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Verified (••{st.last4})
                        </span>
                      ) : st?.configured ? (
                        <span className="text-amber-600 dark:text-amber-400">
                          Saved (••{st.last4}) — Test required
                        </span>
                      ) : prov.id === 'aihorde' ? (
                        <span className="text-indigo-600 dark:text-indigo-400">Free default active (optional key for faster queue)</span>
                      ) : prov.id === 'gemini' ? (
                        <span className="text-indigo-600 dark:text-indigo-400">Server default active</span>
                      ) : prov.optionalKey ? (
                        <span className="text-slate-500">Optional key</span>
                      ) : (
                        <span className="text-slate-500">Not Configured</span>
                      )}
                    </div>
                    {st?.verifiedAt && (
                      <div className="text-[11px] text-slate-500 font-mono-num">
                        Verified: {new Date(st.verifiedAt).toLocaleString()}
                      </div>
                    )}
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                      {prov.freeTierSummary}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                      <span className="text-slate-500">{prov.billingNotice}</span>
                      <a
                        href={prov.docsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 dark:text-cyan-400 hover:underline shrink-0"
                      >
                        Docs
                      </a>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        {st?.configured ? 'Replace API Key' : 'API Key'}
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        value={keyInputs[prov.id] || ''}
                        onChange={(e) => setKeyInputs((prev) => ({ ...prev, [prov.id]: e.target.value }))}
                        placeholder={prov.keyPlaceholder}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                    {prov.requiresAccountId && (
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Cloudflare Account ID
                        </label>
                        <input
                          type="text"
                          autoComplete="off"
                          value={accountIds[prov.id] || ''}
                          onChange={(e) => setAccountIds((prev) => ({ ...prev, [prov.id]: e.target.value }))}
                          placeholder={
                            st?.hasAccountId
                              ? 'Account ID stored (enter to replace)'
                              : '32-char Cloudflare Account ID'
                          }
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSave(prov.id)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Save Key
                  </button>
                  <button
                    type="button"
                    disabled={busy || !st?.configured}
                    onClick={() => void handleTest(prov.id)}
                    className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-40"
                  >
                    {busy ? 'Testing...' : 'Test'}
                  </button>
                  {st?.configured && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(prov.id, prov.name)}
                      aria-label={`Delete ${prov.name} key`}
                      className="p-2 text-rose-500 rounded-lg border border-rose-500/30 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Dynamic Model Capabilities Reference Table */}
        <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 overflow-x-auto">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white mb-4">
            Complete Provider & Model Capability Registry ({models.length} models)
          </h2>
          <table className="w-full text-left text-xs min-w-[700px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#242B3D] text-slate-500">
                <th className="py-2 pr-4 font-medium">Model</th>
                <th className="py-2 pr-4 font-medium">Provider</th>
                <th className="py-2 pr-4 font-medium">Task</th>
                <th className="py-2 pr-4 font-medium">Access</th>
                <th className="py-2 pr-4 font-medium">Tier / Billing Note</th>
                <th className="py-2 font-medium">Verified</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#242B3D]">
              {models.map((m) => (
                <tr key={`${m.provider}::${m.task}::${m.id}`}>
                  <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-white">{m.label}</td>
                  <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300">{m.providerName}</td>
                  <td className="py-2.5 pr-4 font-mono-num text-slate-500">{m.task}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    {m.requiresUserKey
                      ? 'BYOK Key'
                      : m.optionalKey
                        ? 'Optional Key'
                        : 'Server Default + BYOK'}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300">{m.billingNote}</td>
                  <td className="py-2.5 font-mono-num text-slate-500 whitespace-nowrap">{m.lastVerified}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </StudioLayout>
  );
}

export function SettingsPage() {
  const { profile, updateAccountProfile } = useAuth();
  const { theme, setTheme } = useTheme();
  const { notify } = useToast();

  const [defaultLanguage, setDefaultLanguage] = useState(profile?.defaultLanguage || 'English');
  const [defaultAudience, setDefaultAudience] = useState(profile?.defaultAudience || 'General');
  const [saving, setSaving] = useState(false);

  // Keep form synced once Firestore profile loads asynchronously
  useEffect(() => {
    if (profile?.defaultLanguage) setDefaultLanguage(profile.defaultLanguage);
    if (profile?.defaultAudience) setDefaultAudience(profile.defaultAudience);
  }, [profile?.defaultLanguage, profile?.defaultAudience]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateAccountProfile({
        theme,
        defaultLanguage,
        defaultAudience,
      });
      notify('Studio preferences saved.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <StudioLayout title="Settings">
      <div className="max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Workspace Settings</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Configure your appearance theme and default story generation preferences.
          </p>
        </div>

        <form
          onSubmit={handleSave}
          className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-5"
        >
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
              Studio Color Theme
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`p-3 rounded-xl border text-left text-sm font-medium ${
                  theme === 'dark'
                    ? 'border-indigo-500 bg-indigo-500/10 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300'
                }`}
              >
                Clean Studio Dark
              </button>
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`p-3 rounded-xl border text-left text-sm font-medium ${
                  theme === 'light'
                    ? 'border-indigo-500 bg-indigo-500/10 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300'
                }`}
              >
                Clean Studio Light
              </button>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Default Output Language
              </label>
              <select
                value={defaultLanguage}
                onChange={(e) => setDefaultLanguage(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              >
                <option>English</option>
                <option>Spanish</option>
                <option>French</option>
                <option>German</option>
                <option>Hindi</option>
                <option>Tamil</option>
                <option>Japanese</option>
                <option>Portuguese</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Default Target Audience
              </label>
              <select
                value={defaultAudience}
                onChange={(e) => setDefaultAudience(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              >
                <option>General</option>
                <option>Children (Ages 5–8)</option>
                <option>Middle Grade</option>
                <option>Young Adult</option>
                <option>Students & Educators</option>
                <option>Business / Executive</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Preferences'}
          </button>
        </form>
      </div>
    </StudioLayout>
  );
}

export function AccountProfilePage() {
  const {
    user,
    profile,
    isAdmin,
    updateAccountProfile,
    resendVerificationEmail,
    refreshUserSession,
    reauthenticateWithGoogle,
    resetPassword,
    logout,
    deleteAccount,
  } = useAuth();
  const { confirm, notify } = useToast();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState(profile?.displayName || user?.displayName || '');
  const [photoURL, setPhotoURL] = useState(profile?.photoURL || user?.photoURL || '');
  const [saving, setSaving] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [reauthMode, setReauthMode] = useState<'none' | 'password' | 'popup'>('none');
  const [reauthPassword, setReauthPassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(profile?.displayName || user?.displayName || '');
    setPhotoURL(profile?.photoURL || user?.photoURL || '');
  }, [profile, user]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateAccountProfile({ displayName, photoURL });
      notify('Account profile updated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Profile update failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const executeAccountDeletion = async (password?: string) => {
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      const report = await deleteAccount(password ? { password } : undefined);
      setReauthMode('none');
      setReauthPassword('');
      notify(
        `Account deleted (${report.cloudDeletedProjects} cloud project${report.cloudDeletedProjects === 1 ? '' : 's'}, ${report.vaultWipedCount} BYOK key${report.vaultWipedCount === 1 ? '' : 's'}, ${report.localDeletedDrafts + report.localDeletedMedia} local items removed).`,
        'info',
      );
      navigate('/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Account deletion failed.';
      if (msg === 'REAUTH_PASSWORD_REQUIRED') {
        setReauthMode('password');
        setDeleteError('Please enter your password to confirm your recent login before deleting.');
      } else if (msg === 'REAUTH_POPUP_REQUIRED') {
        setReauthMode('popup');
        setDeleteError('Please re-verify with Google sign-in before deleting your account.');
      } else {
        setDeleteError(msg);
        notify(msg, 'error');
      }
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleDeleteAccount = async () => {
    const ok = await confirm({
      title: 'Permanently delete your account?',
      message:
        'This removes your Firebase login, all cloud projects & chapters, encrypted BYOK vault keys, and browser drafts on this account. Cannot be undone.',
      confirmLabel: 'Delete My Account',
      destructive: true,
    });
    if (!ok) return;
    await executeAccountDeletion();
  };

  return (
    <StudioLayout title="Account Profile">
      <div className="max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Account Profile</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Manage your creator identity, verification status, password recovery, and account removal.
          </p>
        </div>

        <form
          onSubmit={handleSaveProfile}
          className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4"
        >
          <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#242B3D]">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">{user?.email}</div>
              <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-2">
                {user?.emailVerified ? (
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Email Verified
                  </span>
                ) : (
                  <span>Email Pending Verification</span>
                )}
                {isAdmin && <span>· Administrator Role</span>}
              </div>
            </div>
            {!user?.emailVerified && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await resendVerificationEmail();
                    notify('Verification email sent.', 'success');
                  }}
                  className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D]"
                >
                  Resend
                </button>
                <button
                  type="button"
                  onClick={() => void refreshUserSession()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg bg-indigo-600 text-white"
                >
                  <RefreshCw className="w-3 h-3" /> Check
                </button>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Display Name
            </label>
            <input
              required
              minLength={2}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Avatar URL (optional)
            </label>
            <input
              type="url"
              value={photoURL}
              onChange={(e) => setPhotoURL(e.target.value)}
              placeholder="https://..."
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <UserCheck className="w-4 h-4" />
              {saving ? 'Saving...' : 'Update Profile'}
            </button>

            {user?.email && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await resetPassword(user.email!);
                    notify('Password reset email sent.', 'success');
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Could not send reset email.', 'error');
                  }
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
              >
                Send Password Reset Email
              </button>
            )}

            <button
              type="button"
              onClick={async () => {
                await logout();
                navigate('/');
              }}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
            >
              Sign Out
            </button>
          </div>
        </form>

        {/* Danger Zone */}
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-rose-700 dark:text-rose-300">Delete Account</h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                Permanently erase your login, all cloud projects & chapters, local drafts, and stored BYOK vault credentials.
              </p>
            </div>
            <button
              type="button"
              disabled={deletingAccount}
              onClick={() => void handleDeleteAccount()}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-500 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {deletingAccount ? 'Deleting...' : 'Delete Account'}
            </button>
          </div>

          {deleteError && (
            <div className="text-xs text-rose-700 dark:text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <span>{deleteError}</span>
              {reauthMode === 'none' && (
                <button
                  type="button"
                  disabled={deletingAccount}
                  onClick={() => void executeAccountDeletion(reauthPassword || undefined)}
                  className="font-semibold underline"
                >
                  Retry deletion
                </button>
              )}
            </div>
          )}

          {reauthMode === 'password' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (reauthPassword) void executeAccountDeletion(reauthPassword);
              }}
              className="flex flex-col sm:flex-row gap-2 pt-1"
            >
              <input
                type="password"
                required
                value={reauthPassword}
                onChange={(e) => setReauthPassword(e.target.value)}
                placeholder="Confirm your account password"
                className="flex-1 px-3 py-2 text-xs rounded-lg border border-rose-500/30 bg-white dark:bg-[#0B0F19]"
              />
              <button
                type="submit"
                disabled={deletingAccount || !reauthPassword}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
              >
                {deletingAccount ? 'Verifying & Deleting...' : 'Confirm & Delete Account'}
              </button>
            </form>
          )}

          {reauthMode === 'popup' && (
            <div className="pt-1">
              <button
                type="button"
                disabled={deletingAccount}
                onClick={async () => {
                  try {
                    await reauthenticateWithGoogle();
                    await executeAccountDeletion();
                  } catch (err) {
                    setDeleteError(err instanceof Error ? err.message : 'Google verification cancelled.');
                  }
                }}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-50"
              >
                Re-verify with Google & Delete Account
              </button>
            </div>
          )}
        </div>
      </div>
    </StudioLayout>
  );
}

export function HelpFeedbackPage() {
  const { user } = useAuth();
  const { notify } = useToast();

  const [category, setCategory] = useState<'bug' | 'feature' | 'general' | 'licensing'>('feature');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [sendingFeedback, setSendingFeedback] = useState(false);

  const [targetType, setTargetType] = useState<'prompt' | 'output' | 'template' | 'other'>('output');
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [sendingReport, setSendingReport] = useState(false);

  const handleFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!user.emailVerified) {
      notify('Please verify your email address before submitting cloud feedback.', 'error');
      return;
    }
    setSendingFeedback(true);
    try {
      await submitUserFeedback({ authorId: user.uid, category, subject, message });
      setSubject('');
      setMessage('');
      notify('Feedback submitted to the StoryFrame AI team.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to submit feedback.', 'error');
    } finally {
      setSendingFeedback(false);
    }
  };

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!user.emailVerified) {
      notify('Please verify your email address before filing a moderation report.', 'error');
      return;
    }
    setSendingReport(true);
    try {
      await submitModerationReport({ reporterId: user.uid, targetType, reason, details });
      setReason('');
      setDetails('');
      notify('Moderation report submitted for review.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to submit report.', 'error');
    } finally {
      setSendingReport(false);
    }
  };

  return (
    <StudioLayout title="Help & Feedback">
      <div className="space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Help & Feedback</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Send product suggestions, report bugs, ask about team licensing, or flag unsafe AI outputs.
          </p>
        </div>

        <div className="grid lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleFeedback}
            className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <MessageSquare className="w-4 h-4 text-indigo-500" />
              <span>Product Feedback & Support</span>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as typeof category)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              >
                <option value="feature">Feature Request</option>
                <option value="bug">Bug Report</option>
                <option value="general">General Question</option>
                <option value="licensing">School / Business Licensing</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Subject</label>
              <input
                required
                minLength={3}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Details</label>
              <textarea
                required
                minLength={10}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Share steps to reproduce, workflow ideas, or licensing questions..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>

            <button
              type="submit"
              disabled={sendingFeedback}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {sendingFeedback ? 'Submitting...' : 'Submit Feedback'}
            </button>
          </form>

          <form
            onSubmit={handleReport}
            className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Flag className="w-4 h-4 text-amber-500" />
              <span>Content & Safety Report</span>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Target</label>
              <select
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as typeof targetType)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              >
                <option value="output">Generated Output</option>
                <option value="prompt">Prompt Behavior</option>
                <option value="template">Starter Template</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Reason</label>
              <input
                required
                minLength={4}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Describe the safety or policy concern..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Additional Context</label>
              <textarea
                rows={4}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="Optional model name, provider, or context..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>

            <button
              type="submit"
              disabled={sendingReport}
              className="px-4 py-2 text-sm font-semibold rounded-lg border border-slate-300 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50"
            >
              {sendingReport ? 'Submitting...' : 'Submit Safety Report'}
            </button>
          </form>
        </div>

        <div className="flex flex-wrap gap-3 text-xs">
          <Link to="/help" className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]">
            Read Public Help Guides
          </Link>
          <Link to="/faq" className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]">
            View FAQ
          </Link>
          <Link to="/app/vault" className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]">
            Manage API Key Vault
          </Link>
        </div>
      </div>
    </StudioLayout>
  );
}
