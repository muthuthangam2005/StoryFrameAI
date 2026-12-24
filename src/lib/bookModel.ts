import {
  BOOK_CHAPTER_AUTHOR_NOTES_MAX,
  BOOK_CHAPTER_CONTENT_MAX,
  BOOK_CHAPTER_IMAGE_CAPTION_MAX,
  BOOK_CHAPTER_IMAGE_PROMPT_MAX,
  BOOK_CHAPTER_KEY_EVENTS_MAX,
  BOOK_CHAPTER_SUMMARY_MAX,
  BOOK_CHAPTER_TITLE_MAX,
  BOOK_MAX_CHAPTERS,
  BOOK_META_LIMITS,
} from '../../shared/studioLimits';
import type {
  BookChapter,
  BookChapterLength,
  BookDocumentMeta,
  BookFontFamily,
  BookImagePosition,
  BookLayoutSettings,
  BookPageSize,
  CharacterItem,
  ComicPage,
  SceneItem,
  StockImageAttribution,
  StoryProject,
} from '../types/storyframe';

export type {
  BookChapter,
  BookChapterLength,
  BookDocumentMeta,
  BookFontFamily,
  BookImagePosition,
  BookLayoutSettings,
  BookPageSize,
};

export interface BookPageSizeSpec {
  id: BookPageSize;
  label: string;
  shortLabel: string;
  widthPt: number;
  heightPt: number;
  aspectCss: string;
  docxTwipWidth: number;
  docxTwipHeight: number;
  description: string;
}

export const BOOK_PAGE_SIZES: Record<BookPageSize, BookPageSizeSpec> = {
  a4: {
    id: 'a4',
    label: 'A4 (210 × 297 mm)',
    shortLabel: 'A4',
    widthPt: 595.28,
    heightPt: 841.89,
    aspectCss: '210 / 297',
    docxTwipWidth: 11906,
    docxTwipHeight: 16838,
    description: 'Standard international workbook & illustrated print size.',
  },
  a5: {
    id: 'a5',
    label: 'A5 (148 × 210 mm)',
    shortLabel: 'A5',
    widthPt: 419.53,
    heightPt: 595.28,
    aspectCss: '148 / 210',
    docxTwipWidth: 8391,
    docxTwipHeight: 11906,
    description: 'Compact digest / literary paperback size.',
  },
  '6x9': {
    id: '6x9',
    label: '6 × 9 in (Trade Paperback)',
    shortLabel: '6×9',
    widthPt: 432,
    heightPt: 648,
    aspectCss: '6 / 9',
    docxTwipWidth: 8640,
    docxTwipHeight: 12960,
    description: 'Most popular self-publishing novel & non-fiction format.',
  },
  letter: {
    id: 'letter',
    label: 'US Letter (8.5 × 11 in)',
    shortLabel: 'Letter',
    widthPt: 612,
    heightPt: 792,
    aspectCss: '8.5 / 11',
    docxTwipWidth: 12240,
    docxTwipHeight: 15840,
    description: 'Standard North American print & digital handout size.',
  },
};

export { BOOK_MAX_CHAPTERS };
export const BOOK_META_PREFIX = '__STORYFRAME_BOOK_META_V1__:';

export const DEFAULT_BOOK_LAYOUT: BookLayoutSettings = {
  pageSize: '6x9',
  fontFamily: 'serif',
  fontSizePt: 11,
  marginPt: 50,
  lineHeight: 1.5,
  paragraphSpacingPt: 8,
  showPageNumbers: true,
  showHeaders: true,
  showToc: true,
  includeCoverPage: true,
  includeCopyrightPage: true,
  includeDedicationPage: false,
  includePrefacePage: false,
  includeBackMatter: true,
  chapterStartNewPage: true,
};

export const DEFAULT_BOOK_META: BookDocumentMeta = {
  subtitle: '',
  authorName: '',
  copyrightText: '',
  dedication: '',
  preface: '',
  acknowledgements: '',
  authorBio: '',
  backCoverBlurb: '',
  genre: 'Fiction',
  perspective: 'Third-person limited',
  chapterLength: 'Medium',
  setting: '',
  middleArc: '',
  bookEndingText: '',
  layout: { ...DEFAULT_BOOK_LAYOUT },
};

