import type {
  CharacterItem,
  ComicPage,
  SceneItem,
  StockImageAttribution,
  StoryProject,
} from '../types/storyframe';

export type BookPageSize = 'a4' | 'a5' | '6x9' | 'letter';
export type BookFontFamily = 'serif' | 'sans' | 'mono';
export type BookImagePosition = 'top' | 'bottom' | 'split' | 'full';
export type BookChapterLength = 'Short' | 'Medium' | 'Long';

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

export const BOOK_MAX_CHAPTERS = 40;
export const BOOK_META_PREFIX = '__STORYFRAME_BOOK_META_V1__:';
const BOOK_META_MAX_LENGTH = 7800;

export interface BookLayoutSettings {
  pageSize: BookPageSize;
  fontFamily: BookFontFamily;
  fontSizePt: number;
  marginPt: number;
  lineHeight: number;
  paragraphSpacingPt: number;
  showPageNumbers: boolean;
  showHeaders: boolean;
  showToc: boolean;
  includeCoverPage: boolean;
  includeCopyrightPage: boolean;
  includeDedicationPage: boolean;
  includePrefacePage: boolean;
  includeBackMatter: boolean;
  chapterStartNewPage: boolean;
}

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

export interface BookDocumentMeta {
  subtitle: string;
  authorName: string;
  copyrightText: string;
  dedication: string;
  preface: string;
  acknowledgements: string;
  authorBio: string;
  backCoverBlurb: string;
  genre: string;
  perspective: string;
  chapterLength: BookChapterLength;
  setting: string;
  middleArc: string;
  bookEndingText: string;
  coverMediaAssetId?: string;
  coverAttribution?: StockImageAttribution;
  selectedProvider?: string;
  selectedModel?: string;
  layout: BookLayoutSettings;
}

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

export interface BookChapter {
  id: string;
  chapterNumber: number;
  title: string;
  summary: string;
  keyEvents: string;
  content: string;
  authorNotes: string;
  imagePrompt: string;
  mediaAssetId?: string;
  imageAttribution?: StockImageAttribution;
  imagePosition: BookImagePosition;
  imageCaption: string;
  characters: string[];
}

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
    ...overrides,
  };
}

export function renumberChapters(chapters: BookChapter[]): BookChapter[] {
  return chapters.slice(0, BOOK_MAX_CHAPTERS).map((ch, idx) => ({
    ...ch,
    chapterNumber: idx + 1,
  }));
}

function normalizeImagePosition(raw?: string): BookImagePosition {
  if (raw === 'bottom' || raw === 'split' || raw === 'full') return raw;
  return 'top';
}

export function scenesToChapters(scenes?: SceneItem[]): BookChapter[] {
  if (!scenes || scenes.length === 0) return [];
  return scenes.slice(0, BOOK_MAX_CHAPTERS).map((sc, idx) => ({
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
  }));
}

