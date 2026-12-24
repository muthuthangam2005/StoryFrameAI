import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Crop,
  Download,
  FileText,
  History,
  Image as ImageIcon,
  Layout,
  ListTree,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PenTool,
  Plus,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { ModelSelectWithQuota } from '../../components/ModelSelectWithQuota';
import {
  BookRichEditor,
  type BookAssistAction,
  type BookSelectionPayload,
} from '../../components/BookRichEditor';
import {
  ConflictResolutionModal,
  LocalDraftUploadBanner,
  ProjectSyncStatusInline,
  ProjectVersionsModal,
} from '../../components/ProjectSyncControls';
import {
  ImageCropAdjustModal,
  type CroppedImageResult,
} from '../../components/ImageCropAdjustModal';
import { AiHordeRecoveryCard, formatHordePhaseLabel } from '../../components/AiHordeRecoveryCard';
import {
  StockImageSearchPanel,
  type SelectedStockImagePayload,
} from '../../components/StockImageSearchPanel';
import { StockImageAttributionBadge } from '../../components/StockImageAttributionBadge';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { makeModelKey, parseModelKey, useProviderData } from '../../hooks/useProviderData';
import { apiRequest } from '../../lib/apiClient';
import {
  AiHordeClientError,
  FREE_DEFAULT_SAMPLER,
  FREE_DEFAULT_STEPS,
  generateImageWithAiHorde,
  type AiHordeProgressUpdate,
  type AiHordeSuggestedConfig,
} from '../../lib/aiHordeClient';
import {
  BOOK_MAX_CHAPTERS,
  BOOK_PAGE_SIZES,
  BOOK_STARTER_TEMPLATES,
  CHAPTER_TARGET_WORDS,
  compileFullStoryBody,
  computeBookStats,
  countBookWords,
  countOccurrencesInBook,
  createBlankChapter,
  DEFAULT_BOOK_META,
  parseBookMeta,
  parseCharactersText,
  readBookChapters,
  renumberChapters,
  replaceAllInBook,
  type BookChapter,
  type BookChapterLength,
  type BookDocumentMeta,
  type BookFontFamily,
  type BookImagePosition,
  type BookPageSize,
  type BookStarterTemplate,
} from '../../lib/bookModel';
import { listMediaForProject, saveMediaAsset } from '../../lib/mediaDb';
import { extractVisualSearchQuery } from '../../lib/stockImageClient';
import { BOOK_WORKSPACE_TAG } from '../../lib/workspaceDomains';
import { BOOK_IMPORT_MAX_CHARS } from '../../../shared/studioLimits';
import type { CharacterItem, ProviderId, QuotaSnapshot, StoryProject } from '../../types/storyframe';

type BookStudioTab = 'setup' | 'outline' | 'write' | 'export';

const GENRE_OPTIONS = [
  'Fiction',
  'Fantasy',
  'Science Fiction',
  'Mystery & Thriller',
  'Romance',
  "Children's Fiction",
  'Young Adult',
  'Non-Fiction',
  'Self-Help & Productivity',
  'History & Biography',
  'Educational Guide',
  'Poetry & Essays',
];

const AUDIENCE_OPTIONS = [
  'General Readers',
  'Children (Ages 5–8)',
  'Middle Grade',
  'Young Adult',
  'Adult',
  'Students & Educators',
  'Professionals',
];

const PERSPECTIVE_OPTIONS = [
  'Third-person limited',
  'Third-person omniscient',
  'First-person',
  'Second-person (You)',
];

const LANGUAGE_OPTIONS = [
  'English',
  'Spanish',
  'French',
  'German',
  'Portuguese',
  'Hindi',
  'Tamil',
  'Japanese',
];

