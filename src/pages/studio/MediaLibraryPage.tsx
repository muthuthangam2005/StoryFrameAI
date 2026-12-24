import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Download,
  Edit3,
  Film,
  FolderPlus,
  Headphones,
  Image as ImageIcon,
  Library,
  Music,
  Search,
  Trash2,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { useAuth } from '../../context/AuthContext';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import {
  copyMediaAssetToProject,
  deleteMediaAsset,
  FREE_AUDIO_LIBRARY_PROJECT_ID,
  listAllMediaAssets,
  renameMediaAsset,
  type StoredMediaAsset,
} from '../../lib/mediaDb';
import { downloadBlob, sanitizeFilename } from '../../lib/exporters';

type FilterKind = 'all' | 'image' | 'audio' | 'music' | 'video';
const PAGE_SIZE = 18;

export function MediaLibraryPage() {
  const { user } = useAuth();
  const { projects, activeProject } = useProjects();
  const { confirm, notify } = useToast();

  const [assets, setAssets] = useState<StoredMediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const loadAssets = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listAllMediaAssets(user?.uid ?? null);
      setAssets(items);
    } catch {
      notify('Could not load local media library.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify, user?.uid]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [filter, projectFilter, query]);

  const projectNameById = new Map<string, string>();
  projectNameById.set(FREE_AUDIO_LIBRARY_PROJECT_ID, 'Free Audio Library');
  projectNameById.set('__media_library__', 'Standalone Artwork');
  for (const p of projects) {
    projectNameById.set(p.id, p.title);
  }

  const filtered = assets.filter((a) => {
    const matchesKind = filter === 'all' || a.kind === filter;
    const matchesProject = projectFilter === 'all' || a.projectId === projectFilter;
    const q = query.trim().toLowerCase();
    const sourceLabel = (projectNameById.get(a.projectId) || '').toLowerCase();
    const matchesQuery =
      !q || a.name.toLowerCase().includes(q) || sourceLabel.includes(q);
    return matchesKind && matchesProject && matchesQuery;
  });

  const visibleAssets = filtered.slice(0, visibleCount);
  const hasMore = filtered.length > visibleCount;

  const handleDownload = async (asset: StoredMediaAsset) => {
    try {
      const resp = await fetch(asset.dataUrl);
      const blob = await resp.blob();
      const ext =
        asset.mimeType.includes('mp4')
          ? 'mp4'
          : asset.mimeType.includes('mpeg') || asset.mimeType.includes('mp3')
            ? 'mp3'
            : asset.mimeType.includes('wav')
              ? 'wav'
              : asset.mimeType.includes('webp')
                ? 'webp'
                : asset.mimeType.includes('jpeg')
                  ? 'jpg'
                  : 'png';
      downloadBlob(blob, sanitizeFilename(asset.name.replace(/\.[^.]+$/, ''), ext));
    } catch {
      notify('Could not download this media file.', 'error');
    }
  };

  const handleCopyToActive = async (asset: StoredMediaAsset) => {
    if (!activeProject) {
      notify('Select or create a project first to attach this asset.', 'info');
      return;
    }
    try {
      const copied = await copyMediaAssetToProject(asset.id, activeProject.id);
      if (copied) {
        await loadAssets();
        notify(`Copied "${asset.name}" into "${activeProject.title}".`, 'success');
      } else {
        notify('Asset could not be copied.', 'error');
      }
    } catch {
      notify('Failed to copy media asset to the active project.', 'error');
    }
  };

  const handleDelete = async (asset: StoredMediaAsset) => {
    const ok = await confirm({
      title: 'Delete media file?',
      message: `"${asset.name}" will be permanently removed from your local library.`,
      confirmLabel: 'Delete File',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteMediaAsset(asset.id);
      setAssets((prev) => prev.filter((item) => item.id !== asset.id));
      notify('Media file removed.', 'info');
    } catch {
      notify('Could not delete this media file.', 'error');
    }
  };

  const handleSaveRename = async (id: string) => {
    if (renameValue.trim()) {
      try {
        const updated = await renameMediaAsset(id, renameValue.trim());
        if (updated) {
          setAssets((prev) => prev.map((a) => (a.id === id ? updated : a)));
        }
      } catch {
        notify('Could not rename media asset.', 'error');
      }
    }
    setRenamingId(null);
  };

  const counts = {
    all: assets.length,
    image: assets.filter((a) => a.kind === 'image').length,
    audio: assets.filter((a) => a.kind === 'audio').length,
    music: assets.filter((a) => a.kind === 'music').length,
    video: assets.filter((a) => a.kind === 'video').length,
  };

  const filterTabs: Array<{ id: FilterKind; label: string }> = [
    { id: 'all', label: `All (${counts.all})` },
    { id: 'image', label: `Images (${counts.image})` },
    { id: 'audio', label: `Audio (${counts.audio})` },
    { id: 'music', label: `Music (${counts.music})` },
    { id: 'video', label: `Videos (${counts.video})` },
  ];

  return (
    <StudioLayout title="Media Library">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Media Library</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              All images, narration clips, music tracks, and videos saved to your account on this device.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              to="/app/images"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              New Image
            </Link>
            <Link
              to="/app/free-audio"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
            >
              <Headphones className="w-3.5 h-3.5" />
              Free Audio
            </Link>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#141925] border border-slate-200 dark:border-[#242B3D]">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap font-mono-num ${
                  filter === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
            {projects.length > 0 && (
              <select
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                aria-label="Filter media by project"
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100"
              >
                <option value="all">All Projects</option>
                <option value="__media_library__">Standalone Artwork</option>
                <option value={FREE_AUDIO_LIBRARY_PROJECT_ID}>Free Audio Library</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
            <div className="relative w-full md:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search filename or project..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-52 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] animate-pulse"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-12 text-center space-y-3">
            <Library className="w-8 h-8 text-slate-400 mx-auto" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {assets.length === 0 ? 'Your Media Library is empty' : 'No matching media files'}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {assets.length === 0
                ? 'Generate artwork in Image Studio, save clips in Free Audio Generator, or upload frames in Storyboard Studio.'
                : 'Try another filter tab or clear your search query.'}
            </p>
            {assets.length === 0 && (
              <div className="pt-2 flex flex-wrap justify-center gap-3">
                <Link
                  to="/app/images"
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Open Image Studio
                </Link>
                <Link
                  to="/app/free-audio"
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
                >
                  Open Free Audio
                </Link>
              </div>
            )}
          </div>
        ) : (
          <>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {visibleAssets.map((asset) => {
              const sourceLabel = projectNameById.get(asset.projectId) || 'Saved Project';
              return (
                <div
                  key={asset.id}
                  className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] overflow-hidden flex flex-col"
                >
                  {/* Media Preview */}
                  <div className="bg-slate-100 dark:bg-[#0B0F19] flex items-center justify-center min-h-[148px] border-b border-slate-200 dark:border-[#242B3D]">
                    {asset.kind === 'image' ? (
                      <img
                        src={asset.dataUrl}
                        alt={asset.name}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full aspect-video object-cover"
                      />
                    ) : asset.kind === 'video' ? (
                      <video
                        src={asset.dataUrl}
                        controls
                        preload="metadata"
                        className="w-full aspect-video bg-black"
                      />
                    ) : (
                      <div className="w-full p-4 space-y-3 text-center">
                        <div className="w-10 h-10 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
                          {asset.kind === 'music' ? (
                            <Music className="w-5 h-5" />
                          ) : (
                            <Headphones className="w-5 h-5" />
                          )}
                        </div>
                        <audio src={asset.dataUrl} controls preload="metadata" className="w-full h-9" />
                      </div>
                    )}
                  </div>

                  {/* Metadata & Actions */}
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      {renamingId === asset.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && void handleSaveRename(asset.id)}
                            autoFocus
                            className="flex-1 px-2 py-1 text-xs rounded border border-indigo-500 bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveRename(asset.id)}
                            className="px-2 py-1 text-xs font-medium rounded bg-indigo-600 text-white"
                          >
                            Save
                          </button>
                        </div>
                      ) : (
                        <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {asset.name}
                        </div>
                      )}
                      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
                        {asset.kind} · {sourceLabel} ·{' '}
                        <span className="font-mono-num">
                          {new Date(asset.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-[#242B3D]">
                      <button
                        type="button"
                        onClick={() => void handleCopyToActive(asset)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        Add to project
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(asset.id);
                            setRenameValue(asset.name);
                          }}
                          aria-label="Rename media"
                          className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownload(asset)}
                          aria-label="Download media"
                          className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(asset)}
                          aria-label="Delete media"
                          className="p-1.5 rounded text-slate-500 hover:text-rose-500 hover:bg-rose-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:border-indigo-500/60 tabular-nums"
              >
                Load More ({filtered.length - visibleCount} remaining)
              </button>
            </div>
          )}
          </>
        )}

        <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2 pt-2">
          <Film className="w-3.5 h-3.5 shrink-0" />
          <span>
            Media files stored locally are isolated to your signed-in account ({user?.email || 'active session'}).
          </span>
        </div>
      </div>
    </StudioLayout>
  );
}