export function chaptersToScenes(chapters: BookChapter[]): SceneItem[] {
  return renumberChapters(chapters).map((ch, idx) => ({
    id: ch.id || `ch_${idx + 1}`,
    sceneNumber: idx + 1,
    title: (ch.title || `Chapter ${idx + 1}`).slice(0, 160),
    description: (ch.summary || '').slice(0, 2000),
    characters: (ch.characters || []).slice(0, 12),
    location: (ch.keyEvents || '').slice(0, 2000),
    cameraAngle: ch.imagePosition || 'top',
    visualComposition: (ch.imageCaption || '').slice(0, 400),
    dialogue: (ch.authorNotes || '').slice(0, 2000),
    narration: (ch.content || '').slice(0, 24000),
    imagePrompt: (ch.imagePrompt || '').slice(0, 2000),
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
    return {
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
    };
  });
}

/**
 * Reads chapters from `project.scenes` (up to 40) or gracefully migrates legacy `comicPages`.
 */
export function readBookChapters(project: StoryProject | null | undefined): BookChapter[] {
  if (!project) return [];
  if (project.scenes && project.scenes.length > 0) {
    return scenesToChapters(project.scenes);
  }
  if (project.comicPages && project.comicPages.length > 0) {
    return legacyComicPagesToChapters(project.comicPages);
  }
  return [createBlankChapter(1, { title: 'Chapter 1' })];
}

export function serializeBookMeta(meta: BookDocumentMeta): string {
  const payload = JSON.stringify(meta);
  const full = `${BOOK_META_PREFIX}${payload}`;
  if (full.length <= BOOK_META_MAX_LENGTH) return full;

  // Progressively trim long optional prose fields so Firestore's 8000-char limit is never exceeded
  const trimmed: BookDocumentMeta = {
    ...meta,
    preface: meta.preface.slice(0, 900),
    acknowledgements: meta.acknowledgements.slice(0, 700),
    authorBio: meta.authorBio.slice(0, 500),
    backCoverBlurb: meta.backCoverBlurb.slice(0, 700),
    dedication: meta.dedication.slice(0, 350),
    setting: meta.setting.slice(0, 600),
    middleArc: meta.middleArc.slice(0, 500),
    bookEndingText: meta.bookEndingText.slice(0, 500),
  };
  const second = `${BOOK_META_PREFIX}${JSON.stringify(trimmed)}`;
  if (second.length <= BOOK_META_MAX_LENGTH) return second;

  const compact: BookDocumentMeta = {
    ...trimmed,
    preface: trimmed.preface.slice(0, 300),
    acknowledgements: trimmed.acknowledgements.slice(0, 200),
    backCoverBlurb: trimmed.backCoverBlurb.slice(0, 250),
  };
  return `${BOOK_META_PREFIX}${JSON.stringify(compact)}`.slice(0, BOOK_META_MAX_LENGTH);
}

export function parseBookMeta(project: StoryProject | null | undefined): BookDocumentMeta {
  const base: BookDocumentMeta = {
    ...DEFAULT_BOOK_META,
    layout: { ...DEFAULT_BOOK_LAYOUT },
  };
  if (!project) return base;

  const rawEnding = project.ending || '';
  if (rawEnding.startsWith(BOOK_META_PREFIX)) {
    try {
      const parsed = JSON.parse(rawEnding.slice(BOOK_META_PREFIX.length)) as Partial<BookDocumentMeta>;
      if (parsed && typeof parsed === 'object') {
        const rawLayout = (parsed.layout || {}) as Partial<BookLayoutSettings>;
        const pageSize: BookPageSize =
          rawLayout.pageSize && rawLayout.pageSize in BOOK_PAGE_SIZES
            ? rawLayout.pageSize
            : DEFAULT_BOOK_LAYOUT.pageSize;
        const fontFamily: BookFontFamily =
          rawLayout.fontFamily === 'sans' || rawLayout.fontFamily === 'mono'
            ? rawLayout.fontFamily
            : 'serif';
        return {
          ...base,
          ...parsed,
          chapterLength:
            parsed.chapterLength === 'Short' || parsed.chapterLength === 'Long'
              ? parsed.chapterLength
              : 'Medium',
          selectedProvider: parsed.selectedProvider || project.providerMeta?.provider,
          selectedModel: parsed.selectedModel || project.providerMeta?.model,
          layout: {
            ...DEFAULT_BOOK_LAYOUT,
            ...rawLayout,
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
          },
        };
      }
    } catch {
      // Fallback to defaults if malformed
    }
  }

  return {
    ...base,
    genre: project.style || base.genre,
    bookEndingText: rawEnding,
    selectedProvider: project.providerMeta?.provider,
    selectedModel: project.providerMeta?.model,
  };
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

export function compileFullStoryBody(chapters: BookChapter[]): string {
  return chapters
    .map((ch) => `## ${ch.title}\n\n${ch.content}`.trim())
    .join('\n\n')
    .slice(0, 58000);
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
