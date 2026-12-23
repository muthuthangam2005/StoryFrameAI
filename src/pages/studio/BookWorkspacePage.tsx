import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Copy,
  Crop,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { ImageCropAdjustModal } from '../../components/ImageCropAdjustModal';
import { AiHordeRecoveryCard, formatHordePhaseLabel } from '../../components/AiHordeRecoveryCard';
import {
  StockImageSearchPanel,
  type SelectedStockImagePayload,
} from '../../components/StockImageSearchPanel';
import { StockImageAttributionBadge } from '../../components/StockImageAttributionBadge';
import { extractVisualSearchQuery } from '../../lib/stockImageClient';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { apiRequest } from '../../lib/apiClient';
import {
  AI_HORDE_FREE_RETRY_PRESET,
  AiHordeClientError,
  FREE_DEFAULT_SAMPLER,
  FREE_DEFAULT_STEPS,
  generateImageWithAiHorde,
  type AiHordeProgressUpdate,
  type AiHordeSuggestedConfig,
} from '../../lib/aiHordeClient';
import { exportIllustratedBookDocx, exportIllustratedBookPdf } from '../../lib/bookExporters';
import { extractDocumentContent } from '../../lib/documentExtractor';
import { listMediaForProject, saveMediaAsset } from '../../lib/mediaDb';
import {
  BOOK_WORKSPACE_TAG,
  createBlankBookPage,
  renumberBookPages,
} from '../../lib/workspaceDomains';
import type { BookPageLayout, ComicPage, SceneItem } from '../../types/storyframe';

type BookStep = 'story' | 'pages' | 'preview';

const PAGE_LAYOUTS: Array<{ id: BookPageLayout; label: string; desc: string }> = [
  { id: 'cover', label: 'Cover', desc: 'Centered title & hero artwork' },
  { id: 'image_top', label: 'Image Top', desc: 'Artwork above narrative text' },
  { id: 'split', label: 'Split', desc: 'Image left, text right' },
  { id: 'full_text', label: 'Full Text', desc: 'Clean chapter page' },
  { id: 'full_image', label: 'Full Art', desc: 'Large illustration + caption' },
  { id: 'comic', label: 'Comic Notes', desc: 'Dialogue captions below art' },
];