export interface BookStarterTemplate {
  id: string;
  name: string;
  genre: string;
  audience: string;
  style: string;
  tone: string;
  perspective: string;
  chapterLength: BookChapterLength;
  chapterCount: number;
  idea: string;
  setting: string;
  subtitle: string;
  sampleChapters: Array<{ title: string; summary: string; keyEvents: string }>;
}

export const BOOK_STARTER_TEMPLATES: BookStarterTemplate[] = [
  {
    id: 'fantasy_novel',
    name: 'Fantasy Novel',
    genre: 'Fantasy',
    audience: 'Young Adult',
    style: 'Descriptive & Atmospheric',
    tone: 'Wonder & Suspense',
    perspective: 'Third-person limited',
    chapterLength: 'Medium',
    chapterCount: 10,
    subtitle: 'A Tale of Forgotten Light',
    idea: 'An apprentice mapmaker discovers an island missing from every royal chart, where tides carry memories of vanished cities.',
    setting: 'A misty coastal archipelago powered by ancient tide-lanterns and guild cartographers.',
    sampleChapters: [
      { title: 'The Blank Chart', summary: 'An unexpected commission leads the protagonist to an impossible coastline.', keyEvents: 'Old ledger found; secret voyage offered' },
      { title: 'Lanterns in the Fog', summary: 'Crossing the outer reef reveals clues left by a lost expedition.', keyEvents: 'Storm at sea; first sighting of the island' },
      { title: 'City of Echoes', summary: 'Exploration uncovers why the island disappeared from living memory.', keyEvents: 'Meeting the keeper; choosing to protect or reveal' },
    ],
  },
  {
    id: 'children_picture',
    name: "Children's Storybook",
    genre: "Children's Fiction",
    audience: 'Children (Ages 5–8)',
    style: 'Playful & Warm',
    tone: 'Heartwarming',
    perspective: 'Third-person omniscient',
    chapterLength: 'Short',
    chapterCount: 6,
    subtitle: 'An Illustrated Bedtime Adventure',
    idea: 'A curious little fox borrows a glowing firefly jar to help a lost cloud find its way back home before sunrise.',
    setting: 'A gentle pine meadow dotted with mossy bridges and sleepy hills.',
    sampleChapters: [
      { title: 'The Lost Little Cloud', summary: 'Mira meets a tiny puff of cloud tangled in a pine branch.', keyEvents: 'Introduction; kindness sparks the quest' },
      { title: 'Over the Pebble Bridge', summary: 'Friends along the creek offer clever ideas to float higher.', keyEvents: 'Teamwork with an owl and turtle' },
      { title: 'Home in the Morning Sky', summary: 'At dawn, the cloud reunites with its family and paints the sky gold.', keyEvents: 'Celebration; warm bedtime ending' },
    ],
  },
  {
    id: 'nonfiction_guide',
    name: 'Practical Non-Fiction',
    genre: 'Non-Fiction',
    audience: 'General Readers',
    style: 'Clear & Actionable',
    tone: 'Encouraging & Authoritative',
    perspective: 'Second-person (You)',
    chapterLength: 'Medium',
    chapterCount: 8,
    subtitle: 'A Step-by-Step Practical Field Guide',
    idea: 'A clear, structured guide helping busy creators turn scattered notes into focused habits and finished creative projects.',
    setting: 'Everyday studios, notebooks, and real-world creative workflows.',
    sampleChapters: [
      { title: 'Why Projects Stall', summary: 'Identifying friction points between inspiration and execution.', keyEvents: 'Common traps; quick diagnostic checklist' },
      { title: 'Designing a Repeatable Rhythm', summary: 'Building small daily blocks that compound into finished work.', keyEvents: 'Time-boxing framework; weekly review' },
      { title: 'Finishing and Sharing', summary: 'Overcoming perfectionism to ship meaningful work consistently.', keyEvents: 'Editing pass; launch checklist' },
    ],
  },
  {
    id: 'scifi_thriller',
    name: 'Sci-Fi Thriller',
    genre: 'Science Fiction',
    audience: 'Adult',
    style: 'Crisp & Cinematic',
    tone: 'Tense & Thought-Provoking',
    perspective: 'First-person',
    chapterLength: 'Medium',
    chapterCount: 12,
    subtitle: 'Signal From the Quiet Sector',
    idea: 'A deep-space relay engineer intercepts a distress transmission dated six weeks in the future, matching her own station ID.',
    setting: 'An orbital listening outpost circling a pale ice moon.',
    sampleChapters: [
      { title: 'Timestamp Anomaly', summary: 'Routine diagnostics uncover an impossible audio packet.', keyEvents: 'Signal decoded; crew divided' },
      { title: 'Locked Bay Four', summary: 'Checking the station manifest reveals an unlisted passenger.', keyEvents: 'Sabotage discovered; power drop' },
      { title: 'The Choice Before Transmission', summary: 'Understanding the warning forces a high-stakes gamble.', keyEvents: 'Climax at the dish array; resolution' },
    ],
  },
  {
    id: 'blank',
    name: 'Blank Manuscript',
    genre: 'Fiction',
    audience: 'General Readers',
    style: 'Narrative',
    tone: 'Engaging',
    perspective: 'Third-person limited',
    chapterLength: 'Medium',
    chapterCount: 3,
    subtitle: '',
    idea: '',
    setting: '',
    sampleChapters: [
      { title: 'Chapter 1', summary: '', keyEvents: '' },
    ],
  },
];