export function BookWorkspacePage() {
  const {
    bookProjects,
    activeBookProject,
    setActiveProjectForDomain,
    createAndSelectProject,
    updateProjectById,
    saveNow,
    duplicateProject,
    renameProject,
    removeProject,
    getSyncInfo,
    retryProjectSync,
    restoreProjectVersion,
    resolveProjectConflict,
  } = useProjects();
  const { notify, confirm } = useToast();
  const {
    providers,
    models,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
    getVaultStatus,
    getProviderMeta,
  } = useProviderData();

  const project = activeBookProject;
  const chapters = useMemo(() => readBookChapters(project), [project]);
  const chaptersRef = useRef<BookChapter[]>(chapters);
  chaptersRef.current = chapters;
  const chapterRevisionsRef = useRef<Record<string, number>>({});
  const meta = useMemo(() => parseBookMeta(project), [project]);
  const stats = useMemo(
    () => computeBookStats(chapters, meta.layout.pageSize),
    [chapters, meta.layout.pageSize],
  );
  const projectSyncInfo = project ? getSyncInfo(project.id) : null;

  // Responsive 3-pane layout state
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [tab, setTab] = useState<BookStudioTab>('setup');
  const [selectedChapterIdx, setSelectedChapterIdx] = useState(0);
  const [previewPageIdx, setPreviewPageIdx] = useState(0);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);

  // Local media map for active book project
  const [mediaMap, setMediaMap] = useState<Map<string, string>>(new Map());

  // Selected AI model composite key (`provider::modelId`)
  const textModels = useMemo(() => models.filter((m) => m.task === 'text'), [models]);
  const defaultModelKey = useMemo(() => {
    const geminiDefault = textModels.find((m) => m.provider === 'gemini' && m.id === 'gemini-3.5-flash-lite');
    const first = geminiDefault || textModels[0];
    return first ? makeModelKey(first.provider, first.id) : 'gemini::gemini-3.5-flash-lite';
  }, [textModels]);

  const [selectedModelKey, setSelectedModelKey] = useState<string>(defaultModelKey);
  const [modelErrorBanner, setModelErrorBanner] = useState<string | null>(null);
  const modelSelectRef = useRef<HTMLDivElement | null>(null);

  // Setup draft state (for creating a new book or regenerating outline)
  const [draftTitle, setDraftTitle] = useState('');
  const [draftIdea, setDraftIdea] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftGenre, setDraftGenre] = useState('Fiction');
  const [draftAudience, setDraftAudience] = useState('General Readers');
  const [draftLanguage, setDraftLanguage] = useState('English');
  const [draftStyle, setDraftStyle] = useState('Narrative');
  const [draftTone, setDraftTone] = useState('Engaging');
  const [draftPerspective, setDraftPerspective] = useState('Third-person limited');
  const [draftChapterCount, setDraftChapterCount] = useState(8);
  const [draftChapterLength, setDraftChapterLength] = useState<BookChapterLength>('Medium');
  const [draftCharactersText, setDraftCharactersText] = useState('');
  const [draftSetting, setDraftSetting] = useState('');
  const [extractingDoc, setExtractingDoc] = useState(false);

  // Generation progress & abort controllers
  const [generatingOutline, setGeneratingOutline] = useState(false);
  const [generatingChapterId, setGeneratingChapterId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; label: string } | null>(null);
  const abortTextRef = useRef<AbortController | null>(null);
  const batchCancelRef = useRef(false);

  // AI Writing Assistant suggestion preview (bound to exact project, chapter, revision & range)
  const [assisting, setAssisting] = useState(false);
  const [assistProgress, setAssistProgress] = useState<string | null>(null);
  const [assistResult, setAssistResult] = useState<{
    projectId: string;
    chapterId: string;
    chapterTitle: string;
    chapterRevision: number;
    action: BookAssistAction;
    text: string;
    originalSelection: string;
    selectionStart: number;
    selectionEnd: number;
    isWholeChapter: boolean;
    chunkCount: number;
  } | null>(null);

  // Illustration generation / stock search / upload state
  const [artEngine, setArtEngine] = useState<'aihorde' | 'cloudflare'>('aihorde');
  const [artProgress, setArtProgress] = useState<AiHordeProgressUpdate | null>(null);
  const [artRecovery, setArtRecovery] = useState<{
    target: string;
    message: string;
    code?: string;
    requiredKudos?: number;
    suggestedConfig: AiHordeSuggestedConfig;
  } | null>(null);
  const [generatingArtTarget, setGeneratingArtTarget] = useState<string | null>(null);
  const abortArtRef = useRef<AbortController | null>(null);

  const [stockModalTarget, setStockModalTarget] = useState<'cover' | string | null>(null);
  const [stockQueryVariant, setStockQueryVariant] = useState(0);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropTarget, setCropTarget] = useState<'cover' | string | null>(null);

  // Export state
  const [exporting, setExporting] = useState<'pdf' | 'print' | 'docx' | 'epub' | null>(null);
  const [renamingOpen, setRenamingOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const activeChapter = chapters[selectedChapterIdx] || chapters[0] || null;
  const activeSelection = useMemo(() => parseModelKey(selectedModelKey), [selectedModelKey]);
  const activeModelMeta = useMemo(
    () => textModels.find((m) => m.provider === activeSelection.provider && m.id === activeSelection.modelId),
    [textModels, activeSelection],
  );
  const activeProviderVault = getVaultStatus(activeSelection.provider);
  const activeProviderMeta = getProviderMeta(activeSelection.provider);

  const cloudflareModels = useMemo(
    () => models.filter((m) => m.task === 'image' && m.provider === 'cloudflare'),
    [models],
  );
  const cloudflareVault = getVaultStatus('cloudflare');

  // Sync selected model from active project's saved providerMeta
  useEffect(() => {
    if (!project) return;
    const savedProvider = meta.selectedProvider || project.providerMeta?.provider;
    const savedModel = meta.selectedModel || project.providerMeta?.model;
    if (savedProvider && savedModel) {
      const exists = textModels.some((m) => m.provider === savedProvider && m.id === savedModel);
      if (exists || textModels.length === 0) {
        setSelectedModelKey(makeModelKey(savedProvider as ProviderId, savedModel));
      }
    }
    setDraftTitle(project.title || '');
    setDraftDescription(project.summary || '');
    setDraftGenre(meta.genre || 'Fiction');
    setDraftAudience(project.audience || 'General Readers');
    setDraftLanguage(project.language || 'English');
    setDraftStyle(project.style || 'Narrative');
    setDraftTone(project.tone || 'Engaging');
    setDraftPerspective(meta.perspective || 'Third-person limited');
    setDraftChapterLength(meta.chapterLength || 'Medium');
    setDraftSetting(meta.setting || '');
    if (project.characters?.length) {
      setDraftCharactersText(
        project.characters.map((c) => `${c.name}: ${c.visualDescription || c.role}`).join('\n'),
      );
    }
    if (chapters.length > 0) {
      setDraftChapterCount(Math.min(BOOK_MAX_CHAPTERS, Math.max(1, chapters.length)));
    }
    // Only re-hydrate when switching active project ID
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  // Ensure default model key updates once registry finishes loading
  useEffect(() => {
    if (textModels.length > 0 && !activeModelMeta) {
      setSelectedModelKey(defaultModelKey);
    }
  }, [activeModelMeta, defaultModelKey, textModels.length]);

  // Load media strictly for active book project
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

  // Clear pending AI suggestion when switching books
  useEffect(() => {
    setAssistResult(null);
  }, [project?.id]);

  // Clamp active chapter & preview index
  useEffect(() => {
    if (selectedChapterIdx >= chapters.length && chapters.length > 0) {
      setSelectedChapterIdx(chapters.length - 1);
    }
    if (previewPageIdx >= chapters.length && chapters.length > 0) {
      setPreviewPageIdx(0);
    }
  }, [chapters.length, previewPageIdx, selectedChapterIdx]);

  // Project mutators using Book V2 storage (untruncated subcollection chapters + structured bookMeta)
  const persistBookUpdate = (
    updater: (prev: { project: StoryProject; chapters: BookChapter[]; meta: BookDocumentMeta }) => {
      title?: string;
      summary?: string;
      style?: string;
      tone?: string;
      audience?: string;
      language?: string;
      beginning?: string;
      characters?: CharacterItem[];
      chapters?: BookChapter[];
      meta?: BookDocumentMeta;
      providerMeta?: { provider: string; model: string; usedByok?: boolean };
    },
    immediate = false,
  ) => {
    if (!project) return;
    updateProjectById(
      project.id,
      (prev) => {
        const currChapters = readBookChapters(prev);
        const currMeta = parseBookMeta(prev);
        const patch = updater({ project: prev, chapters: currChapters, meta: currMeta });
        const nextChapters = patch.chapters ? renumberChapters(patch.chapters) : currChapters;
        const nextMeta = patch.meta || currMeta;
        if (patch.chapters) {
          const prevById = new Map(currChapters.map((c) => [c.id, c]));
          for (const nc of nextChapters) {
            const old = prevById.get(nc.id);
            if (!old || old.content !== nc.content || old.title !== nc.title) {
              chapterRevisionsRef.current[nc.id] = (chapterRevisionsRef.current[nc.id] || 0) + 1;
            }
          }
        }
        return {
          ...prev,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
          ...(patch.style !== undefined ? { style: patch.style } : {}),
          ...(patch.tone !== undefined ? { tone: patch.tone } : {}),
          ...(patch.audience !== undefined ? { audience: patch.audience } : {}),
          ...(patch.language !== undefined ? { language: patch.language } : {}),
          ...(patch.beginning !== undefined ? { beginning: patch.beginning } : {}),
          ...(patch.characters !== undefined ? { characters: patch.characters } : {}),
          ...(patch.providerMeta !== undefined ? { providerMeta: patch.providerMeta } : {}),
          narrationStyle: BOOK_WORKSPACE_TAG,
          bookSchemaVersion: 2,
          bookMeta: nextMeta,
          bookChapters: nextChapters,
          scenes: [],
          storyBody: compileFullStoryBody(nextChapters),
          ending: '',
        };
      },
      immediate,
    );
  };

  const updateMeta = (patch: Partial<BookDocumentMeta>, immediate = false) => {
    persistBookUpdate(
      ({ meta: curr }) => ({
        meta: { ...curr, ...patch },
      }),
      immediate,
    );
  };

  const updateLayout = (patch: Partial<BookDocumentMeta['layout']>) => {
    persistBookUpdate(({ meta: curr }) => ({
      meta: { ...curr, layout: { ...curr.layout, ...patch } },
    }));
  };

  const updateChapters = (updater: (curr: BookChapter[]) => BookChapter[], immediate = false) => {
    persistBookUpdate(
      ({ chapters: curr }) => ({
        chapters: updater(curr),
      }),
      immediate,
    );
  };

  const handleModelChange = (compositeKey: string) => {
    setSelectedModelKey(compositeKey);
    setModelErrorBanner(null);
    const { provider, modelId } = parseModelKey(compositeKey);
    if (project) {
      persistBookUpdate(
        ({ meta: curr }) => ({
          meta: { ...curr, selectedProvider: provider, selectedModel: modelId },
          providerMeta: {
            provider,
            model: modelId,
            usedByok: Boolean(getVaultStatus(provider)?.verified),
          },
        }),
        true,
      );
    }
  };

  const validateSelectedModel = (): { provider: ProviderId; model: string } | null => {
    const { provider, modelId } = parseModelKey(selectedModelKey);
    const found = textModels.find((m) => m.provider === provider && m.id === modelId);
    if (!found) {
      const msg = 'Select a supported text-generation AI model before generating.';
      setModelErrorBanner(msg);
      notify(msg, 'error');
      return null;
    }
    if (found.requiresUserKey && !getVaultStatus(provider)?.verified) {
      const msg = `${found.providerName} requires a verified API key before generating. Connect your key in the right panel or switch to a ready model.`;
      setModelErrorBanner(msg);
      notify(msg, 'error');
      setRightOpen(true);
      return null;
    }
    setModelErrorBanner(null);
    return { provider, model: modelId };
  };

  const createBookFromValues = async (opts: {
    title: string;
    summary: string;
    sourceText?: string;
    genre?: string;
    audience?: string;
    language?: string;
    style?: string;
    tone?: string;
    perspective?: string;
    setting?: string;
    chapterLength?: BookChapterLength;
    characters?: CharacterItem[];
    chapters: BookChapter[];
    subtitle?: string;
  }) => {
    const { provider, modelId } = parseModelKey(selectedModelKey);
    const newMeta: BookDocumentMeta = {
      ...DEFAULT_BOOK_META,
      subtitle: opts.subtitle || '',
      genre: opts.genre || draftGenre,
      perspective: opts.perspective || draftPerspective,
      chapterLength: opts.chapterLength || draftChapterLength,
      setting: opts.setting || draftSetting,
      selectedProvider: provider,
      selectedModel: modelId,
    };
    const safeChapters = renumberChapters(opts.chapters);
    const created = await createAndSelectProject({
      title: opts.title.trim() || 'Untitled Book',
      type: 'comic',
      summary: opts.summary.trim().slice(0, 1200),
      sourceText: opts.sourceText?.slice(0, BOOK_IMPORT_MAX_CHARS),
      style: opts.style || draftStyle,
      tone: opts.tone || draftTone,
      audience: opts.audience || draftAudience,
      language: opts.language || draftLanguage,
      narrationStyle: BOOK_WORKSPACE_TAG,
      bookSchemaVersion: 2,
      bookMeta: newMeta,
      bookChapters: safeChapters,
      storyBody: compileFullStoryBody(safeChapters),
      ending: '',
      characters: opts.characters || [],
      scenes: [],
      comicPages: [],
      providerMeta: {
        provider,
        model: modelId,
        usedByok: Boolean(getVaultStatus(provider)?.verified),
      },
    });
    setSelectedChapterIdx(0);
    return created;
  };

  const handleApplyTemplate = async (tpl: BookStarterTemplate) => {
    setDraftGenre(tpl.genre);
    setDraftAudience(tpl.audience);
    setDraftStyle(tpl.style);
    setDraftTone(tpl.tone);
    setDraftPerspective(tpl.perspective);
    setDraftChapterLength(tpl.chapterLength);
    setDraftChapterCount(tpl.chapterCount);
    setDraftIdea(tpl.idea);
    setDraftSetting(tpl.setting);
    setDraftTitle(tpl.id === 'blank' ? 'Untitled Book' : `${tpl.name} Draft`);

    await createBookFromValues({
      title: tpl.id === 'blank' ? 'Untitled Book' : `${tpl.name} Draft`,
      subtitle: tpl.subtitle,
      summary: tpl.idea,
      genre: tpl.genre,
      audience: tpl.audience,
      style: tpl.style,
      tone: tpl.tone,
      perspective: tpl.perspective,
      setting: tpl.setting,
      chapterLength: tpl.chapterLength,
      chapters: tpl.sampleChapters.map((c, idx) =>
        createBlankChapter(idx + 1, {
          title: c.title,
          summary: c.summary,
          keyEvents: c.keyEvents,
        }),
      ),
    });
    setTab(tpl.id === 'blank' ? 'write' : 'setup');
    notify(`Started from "${tpl.name}" template.`, 'success');
  };

  const handleImportDocument = async (file: File) => {
    setExtractingDoc(true);
    try {
      const { extractDocumentContent } = await import('../../lib/documentExtractor');
      const extracted = await extractDocumentContent(file);
      const cleanTitle = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Imported Book';
      const totalExtractedChars = extracted.text.length;
      const boundedText =
        totalExtractedChars > BOOK_IMPORT_MAX_CHARS
          ? extracted.text.slice(0, BOOK_IMPORT_MAX_CHARS)
          : extracted.text;
      const paragraphs = boundedText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      const targetCount = Math.min(BOOK_MAX_CHAPTERS, Math.max(1, draftChapterCount));
      const chunkSize = Math.max(1, Math.ceil(paragraphs.length / targetCount));
      const importedChapters: BookChapter[] = [];
      for (let i = 0; i < paragraphs.length && importedChapters.length < BOOK_MAX_CHAPTERS; i += chunkSize) {
        const isLastSlot = importedChapters.length === BOOK_MAX_CHAPTERS - 1;
        const slice = isLastSlot ? paragraphs.slice(i) : paragraphs.slice(i, i + chunkSize);
        const chunk = slice.join('\n\n');
        importedChapters.push(
          createBlankChapter(importedChapters.length + 1, {
            title: `Chapter ${importedChapters.length + 1}`,
            summary: chunk.slice(0, 400),
            content: chunk,
            imagePrompt: chunk.slice(0, 240),
          }),
        );
        if (isLastSlot) break;
      }

      await createBookFromValues({
        title: cleanTitle,
        summary: boundedText.slice(0, 400),
        sourceText: boundedText,
        chapters: importedChapters.length ? importedChapters : [createBlankChapter(1)],
      });
      setTab('write');
      if (totalExtractedChars > BOOK_IMPORT_MAX_CHARS) {
        notify(
          `Imported first ${BOOK_IMPORT_MAX_CHARS.toLocaleString()} of ${totalExtractedChars.toLocaleString()} characters into ${importedChapters.length} chapters.`,
          'info',
        );
      } else {
        notify(`Imported ${importedChapters.length} chapters (${boundedText.length.toLocaleString()} chars) from ${file.name}.`, 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Document import failed.', 'error');
    } finally {
      setExtractingDoc(false);
    }
  };

  const handleGenerateOutline = async () => {
    const validated = validateSelectedModel();
    if (!validated) return;
    if (!draftIdea.trim() && !draftTitle.trim() && !project?.sourceText?.trim()) {
      notify('Enter a book title, idea, or upload source material first.', 'error');
      return;
    }

    abortTextRef.current?.abort();
    const ctrl = new AbortController();
    abortTextRef.current = ctrl;
    setGeneratingOutline(true);
    setModelErrorBanner(null);

    try {
      const result = await apiRequest<{
        title: string;
        subtitle: string;
        description: string;
        setting: string;
        beginning: string;
        middle: string;
        ending: string;
        characters: CharacterItem[];
        chapters: Array<{
          chapterNumber: number;
          title: string;
          summary: string;
          keyEvents: string;
          characterFocus: string;
          imagePrompt: string;
        }>;
        providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
        quota?: QuotaSnapshot;
      }>('/api/ai/book/outline', {
        method: 'POST',
        signal: ctrl.signal,
        body: {
          title: draftTitle.trim() || undefined,
          idea: draftIdea.trim() || undefined,
          description: draftDescription.trim() || undefined,
          sourceText: project?.sourceText?.slice(0, 38000) || undefined,
          genre: draftGenre,
          audience: draftAudience,
          language: draftLanguage,
          style: draftStyle,
          tone: draftTone,
          chapterCount: Math.min(BOOK_MAX_CHAPTERS, Math.max(1, draftChapterCount)),
          chapterLength: draftChapterLength,
          perspective: draftPerspective,
          mainCharacters: draftCharactersText.trim() || undefined,
          setting: draftSetting.trim() || undefined,
          provider: validated.provider,
          model: validated.model,
        },
      });

      updateQuotaSnapshot(result.quota);
      const nextChapters: BookChapter[] = (result.chapters || []).map((c, idx) =>
        createBlankChapter(idx + 1, {
          title: c.title || `Chapter ${idx + 1}`,
          summary: c.summary || '',
          keyEvents: c.keyEvents || '',
          authorNotes: c.characterFocus ? `Character focus: ${c.characterFocus}` : '',
          imagePrompt: c.imagePrompt || '',
        }),
      );

      if (project) {
        persistBookUpdate(
          ({ meta: curr }) => ({
            title: result.title || project.title,
            summary: result.description || draftDescription || project.summary,
            style: draftStyle,
            tone: draftTone,
            audience: draftAudience,
            language: draftLanguage,
            beginning: result.beginning || '',
            characters: result.characters?.length ? result.characters : parseCharactersText(draftCharactersText),
            chapters: nextChapters,
            meta: {
              ...curr,
              subtitle: result.subtitle || curr.subtitle,
              genre: draftGenre,
              perspective: draftPerspective,
              chapterLength: draftChapterLength,
              setting: result.setting || draftSetting,
              middleArc: result.middle || '',
              bookEndingText: result.ending || '',
              selectedProvider: result.providerMeta.provider,
              selectedModel: result.providerMeta.model,
            },
            providerMeta: result.providerMeta,
          }),
          true,
        );
      } else {
        await createBookFromValues({
          title: result.title || draftTitle || 'Untitled Book',
          subtitle: result.subtitle || '',
          summary: result.description || draftDescription || draftIdea.slice(0, 260),
          genre: draftGenre,
          audience: draftAudience,
          language: draftLanguage,
          style: draftStyle,
          tone: draftTone,
          perspective: draftPerspective,
          setting: result.setting || draftSetting,
          chapterLength: draftChapterLength,
          characters: result.characters?.length ? result.characters : parseCharactersText(draftCharactersText),
          chapters: nextChapters,
        });
      }

      setDraftTitle(result.title || draftTitle);
      setSelectedChapterIdx(0);
      setTab('outline');
      notify(`Outline created with ${nextChapters.length} chapters using ${result.providerMeta.model}.`, 'success');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        notify('Outline generation cancelled.', 'info');
      } else {
        const msg = err instanceof Error ? err.message : 'Outline generation failed.';
        setModelErrorBanner(msg);
        notify(msg, 'error');
      }
    } finally {
      setGeneratingOutline(false);
    }
  };

  const generateSingleChapter = async (
    targetIdx: number,
    options: { skipConfirm?: boolean; signal?: AbortSignal; snapshotChapters?: BookChapter[] } = {},
  ): Promise<BookChapter | null> => {
    if (!project) return null;
    const sourceChapters = options.snapshotChapters || chaptersRef.current;
    const ch = sourceChapters[targetIdx];
    if (!ch) return null;

    const validated = validateSelectedModel();
    if (!validated) return null;

    if (!options.skipConfirm && countBookWords(ch.content || '') >= 30) {
      const ok = await confirm({
        title: `Replace "${ch.title}" content?`,
        message: 'Generating this chapter will replace its current written text. You can cancel to keep your edits.',
        confirmLabel: 'Replace & Generate',
        destructive: true,
      });
      if (!ok) return null;
    }

    setGeneratingChapterId(ch.id);
    setModelErrorBanner(null);

    try {
      const previousSummaries = sourceChapters
        .slice(0, targetIdx)
        .filter((prev) => prev.summary.trim() || prev.content.trim())
        .map((prev) => ({
          chapterNumber: prev.chapterNumber,
          title: prev.title,
          summary: (prev.summary || prev.content.slice(0, 450)).slice(0, 1100),
        }));

      const res = await apiRequest<{
        chapterTitle: string;
        content: string;
        summary: string;
        imagePrompt: string;
        providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
        quota?: QuotaSnapshot;
      }>('/api/ai/book/chapter', {
        method: 'POST',
        signal: options.signal,
        body: {
          bookTitle: project.title,
          subtitle: meta.subtitle || undefined,
          bookDescription: project.summary || undefined,
          genre: meta.genre || draftGenre,
          audience: project.audience || draftAudience,
          language: project.language || draftLanguage,
          style: project.style || draftStyle,
          tone: project.tone || draftTone,
          perspective: meta.perspective || draftPerspective,
          setting: meta.setting || undefined,
          characters: (project.characters || []).slice(0, 16),
          totalChapters: sourceChapters.length,
          chapterNumber: ch.chapterNumber,
          chapterTitle: ch.title,
          chapterSummary: ch.summary,
          keyEvents: ch.keyEvents || undefined,
          previousSummaries,
          targetWords: CHAPTER_TARGET_WORDS[meta.chapterLength || 'Medium'],
          additionalNotes: ch.authorNotes || undefined,
          provider: validated.provider,
          model: validated.model,
        },
      });

      const updatedChapter: BookChapter = {
        ...ch,
        title: res.chapterTitle || ch.title,
        content: res.content,
        summary: res.summary || ch.summary,
        imagePrompt: ch.imagePrompt || res.imagePrompt || '',
      };

      updateQuotaSnapshot(res.quota);
      persistBookUpdate(
        ({ chapters: curr, meta: currMeta }) => ({
          chapters: curr.map((item) => (item.id === ch.id ? updatedChapter : item)),
          meta: {
            ...currMeta,
            selectedProvider: res.providerMeta.provider,
            selectedModel: res.providerMeta.model,
          },
          providerMeta: res.providerMeta,
        }),
        true,
      );
      return updatedChapter;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        notify('Chapter generation cancelled.', 'info');
      } else {
        const msg = err instanceof Error ? err.message : 'Chapter generation failed.';
        setModelErrorBanner(msg);
        notify(msg, 'error');
      }
      return null;
    } finally {
      setGeneratingChapterId(null);
    }
  };

  const handleBatchGenerateRemaining = async () => {
    if (!project) return;
    const workingChapters = [...chaptersRef.current];
    const remaining = workingChapters
      .map((ch, idx) => ({ ch, idx }))
      .filter(({ ch }) => countBookWords(ch.content || '') < 30);

    if (remaining.length === 0) {
      notify('All chapters already have content. Select any chapter and click Regenerate to rewrite it.', 'info');
      return;
    }

    const validated = validateSelectedModel();
    if (!validated) return;

    batchCancelRef.current = false;
    abortTextRef.current?.abort();
    const ctrl = new AbortController();
    abortTextRef.current = ctrl;

    let completed = 0;
    for (const item of remaining) {
      if (batchCancelRef.current) break;
      setSelectedChapterIdx(item.idx);
      setBatchProgress({
        current: completed + 1,
        total: remaining.length,
        label: item.ch.title,
      });
      const updated = await generateSingleChapter(item.idx, {
        skipConfirm: true,
        signal: ctrl.signal,
        snapshotChapters: workingChapters,
      });
      if (!updated) {
        // Stop cleanly with clear error and let user switch model
        break;
      }
      workingChapters[item.idx] = updated;
      completed += 1;
    }

    setBatchProgress(null);
    if (completed > 0) {
      notify(
        batchCancelRef.current
          ? `Stopped after saving ${completed} chapter(s).`
          : `Generated & saved ${completed} chapter(s).`,
        'success',
      );
    }
  };

  const splitSelectionIntoChunks = (rawText: string, maxChunkChars = 9000): string[] => {
    if (rawText.length <= maxChunkChars) return [rawText];
    const paras = rawText.split(/\n{2,}/);
    const chunks: string[] = [];
    let current = '';
    for (const para of paras) {
      if (para.length > maxChunkChars) {
        if (current.trim()) {
          chunks.push(current.trim());
          current = '';
        }
        for (let i = 0; i < para.length; i += maxChunkChars) {
          chunks.push(para.slice(i, i + maxChunkChars));
        }
        continue;
      }
      const next = current ? `${current}\n\n${para}` : para;
      if (next.length > maxChunkChars) {
        chunks.push(current.trim());
        current = para;
      } else {
        current = next;
      }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks.length ? chunks : [rawText];
  };

  const handleRunAssist = async (payloadOrAction: BookSelectionPayload | BookAssistAction) => {
    if (!activeChapter || !project) return;
    const validated = validateSelectedModel();
    if (!validated) return;

    const payload: BookSelectionPayload =
      typeof payloadOrAction === 'string'
        ? {
            action: payloadOrAction,
            selectedText: activeChapter.content,
            selectionStart: 0,
            selectionEnd: activeChapter.content.length,
            isWholeChapter: true,
          }
        : payloadOrAction;

    const input = payload.selectedText;
    if (!input.trim()) {
      notify('Write or select some chapter text first.', 'info');
      return;
    }

    const boundProjectId = project.id;
    const boundChapterId = activeChapter.id;
    const boundChapterTitle = activeChapter.title;
    const boundRevision = chapterRevisionsRef.current[boundChapterId] || 0;

    setAssisting(true);
    setAssistProgress(null);
    setRightOpen(true);
    setModelErrorBanner(null);

    try {
      let combinedResult = '';
      let chunkCount = 1;
      const contextStr = `Book: ${project.title}. Chapter ${activeChapter.chapterNumber}: ${activeChapter.title}. ${activeChapter.summary}`.slice(
        0,
        2400,
      );

      if (payload.action === 'continue') {
        const tailInput = input.length > 9000 ? input.slice(-9000) : input;
        const res = await apiRequest<{
          text: string;
          providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
          quota?: QuotaSnapshot;
        }>('/api/ai/book/assist', {
          method: 'POST',
          body: {
            action: 'continue',
            text: tailInput,
            context: contextStr,
            language: project.language || draftLanguage,
            tone: project.tone || draftTone,
            style: project.style || draftStyle,
            provider: validated.provider,
            model: validated.model,
          },
        });
        updateQuotaSnapshot(res.quota);
        combinedResult = res.text;
      } else {
        const chunks = splitSelectionIntoChunks(input, 9000);
        chunkCount = chunks.length;
        const chunkOutputs: string[] = [];
        for (let i = 0; i < chunks.length; i++) {
          if (chunks.length > 1) {
            setAssistProgress(`Processing part ${i + 1} of ${chunks.length}...`);
          }
          const res = await apiRequest<{
            text: string;
            providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
            quota?: QuotaSnapshot;
          }>('/api/ai/book/assist', {
            method: 'POST',
            body: {
              action: payload.action,
              text: chunks[i],
              context:
                chunks.length > 1
                  ? `${contextStr} (Part ${i + 1} of ${chunks.length}; preserve exact narrative flow.)`
                  : contextStr,
              language: project.language || draftLanguage,
              tone: project.tone || draftTone,
              style: project.style || draftStyle,
              provider: validated.provider,
              model: validated.model,
            },
          });
          updateQuotaSnapshot(res.quota);
          chunkOutputs.push(res.text);
        }

        if (payload.action === 'summarize' && chunkOutputs.length > 1) {
          setAssistProgress('Combining section summaries...');
          const synth = await apiRequest<{
            text: string;
            quota?: QuotaSnapshot;
          }>('/api/ai/book/assist', {
            method: 'POST',
            body: {
              action: 'summarize',
              text: chunkOutputs.join('\n\n'),
              context: contextStr,
              language: project.language || draftLanguage,
              tone: project.tone || draftTone,
              style: project.style || draftStyle,
              provider: validated.provider,
              model: validated.model,
            },
          });
          updateQuotaSnapshot(synth.quota);
          combinedResult = synth.text;
        } else {
          combinedResult = chunkOutputs.join('\n\n');
        }
      }

      setAssistResult({
        projectId: boundProjectId,
        chapterId: boundChapterId,
        chapterTitle: boundChapterTitle,
        chapterRevision: boundRevision,
        action: payload.action,
        text: combinedResult,
        originalSelection: input,
        selectionStart: payload.selectionStart,
        selectionEnd: payload.selectionEnd,
        isWholeChapter: payload.isWholeChapter,
        chunkCount,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Writing assistant failed.';
      setModelErrorBanner(msg);
      notify(msg, 'error');
    } finally {
      setAssisting(false);
      setAssistProgress(null);
    }
  };

  const applyAssistSuggestion = async (mode: 'append' | 'replace_selection' | 'save_summary') => {
    if (!assistResult || !activeChapter || !project) return;
    if (project.id !== assistResult.projectId || activeChapter.id !== assistResult.chapterId) {
      notify('Switch back to the originating book & chapter before applying this suggestion.', 'error');
      return;
    }

    const currentRevision = chapterRevisionsRef.current[activeChapter.id] || 0;
    const currentSlice = activeChapter.content.slice(
      assistResult.selectionStart,
      assistResult.selectionEnd,
    );
    const isStale =
      mode !== 'save_summary' &&
      (currentRevision !== assistResult.chapterRevision ||
        (mode === 'replace_selection' && currentSlice !== assistResult.originalSelection));

    if (isStale && mode === 'replace_selection') {
      notify('This chapter changed after the suggestion was generated. Copy the suggestion or re-run AI Assist so your edits are not overwritten.', 'error');
      return;
    }

    if (mode === 'save_summary') {
      updateChapters(
        (curr) =>
          curr.map((c) => (c.id === activeChapter.id ? { ...c, summary: assistResult.text } : c)),
        true,
      );
      notify('Saved summary to chapter notes.', 'success');
      setAssistResult(null);
      return;
    }

    if (mode === 'append') {
      updateChapters((curr) =>
        curr.map((c) =>
          c.id === activeChapter.id
            ? { ...c, content: `${c.content.trim()}\n\n${assistResult.text}`.trim() }
            : c,
        ),
      );
      notify('Appended suggestion to chapter.', 'success');
      setAssistResult(null);
      return;
    }

    if (assistResult.isWholeChapter) {
      const confirmed = await confirm({
        title: `Replace entire "${assistResult.chapterTitle}" chapter?`,
        message: 'This will replace all written prose in this chapter with the AI suggestion.',
        confirmLabel: 'Replace Whole Chapter',
        destructive: true,
      });
      if (!confirmed) return;
    }

    updateChapters((curr) =>
      curr.map((c) => {
        if (c.id !== activeChapter.id) return c;
        const prefix = c.content.slice(0, assistResult.selectionStart);
        const suffix = c.content.slice(assistResult.selectionEnd);
        return {
          ...c,
          content: `${prefix}${assistResult.text}${suffix}`,
        };
      }),
    );
    notify(
      assistResult.isWholeChapter
        ? 'Replaced entire chapter with suggestion.'
        : 'Replaced selected passage with suggestion.',
      'success',
    );
    setAssistResult(null);
  };

  const handleGenerateArtwork = async (
    target: 'cover' | BookChapter,
    overrideConfig?: AiHordeSuggestedConfig,
  ) => {
    if (!project) return;
    const isCover = target === 'cover';
    const targetKey = isCover ? 'cover' : target.id;
    const promptBase = isCover
      ? `Book cover illustration for "${project.title}". ${meta.subtitle || project.summary || ''}`
      : target.imagePrompt || `${project.title} — ${target.title}. ${target.summary || ''}`;
    const prompt = promptBase.trim().slice(0, 380);
    if (!prompt) {
      notify('Add an illustration prompt first.', 'error');
      return;
    }

    abortArtRef.current?.abort();
    const ctrl = new AbortController();
    abortArtRef.current = ctrl;
    setArtRecovery(null);
    setGeneratingArtTarget(targetKey);

    try {
      let finalDataUrl: string;
      let finalMime = 'image/webp';
      let modelLabel = 'AI Horde';

      if (artEngine === 'cloudflare') {
        if (!cloudflareVault?.verified) {
          throw new Error('Connect a Cloudflare Workers AI API key in Settings / Vault before using Cloudflare.');
        }
        const cfModel = cloudflareModels[0]?.id || '@cf/stabilityai/stable-diffusion-xl-base-1.0';
        setArtProgress({
          phase: 'generating',
          queuePosition: null,
          waitTimeSec: null,
          isPossible: true,
          message: 'Generating via Cloudflare Workers AI...',
        });
        const cfRes = await apiRequest<{
          dataUrl: string;
          mimeType: string;
          model: string;
          quota?: QuotaSnapshot;
        }>('/api/ai/image', {
          method: 'POST',
          signal: ctrl.signal,
          body: {
            prompt: `${prompt}, ${project.style || 'book illustration'} style`,
            style: project.style || 'Editorial Illustration',
            aspectRatio: isCover ? '3:4' : '4:3',
            provider: 'cloudflare',
            model: cfModel,
          },
        });
        updateQuotaSnapshot(cfRes.quota);
        finalDataUrl = cfRes.dataUrl;
        finalMime = cfRes.mimeType || 'image/png';
        modelLabel = cfRes.model || 'Cloudflare AI';
      } else {
        setArtProgress({
          phase: 'submitting',
          queuePosition: null,
          waitTimeSec: null,
          isPossible: true,
          message: 'Submitting artwork request to free AI Horde...',
        });
        const res = await generateImageWithAiHorde({
          prompt: `${prompt}, ${project.style || 'editorial book illustration'} style, clean detailed art`,
          style: project.style || 'Editorial',
          aspectRatio: overrideConfig?.aspectRatio || (isCover ? '3:4' : '4:3'),
          ...(overrideConfig ? { width: overrideConfig.width, height: overrideConfig.height } : {}),
          model: overrideConfig?.model || 'auto',
          steps: overrideConfig?.steps ?? FREE_DEFAULT_STEPS,
          samplerName: overrideConfig?.samplerName ?? FREE_DEFAULT_SAMPLER,
          allowDowngrade: overrideConfig?.allowDowngrade ?? true,
          signal: ctrl.signal,
          onProgress: (p) => setArtProgress(p),
        });
        finalDataUrl = res.dataUrl;
        finalMime = res.mimeType || 'image/webp';
        modelLabel = res.model;
      }

      const assetId = `book_art_${project.id}_${Date.now()}`;
      await saveMediaAsset({
        id: assetId,
        projectId: project.id,
        kind: 'image',
        mimeType: finalMime,
        dataUrl: finalDataUrl,
        name: isCover ? 'cover.webp' : `${target.title}.webp`,
        createdAt: new Date().toISOString(),
      });
      setMediaMap((prev) => new Map(prev).set(assetId, finalDataUrl));

      if (isCover) {
        updateMeta({ coverMediaAssetId: assetId, coverAttribution: undefined }, true);
      } else {
        updateChapters(
          (curr) =>
            curr.map((c) =>
              c.id === target.id ? { ...c, mediaAssetId: assetId, imageAttribution: undefined } : c,
            ),
          true,
        );
      }
      setArtProgress({
        phase: 'completed',
        queuePosition: 0,
        waitTimeSec: 0,
        isPossible: true,
        message: `Completed (${modelLabel})`,
      });
      notify(`Artwork ready (${modelLabel}).`, 'success');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        notify('Artwork generation cancelled.', 'info');
      } else if (err instanceof AiHordeClientError && err.suggestedConfig) {
        setArtRecovery({
          target: targetKey,
          message: err.message,
          code: err.code,
          requiredKudos: err.requiredKudos,
          suggestedConfig: err.suggestedConfig,
        });
        notify(err.message, 'error');
      } else {
        notify(err instanceof Error ? err.message : 'Artwork generation failed.', 'error');
      }
    } finally {
      setGeneratingArtTarget(null);
    }
  };

  const handleSelectStockImage = async (
    target: 'cover' | string,
    payload: SelectedStockImagePayload,
  ) => {
    if (!project) return;
    const assetId = `book_stock_${project.id}_${Date.now()}`;
    await saveMediaAsset({
      id: assetId,
      projectId: project.id,
      kind: 'image',
      mimeType: payload.mimeType || 'image/jpeg',
      dataUrl: payload.imageUrl,
      name: `${payload.item.provider}-${payload.item.externalId}.jpg`,
      createdAt: new Date().toISOString(),
    });
    setMediaMap((prev) => new Map(prev).set(assetId, payload.imageUrl));
    if (target === 'cover') {
      updateMeta({ coverMediaAssetId: assetId, coverAttribution: payload.attribution }, true);
    } else {
      updateChapters(
        (curr) =>
          curr.map((c) =>
            c.id === target
              ? { ...c, mediaAssetId: assetId, imageAttribution: payload.attribution }
              : c,
          ),
        true,
      );
    }
    setStockModalTarget(null);
    notify(`Inserted ${payload.item.sourceName} image.`, 'success');
  };

  const handleApplyCrop = async (res: CroppedImageResult) => {
    if (!project || !cropTarget) return;
    const assetId = `book_upload_${project.id}_${Date.now()}`;
    await saveMediaAsset({
      id: assetId,
      projectId: project.id,
      kind: 'image',
      mimeType: res.mimeType,
      dataUrl: res.dataUrl,
      name: res.name || 'book-image.png',
      createdAt: new Date().toISOString(),
    });
    setMediaMap((prev) => new Map(prev).set(assetId, res.dataUrl));
    if (cropTarget === 'cover') {
      updateMeta({ coverMediaAssetId: assetId, coverAttribution: undefined }, true);
    } else {
      updateChapters(
        (curr) =>
          curr.map((c) =>
            c.id === cropTarget
              ? { ...c, mediaAssetId: assetId, imageAttribution: undefined }
              : c,
          ),
        true,
      );
    }
    setCropFile(null);
    setCropTarget(null);
    notify('Image applied.', 'success');
  };

  const handleOpenAdjustExisting = async (target: 'cover' | string, src: string) => {
    try {
      const resp = await fetch(src);
      const blob = await resp.blob();
      setCropFile(new File([blob], 'book-image.png', { type: blob.type || 'image/png' }));
      setCropTarget(target);
    } catch {
      notify('Could not open image for cropping (external host may restrict canvas editing).', 'error');
    }
  };

  const handleExport = async (format: 'pdf' | 'print' | 'docx' | 'epub') => {
    if (!project) return;
    setExporting(format);
    try {
      const { exportBookDocx, exportBookEpub, exportBookPdf } = await import('../../lib/bookExporters');
      if (format === 'pdf') {
        await exportBookPdf(project, chapters, meta, mediaMap, { printFriendly: false });
      } else if (format === 'print') {
        await exportBookPdf(project, chapters, meta, mediaMap, { printFriendly: true });
      } else if (format === 'docx') {
        await exportBookDocx(project, chapters, meta, mediaMap);
      } else {
        await exportBookEpub(project, chapters, meta, mediaMap);
      }
      notify(
        `Exported ${format === 'print' ? 'print-friendly PDF' : format.toUpperCase()} successfully.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : `Export failed (${format}).`, 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleAddChapter = () => {
    if (!project) return;
    if (chapters.length >= BOOK_MAX_CHAPTERS) {
      notify(`Books support up to ${BOOK_MAX_CHAPTERS} chapters.`, 'info');
      return;
    }
    const idx = chapters.length;
    updateChapters((curr) => [...curr, createBlankChapter(curr.length + 1)]);
    setSelectedChapterIdx(idx);
  };

  const handleMoveChapter = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= chapters.length) return;
    updateChapters((curr) => {
      const next = [...curr];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setSelectedChapterIdx(target);
  };

  const handleDeleteChapter = (idx: number) => {
    if (chapters.length <= 1) {
      notify('A book must keep at least 1 chapter.', 'info');
      return;
    }
    updateChapters((curr) => curr.filter((_, i) => i !== idx));
    setSelectedChapterIdx(Math.max(0, idx - 1));
  };

  const handleRenameSubmit = async () => {
    if (!project || !renameDraft.trim()) return;
    try {
      await renameProject(project.id, renameDraft.trim());
      setRenamingOpen(false);
      notify('Book renamed.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to rename book.', 'error');
    }
  };

  const handleDeleteBook = async () => {
    if (!project) return;
    const ok = await confirm({
      title: 'Delete this book?',
      message: `"${project.title}" will be deleted from your Book Studio. Video and Music projects are untouched.`,
      confirmLabel: 'Delete Book',
      destructive: true,
    });
    if (ok) await removeProject(project.id);
  };

  const currentPageSizeSpec = BOOK_PAGE_SIZES[meta.layout.pageSize] || BOOK_PAGE_SIZES['6x9'];

  const renderStockQueryForTarget = (target: 'cover' | string | null): string => {
    if (!target || !project) return '';
    if (target === 'cover') {
      return extractVisualSearchQuery(
        {
          title: project.title,
          description: meta.subtitle || project.summary || '',
          imagePrompt: meta.setting || '',
        },
        stockQueryVariant,
      );
    }
    const ch = chapters.find((c) => c.id === target);
    if (!ch) return '';
    return extractVisualSearchQuery(
      {
        title: ch.title,
        imagePrompt: ch.imagePrompt,
        description: ch.summary,
        narration: ch.content,
      },
      stockQueryVariant,
    );
  };

  const renderModelStatusBadge = () => {
    if (!activeModelMeta) return null;
    if (activeModelMeta.requiresUserKey && !activeProviderVault?.verified) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
          Key needed
        </span>
      );
    }
    if (activeProviderVault?.verified) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
          <CheckCircle2 className="w-3 h-3" /> Connected
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
        Ready
      </span>
    );
  };

  return (
    <StudioLayout title="Book" domain="book" hideWorkflowBar>
      <div className="space-y-4">
        {/* Top Studio Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242B3D]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setLeftOpen((v) => !v)}
              title={leftOpen ? 'Hide chapters sidebar' : 'Show chapters sidebar'}
              className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
            >
              {leftOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
            </button>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                {project ? project.title : 'Book Studio'}
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{chapters.length} / {BOOK_MAX_CHAPTERS} chapters</span>
                <span>·</span>
                <span className="font-mono-num">{stats.totalWords.toLocaleString()} words</span>
                <span>·</span>
                <span className="font-mono-num">~{stats.estimatedPages} pp ({currentPageSizeSpec.shortLabel})</span>
                {activeModelMeta && (
                  <>
                    <span>·</span>
                    <span className="truncate max-w-[180px] text-indigo-600 dark:text-indigo-400 font-medium">
                      {activeModelMeta.label}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Compact Tab Navigation */}
            <div className="inline-flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-[#10141F] border border-slate-200 dark:border-[#242B3D]">
              {(
                [
                  { id: 'setup', label: 'Setup', icon: BookOpen },
                  { id: 'outline', label: 'Outline', icon: ListTree },
                  { id: 'write', label: 'Write', icon: PenTool },
                  { id: 'export', label: 'Layout & Export', icon: Layout },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                    tab === id
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>

            {project && (
              <>
                <ProjectSyncStatusInline
                  projectId={project.id}
                  onOpenConflict={() => setConflictOpen(true)}
                />
                <button
                  type="button"
                  onClick={() => setVersionsOpen(true)}
                  title="Version snapshots"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                >
                  <History className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Snapshots</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void saveNow(undefined, project.id).then(
                      () => notify('Book saved.', 'success'),
                      (err) => notify(err instanceof Error ? err.message : 'Cloud save failed.', 'error'),
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                >
                  {projectSyncInfo?.status === 'saving' || projectSyncInfo?.status === 'syncing' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                  ) : projectSyncInfo?.status === 'synced' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {projectSyncInfo?.status === 'syncing' || projectSyncInfo?.status === 'saving'
                      ? 'Saving'
                      : 'Save'}
                  </span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setRightOpen((v) => !v)}
              title={rightOpen ? 'Hide AI assistant sidebar' : 'Show AI assistant sidebar'}
              className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
            >
              {rightOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <LocalDraftUploadBanner />

        {/* Clear Model Failure Banner (Zero silent substitution) */}
        {modelErrorBanner && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <div>
                <p className="font-semibold">AI generation stopped — your work is safe</p>
                <p className="opacity-90 mt-0.5">{modelErrorBanner}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setRightOpen(true);
                  requestAnimationFrame(() =>
                    modelSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
                  );
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-500"
              >
                Switch Model
              </button>
              <button
                type="button"
                onClick={() => setModelErrorBanner(null)}
                aria-label="Dismiss error"
                className="p-1 rounded hover:bg-rose-500/20"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* 3-Pane Studio Shell */}
        <div className="flex flex-col lg:flex-row gap-4 items-start">
          {/* LEFT SIDEBAR: Projects & Chapters */}
          {leftOpen && (
            <aside className="w-full lg:w-64 shrink-0 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-3.5 space-y-4">
              {/* Book Selector & Actions */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Your Books
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleApplyTemplate(BOOK_STARTER_TEMPLATES[BOOK_STARTER_TEMPLATES.length - 1])
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                  >
                    <Plus className="w-3 h-3" /> New
                  </button>
                </div>

                {bookProjects.length > 0 ? (
                  <select
                    value={project?.id || ''}
                    onChange={(e) => {
                      const found = bookProjects.find((b) => b.id === e.target.value);
                      if (found) setActiveProjectForDomain('book', found);
                    }}
                    aria-label="Select book project"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100"
                  >
                    {bookProjects.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">No books yet.</p>
                )}

                {project && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRenameDraft(project.title);
                        setRenamingOpen((v) => !v);
                      }}
                      className="flex-1 px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      title="Duplicate book"
                      onClick={() => void duplicateProject(project)}
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Delete book"
                      onClick={() => void handleDeleteBook()}
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {renamingOpen && (
                  <div className="flex gap-1">
                    <input
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      aria-label="New book title"
                      className="flex-1 px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#0B0F19]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleRenameSubmit()}
                      className="px-2 py-1 text-xs font-semibold rounded bg-indigo-600 text-white"
                    >
                      OK
                    </button>
                  </div>
                )}
              </div>

              {/* Chapters List (up to 40) */}
              {project && (
                <div className="space-y-2 border-t border-slate-200 dark:border-[#242B3D] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Chapters ({chapters.length}/{BOOK_MAX_CHAPTERS})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddChapter}
                      className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      <Plus className="w-3 h-3" /> Add
                    </button>
                  </div>

                  <div className="space-y-1 max-h-[460px] overflow-y-auto pr-0.5">
                    {chapters.map((ch, idx) => {
                      const wc = countBookWords(ch.content || '');
                      const active = idx === selectedChapterIdx;
                      return (
                        <div
                          key={ch.id}
                          onClick={() => {
                            setSelectedChapterIdx(idx);
                            if (tab === 'setup') setTab('write');
                          }}
                          className={`group rounded-lg px-2 py-1.5 cursor-pointer border transition-colors ${
                            active
                              ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/15'
                              : 'border-transparent hover:bg-slate-50 dark:hover:bg-[#1C2232]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                              {ch.chapterNumber}. {ch.title || `Chapter ${ch.chapterNumber}`}
                            </span>
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                wc >= 50 ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                              }`}
                            />
                          </div>
                          <div className="flex items-center justify-between mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                            <span className="font-mono-num">
                              {wc} w{ch.mediaAssetId ? ' · art' : ''}
                            </span>
                            <div
                              className="hidden group-hover:flex items-center gap-0.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveChapter(idx, -1)}
                                aria-label="Move chapter up"
                                className="p-0.5 hover:text-indigo-500 disabled:opacity-30"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === chapters.length - 1}
                                onClick={() => handleMoveChapter(idx, 1)}
                                aria-label="Move chapter down"
                                className="p-0.5 hover:text-indigo-500 disabled:opacity-30"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteChapter(idx)}
                                aria-label="Delete chapter"
                                className="p-0.5 hover:text-rose-500"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick Progress Summary */}
              {project && (
                <div className="border-t border-slate-200 dark:border-[#242B3D] pt-3 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
                  <div className="flex justify-between">
                    <span>Drafted chapters</span>
                    <span className="font-mono-num text-slate-700 dark:text-slate-200">
                      {stats.completedChapters}/{chapters.length}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Illustrated</span>
                    <span className="font-mono-num text-slate-700 dark:text-slate-200">
                      {stats.illustratedChapters}/{chapters.length}
                    </span>
                  </div>
                </div>
              )}
            </aside>
          )}

          {/* CENTER WORKSPACE */}
          <main className="flex-1 min-w-0 w-full space-y-4">
            {/* TAB 1: SETUP (Start a Book + Configuration) */}
            {tab === 'setup' && (
              <div className="space-y-4">
                {/* Starter Templates */}
                <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Start From a Template or Upload Source Material
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Pick a preset structure, start blank, or import a PDF, DOCX, or TXT manuscript.
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] hover:border-indigo-500 cursor-pointer">
                      {extractingDoc ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                      ) : (
                        <Upload className="w-3.5 h-3.5 text-indigo-500" />
                      )}
                      {extractingDoc ? 'Importing...' : 'Upload PDF / DOCX / TXT'}
                      <input
                        type="file"
                        accept=".pdf,.docx,.txt,.md"
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleImportDocument(f);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>

                  <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2">
                    {BOOK_STARTER_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => void handleApplyTemplate(tpl)}
                        className="text-left p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50/60 dark:bg-[#0B0F19] hover:border-indigo-500 transition-colors space-y-1"
                      >
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">{tpl.name}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {tpl.genre} · {tpl.chapterCount} ch
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Book Concept & Configuration Form */}
                <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-indigo-500" />
                      Book Configuration
                    </h2>
                    {renderModelStatusBadge()}
                  </div>

                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Book Title
                      </label>
                      <input
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        placeholder="e.g., The Lanterns of Sable Isle"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Short Description / Tagline
                      </label>
                      <input
                        value={draftDescription}
                        onChange={(e) => setDraftDescription(e.target.value)}
                        placeholder="One-sentence hook for readers..."
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Book Idea &amp; Premise
                    </label>
                    <textarea
                      rows={3}
                      value={draftIdea}
                      onChange={(e) => setDraftIdea(e.target.value)}
                      placeholder="Describe the core plot, themes, or topics you want your book to explore..."
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                    />
                  </div>

                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Genre</label>
                      <select
                        value={draftGenre}
                        onChange={(e) => setDraftGenre(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      >
                        {GENRE_OPTIONS.map((g) => (
                          <option key={g}>{g}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Target Audience</label>
                      <select
                        value={draftAudience}
                        onChange={(e) => setDraftAudience(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      >
                        {AUDIENCE_OPTIONS.map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Language</label>
                      <select
                        value={draftLanguage}
                        onChange={(e) => setDraftLanguage(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      >
                        {LANGUAGE_OPTIONS.map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Perspective</label>
                      <select
                        value={draftPerspective}
                        onChange={(e) => setDraftPerspective(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      >
                        {PERSPECTIVE_OPTIONS.map((p) => (
                          <option key={p}>{p}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Writing Style</label>
                      <input
                        value={draftStyle}
                        onChange={(e) => setDraftStyle(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Tone</label>
                      <input
                        value={draftTone}
                        onChange={(e) => setDraftTone(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Chapters (1–{BOOK_MAX_CHAPTERS})
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={BOOK_MAX_CHAPTERS}
                        value={draftChapterCount}
                        onChange={(e) =>
                          setDraftChapterCount(
                            Math.min(BOOK_MAX_CHAPTERS, Math.max(1, Number(e.target.value) || 1)),
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Chapter Length</label>
                      <select
                        value={draftChapterLength}
                        onChange={(e) => setDraftChapterLength(e.target.value as BookChapterLength)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      >
                        <option value="Short">Short (~650 words)</option>
                        <option value="Medium">Medium (~1,100 words)</option>
                        <option value="Long">Long (~1,800 words)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Main Characters (one per line: Name: role/description)
                      </label>
                      <textarea
                        rows={3}
                        value={draftCharactersText}
                        onChange={(e) => setDraftCharactersText(e.target.value)}
                        placeholder="Clara Vance: Curious cartographer with a brass compass"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Setting &amp; World-Building
                      </label>
                      <textarea
                        rows={3}
                        value={draftSetting}
                        onChange={(e) => setDraftSetting(e.target.value)}
                        placeholder="Time period, geography, mood, or rules of your world..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                  </div>

                  {/* Primary AI Model Picker (Right inside Setup too!) */}
                  <div className="pt-2 border-t border-slate-200 dark:border-[#242B3D]">
                    <ModelSelectWithQuota
                      label="AI Text Provider & Model for This Book"
                      task="text"
                      models={models}
                      providers={providers}
                      vaultStatuses={vaultStatuses}
                      usageSnapshots={usageSnapshots}
                      value={selectedModelKey}
                      onChange={handleModelChange}
                      onConnected={(status, quota) => {
                        updateVaultStatus(status);
                        updateQuotaSnapshot(quota);
                      }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      disabled={generatingOutline}
                      onClick={() => void handleGenerateOutline()}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
                    >
                      {generatingOutline ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Wand2 className="w-4 h-4" />
                      )}
                      {generatingOutline ? 'Generating Outline...' : 'Generate Book Outline'}
                    </button>
                    {generatingOutline && (
                      <button
                        type="button"
                        onClick={() => abortTextRef.current?.abort()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                      >
                        <Square className="w-3 h-3" /> Cancel
                      </button>
                    )}
                    {project && (
                      <button
                        type="button"
                        onClick={() => setTab('write')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] ml-auto"
                      >
                        Go to Chapter Editor <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: OUTLINE (Edit Structure & Chapters before drafting) */}
            {tab === 'outline' && (
              <div className="space-y-4">
                {!project ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-12 text-center space-y-3">
                    <ListTree className="w-8 h-8 text-slate-400 mx-auto" />
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">No book outline yet</p>
                    <p className="text-xs text-slate-500">Create a book or generate an outline from Setup.</p>
                    <button
                      type="button"
                      onClick={() => setTab('setup')}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white"
                    >
                      Open Setup
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Book Overview &amp; Story Arc
                        </h2>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={generatingOutline}
                            onClick={() => void handleGenerateOutline()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                          >
                            {generatingOutline ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                            )}
                            Regenerate Outline
                          </button>
                          <button
                            type="button"
                            onClick={() => setTab('write')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
                          >
                            Start Writing <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid sm:grid-cols-2 gap-3 text-xs">
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Title</label>
                          <input
                            value={project.title}
                            onChange={(e) => persistBookUpdate(() => ({ title: e.target.value }))}
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Subtitle</label>
                          <input
                            value={meta.subtitle}
                            onChange={(e) => updateMeta({ subtitle: e.target.value })}
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                      </div>

                      <div className="text-xs">
                        <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Book Description
                        </label>
                        <textarea
                          rows={2}
                          value={project.summary}
                          onChange={(e) => persistBookUpdate(() => ({ summary: e.target.value }))}
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>

                      <div className="grid sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Beginning</label>
                          <textarea
                            rows={2}
                            value={project.beginning || ''}
                            onChange={(e) => persistBookUpdate(() => ({ beginning: e.target.value }))}
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Middle</label>
                          <textarea
                            rows={2}
                            value={meta.middleArc}
                            onChange={(e) => updateMeta({ middleArc: e.target.value })}
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">Ending</label>
                          <textarea
                            rows={2}
                            value={meta.bookEndingText}
                            onChange={(e) => updateMeta({ bookEndingText: e.target.value })}
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Editable Chapter Plan */}
                    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Table of Contents &amp; Chapter Plan ({chapters.length} / {BOOK_MAX_CHAPTERS})
                        </h3>
                        <button
                          type="button"
                          onClick={handleAddChapter}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Chapter
                        </button>
                      </div>

                      <div className="space-y-2.5">
                        {chapters.map((ch, idx) => (
                          <div
                            key={ch.id}
                            className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50/50 dark:bg-[#0B0F19] p-3.5 space-y-2"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-mono-num font-bold text-indigo-600 dark:text-indigo-400 w-7 shrink-0">
                                {ch.chapterNumber}.
                              </span>
                              <input
                                value={ch.title}
                                onChange={(e) =>
                                  updateChapters((curr) =>
                                    curr.map((c) => (c.id === ch.id ? { ...c, title: e.target.value } : c)),
                                  )
                                }
                                placeholder="Chapter title"
                                className="flex-1 px-2.5 py-1.5 text-xs font-semibold rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
                              />
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveChapter(idx, -1)}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-[#1C2232] disabled:opacity-30"
                                aria-label="Move chapter up"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === chapters.length - 1}
                                onClick={() => handleMoveChapter(idx, 1)}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-[#1C2232] disabled:opacity-30"
                                aria-label="Move chapter down"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteChapter(idx)}
                                className="p-1 rounded text-slate-400 hover:text-rose-500"
                                aria-label="Delete chapter"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="grid sm:grid-cols-2 gap-2 pl-9 text-xs">
                              <input
                                value={ch.summary}
                                onChange={(e) =>
                                  updateChapters((curr) =>
                                    curr.map((c) => (c.id === ch.id ? { ...c, summary: e.target.value } : c)),
                                  )
                                }
                                placeholder="Chapter summary..."
                                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
                              />
                              <input
                                value={ch.keyEvents}
                                onChange={(e) =>
                                  updateChapters((curr) =>
                                    curr.map((c) => (c.id === ch.id ? { ...c, keyEvents: e.target.value } : c)),
                                  )
                                }
                                placeholder="Key events / beats..."
                                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: WRITE & ILLUSTRATE */}
            {tab === 'write' && (
              <div className="space-y-4">
                {!project || !activeChapter ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-12 text-center space-y-3">
                    <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">No book open yet</p>
                    <button
                      type="button"
                      onClick={() => setTab('setup')}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white"
                    >
                      Start a Book
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Active Chapter Header + Generation Controls */}
                    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <span className="text-xs font-mono-num font-bold px-2 py-1 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                            CH {activeChapter.chapterNumber}
                          </span>
                          <input
                            value={activeChapter.title}
                            onChange={(e) =>
                              updateChapters((curr) =>
                                curr.map((c) =>
                                  c.id === activeChapter.id ? { ...c, title: e.target.value } : c,
                                ),
                              )
                            }
                            aria-label="Chapter title"
                            className="flex-1 text-base font-bold bg-transparent text-slate-900 dark:text-white focus:outline-none border-b border-transparent focus:border-indigo-500 pb-0.5"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={generatingChapterId !== null || batchProgress !== null}
                            onClick={() => void generateSingleChapter(selectedChapterIdx)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
                          >
                            {generatingChapterId === activeChapter.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {countBookWords(activeChapter.content) >= 30
                              ? 'Regenerate Chapter'
                              : 'Generate Chapter'}
                          </button>

                          {batchProgress ? (
                            <button
                              type="button"
                              onClick={() => {
                                batchCancelRef.current = true;
                                abortTextRef.current?.abort();
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                            >
                              <Square className="w-3 h-3" /> Stop ({batchProgress.current}/{batchProgress.total})
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={generatingChapterId !== null}
                              onClick={() => void handleBatchGenerateRemaining()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] disabled:opacity-50"
                            >
                              <Wand2 className="w-3.5 h-3.5 text-indigo-500" />
                              Draft Remaining
                            </button>
                          )}
                        </div>
                      </div>

                      {batchProgress && (
                        <div className="space-y-1">
                          <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-300">
                            <span>Drafting {batchProgress.label}...</span>
                            <span className="font-mono-num">
                              {batchProgress.current} of {batchProgress.total}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-[#242B3D] overflow-hidden">
                            <div
                              className="h-full bg-indigo-600 transition-all"
                              style={{
                                width: `${Math.round((batchProgress.current / batchProgress.total) * 100)}%`,
                              }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Rich Text Editor */}
                    <BookRichEditor
                      value={activeChapter.content}
                      onChange={(next) =>
                        updateChapters((curr) =>
                          curr.map((c) => (c.id === activeChapter.id ? { ...c, content: next } : c)),
                        )
                      }
                      onAssist={(payload) => void handleRunAssist(payload)}
                      assisting={assisting}
                      fontFamily={meta.layout.fontFamily}
                      countInBook={(needle, cs) => countOccurrencesInBook(chapters, needle, cs)}
                      onFindReplaceAllInBook={(find, rep, cs) => {
                        const res = replaceAllInBook(chapters, find, rep, cs);
                        if (res.replacements > 0) updateChapters(() => res.chapters, true);
                        return res.replacements;
                      }}
                    />

                    {/* Chapter Illustration Panel (AI Horde + Cloudflare BYOK + Pixabay/Unsplash + Upload) */}
                    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                          <ImageIcon className="w-4 h-4 text-indigo-500" />
                          Chapter Illustration
                        </h3>
                        <select
                          aria-label="Illustration placement"
                          value={activeChapter.imagePosition}
                          onChange={(e) =>
                            updateChapters((curr) =>
                              curr.map((c) =>
                                c.id === activeChapter.id
                                  ? { ...c, imagePosition: e.target.value as BookImagePosition }
                                  : c,
                              ),
                            )
                          }
                          className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        >
                          <option value="top">Top of chapter</option>
                          <option value="bottom">Bottom of chapter</option>
                          <option value="split">Header accent</option>
                          <option value="full">Large feature art</option>
                        </select>
                      </div>

                      <div className="grid sm:grid-cols-12 gap-4 items-start">
                        <div className="sm:col-span-5 space-y-2">
                          <div className="aspect-[4/3] rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-100 dark:bg-[#0B0F19] overflow-hidden flex items-center justify-center">
                            {activeChapter.mediaAssetId && mediaMap.get(activeChapter.mediaAssetId) ? (
                              <img
                                src={mediaMap.get(activeChapter.mediaAssetId)}
                                alt={activeChapter.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="text-center text-xs text-slate-400 p-4">
                                <ImageIcon className="w-6 h-6 mx-auto mb-1 opacity-60" />
                                No illustration yet
                              </div>
                            )}
                          </div>
                          {activeChapter.imageAttribution && (
                            <StockImageAttributionBadge
                              attribution={activeChapter.imageAttribution}
                              compact
                              onRefreshSearch={() => setStockModalTarget(activeChapter.id)}
                            />
                          )}
                          {activeChapter.mediaAssetId && (
                            <div className="flex items-center gap-2 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  const src = activeChapter.mediaAssetId
                                    ? mediaMap.get(activeChapter.mediaAssetId)
                                    : undefined;
                                  if (src) void handleOpenAdjustExisting(activeChapter.id, src);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                              >
                                <Crop className="w-3 h-3" /> Crop
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateChapters(
                                    (curr) =>
                                      curr.map((c) =>
                                        c.id === activeChapter.id
                                          ? { ...c, mediaAssetId: undefined, imageAttribution: undefined }
                                          : c,
                                      ),
                                    true,
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-[#242B3D] text-rose-600 hover:bg-rose-500/10"
                              >
                                <Trash2 className="w-3 h-3" /> Remove
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="sm:col-span-7 space-y-2.5 text-xs">
                          <textarea
                            rows={2}
                            value={activeChapter.imagePrompt}
                            onChange={(e) =>
                              updateChapters((curr) =>
                                curr.map((c) =>
                                  c.id === activeChapter.id ? { ...c, imagePrompt: e.target.value } : c,
                                ),
                              )
                            }
                            placeholder="Describe the scene or visual concept for this chapter..."
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <input
                            value={activeChapter.imageCaption}
                            onChange={(e) =>
                              updateChapters((curr) =>
                                curr.map((c) =>
                                  c.id === activeChapter.id ? { ...c, imageCaption: e.target.value } : c,
                                ),
                              )
                            }
                            placeholder="Optional caption printed beneath the image..."
                            className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label="AI Image Engine"
                              value={artEngine}
                              onChange={(e) => setArtEngine(e.target.value as 'aihorde' | 'cloudflare')}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                            >
                              <option value="aihorde">AI Horde (Free, no key)</option>
                              <option value="cloudflare">
                                Cloudflare Workers AI {cloudflareVault?.verified ? '(Connected)' : '(BYOK)'}
                              </option>
                            </select>

                            <button
                              type="button"
                              disabled={generatingArtTarget === activeChapter.id}
                              onClick={() => void handleGenerateArtwork(activeChapter)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50"
                            >
                              {generatingArtTarget === activeChapter.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="w-3.5 h-3.5" />
                              )}
                              Generate Art
                            </button>

                            <button
                              type="button"
                              onClick={() => setStockModalTarget(activeChapter.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                            >
                              <Search className="w-3.5 h-3.5 text-indigo-500" />
                              Search Stock
                            </button>

                            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] cursor-pointer">
                              <Upload className="w-3.5 h-3.5" />
                              Upload
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="sr-only"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) {
                                    setCropFile(f);
                                    setCropTarget(activeChapter.id);
                                  }
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          </div>

                          {artProgress && generatingArtTarget === activeChapter.id && (
                            <p className="text-[11px] text-indigo-600 dark:text-indigo-400">
                              {formatHordePhaseLabel(artProgress.phase)}: {artProgress.message}
                            </p>
                          )}

                          {artRecovery && artRecovery.target === activeChapter.id && (
                            <AiHordeRecoveryCard
                              compact
                              message={artRecovery.message}
                              code={artRecovery.code}
                              requiredKudos={artRecovery.requiredKudos}
                              suggestedConfig={artRecovery.suggestedConfig}
                              retrying={generatingArtTarget === activeChapter.id}
                              onRetryPreset={(cfg) => void handleGenerateArtwork(activeChapter, cfg)}
                              onDismiss={() => setArtRecovery(null)}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 4: LAYOUT, PREVIEW & EXPORT */}
            {tab === 'export' && (
              <div className="space-y-4">
                {!project ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-12 text-center text-xs text-slate-500">
                    Create a book first to format and export.
                  </div>
                ) : (
                  <>
                    {/* Export Actions Bar */}
                    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Export Book ({currentPageSizeSpec.label})
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {stats.totalWords.toLocaleString()} words · ~{stats.estimatedPages} pages · {chapters.length} chapters
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          disabled={exporting !== null}
                          onClick={() => void handleExport('pdf')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50"
                        >
                          {exporting === 'pdf' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          PDF
                        </button>
                        <button
                          type="button"
                          disabled={exporting !== null}
                          onClick={() => void handleExport('print')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] font-medium disabled:opacity-50"
                        >
                          {exporting === 'print' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                          Print-Friendly PDF
                        </button>
                        <button
                          type="button"
                          disabled={exporting !== null}
                          onClick={() => void handleExport('docx')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] font-medium disabled:opacity-50"
                        >
                          {exporting === 'docx' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          DOCX
                        </button>
                        <button
                          type="button"
                          disabled={exporting !== null}
                          onClick={() => void handleExport('epub')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] font-medium disabled:opacity-50"
                        >
                          {exporting === 'epub' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookOpen className="w-3.5 h-3.5" />}
                          EPUB
                        </button>
                      </div>
                    </div>

                    <div className="grid xl:grid-cols-12 gap-4 items-start">
                      {/* Formatting & Front/Back Matter Controls */}
                      <div className="xl:col-span-6 space-y-4">
                        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3 text-xs">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                            Page Layout &amp; Typography
                          </h3>
                          <div className="grid sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Print Size
                              </label>
                              <select
                                value={meta.layout.pageSize}
                                onChange={(e) =>
                                  updateLayout({ pageSize: e.target.value as BookPageSize })
                                }
                                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                              >
                                {Object.values(BOOK_PAGE_SIZES).map((sz) => (
                                  <option key={sz.id} value={sz.id}>
                                    {sz.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Font Family
                              </label>
                              <select
                                value={meta.layout.fontFamily}
                                onChange={(e) =>
                                  updateLayout({ fontFamily: e.target.value as BookFontFamily })
                                }
                                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                              >
                                <option value="serif">Classic Serif (Times / Georgia)</option>
                                <option value="sans">Modern Sans (Helvetica / Calibri)</option>
                                <option value="mono">Typewriter Mono</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Font Size ({meta.layout.fontSizePt} pt)
                              </label>
                              <input
                                type="range"
                                min={9}
                                max={15}
                                step={0.5}
                                value={meta.layout.fontSizePt}
                                onChange={(e) => updateLayout({ fontSizePt: Number(e.target.value) })}
                                className="w-full"
                              />
                            </div>
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Margins ({meta.layout.marginPt} pt)
                              </label>
                              <input
                                type="range"
                                min={30}
                                max={80}
                                step={2}
                                value={meta.layout.marginPt}
                                onChange={(e) => updateLayout({ marginPt: Number(e.target.value) })}
                                className="w-full"
                              />
                            </div>
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Line Spacing ({meta.layout.lineHeight.toFixed(2)})
                              </label>
                              <input
                                type="range"
                                min={1.2}
                                max={2.0}
                                step={0.05}
                                value={meta.layout.lineHeight}
                                onChange={(e) => updateLayout({ lineHeight: Number(e.target.value) })}
                                className="w-full"
                              />
                            </div>
                            <div>
                              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                                Paragraph Gap ({meta.layout.paragraphSpacingPt} pt)
                              </label>
                              <input
                                type="range"
                                min={2}
                                max={20}
                                step={1}
                                value={meta.layout.paragraphSpacingPt}
                                onChange={(e) =>
                                  updateLayout({ paragraphSpacingPt: Number(e.target.value) })
                                }
                                className="w-full"
                              />
                            </div>
                          </div>

                          <div className="grid sm:grid-cols-2 gap-2 pt-1">
                            {(
                              [
                                ['includeCoverPage', 'Title / Cover page'],
                                ['includeCopyrightPage', 'Copyright page'],
                                ['includeDedicationPage', 'Dedication page'],
                                ['includePrefacePage', 'Preface / Introduction'],
                                ['showToc', 'Table of Contents'],
                                ['showPageNumbers', 'Page numbers'],
                                ['showHeaders', 'Running header'],
                                ['chapterStartNewPage', 'New page per chapter'],
                                ['includeBackMatter', 'Back matter pages'],
                              ] as const
                            ).map(([key, label]) => (
                              <label key={key} className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={Boolean(meta.layout[key])}
                                  onChange={(e) => updateLayout({ [key]: e.target.checked })}
                                  className="rounded"
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                        </div>

                        {/* Front & Back Matter Content */}
                        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3 text-xs">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                            Cover, Front Matter &amp; Back Matter
                          </h3>

                          {/* Cover artwork actions */}
                          <div className="flex items-center gap-3 p-2.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]">
                            <div className="w-12 h-16 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] overflow-hidden shrink-0 flex items-center justify-center">
                              {meta.coverMediaAssetId && mediaMap.get(meta.coverMediaAssetId) ? (
                                <img
                                  src={mediaMap.get(meta.coverMediaAssetId)}
                                  alt="Cover"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <BookOpen className="w-4 h-4 text-slate-400" />
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                disabled={generatingArtTarget === 'cover'}
                                onClick={() => void handleGenerateArtwork('cover')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 text-white font-semibold disabled:opacity-50"
                              >
                                {generatingArtTarget === 'cover' ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Sparkles className="w-3 h-3" />
                                )}
                                AI Cover
                              </button>
                              <button
                                type="button"
                                onClick={() => setStockModalTarget('cover')}
                                className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-white dark:hover:bg-[#1C2232]"
                              >
                                Stock Cover
                              </button>
                              <label className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-white dark:hover:bg-[#1C2232] cursor-pointer">
                                Upload
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp"
                                  className="sr-only"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) {
                                      setCropFile(f);
                                      setCropTarget('cover');
                                    }
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                          </div>

                          <div className="grid sm:grid-cols-2 gap-2.5">
                            <input
                              value={meta.authorName}
                              onChange={(e) => updateMeta({ authorName: e.target.value })}
                              placeholder="Author name"
                              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                            />
                            <input
                              value={meta.subtitle}
                              onChange={(e) => updateMeta({ subtitle: e.target.value })}
                              placeholder="Subtitle"
                              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                            />
                          </div>
                          <input
                            value={meta.copyrightText}
                            onChange={(e) => updateMeta({ copyrightText: e.target.value })}
                            placeholder={`© ${new Date().getFullYear()} Author. All rights reserved.`}
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <textarea
                            rows={2}
                            value={meta.dedication}
                            onChange={(e) => updateMeta({ dedication: e.target.value })}
                            placeholder="Dedication..."
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <textarea
                            rows={2}
                            value={meta.preface}
                            onChange={(e) => updateMeta({ preface: e.target.value })}
                            placeholder="Preface or introduction..."
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <textarea
                            rows={2}
                            value={meta.acknowledgements}
                            onChange={(e) => updateMeta({ acknowledgements: e.target.value })}
                            placeholder="Acknowledgements..."
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <textarea
                            rows={2}
                            value={meta.authorBio}
                            onChange={(e) => updateMeta({ authorBio: e.target.value })}
                            placeholder="About the author..."
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                          <textarea
                            rows={2}
                            value={meta.backCoverBlurb}
                            onChange={(e) => updateMeta({ backCoverBlurb: e.target.value })}
                            placeholder="Back cover blurb..."
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          />
                        </div>
                      </div>

                      {/* Live Print-Proportioned Preview */}
                      <div className="xl:col-span-6 space-y-3">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">
                            Live Preview ({currentPageSizeSpec.shortLabel})
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={previewPageIdx === 0}
                              onClick={() => setPreviewPageIdx((i) => Math.max(0, i - 1))}
                              className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] disabled:opacity-35"
                              aria-label="Previous chapter preview"
                            >
                              <ArrowLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="font-mono-num text-[11px] text-slate-500">
                              Ch {previewPageIdx + 1} / {chapters.length}
                            </span>
                            <button
                              type="button"
                              disabled={previewPageIdx >= chapters.length - 1}
                              onClick={() =>
                                setPreviewPageIdx((i) => Math.min(chapters.length - 1, i + 1))
                              }
                              className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] disabled:opacity-35"
                              aria-label="Next chapter preview"
                            >
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {chapters[previewPageIdx] && (() => {
                          const pCh = chapters[previewPageIdx];
                          const pImg = pCh.mediaAssetId ? mediaMap.get(pCh.mediaAssetId) : undefined;
                          const pos = pCh.imagePosition || 'top';
                          return (
                            <div
                              className={`bg-white text-slate-900 rounded-lg border border-slate-300 shadow-md mx-auto w-full max-w-[460px] flex flex-col justify-between overflow-hidden ${
                                meta.layout.fontFamily === 'sans'
                                  ? 'font-sans'
                                  : meta.layout.fontFamily === 'mono'
                                    ? 'font-mono'
                                    : 'font-serif'
                              }`}
                              style={{
                                aspectRatio: currentPageSizeSpec.aspectCss,
                                padding: `${Math.round(meta.layout.marginPt * 0.65)}px`,
                              }}
                            >
                              <div className="space-y-3 overflow-y-auto flex-1 pr-1">
                                {meta.layout.showHeaders && (
                                  <p className="text-[9px] text-center uppercase tracking-wider text-slate-400">
                                    {project.title}
                                  </p>
                                )}
                                <div>
                                  <p className="text-[9px] uppercase tracking-widest text-slate-400">
                                    Chapter {pCh.chapterNumber}
                                  </p>
                                  <h3 className="text-lg font-bold text-slate-900 leading-tight">
                                    {pCh.title}
                                  </h3>
                                </div>

                                {pImg && pos === 'split' ? (
                                  <div className="grid grid-cols-12 gap-3 items-start">
                                    <img
                                      src={pImg}
                                      alt={pCh.title}
                                      referrerPolicy="no-referrer"
                                      className="col-span-5 w-full h-36 object-cover rounded"
                                    />
                                    <div
                                      className="col-span-7 text-slate-800 whitespace-pre-wrap"
                                      style={{
                                        fontSize: `${Math.max(10, meta.layout.fontSizePt - 1)}px`,
                                        lineHeight: meta.layout.lineHeight,
                                      }}
                                    >
                                      {pCh.content || 'Draft this chapter to preview it here.'}
                                    </div>
                                  </div>
                                ) : (
                                  <>
                                    {pImg && (pos === 'top' || pos === 'full') && (
                                      <img
                                        src={pImg}
                                        alt={pCh.title}
                                        referrerPolicy="no-referrer"
                                        className={`w-full object-cover rounded ${
                                          pos === 'full' ? 'max-h-60' : 'max-h-40'
                                        }`}
                                      />
                                    )}
                                    <div
                                      className="text-slate-800 whitespace-pre-wrap"
                                      style={{
                                        fontSize: `${Math.max(10, meta.layout.fontSizePt - 1)}px`,
                                        lineHeight: meta.layout.lineHeight,
                                      }}
                                    >
                                      {pCh.content || 'Draft this chapter to preview it here.'}
                                    </div>
                                    {pImg && pos === 'bottom' && (
                                      <img
                                        src={pImg}
                                        alt={pCh.title}
                                        referrerPolicy="no-referrer"
                                        className="w-full max-h-40 object-cover rounded"
                                      />
                                    )}
                                  </>
                                )}
                              </div>
                              {meta.layout.showPageNumbers && (
                                <p className="pt-2 text-center text-[9px] text-slate-400">
                                  Chapter {pCh.chapterNumber} preview · Print page numbers resolved on PDF export
                                </p>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </main>

          {/* RIGHT SIDEBAR: Persistent AI Model Selector, Writing Assistant & Context */}
          {rightOpen && (
            <aside className="w-full lg:w-80 shrink-0 space-y-4">
              {/* Persistent AI Model Selector */}
              <div
                ref={modelSelectRef}
                className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Active AI Model
                  </h3>
                  {renderModelStatusBadge()}
                </div>

                <ModelSelectWithQuota
                  compact
                  label="Text Provider & Model"
                  task="text"
                  models={models}
                  providers={providers}
                  vaultStatuses={vaultStatuses}
                  usageSnapshots={usageSnapshots}
                  value={selectedModelKey}
                  onChange={handleModelChange}
                  onConnected={(status, quota) => {
                    updateVaultStatus(status);
                    updateQuotaSnapshot(quota);
                  }}
                />

                {activeProviderMeta && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {activeProviderMeta.billingNotice}
                  </p>
                )}
              </div>

              {/* AI Writing Assistant */}
              {project && activeChapter && (
                <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                      AI Writing Assistant
                    </h3>
                    <span className="text-[10px] text-slate-400">Whole chapter · or highlight text in editor</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs">
                    {(
                      [
                        ['continue', 'Continue'],
                        ['rewrite', 'Rewrite'],
                        ['expand', 'Expand'],
                        ['grammar', 'Polish Grammar'],
                        ['summarize', 'Summarize'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        disabled={assisting || !activeChapter.content.trim()}
                        onClick={() => void handleRunAssist(id)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] hover:border-indigo-500 text-slate-700 dark:text-slate-200 disabled:opacity-40 text-left"
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {assisting && (
                    <div className="flex items-center gap-2 text-xs text-indigo-600 dark:text-indigo-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>
                        {assistProgress || `Thinking with ${activeModelMeta?.label || activeSelection.modelId}...`}
                      </span>
                    </div>
                  )}

                  {assistResult && (() => {
                    const targetMismatch =
                      project.id !== assistResult.projectId || activeChapter.id !== assistResult.chapterId;
                    const currentRevision = chapterRevisionsRef.current[activeChapter.id] || 0;
                    const currentSlice = activeChapter.content.slice(
                      assistResult.selectionStart,
                      assistResult.selectionEnd,
                    );
                    const isStale =
                      targetMismatch ||
                      currentRevision !== assistResult.chapterRevision ||
                      currentSlice !== assistResult.originalSelection;
                    return (
                      <div className="rounded-lg border border-indigo-500/30 bg-indigo-50/50 dark:bg-indigo-500/10 p-3 space-y-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2 font-semibold text-indigo-700 dark:text-indigo-300">
                          <span className="capitalize">
                            {assistResult.action} suggestion ·{' '}
                            {assistResult.isWholeChapter
                              ? 'Whole Chapter'
                              : `Selection (${assistResult.originalSelection.length} chars)`}
                            {assistResult.chunkCount > 1 ? ` · ${assistResult.chunkCount} parts` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => setAssistResult(null)}
                            className="p-0.5 hover:opacity-75"
                            aria-label="Discard suggestion"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {isStale && (
                          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                            {targetMismatch
                              ? `Bound to "${assistResult.chapterTitle}" — switch back to that chapter before replacing.`
                              : 'Chapter edited since this suggestion was generated. Copy or discard & re-run so your edits stay safe.'}
                          </div>
                        )}

                        {assistResult.action !== 'continue' && assistResult.action !== 'summarize' && (
                          <div className="space-y-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Original Passage Preview
                            </span>
                            <p className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded border border-slate-200 dark:border-[#242B3D] bg-white/70 dark:bg-[#0B0F19]/60 p-2 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                              {assistResult.originalSelection.slice(0, 800)}
                              {assistResult.originalSelection.length > 800 ? '…' : ''}
                            </p>
                          </div>
                        )}

                        <div className="space-y-1">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                            Suggested Text
                          </span>
                          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-indigo-500/20 bg-white dark:bg-[#0B0F19] p-2 text-slate-800 dark:text-slate-100 leading-relaxed">
                            {assistResult.text}
                          </p>
                        </div>

                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {assistResult.action === 'summarize' ? (
                            <button
                              type="button"
                              disabled={targetMismatch}
                              onClick={() => void applyAssistSuggestion('save_summary')}
                              className="px-2.5 py-1 rounded bg-indigo-600 text-white font-semibold disabled:opacity-40"
                            >
                              Save Summary
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={targetMismatch}
                                onClick={() => void applyAssistSuggestion('append')}
                                className="px-2.5 py-1 rounded bg-indigo-600 text-white font-semibold disabled:opacity-40"
                              >
                                Append
                              </button>
                              <button
                                type="button"
                                disabled={isStale}
                                onClick={() => void applyAssistSuggestion('replace_selection')}
                                className="px-2.5 py-1 rounded border border-indigo-500 text-indigo-700 dark:text-indigo-300 font-semibold disabled:opacity-40"
                              >
                                {assistResult.isWholeChapter ? 'Replace Whole Chapter…' : 'Replace Selection'}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(assistResult.text);
                              notify('Copied suggestion to clipboard.', 'success');
                            }}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300"
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            onClick={() => setAssistResult(null)}
                            className="px-2.5 py-1 rounded text-slate-500 hover:underline"
                          >
                            Discard
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Active Chapter Notes & Continuity */}
              {project && activeChapter && (
                <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-2.5 text-xs">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Chapter {activeChapter.chapterNumber} Notes
                  </h3>
                  <textarea
                    rows={3}
                    value={activeChapter.summary}
                    onChange={(e) =>
                      updateChapters((curr) =>
                        curr.map((c) => (c.id === activeChapter.id ? { ...c, summary: e.target.value } : c)),
                      )
                    }
                    placeholder="Continuity summary passed to later chapters..."
                    className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                  />
                  <textarea
                    rows={2}
                    value={activeChapter.authorNotes}
                    onChange={(e) =>
                      updateChapters((curr) =>
                        curr.map((c) =>
                          c.id === activeChapter.id ? { ...c, authorNotes: e.target.value } : c,
                        ),
                      )
                    }
                    placeholder="Private author notes..."
                    className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                  />
                </div>
              )}

              {/* Character Reference */}
              {project && (project.characters?.length || 0) > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-2 text-xs">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Characters ({project.characters?.length})
                  </h3>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {project.characters?.map((c, idx) => (
                      <div key={`${c.name}_${idx}`} className="border-b last:border-b-0 border-slate-100 dark:border-[#242B3D] pb-1.5 last:pb-0">
                        <div className="font-semibold text-slate-800 dark:text-slate-100">{c.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {c.visualDescription || c.role}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </aside>
          )}
        </div>
      </div>

      {/* Stock Image Search Modal (Pixabay & Unsplash) */}
      {stockModalTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Search stock illustrations and photos"
          onClick={() => setStockModalTarget(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[88vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Search Free Photos &amp; Illustrations (Pixabay &amp; Unsplash)
              </h3>
              <button
                type="button"
                onClick={() => setStockModalTarget(null)}
                aria-label="Close stock search"
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#1C2232]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <StockImageSearchPanel
              initialQuery={renderStockQueryForTarget(stockModalTarget)}
              defaultOrientation={stockModalTarget === 'cover' ? 'portrait' : 'landscape'}
              defaultAspect={stockModalTarget === 'cover' ? '3:4' : '4:3'}
              selectLabel="Insert into Book"
              onRegenerateQuery={() => {
                const nextV = stockQueryVariant + 1;
                setStockQueryVariant(nextV);
                return extractVisualSearchQuery(
                  {
                    title: stockModalTarget === 'cover' ? project?.title || '' : activeChapter?.title || '',
                    imagePrompt: activeChapter?.imagePrompt || '',
                    description:
                      stockModalTarget === 'cover'
                        ? meta.subtitle || project?.summary || ''
                        : activeChapter?.summary || '',
                  },
                  nextV,
                );
              }}
              onSelect={(payload) => handleSelectStockImage(stockModalTarget, payload)}
            />
          </div>
        </div>
      )}

      {/* Crop & Adjust Modal */}
      {cropFile && (
        <ImageCropAdjustModal
          file={cropFile}
          title={cropTarget === 'cover' ? 'Crop Book Cover' : 'Crop Chapter Illustration'}
          defaultAspect={cropTarget === 'cover' ? '3:4' : '4:3'}
          onCancel={() => {
            setCropFile(null);
            setCropTarget(null);
          }}
          onApply={(res) => void handleApplyCrop(res)}
        />
      )}

      {/* Sync Conflict Modal */}
      {conflictOpen && project && (
        <ConflictResolutionModal
          projectId={project.id}
          onClose={() => setConflictOpen(false)}
        />
      )}

      {/* Snapshot History Modal */}
      {versionsOpen && project && (
        <ProjectVersionsModal
          project={project}
          onClose={() => setVersionsOpen(false)}
        />
      )}
    </StudioLayout>
  );
}