export function BookWorkspacePage() {
  const {
    bookProjects,
    activeBookProject,
    setActiveProjectForDomain,
    createAndSelectProject,
    createEmptyWorkspaceProject,
    updateProjectById,
    removeProject,
  } = useProjects();
  const { notify, confirm } = useToast();

  const [step, setStep] = useState<BookStep>('story');
  const [selectedPageIdx, setSelectedPageIdx] = useState(0);
  const [mediaMap, setMediaMap] = useState<Map<string, string>>(new Map());

  // Story creation state
  const [idea, setIdea] = useState('');
  const [bookStyle, setBookStyle] = useState('Children Illustrated');
  const [audience, setAudience] = useState('Children (Ages 5–8)');
  const [pageTarget, setPageTarget] = useState(5);
  const [generatingStory, setGeneratingStory] = useState(false);
  const [extractingDoc, setExtractingDoc] = useState(false);

  // Page artwork generation state (AI Horde free default)
  const [artProgress, setArtProgress] = useState<AiHordeProgressUpdate | null>(null);
  const [artRecovery, setArtRecovery] = useState<{
    pageId: string;
    message: string;
    code?: string;
    requiredKudos?: number;
    suggestedConfig: AiHordeSuggestedConfig;
  } | null>(null);
  const [generatingArtPageId, setGeneratingArtPageId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Image upload/crop modal state
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropTargetPageId, setCropTargetPageId] = useState<string | null>(null);
  const [stockPickerPageId, setStockPickerPageId] = useState<string | null>(null);
  const [stockQueryVariant, setStockQueryVariant] = useState(0);

  // Preview & export state
  const [spreadMode, setSpreadMode] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [exporting, setExporting] = useState<'pdf' | 'docx' | null>(null);

  const project = activeBookProject;
  const pages: ComicPage[] = project?.comicPages || [];
  const activePage = pages[selectedPageIdx] || pages[0] || null;

  // Load media strictly for the active Book project
  useEffect(() => {
    if (!project) {
      setMediaMap(new Map());
      return;
    }
    let cancelled = false;
    void listMediaForProject(project.id)
      .then((assets) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const a of assets) {
          if (a.kind === 'image') map.set(a.id, a.dataUrl);
        }
        setMediaMap(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project?.id]);

  // Clamp selected page index when project changes
  useEffect(() => {
    if (selectedPageIdx >= pages.length && pages.length > 0) {
      setSelectedPageIdx(pages.length - 1);
    }
    if (previewIdx >= pages.length && pages.length > 0) {
      setPreviewIdx(0);
    }
  }, [pages.length, previewIdx, selectedPageIdx]);

  const updatePages = (updater: (curr: ComicPage[]) => ComicPage[]) => {
    if (!project) return;
    updateProjectById(project.id, (prev) => ({
      ...prev,
      comicPages: renumberBookPages(updater(prev.comicPages || [])).slice(0, 12),
    }));
  };

  const handleCreateBlankBook = async () => {
    const created = await createEmptyWorkspaceProject('book', 'New Illustrated Book');
    updateProjectById(
      created.id,
      (prev) => ({
        ...prev,
        comicPages: [
          createBlankBookPage(1, { bookLayout: 'cover', title: prev.title, bodyText: '' }),
          createBlankBookPage(2, { bookLayout: 'image_top', title: 'Chapter 1', bodyText: '' }),
        ],
      }),
      true,
    );
    setSelectedPageIdx(0);
    setStep('pages');
    notify('New book created.', 'success');
  };

  const handleGenerateBookStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!idea.trim()) {
      notify('Enter a short book idea or topic first.', 'error');
      return;
    }
    setGeneratingStory(true);
    try {
      const result = await apiRequest<{
        title: string;
        summary: string;
        storyBody: string;
        scenes: Array<Omit<SceneItem, 'id'>>;
        characters: Array<{ name: string; role: string; visualDescription: string }>;
      }>('/api/ai/story', {
        method: 'POST',
        body: {
          idea: idea.trim(),
          style: bookStyle,
          length: 'Medium',
          audience,
          language: 'English',
          tone: 'Warm',
          sceneCount: pageTarget,
          characterCount: 3,
          narrationStyle: 'Storyteller',
        },
      });

      const generatedPages: ComicPage[] = [
        createBlankBookPage(1, {
          bookLayout: 'cover',
          title: result.title || 'Illustrated Book',
          caption: `${bookStyle} · ${audience}`,
          bodyText: result.summary || '',
          imagePrompt: `Book cover illustration for "${result.title}", ${bookStyle} style`,
        }),
        ...(result.scenes || []).slice(0, 11).map((sc, idx) =>
          createBlankBookPage(idx + 2, {
            bookLayout: idx % 2 === 0 ? 'image_top' : 'split',
            title: sc.title || `Chapter ${idx + 1}`,
            bodyText: sc.narration || sc.description || '',
            caption: sc.dialogue || '',
            imagePrompt: sc.imagePrompt || sc.description || '',
          }),
        ),
      ];

      await createAndSelectProject({
        title: result.title || 'Illustrated Book',
        type: 'comic',
        summary: result.summary || idea.trim().slice(0, 200),
        style: bookStyle,
        audience,
        language: 'English',
        narrationStyle: BOOK_WORKSPACE_TAG,
        storyBody: result.storyBody || '',
        characters: result.characters || [],
        scenes: [],
        comicPages: generatedPages.slice(0, 12),
      });

      setSelectedPageIdx(0);
      setStep('pages');
      setIdea('');
      notify('Book story and pages created.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not generate book story.', 'error');
    } finally {
      setGeneratingStory(false);
    }
  };

  const handleImportDocument = async (file: File) => {
    setExtractingDoc(true);
    try {
      const extracted = await extractDocumentContent(file);
      const cleanTitle = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Imported Book';
      const paragraphs = extracted.text
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      const chunkSize = Math.max(1, Math.ceil(paragraphs.length / Math.min(8, Math.max(1, pageTarget))));
      const importedPages: ComicPage[] = [
        createBlankBookPage(1, {
          bookLayout: 'cover',
          title: cleanTitle,
          caption: `Imported from ${extracted.sourceKind.toUpperCase()}`,
          bodyText: paragraphs[0]?.slice(0, 260) || '',
          imagePrompt: `Book cover art for "${cleanTitle}", warm editorial illustration`,
        }),
      ];
      for (let i = 0; i < paragraphs.length && importedPages.length < 12; i += chunkSize) {
        const text = paragraphs.slice(i, i + chunkSize).join('\n\n');
        importedPages.push(
          createBlankBookPage(importedPages.length + 1, {
            bookLayout: 'image_top',
            title: `Page ${importedPages.length + 1}`,
            bodyText: text.slice(0, 2400),
            imagePrompt: text.slice(0, 160),
          }),
        );
      }

      await createAndSelectProject({
        title: cleanTitle,
        type: 'comic',
        summary: extracted.text.slice(0, 260),
        sourceText: extracted.text.slice(0, 38000),
        style: bookStyle,
        audience,
        language: 'English',
        narrationStyle: BOOK_WORKSPACE_TAG,
        storyBody: extracted.text.slice(0, 58000),
        characters: [],
        scenes: [],
        comicPages: importedPages,
      });

      setSelectedPageIdx(0);
      setStep('pages');
      notify(`Imported ${importedPages.length} pages from ${file.name}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Document import failed.', 'error');
    } finally {
      setExtractingDoc(false);
    }
  };

  const handleAddPage = () => {
    if (!project) return;
    if (pages.length >= 12) {
      notify('Cloud-synced books support up to 12 pages per book.', 'info');
      return;
    }
    const nextIdx = pages.length;
    updatePages((curr) => [...curr, createBlankBookPage(curr.length + 1)]);
    setSelectedPageIdx(nextIdx);
  };

  const handleDuplicatePage = (idx: number) => {
    if (pages.length >= 12) {
      notify('Maximum 12 pages per book.', 'info');
      return;
    }
    const src = pages[idx];
    if (!src) return;
    updatePages((curr) => {
      const copy: ComicPage = {
        ...src,
        id: `page_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: `${src.title || `Page ${src.pageNumber}`} (Copy)`,
      };
      const next = [...curr];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    setSelectedPageIdx(idx + 1);
  };

  const handleMovePage = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= pages.length) return;
    updatePages((curr) => {
      const next = [...curr];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setSelectedPageIdx(target);
  };

  const handleDeletePage = (idx: number) => {
    if (pages.length <= 1) {
      notify('A book must keep at least 1 page.', 'info');
      return;
    }
    updatePages((curr) => curr.filter((_, i) => i !== idx));
    setSelectedPageIdx(Math.max(0, idx - 1));
  };

  const handleGeneratePageArt = async (
    page: ComicPage,
    overrideConfig?: AiHordeSuggestedConfig,
  ) => {
    if (!project) return;
    const prompt = (page.imagePrompt || page.title || page.bodyText || project.title).trim().slice(0, 350);
    if (!prompt) {
      notify('Add an image prompt or page title first.', 'error');
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setArtRecovery(null);
    setGeneratingArtPageId(page.id);
    setArtProgress({
      phase: 'submitting',
      queuePosition: null,
      waitTimeSec: null,
      isPossible: true,
      message: 'Sending artwork request to AI Horde...',
    });
    try {
      const defaultAspect = page.bookLayout === 'split' ? '3:4' : '4:3';
      const res = await generateImageWithAiHorde({
        prompt: `${prompt}, ${project.style || 'children book illustration'} style, clean detailed illustration`,
        style: project.style || 'Editorial',
        aspectRatio: overrideConfig?.aspectRatio || defaultAspect,
        ...(overrideConfig ? { width: overrideConfig.width, height: overrideConfig.height } : {}),
        model: overrideConfig?.model || 'auto',
        steps: overrideConfig?.steps ?? FREE_DEFAULT_STEPS,
        samplerName: overrideConfig?.samplerName ?? FREE_DEFAULT_SAMPLER,
        allowDowngrade: overrideConfig?.allowDowngrade ?? true,
        signal: ctrl.signal,
        onProgress: (p) => setArtProgress(p),
      });
      const assetId = `book_img_${project.id}_${Date.now()}`;
      await saveMediaAsset({
        id: assetId,
        projectId: project.id,
        kind: 'image',
        mimeType: res.mimeType || 'image/webp',
        dataUrl: res.dataUrl,
        name: `${page.title || `Page ${page.pageNumber}`}.webp`,
        createdAt: new Date().toISOString(),
      });
      setMediaMap((prev) => new Map(prev).set(assetId, res.dataUrl));
      updatePages((curr) =>
        curr.map((p) =>
          p.id === page.id ? { ...p, mediaAssetId: assetId, imageAttribution: undefined } : p,
        ),
      );
      setArtProgress({
        phase: 'completed',
        queuePosition: 0,
        waitTimeSec: 0,
        isPossible: true,
        message: `Completed (${res.model})`,
      });
      notify(`Artwork generated for ${page.title || `Page ${page.pageNumber}`}.`, 'success');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setArtProgress({
          phase: 'cancelled',
          queuePosition: null,
          waitTimeSec: null,
          isPossible: true,
          message: 'Artwork generation cancelled.',
        });
        notify('Artwork generation cancelled.', 'info');
      } else if (err instanceof AiHordeClientError) {
        const isUnavailable = err.code === 'NO_WORKERS';
        if (err.suggestedConfig) {
          setArtRecovery({
            pageId: page.id,
            message: err.message,
            code: err.code,
            requiredKudos: err.requiredKudos,
            suggestedConfig: err.suggestedConfig,
          });
        }
        setArtProgress({
          phase: isUnavailable ? 'unavailable' : 'failed',
          queuePosition: null,
          waitTimeSec: null,
          isPossible: !isUnavailable,
          message: err.message,
        });
        notify(err.message, 'error');
      } else {
        const msg = err instanceof Error ? err.message : 'Artwork generation failed.';
        setArtProgress({
          phase: 'failed',
          queuePosition: null,
          waitTimeSec: null,
          isPossible: true,
          message: msg,
        });
        notify(msg, 'error');
      }
    } finally {
      setGeneratingArtPageId(null);
    }
  };

  const handleOpenImageUpload = (page: ComicPage, file: File) => {
    setCropFile(file);
    setCropTargetPageId(page.id);
  };

  const handleOpenExistingImageAdjust = async (page: ComicPage, src: string) => {
    try {
      const resp = await fetch(src);
      const blob = await resp.blob();
      const file = new File([blob], `${page.title || `page-${page.pageNumber}`}.png`, {
        type: blob.type || 'image/png',
      });
      setCropFile(file);
      setCropTargetPageId(page.id);
    } catch {
      notify('Could not open image for adjustment.', 'error');
    }
  };

  const handleApplyCroppedImage = async (dataUrl: string, mimeType: string, name: string) => {
    if (!project || !cropTargetPageId) return;
    const assetId = `book_upload_${project.id}_${Date.now()}`;
    await saveMediaAsset({
      id: assetId,
      projectId: project.id,
      kind: 'image',
      mimeType,
      dataUrl,
      name: name || 'book-page.png',
      createdAt: new Date().toISOString(),
    });
    setMediaMap((prev) => new Map(prev).set(assetId, dataUrl));
    updatePages((curr) =>
      curr.map((p) =>
        p.id === cropTargetPageId ? { ...p, mediaAssetId: assetId, imageAttribution: undefined } : p,
      ),
    );
    setCropFile(null);
    setCropTargetPageId(null);
    notify('Image applied to book page.', 'success');
  };

  const handleExport = async (format: 'pdf' | 'docx') => {
    if (!project) return;
    setExporting(format);
    try {
      if (format === 'pdf') {
        await exportIllustratedBookPdf(project, mediaMap);
      } else {
        await exportIllustratedBookDocx(project, mediaMap);
      }
      notify(`Illustrated book exported as ${format.toUpperCase()}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`, 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleDeleteCurrentBook = async () => {
    if (!project) return;
    const ok = await confirm({
      title: 'Delete this book?',
      message: `"${project.title}" will be deleted from your Book workspace. Video and Music projects are untouched.`,
      confirmLabel: 'Delete Book',
      destructive: true,
    });
    if (ok) await removeProject(project.id);
  };

  const renderPageCardPreview = (page: ComicPage) => {
    const imgUrl = page.mediaAssetId ? mediaMap.get(page.mediaAssetId) : undefined;
    const layout = page.bookLayout || 'image_top';
    return (
      <div className="bg-white text-slate-900 rounded-lg border border-slate-200 shadow-sm aspect-[3/4] p-6 sm:p-8 flex flex-col justify-between overflow-hidden">
        {layout === 'cover' ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-4">
            <h3 className="text-xl sm:text-2xl font-bold font-display text-slate-900">
              {page.title || project?.title || 'Untitled Book'}
            </h3>
            {page.caption && <p className="text-xs text-slate-500">{page.caption}</p>}
            {imgUrl && (
              <img
                src={imgUrl}
                alt={page.title || 'Cover'}
                referrerPolicy="no-referrer"
                className="max-h-56 w-auto rounded-md object-contain"
              />
            )}
            {page.bodyText && (
              <p className="text-xs text-slate-600 max-w-xs leading-relaxed line-clamp-4">
                {page.bodyText}
              </p>
            )}
          </div>
        ) : layout === 'full_image' ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center">
            {imgUrl ? (
              <img
                src={imgUrl}
                alt={page.title || 'Illustration'}
                referrerPolicy="no-referrer"
                className="w-full max-h-[75%] rounded-md object-contain"
              />
            ) : (
              <div className="w-full h-56 rounded-md bg-slate-100 flex items-center justify-center text-xs text-slate-400">
                No image yet
              </div>
            )}
            {page.title && <h4 className="text-sm font-semibold text-slate-900">{page.title}</h4>}
            {(page.caption || page.bodyText) && (
              <p className="text-xs italic text-slate-600 line-clamp-2">{page.caption || page.bodyText}</p>
            )}
          </div>
        ) : layout === 'split' ? (
          <div className="flex-1 flex flex-col gap-3 min-h-0">
            <h4 className="text-base font-bold font-display text-slate-900">{page.title}</h4>
            <div className="flex-1 grid grid-cols-2 gap-3 min-h-0">
              <div className="rounded bg-slate-100 overflow-hidden flex items-center justify-center">
                {imgUrl ? (
                  <img
                    src={imgUrl}
                    alt={page.title || 'Page art'}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <ImageIcon className="w-5 h-5 text-slate-400" />
                )}
              </div>
              <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap overflow-y-auto">
                {page.bodyText || page.caption || 'Add story text...'}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col gap-3 min-h-0">
            <h4 className="text-base font-bold font-display text-slate-900">{page.title}</h4>
            {layout !== 'full_text' && imgUrl && (
              <img
                src={imgUrl}
                alt={page.title || 'Page art'}
                referrerPolicy="no-referrer"
                className="w-full max-h-48 rounded-md object-cover"
              />
            )}
            {page.caption && <p className="text-[11px] italic text-slate-500">{page.caption}</p>}
            <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap overflow-y-auto">
              {page.bodyText || 'Add text for this page...'}
            </div>
          </div>
        )}
        <div className="pt-3 text-center text-[10px] font-mono-num text-slate-400">
          {page.pageNumber} / {pages.length}
        </div>
      </div>
    );
  };

  return (
    <StudioLayout title="Book" domain="book" hideWorkflowBar>
      <div className="space-y-6">
        {/* Independent Book Workspace Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#242B3D]">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Book Studio
            </h1>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Independent workspace for illustrated books. Changes here never affect Video or Music projects.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {bookProjects.length > 0 && (
              <select
                value={project?.id || ''}
                onChange={(e) => {
                  const found = bookProjects.find((b) => b.id === e.target.value);
                  if (found) setActiveProjectForDomain('book', found);
                }}
                aria-label="Select book project"
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100 max-w-[200px]"
              >
                {bookProjects.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => void handleCreateBlankBook()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New Book
            </button>
            {project && (
              <button
                type="button"
                onClick={() => void handleDeleteCurrentBook()}
                aria-label="Delete book"
                className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-rose-500 hover:bg-rose-500/10"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Dedicated 3-Step Book Flow Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#10141F] border border-slate-200 dark:border-[#242B3D]">
            {(
              [
                { id: 'story', label: '1. Story & Import' },
                { id: 'pages', label: `2. Pages & Visuals (${pages.length})` },
                { id: 'preview', label: '3. Preview & Export' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setStep(t.id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  step === t.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {project && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() => void handleExport('pdf')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50 whitespace-nowrap"
              >
                {exporting === 'pdf' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                Export PDF
              </button>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() => void handleExport('docx')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50 whitespace-nowrap"
              >
                {exporting === 'docx' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                Export DOCX
              </button>
            </div>
          )}
        </div>

        {/* STEP 1: Story & Document Import */}
        {step === 'story' && (
          <div className="grid lg:grid-cols-12 gap-6">
            <form
              onSubmit={handleGenerateBookStory}
              className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-500" />
                Create Illustrated Book Story
              </h2>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Book Idea or Summary
                </label>
                <textarea
                  rows={4}
                  required
                  value={idea}
                  onChange={(e) => setIdea(e.target.value)}
                  placeholder="Describe the story, characters, or lesson you want turned into illustrated book pages..."
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Visual Style
                  </label>
                  <select
                    value={bookStyle}
                    onChange={(e) => setBookStyle(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                  >
                    <option>Children Illustrated</option>
                    <option>Watercolor Storybook</option>
                    <option>Editorial Sketch</option>
                    <option>Minimalist Vector</option>
                    <option>Comic Ink</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Audience
                  </label>
                  <select
                    value={audience}
                    onChange={(e) => setAudience(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                  >
                    <option>Children (Ages 5–8)</option>
                    <option>Middle Grade</option>
                    <option>Young Adult</option>
                    <option>Students & Educators</option>
                    <option>General Readers</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Story Pages
                  </label>
                  <select
                    value={pageTarget}
                    onChange={(e) => setPageTarget(Number(e.target.value))}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num"
                  >
                    {[3, 4, 5, 6, 8, 10].map((n) => (
                      <option key={n} value={n}>
                        {n} pages
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                type="submit"
                disabled={generatingStory}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
              >
                {generatingStory ? <Loader2 className="w-4 h-4 animate-spin" /> : <BookOpen className="w-4 h-4" />}
                {generatingStory ? 'Generating Book...' : 'Generate Book & Pages'}
              </button>
            </form>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <FileText className="w-4 h-4 text-indigo-500" />
                  Import a Document into a Book
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Upload a PDF, DOCX, TXT, or image file to split its text into editable illustrated book pages automatically.
                </p>
                <label className="mt-2 flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-8 cursor-pointer hover:border-indigo-500/60 transition-colors">
                  {extractingDoc ? (
                    <Loader2 className="w-6 h-6 text-indigo-500 animate-spin" />
                  ) : (
                    <Upload className="w-6 h-6 text-slate-400" />
                  )}
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                    {extractingDoc ? 'Extracting text...' : 'Choose PDF, DOCX, TXT, or Image'}
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.md,image/*"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportDocument(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              {project && (
                <button
                  type="button"
                  onClick={() => setStep('pages')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                >
                  Continue editing "{project.title}" <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* STEP 2: Pages & Visuals */}
        {step === 'pages' && (
          <>
            {!project ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-12 text-center space-y-3">
                <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">No book selected yet</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Create a new blank book or generate one from an idea in Step 1.
                </p>
                <button
                  type="button"
                  onClick={() => void handleCreateBlankBook()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
                >
                  <Plus className="w-4 h-4" /> Create Your First Book
                </button>
              </div>
            ) : (
              <div className="grid lg:grid-cols-12 gap-5">
                {/* Page List */}
                <div className="lg:col-span-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Pages ({pages.length} / 12)
                    </span>
                    <button
                      type="button"
                      onClick={handleAddPage}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md bg-indigo-600 text-white hover:bg-indigo-500"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Page
                    </button>
                  </div>

                  <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1">
                    {pages.map((p, idx) => {
                      const imgUrl = p.mediaAssetId ? mediaMap.get(p.mediaAssetId) : undefined;
                      const active = idx === selectedPageIdx;
                      return (
                        <div
                          key={p.id}
                          onClick={() => setSelectedPageIdx(idx)}
                          className={`rounded-xl border p-3 cursor-pointer transition-colors ${
                            active
                              ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/10'
                              : 'border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-12 h-14 rounded bg-slate-100 dark:bg-[#0B0F19] border border-slate-200 dark:border-[#242B3D] overflow-hidden shrink-0 flex items-center justify-center">
                              {imgUrl ? (
                                <img
                                  src={imgUrl}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="text-[11px] font-mono-num text-slate-400">{p.pageNumber}</span>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                {p.title || `Page ${p.pageNumber}`}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {p.bookLayout || 'image_top'}
                              </div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                aria-label="Move page up"
                                disabled={idx === 0}
                                onClick={() => handleMovePage(idx, -1)}
                                className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move page down"
                                disabled={idx === pages.length - 1}
                                onClick={() => handleMovePage(idx, 1)}
                                className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Duplicate page"
                                onClick={() => handleDuplicatePage(idx)}
                                className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Delete page"
                                onClick={() => handleDeletePage(idx)}
                                className="p-1 rounded text-slate-400 hover:text-rose-500"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Active Page Editor */}
                {activePage && (
                  <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-5">
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Book Title
                        </label>
                        <input
                          value={project.title}
                          onChange={(e) =>
                            updateProjectById(project.id, (prev) => ({ ...prev, title: e.target.value }))
                          }
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Page Heading
                        </label>
                        <input
                          value={activePage.title || ''}
                          onChange={(e) =>
                            updatePages((curr) =>
                              curr.map((p) => (p.id === activePage.id ? { ...p, title: e.target.value } : p)),
                            )
                          }
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>
                    </div>

                    {/* Layout Picker */}
                    <div>
                      <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                        Page Layout
                      </span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                        {PAGE_LAYOUTS.map((l) => (
                          <button
                            key={l.id}
                            type="button"
                            onClick={() =>
                              updatePages((curr) =>
                                curr.map((p) => (p.id === activePage.id ? { ...p, bookLayout: l.id } : p)),
                              )
                            }
                            className={`px-2.5 py-2 rounded-lg border text-xs font-medium text-center transition-colors ${
                              (activePage.bookLayout || 'image_top') === l.id
                                ? 'border-indigo-500 bg-indigo-600 text-white'
                                : 'border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-700 dark:text-slate-300 hover:border-indigo-400'
                            }`}
                          >
                            {l.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Artwork Area */}
                    {activePage.bookLayout !== 'full_text' && (
                      <div className="grid sm:grid-cols-12 gap-4 items-start">
                        <div className="sm:col-span-5 aspect-[4/3] rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-100 dark:bg-[#0B0F19] overflow-hidden flex items-center justify-center relative">
                          {activePage.mediaAssetId && mediaMap.get(activePage.mediaAssetId) ? (
                            <img
                              src={mediaMap.get(activePage.mediaAssetId)}
                              alt={activePage.title || 'Page illustration'}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="text-center text-xs text-slate-400 p-4">
                              <ImageIcon className="w-6 h-6 mx-auto mb-1" />
                              No page artwork yet
                            </div>
                          )}
                        </div>
                        <div className="sm:col-span-7 space-y-2.5">
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                            Illustration Prompt (AI Horde — Free)
                          </label>
                          <textarea
                            rows={2}
                            value={activePage.imagePrompt || ''}
                            onChange={(e) =>
                              updatePages((curr) =>
                                curr.map((p) => (p.id === activePage.id ? { ...p, imagePrompt: e.target.value } : p)),
                              )
                            }
                            placeholder="Describe the scene or character illustration for this page..."
                            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={generatingArtPageId === activePage.id}
                              onClick={() => void handleGeneratePageArt(activePage)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
                            >
                              {generatingArtPageId === activePage.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="w-3.5 h-3.5" />
                              )}
                              Generate Free Art
                            </button>
                            {generatingArtPageId === activePage.id && (
                              <button
                                type="button"
                                onClick={() => abortRef.current?.abort()}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-rose-500/40 text-rose-600 dark:text-rose-400"
                              >
                                <X className="w-3 h-3" /> Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setStockQueryVariant(0);
                                setStockPickerPageId(activePage.id);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                            >
                              <Search className="w-3.5 h-3.5 text-indigo-500" />
                              Search Stock
                            </button>
                            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] cursor-pointer">
                              <Upload className="w-3.5 h-3.5" />
                              Upload & Crop
                              <input
                                type="file"
                                accept="image/*"
                                className="sr-only"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) handleOpenImageUpload(activePage, f);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                            {activePage.mediaAssetId && mediaMap.get(activePage.mediaAssetId) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const src = mediaMap.get(activePage.mediaAssetId!);
                                  if (src) {
                                    void handleOpenExistingImageAdjust(activePage, src);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                              >
                                <Crop className="w-3.5 h-3.5" /> Adjust
                              </button>
                            )}
                          </div>
                          {activePage.imageAttribution &&
                            activePage.mediaAssetId &&
                            mediaMap.get(activePage.mediaAssetId) && (
                              <StockImageAttributionBadge
                                attribution={activePage.imageAttribution}
                                compact
                                onRefreshSearch={() => {
                                  setStockQueryVariant(0);
                                  setStockPickerPageId(activePage.id);
                                }}
                              />
                            )}
                          {artRecovery && artRecovery.pageId === activePage.id && (
                            <AiHordeRecoveryCard
                              compact
                              message={artRecovery.message}
                              code={artRecovery.code}
                              requiredKudos={artRecovery.requiredKudos}
                              suggestedConfig={artRecovery.suggestedConfig || AI_HORDE_FREE_RETRY_PRESET}
                              retrying={generatingArtPageId === activePage.id}
                              onRetryPreset={(cfg) => void handleGeneratePageArt(activePage, cfg)}
                              onDismiss={() => setArtRecovery(null)}
                            />
                          )}
                          {artProgress &&
                            artProgress.phase !== 'idle' &&
                            !(artRecovery && artRecovery.pageId === activePage.id) && (
                              <p
                                className={`text-[11px] ${
                                  artProgress.phase === 'failed'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : artProgress.phase === 'unavailable' || artProgress.phase === 'cancelled'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : artProgress.phase === 'completed'
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-indigo-600 dark:text-indigo-400'
                                }`}
                              >
                                <span className="font-semibold">{formatHordePhaseLabel(artProgress.phase)}:</span>{' '}
                                {artProgress.message}
                              </p>
                            )}
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Page Text / Narrative
                      </label>
                      <textarea
                        rows={5}
                        value={activePage.bodyText || ''}
                        onChange={(e) =>
                          updatePages((curr) =>
                            curr.map((p) => (p.id === activePage.id ? { ...p, bodyText: e.target.value } : p)),
                          )
                        }
                        placeholder="Write the story paragraphs for this page..."
                        className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Caption / Subtitle (optional)
                      </label>
                      <input
                        value={activePage.caption || ''}
                        onChange={(e) =>
                          updatePages((curr) =>
                            curr.map((p) => (p.id === activePage.id ? { ...p, caption: e.target.value } : p)),
                          )
                        }
                        placeholder="Optional italic caption, dialogue quote, or author line"
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        onClick={() => setStep('preview')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
                      >
                        Preview Complete Book <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* STEP 3: Preview & Export */}
        {step === 'preview' && (
          <div className="space-y-5">
            {!project || pages.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-10 text-center text-sm text-slate-500">
                Add at least one page to preview and export your book.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#10141F] border border-slate-200 dark:border-[#242B3D]">
                    <button
                      type="button"
                      onClick={() => setSpreadMode(false)}
                      className={`px-3 py-1 text-xs font-medium rounded-md ${
                        !spreadMode ? 'bg-white dark:bg-[#141925] text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Single Page
                    </button>
                    <button
                      type="button"
                      onClick={() => setSpreadMode(true)}
                      className={`px-3 py-1 text-xs font-medium rounded-md ${
                        spreadMode ? 'bg-white dark:bg-[#141925] text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Two-Page Spread
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={previewIdx === 0}
                      onClick={() => setPreviewIdx((i) => Math.max(0, i - (spreadMode ? 2 : 1)))}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] disabled:opacity-40"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Prev
                    </button>
                    <span className="text-xs font-mono-num text-slate-500">
                      {previewIdx + 1} / {pages.length}
                    </span>
                    <button
                      type="button"
                      disabled={previewIdx >= pages.length - (spreadMode ? 2 : 1)}
                      onClick={() => setPreviewIdx((i) => Math.min(pages.length - 1, i + (spreadMode ? 2 : 1)))}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] disabled:opacity-40"
                    >
                      Next <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div
                  className={`mx-auto ${
                    spreadMode ? 'grid md:grid-cols-2 gap-4 max-w-4xl' : 'max-w-md'
                  }`}
                >
                  {pages[previewIdx] && renderPageCardPreview(pages[previewIdx])}
                  {spreadMode && pages[previewIdx + 1] && renderPageCardPreview(pages[previewIdx + 1])}
                </div>

                <div className="flex flex-wrap justify-center gap-3 pt-2">
                  <button
                    type="button"
                    disabled={exporting !== null}
                    onClick={() => void handleExport('pdf')}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {exporting === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    Download Illustrated PDF
                  </button>
                  <button
                    type="button"
                    disabled={exporting !== null}
                    onClick={() => void handleExport('docx')}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg border border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50"
                  >
                    {exporting === 'docx' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    Download Illustrated DOCX
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {cropFile && (
        <ImageCropAdjustModal
          file={cropFile}
          title="Crop & Adjust Book Illustration"
          defaultAspect={activePage?.bookLayout === 'split' ? '3:4' : '4:3'}
          onCancel={() => {
            setCropFile(null);
            setCropTargetPageId(null);
          }}
          onApply={(res) => {
            void handleApplyCroppedImage(res.dataUrl, res.mimeType, res.name);
          }}
        />
      )}

      {stockPickerPageId && project && (() => {
        const targetPage = pages.find((p) => p.id === stockPickerPageId);
        if (!targetPage) return null;
        const suggestedQuery = extractVisualSearchQuery(
          {
            title: targetPage.title || project.title,
            imagePrompt: targetPage.imagePrompt || '',
            description: targetPage.bodyText || targetPage.caption || '',
          },
          stockQueryVariant,
        );
        const handleSelectForPage = async (payload: SelectedStockImagePayload) => {
          const assetId = `book_stock_${project.id}_${Date.now()}`;
          await saveMediaAsset({
            id: assetId,
            projectId: project.id,
            kind: 'image',
            mimeType: payload.mimeType || 'image/jpeg',
            name: `${payload.item.provider}-${payload.item.externalId}.jpg`,
            dataUrl: payload.imageUrl,
            createdAt: new Date().toISOString(),
          });
          setMediaMap((prev) => new Map(prev).set(assetId, payload.imageUrl));
          updatePages((curr) =>
            curr.map((p) =>
              p.id === targetPage.id
                ? { ...p, mediaAssetId: assetId, imageAttribution: payload.attribution }
                : p,
            ),
          );
          setStockPickerPageId(null);
          notify(
            `Applied ${payload.item.sourceName} image to Page ${targetPage.pageNumber}.`,
            'success',
          );
        };
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Search stock image for book page"
            onClick={() => setStockPickerPageId(null)}
          >
            <div
              className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-[#242B3D]">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    Search Stock Image · Page {targetPage.pageNumber}: {targetPage.title || 'Untitled'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Review results and click Use for Page to confirm insertion with attribution.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStockPickerPageId(null)}
                  aria-label="Close stock image picker"
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto">
                <StockImageSearchPanel
                  compact
                  autoSearchOnMount
                  initialQuery={suggestedQuery}
                  defaultOrientation={targetPage.bookLayout === 'split' ? 'portrait' : 'landscape'}
                  defaultAspect={targetPage.bookLayout === 'split' ? '3:4' : '4:3'}
                  selectLabel="Use for Page"
                  onRegenerateQuery={() => {
                    const nextVariant = stockQueryVariant + 1;
                    setStockQueryVariant(nextVariant);
                    return extractVisualSearchQuery(
                      {
                        title: targetPage.title || project.title,
                        imagePrompt: targetPage.imagePrompt || '',
                        description: targetPage.bodyText || targetPage.caption || '',
                      },
                      nextVariant,
                    );
                  }}
                  onSelect={handleSelectForPage}
                />
              </div>
            </div>
          </div>
        );
      })()}
    </StudioLayout>
  );
}