export const CHAPTER_TARGET_WORDS: Record<BookChapterLength, number> = {
  Short: 650,
  Medium: 1100,
  Long: 1800,
};

export function createBlankChapter(
  chapterNumber: number,
  overrides?: Partial<BookChapter>,
): BookChapter {
  return {
    id: `ch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    chapterNumber,
    title: `Chapter ${chapterNumber}`,
    summary: '',
    keyEvents: '',
    content: '',
    authorNotes: '',
    imagePrompt: '',
    imagePosition: 'top',
    imageCaption: '',
    characters: [],
    revision: 1,
    ...overrides,
  };
}

export function normalizeChapter(ch: Partial<BookChapter>, idx: number): BookChapter {
  const cleanTitle = (ch.title || `Chapter ${idx + 1}`).trim() || `Chapter ${idx + 1}`;
  return {
    id: (ch.id && /^[a-zA-Z0-9_-]{1,128}$/.test(ch.id) ? ch.id : `ch_${idx + 1}`),
    chapterNumber: idx + 1,
    title: cleanTitle.slice(0, BOOK_CHAPTER_TITLE_MAX),
    summary: (ch.summary || '').slice(0, BOOK_CHAPTER_SUMMARY_MAX),
    keyEvents: (ch.keyEvents || '').slice(0, BOOK_CHAPTER_KEY_EVENTS_MAX),
    content: (ch.content || '').slice(0, BOOK_CHAPTER_CONTENT_MAX),
    authorNotes: (ch.authorNotes || '').slice(0, BOOK_CHAPTER_AUTHOR_NOTES_MAX),
    imagePrompt: (ch.imagePrompt || '').slice(0, BOOK_CHAPTER_IMAGE_PROMPT_MAX),
    ...(ch.mediaAssetId ? { mediaAssetId: ch.mediaAssetId.slice(0, 160) } : {}),
    ...(ch.imageAttribution ? { imageAttribution: ch.imageAttribution } : {}),
    imagePosition: normalizeImagePosition(ch.imagePosition),
    imageCaption: (ch.imageCaption || '').slice(0, BOOK_CHAPTER_IMAGE_CAPTION_MAX),
    characters: Array.isArray(ch.characters)
      ? ch.characters.slice(0, 20).map((c) => String(c).slice(0, 80))
      : [],
    revision: Math.max(1, Math.round(ch.revision || 1)),
  };
}

export function renumberChapters(chapters: BookChapter[]): BookChapter[] {
  return chapters.slice(0, BOOK_MAX_CHAPTERS).map((ch, idx) => normalizeChapter(ch, idx));
}

function normalizeImagePosition(raw?: string): BookImagePosition {
  if (raw === 'bottom' || raw === 'split' || raw === 'full') return raw;
  return 'top';
}

export function scenesToChapters(scenes?: SceneItem[]): BookChapter[] {
  if (!scenes || scenes.length === 0) return [];
  return scenes.slice(0, BOOK_MAX_CHAPTERS).map((sc, idx) =>
    normalizeChapter(
      {
        id: sc.id || `ch_${idx + 1}`,
        chapterNumber: idx + 1,
        title: sc.title || `Chapter ${idx + 1}`,
        summary: sc.description || '',
        keyEvents: sc.location || '',
        content: sc.narration || '',
        authorNotes: sc.dialogue || '',
        imagePrompt: sc.imagePrompt || '',
        mediaAssetId: sc.mediaAssetId,
        imageAttribution: sc.imageAttribution,
        imagePosition: normalizeImagePosition(sc.cameraAngle),
        imageCaption: sc.visualComposition || '',
        characters: Array.isArray(sc.characters) ? sc.characters : [],
      },
      idx,
    ),
  );
}

export function chaptersToScenes(chapters: BookChapter[]): SceneItem[] {
  return renumberChapters(chapters).map((ch, idx) => ({
    id: ch.id || `ch_${idx + 1}`,
    sceneNumber: idx + 1,
    title: ch.title.slice(0, 160),
    description: ch.summary,
    characters: ch.characters.slice(0, 12),
    location: ch.keyEvents,
    cameraAngle: ch.imagePosition,
    visualComposition: ch.imageCaption,
    dialogue: ch.authorNotes,
    narration: ch.content,
    imagePrompt: ch.imagePrompt,
    durationSec: 10,
    ...(ch.mediaAssetId ? { mediaAssetId: ch.mediaAssetId } : {}),
    ...(ch.imageAttribution ? { imageAttribution: ch.imageAttribution } : {}),
  }));
}

function legacyComicPagesToChapters(pages: ComicPage[]): BookChapter[] {
  return pages.slice(0, BOOK_MAX_CHAPTERS).map((p, idx) => {
    let imagePosition: BookImagePosition = 'top';
    if (p.bookLayout === 'split') imagePosition = 'split';
    else if (p.bookLayout === 'full_image' || p.bookLayout === 'cover') imagePosition = 'full';
    return normalizeChapter(
      {
        id: p.id || `legacy_ch_${idx + 1}`,
        chapterNumber: idx + 1,
        title: p.title || (idx === 0 ? 'Cover / Chapter 1' : `Chapter ${idx + 1}`),
        summary: p.caption || '',
        keyEvents: '',
        content: p.bodyText || '',
        authorNotes: '',
        imagePrompt: p.imagePrompt || '',
        mediaAssetId: p.mediaAssetId,
        imageAttribution: p.imageAttribution,
        imagePosition,
        imageCaption: p.caption || '',
        characters: [],
      },
      idx,
    );
  });
}

/**
 * Reads chapters in priority order:
 * 1. Full V2 `bookChapters` (subcollection `/projects/{id}/chapters/{chId}`)
 * 2. Legacy `scenes`
 * 3. Legacy `comicPages`
 */
export function readBookChapters(project: StoryProject | null | undefined): BookChapter[] {
  if (!project) return [];
  if (project.bookChapters && project.bookChapters.length > 0) {
    return renumberChapters(project.bookChapters);
  }
  if (project.scenes && project.scenes.length > 0) {
    return scenesToChapters(project.scenes);
  }
  if (project.comicPages && project.comicPages.length > 0) {
    return legacyComicPagesToChapters(project.comicPages);
  }
  return [createBlankChapter(1, { title: 'Chapter 1' })];
}

export function normalizeBookMeta(
  raw?: Partial<BookDocumentMeta> | null,
  fallbackProject?: StoryProject | null,
): BookDocumentMeta {
  const base: BookDocumentMeta = {
    ...DEFAULT_BOOK_META,
    layout: { ...DEFAULT_BOOK_LAYOUT },
  };
  const src = raw || {};
  const rawLayout = (src.layout || {}) as Partial<BookLayoutSettings>;
  const pageSize: BookPageSize =
    rawLayout.pageSize && rawLayout.pageSize in BOOK_PAGE_SIZES
      ? rawLayout.pageSize
      : DEFAULT_BOOK_LAYOUT.pageSize;
  const fontFamily: BookFontFamily =
    rawLayout.fontFamily === 'sans' || rawLayout.fontFamily === 'mono' ? rawLayout.fontFamily : 'serif';

  const normalized: BookDocumentMeta = {
    subtitle: String(src.subtitle ?? base.subtitle).slice(0, BOOK_META_LIMITS.subtitle),
    authorName: String(src.authorName ?? base.authorName).slice(0, BOOK_META_LIMITS.authorName),
    copyrightText: String(src.copyrightText ?? base.copyrightText).slice(0, BOOK_META_LIMITS.copyrightText),
    dedication: String(src.dedication ?? base.dedication).slice(0, BOOK_META_LIMITS.dedication),
    preface: String(src.preface ?? base.preface).slice(0, BOOK_META_LIMITS.preface),
    acknowledgements: String(src.acknowledgements ?? base.acknowledgements).slice(0, BOOK_META_LIMITS.acknowledgements),
    authorBio: String(src.authorBio ?? base.authorBio).slice(0, BOOK_META_LIMITS.authorBio),
    backCoverBlurb: String(src.backCoverBlurb ?? base.backCoverBlurb).slice(0, BOOK_META_LIMITS.backCoverBlurb),
    genre: String(src.genre ?? fallbackProject?.style ?? base.genre).slice(0, BOOK_META_LIMITS.genre),
    perspective: String(src.perspective ?? base.perspective).slice(0, BOOK_META_LIMITS.perspective),
    chapterLength:
      src.chapterLength === 'Short' || src.chapterLength === 'Long' ? src.chapterLength : 'Medium',
    setting: String(src.setting ?? base.setting).slice(0, BOOK_META_LIMITS.setting),
    middleArc: String(src.middleArc ?? base.middleArc).slice(0, BOOK_META_LIMITS.middleArc),
    bookEndingText: String(src.bookEndingText ?? base.bookEndingText).slice(0, BOOK_META_LIMITS.bookEndingText),
    ...(src.coverMediaAssetId ? { coverMediaAssetId: String(src.coverMediaAssetId).slice(0, BOOK_META_LIMITS.coverMediaAssetId) } : {}),
    ...(src.coverAttribution ? { coverAttribution: sanitizeAttributionForStorage(src.coverAttribution) } : {}),
    ...(src.selectedProvider || fallbackProject?.providerMeta?.provider
      ? { selectedProvider: String(src.selectedProvider || fallbackProject?.providerMeta?.provider).slice(0, BOOK_META_LIMITS.selectedProvider) }
      : {}),
    ...(src.selectedModel || fallbackProject?.providerMeta?.model
      ? { selectedModel: String(src.selectedModel || fallbackProject?.providerMeta?.model).slice(0, BOOK_META_LIMITS.selectedModel) }
      : {}),
    layout: {
      pageSize,
      fontFamily,
      fontSizePt: clamp(rawLayout.fontSizePt, 8, 18, DEFAULT_BOOK_LAYOUT.fontSizePt),
      marginPt: clamp(rawLayout.marginPt, 24, 96, DEFAULT_BOOK_LAYOUT.marginPt),
      lineHeight: clamp(rawLayout.lineHeight, 1.15, 2.2, DEFAULT_BOOK_LAYOUT.lineHeight),
      paragraphSpacingPt: clamp(
        rawLayout.paragraphSpacingPt,
        2,
        24,
        DEFAULT_BOOK_LAYOUT.paragraphSpacingPt,
      ),
      showPageNumbers: rawLayout.showPageNumbers ?? DEFAULT_BOOK_LAYOUT.showPageNumbers,
      showHeaders: rawLayout.showHeaders ?? DEFAULT_BOOK_LAYOUT.showHeaders,
      showToc: rawLayout.showToc ?? DEFAULT_BOOK_LAYOUT.showToc,
      includeCoverPage: rawLayout.includeCoverPage ?? DEFAULT_BOOK_LAYOUT.includeCoverPage,
      includeCopyrightPage: rawLayout.includeCopyrightPage ?? DEFAULT_BOOK_LAYOUT.includeCopyrightPage,
      includeDedicationPage: rawLayout.includeDedicationPage ?? DEFAULT_BOOK_LAYOUT.includeDedicationPage,
      includePrefacePage: rawLayout.includePrefacePage ?? DEFAULT_BOOK_LAYOUT.includePrefacePage,
      includeBackMatter: rawLayout.includeBackMatter ?? DEFAULT_BOOK_LAYOUT.includeBackMatter,
      chapterStartNewPage: rawLayout.chapterStartNewPage ?? DEFAULT_BOOK_LAYOUT.chapterStartNewPage,
    },
  };

  return normalized;
}

export function sanitizeAttributionForStorage(attr: StockImageAttribution): StockImageAttribution {
  const clean: StockImageAttribution = {
    provider: attr.provider === 'unsplash' ? 'unsplash' : 'pixabay',
    externalId: String(attr.externalId || '').slice(0, 120),
    originalUrl: String(attr.originalUrl || '').slice(0, 1200),
    photographer: String(attr.photographer || 'Creator').slice(0, 160),
    photographerUrl: String(attr.photographerUrl || '').slice(0, 1000),
    pageUrl: String(attr.pageUrl || '').slice(0, 1000),
    sourceName: String(attr.sourceName || (attr.provider === 'unsplash' ? 'Unsplash' : 'Pixabay')).slice(0, 80),
    sourceUrl: String(attr.sourceUrl || '').slice(0, 300),
    licenseNote: String(attr.licenseNote || '').slice(0, 300),
    cachedAt: String(attr.cachedAt || new Date().toISOString()).slice(0, 64),
  };
  if (attr.thumbnailUrl) clean.thumbnailUrl = String(attr.thumbnailUrl).slice(0, 1200);
  if (attr.downloadLocation) clean.downloadLocation = String(attr.downloadLocation).slice(0, 1000);
  if (attr.expiresAt) clean.expiresAt = String(attr.expiresAt).slice(0, 64);
  return clean;
}

/**
 * Legacy helper preserved only so V1 readers remain compatible; V2 projects persist structured `project.bookMeta`
 * without truncating serialized JSON.
 */
export function serializeBookMeta(meta: BookDocumentMeta): string {
  const clean = normalizeBookMeta(meta);
  return `${BOOK_META_PREFIX}${JSON.stringify(clean)}`;
}

export function parseBookMeta(project: StoryProject | null | undefined): BookDocumentMeta {
  if (!project) {
    return normalizeBookMeta(null, null);
  }
  if (project.bookMeta && typeof project.bookMeta === 'object') {
    return normalizeBookMeta(project.bookMeta, project);
  }
  const rawEnding = project.ending || '';
  if (rawEnding.startsWith(BOOK_META_PREFIX)) {
    try {
      const parsed = JSON.parse(rawEnding.slice(BOOK_META_PREFIX.length)) as Partial<BookDocumentMeta>;
      if (parsed && typeof parsed === 'object') {
        return normalizeBookMeta(parsed, project);
      }
    } catch {
      // Fallback safely if legacy string was damaged
    }
  }
  return normalizeBookMeta(
    {
      genre: project.style || DEFAULT_BOOK_META.genre,
      bookEndingText: rawEnding.slice(0, BOOK_META_LIMITS.bookEndingText),
    },
    project,
  );
}

export interface ProjectContentMetrics {
  chapterCount: number;
  totalContentChars: number;
  totalKeyEventsChars: number;
  totalNotesChars: number;
  metaChars: number;
  totalScore: number;
}

export function measureProjectContentCompleteness(proj: StoryProject | null | undefined): ProjectContentMetrics {
  if (!proj) {
    return { chapterCount: 0, totalContentChars: 0, totalKeyEventsChars: 0, totalNotesChars: 0, metaChars: 0, totalScore: 0 };
  }
  const chapters = readBookChapters(proj);
  const totalContentChars = chapters.reduce((acc, ch) => acc + (ch.content || '').length, 0);
  const totalKeyEventsChars = chapters.reduce((acc, ch) => acc + (ch.keyEvents || '').length, 0);
  const totalNotesChars = chapters.reduce((acc, ch) => acc + (ch.authorNotes || '').length + (ch.summary || '').length, 0);
  const meta = parseBookMeta(proj);
  const metaChars =
    (meta.preface?.length || 0) +
    (meta.acknowledgements?.length || 0) +
    (meta.backCoverBlurb?.length || 0) +
    (meta.dedication?.length || 0) +
    (meta.setting?.length || 0);
  const sceneTextChars = (proj.scenes || []).reduce(
    (acc, sc) => acc + (sc.narration?.length || 0) + (sc.description?.length || 0) + (sc.dialogue?.length || 0),
    0,
  );
  const totalScore = totalContentChars + totalKeyEventsChars + totalNotesChars + metaChars + sceneTextChars + (proj.storyBody?.length || 0);
  return {
    chapterCount: chapters.length,
    totalContentChars,
    totalKeyEventsChars,
    totalNotesChars,
    metaChars,
    totalScore,
  };
}

/**
 * Returns true if the local draft contains measurably more chapter prose, key events, or metadata than the
 * cloud document (for instance after a legacy 1200/160-character cloud truncation), so refresh never silently
 * discards richer local work.
 */
export function isLocalProjectRicherThanCloud(localProj: StoryProject, cloudProj: StoryProject): boolean {
  const localM = measureProjectContentCompleteness(localProj);
  const cloudM = measureProjectContentCompleteness(cloudProj);
  if (localM.chapterCount > cloudM.chapterCount && localM.totalScore > cloudM.totalScore) return true;
  if (localM.totalContentChars > cloudM.totalContentChars + 50) return true;
  if (localM.totalKeyEventsChars > cloudM.totalKeyEventsChars + 25) return true;
  if (localM.metaChars > cloudM.metaChars + 100) return true;
  return false;
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function countBookWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function computeBookStats(chapters: BookChapter[], pageSize: BookPageSize = '6x9') {
  const totalWords = chapters.reduce((acc, ch) => acc + countBookWords(ch.content || ''), 0);
  const totalChars = chapters.reduce((acc, ch) => acc + (ch.content || '').length, 0);
  const completedChapters = chapters.filter((ch) => countBookWords(ch.content || '') >= 50).length;
  const illustratedChapters = chapters.filter((ch) => Boolean(ch.mediaAssetId)).length;
  const wordsPerPage = pageSize === 'a4' || pageSize === 'letter' ? 380 : pageSize === 'a5' ? 240 : 275;
  const estimatedPages = Math.max(chapters.length, Math.ceil(totalWords / wordsPerPage) + 2);
  return {
    totalWords,
    totalChars,
    completedChapters,
    illustratedChapters,
    estimatedPages,
    readingMinutes: Math.max(1, Math.round(totalWords / 230)),
  };
}

export function countOccurrencesInBook(
  chapters: BookChapter[],
  needle: string,
  caseSensitive = false,
): number {
  const clean = needle.trim();
  if (!clean) return 0;
  const target = caseSensitive ? clean : clean.toLowerCase();
  let total = 0;
  for (const ch of chapters) {
    const haystack = caseSensitive ? `${ch.title}\n${ch.content}` : `${ch.title}\n${ch.content}`.toLowerCase();
    let idx = 0;
    while (idx <= haystack.length) {
      const found = haystack.indexOf(target, idx);
      if (found === -1) break;
      total += 1;
      idx = found + target.length;
    }
  }
  return total;
}

export function replaceAllInBook(
  chapters: BookChapter[],
  find: string,
  replaceWith: string,
  caseSensitive = false,
): { chapters: BookChapter[]; replacements: number } {
  const clean = find.trim();
  if (!clean) return { chapters, replacements: 0 };
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
  let replacements = 0;

  const updated = chapters.map((ch) => {
    const nextTitle = ch.title.replace(regex, () => {
      replacements += 1;
      return replaceWith;
    });
    const nextContent = ch.content.replace(regex, () => {
      replacements += 1;
      return replaceWith;
    });
    return { ...ch, title: nextTitle, content: nextContent };
  });

  return { chapters: updated, replacements };
}

export function compileFullStoryBody(chapters: BookChapter[], maxLength?: number): string {
  const joined = chapters
    .map((ch) => `## ${ch.title}\n\n${ch.content}`.trim())
    .join('\n\n');
  return typeof maxLength === 'number' ? joined.slice(0, maxLength) : joined;
}

export function parseCharactersText(raw: string): CharacterItem[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((line) => {
      const [namePart, rest = ''] = line.split(/[:—-]/, 2);
      return {
        name: (namePart || 'Character').trim().slice(0, 80),
        role: 'Character',
        visualDescription: rest.trim().slice(0, 400),
      };
    });
}
