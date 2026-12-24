import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { findModel, MODEL_REGISTRY, PROVIDERS } from '../server/modelRegistry';
import { generateBookOutline } from '../server/aiAdapters';
import { makeModelKey, parseModelKey } from '../src/hooks/useProviderData';
import {
  BOOK_MAX_CHAPTERS,
  BOOK_META_PREFIX,
  BOOK_PAGE_SIZES,
  chaptersToScenes,
  computeBookStats,
  countOccurrencesInBook,
  createBlankChapter,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_META,
  parseBookMeta,
  readBookChapters,
  replaceAllInBook,
  scenesToChapters,
  serializeBookMeta,
  type BookDocumentMeta,
} from '../src/lib/bookModel';
import {
  buildBookDocxBlob,
  buildBookEpubBlob,
  buildBookPdfBlob,
} from '../src/lib/bookExporters';
import type { StoryProject } from '../src/types/storyframe';

function makeProject(overrides: Partial<StoryProject> = {}): StoryProject {
  return {
    id: 'book_test_1',
    ownerId: 'user_abc',
    title: 'Lanterns & Echoes <Test>',
    type: 'comic',
    summary: 'An illustrated adventure across misty islands.',
    style: 'Descriptive',
    tone: 'Warm',
    audience: 'Young Adult',
    language: 'English',
    narrationStyle: 'book_workspace',
    wordCount: 0,
    sceneCount: 0,
    version: 1,
    scenes: [],
    comicPages: [],
    characters: [],
    ...overrides,
  };
}

describe('Book Studio — Model Selection & Registry', () => {
  it('exposes real Gemini, DeepSeek, and multi-provider text models', () => {
    const textModels = MODEL_REGISTRY.filter((m) => m.task === 'text');
    expect(textModels.length).toBeGreaterThanOrEqual(20);
    expect(textModels.some((m) => m.provider === 'gemini')).toBe(true);
    expect(textModels.some((m) => m.id.toLowerCase().includes('deepseek'))).toBe(true);

    expect(PROVIDERS.some((p) => p.id === 'openrouter')).toBe(true);
    expect(PROVIDERS.some((p) => p.id === 'cloudflare')).toBe(true);
  });

  it('round-trips OpenRouter model IDs containing colons using :: delimiter', () => {
    const key = makeModelKey('openrouter', 'deepseek/deepseek-v4:free');
    expect(key).toBe('openrouter::deepseek/deepseek-v4:free');
    expect(parseModelKey(key)).toEqual({
      provider: 'openrouter',
      modelId: 'deepseek/deepseek-v4:free',
    });
  });

  it('rejects unsupported model/provider strictly without silent fallback', async () => {
    expect(findModel('fake-nonexistent-model', 'text', 'gemini')).toBeUndefined();
    await expect(
      generateBookOutline('test_user_no_fallback', {
        title: 'Test',
        idea: 'A lighthouse mystery.',
        genre: 'Mystery',
        audience: 'Adult',
        language: 'English',
        style: 'Narrative',
        tone: 'Tense',
        chapterCount: 3,
        chapterLength: 'Short',
        perspective: 'First-person',
        provider: 'gemini',
        model: 'fake-nonexistent-model',
      }),
    ).rejects.toThrow(/not supported/i);
  });

  it('rejects BYOK-only provider when user has no verified key (never falls back to Gemini)', async () => {
    await expect(
      generateBookOutline('user_without_openrouter_key', {
        title: 'Test',
        idea: 'A deep space relay story.',
        genre: 'Science Fiction',
        audience: 'Adult',
        language: 'English',
        style: 'Narrative',
        tone: 'Suspenseful',
        chapterCount: 4,
        chapterLength: 'Medium',
        perspective: 'First-person',
        provider: 'openrouter',
        model: 'deepseek/deepseek-v4:free',
      }),
    ).rejects.toThrow(/OpenRouter/i);
  });
});

describe('Book Studio — Model Serialization, 40 Chapters & Legacy Fallback', () => {
  it('supports all 4 required print sizes with accurate dimensions', () => {
    expect(Object.keys(BOOK_PAGE_SIZES).sort()).toEqual(['6x9', 'a4', 'a5', 'letter']);
    expect(BOOK_PAGE_SIZES['6x9'].widthPt).toBe(432);
    expect(BOOK_PAGE_SIZES['6x9'].heightPt).toBe(648);
    expect(BOOK_PAGE_SIZES.a4.widthPt).toBeCloseTo(595.28, 1);
    expect(BOOK_PAGE_SIZES.a5.widthPt).toBeCloseTo(419.53, 1);
    expect(BOOK_PAGE_SIZES.letter.widthPt).toBe(612);
  });

  it('preserves full BookDocumentMeta and long chapters without legacy raw truncation', () => {
    const longPreface = 'P'.repeat(4000);
    const longAck = 'A'.repeat(4000);
    const longBlurb = 'C'.repeat(3000);
    const full: BookDocumentMeta = {
      ...DEFAULT_BOOK_META,
      subtitle: 'A Very Long Subtitle',
      authorName: 'A. Author',
      copyrightText: '© 2026 A. Author',
      dedication: 'D'.repeat(1200),
      preface: longPreface,
      acknowledgements: longAck,
      authorBio: 'B'.repeat(2000),
      backCoverBlurb: longBlurb,
      selectedProvider: 'openrouter',
      selectedModel: 'deepseek/deepseek-v4:free',
      layout: { ...DEFAULT_BOOK_LAYOUT, pageSize: 'a5', fontFamily: 'sans', fontSizePt: 12 },
    };

    const encoded = serializeBookMeta(full);
    expect(encoded.startsWith(BOOK_META_PREFIX)).toBe(true);
    // No destructive 7,800-char truncation should cut off valid front/back matter JSON
    expect(encoded.length).toBeGreaterThan(7800);

    const parsed = parseBookMeta(makeProject({ bookMeta: full, ending: encoded }));
    expect(parsed.subtitle).toBe('A Very Long Subtitle');
    expect(parsed.authorName).toBe('A. Author');
    expect(parsed.preface).toBe(longPreface);
    expect(parsed.acknowledgements).toBe(longAck);
    expect(parsed.backCoverBlurb).toBe(longBlurb);
    expect(parsed.selectedProvider).toBe('openrouter');
    expect(parsed.selectedModel).toBe('deepseek/deepseek-v4:free');
    expect(parsed.layout.pageSize).toBe('a5');
    expect(parsed.layout.fontFamily).toBe('sans');
    expect(parsed.layout.fontSizePt).toBe(12);

    const longChapter = createBlankChapter(1, {
      title: 'The Long Chapter',
      summary: 'S'.repeat(1600),
      keyEvents: 'E'.repeat(1000),
      content: 'Long literary prose block. '.repeat(260), // > 6,500 chars
    });
    const roundTripped = scenesToChapters(chaptersToScenes([longChapter]));
    expect(roundTripped[0].content.length).toBeGreaterThan(6000);
    expect(roundTripped[0].keyEvents.length).toBe(1000);
  });

  it('round-trips up to 40 chapters cleanly via project.scenes', () => {
    const chapters = Array.from({ length: 45 }, (_, i) =>
      createBlankChapter(i + 1, {
        title: `Chapter ${i + 1}`,
        summary: `Summary ${i + 1}`,
        content: `Body prose for chapter ${i + 1}.`,
        imageCaption: `Caption ${i + 1}`,
        imagePosition: i % 2 === 0 ? 'top' : 'bottom',
      }),
    );

    const scenes = chaptersToScenes(chapters);
    expect(scenes.length).toBe(BOOK_MAX_CHAPTERS);

    const roundTripped = scenesToChapters(scenes);
    expect(roundTripped.length).toBe(40);
    expect(roundTripped[39].chapterNumber).toBe(40);
    expect(roundTripped[39].title).toBe('Chapter 40');
    expect(roundTripped[1].imagePosition).toBe('bottom');
  });

  it('auto-reads legacy comicPages books without losing artwork or stock attribution', () => {
    const legacy = makeProject({
      scenes: [],
      comicPages: [
        {
          id: 'p1',
          pageNumber: 1,
          layout: '2-panel',
          bookLayout: 'split',
          title: 'Old Page 1',
          bodyText: 'Legacy prose preserved.',
          caption: 'Legacy caption',
          mediaAssetId: 'img_legacy_1',
          imageAttribution: {
            provider: 'unsplash',
            externalId: 'u123',
            originalUrl: 'https://images.unsplash.com/photo-1',
            photographer: 'Jane Doe',
            photographerUrl: 'https://unsplash.com/@jane',
            pageUrl: 'https://unsplash.com/photos/u123',
            sourceName: 'Unsplash',
            sourceUrl: 'https://unsplash.com',
            licenseNote: 'Unsplash License',
            cachedAt: new Date().toISOString(),
          },
          panels: [],
        },
      ],
    });

    const migrated = readBookChapters(legacy);
    expect(migrated.length).toBe(1);
    expect(migrated[0].content).toBe('Legacy prose preserved.');
    expect(migrated[0].mediaAssetId).toBe('img_legacy_1');
    expect(migrated[0].imagePosition).toBe('split');
    expect(migrated[0].imageAttribution?.photographer).toBe('Jane Doe');
  });

  it('computes book stats and performs safe case-aware Find & Replace across chapters', () => {
    const chapters = [
      createBlankChapter(1, { title: 'Meet Mira', content: 'Mira walked toward mira hill. '.repeat(12) }),
      createBlankChapter(2, { title: 'Echo', content: 'Mira lit a lantern. '.repeat(15) }),
    ];

    const stats = computeBookStats(chapters, '6x9');
    expect(stats.totalWords).toBeGreaterThan(80);
    expect(stats.completedChapters).toBe(2);
    expect(stats.estimatedPages).toBeGreaterThanOrEqual(2);

    expect(countOccurrencesInBook(chapters, 'Mira', true)).toBe(28);
    expect(countOccurrencesInBook(chapters, 'Mira', false)).toBe(40);

    const replaced = replaceAllInBook(chapters, 'Mira', 'Clara', true);
    expect(replaced.replacements).toBe(28);
    expect(replaced.chapters[0].title).toBe('Meet Clara');
    expect(replaced.chapters[0].content).toContain('mira hill');
    expect(replaced.chapters[1].content).toContain('Clara lit');
  });
});

describe('Book Studio — PDF, Print PDF, DOCX, and EPUB Exporters', () => {
  const sampleChapters = [
    createBlankChapter(1, {
      title: 'The Quiet Harbour & <Dawn>',
      summary: 'Arrival at the harbour.',
      content: '## Opening\n\nWaves tapped the timber pier with **calm** rhythm.\n\n> Remember the lantern.',
      imageCaption: 'Harbour at sunrise',
    }),
    createBlankChapter(2, {
      title: 'Beyond the Reef',
      summary: 'Crossing the reef.',
      content: 'The sails caught a silver wind as the compass spun north.',
    }),
  ];

  const sampleMeta: BookDocumentMeta = {
    ...DEFAULT_BOOK_META,
    subtitle: 'Book One',
    authorName: 'Test Author',
    dedication: 'For curious readers.',
    preface: 'Welcome to this test manuscript.',
    acknowledgements: 'Thanks to every tester.',
    authorBio: 'Test Author writes fiction.',
    backCoverBlurb: 'An unforgettable journey.',
    layout: {
      ...DEFAULT_BOOK_LAYOUT,
      includeDedicationPage: true,
      includePrefacePage: true,
      includeBackMatter: true,
    },
  };

  it('builds valid PDF and Print-Friendly PDF blobs for A4, A5, 6x9, and Letter', async () => {
    const project = makeProject();
    for (const size of ['a4', 'a5', '6x9', 'letter'] as const) {
      const m = { ...sampleMeta, layout: { ...sampleMeta.layout, pageSize: size } };
      const pdf = await buildBookPdfBlob(project, sampleChapters, m, new Map(), { printFriendly: false });
      const printPdf = await buildBookPdfBlob(project, sampleChapters, m, new Map(), { printFriendly: true });
      expect(pdf.size).toBeGreaterThan(1000);
      expect(printPdf.size).toBeGreaterThan(1000);
    }
  });

  it('builds valid DOCX blob', async () => {
    const blob = await buildBookDocxBlob(makeProject(), sampleChapters, sampleMeta, new Map());
    expect(blob.size).toBeGreaterThan(2000);
  });

  it('builds standards-compliant EPUB 3 archive with escaped XML/XHTML', async () => {
    const blob = await buildBookEpubBlob(makeProject(), sampleChapters, sampleMeta, new Map());
    expect(blob.size).toBeGreaterThan(1000);

    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const mimeContent = await zip.file('mimetype')?.async('string');
    expect(mimeContent).toBe('application/epub+zip');

    expect(zip.file('META-INF/container.xml')).not.toBeNull();
    expect(zip.file('OEBPS/content.opf')).not.toBeNull();
    expect(zip.file('OEBPS/nav.xhtml')).not.toBeNull();
    expect(zip.file('OEBPS/title.xhtml')).not.toBeNull();
    expect(zip.file('OEBPS/copyright.xhtml')).not.toBeNull();
    expect(zip.file('OEBPS/dedication.xhtml')).not.toBeNull();
    expect(zip.file('OEBPS/preface.xhtml')).not.toBeNull();
    expect(zip.file('OEBPS/backmatter.xhtml')).not.toBeNull();

    const ch1 = await zip.file('OEBPS/ch1.xhtml')?.async('string');
    expect(ch1).toContain('The Quiet Harbour &amp; &lt;Dawn&gt;');
    expect(ch1).toContain('<strong>calm</strong>');
    expect(ch1).toContain('<blockquote>');
    expect(ch1).not.toContain('<Dawn>');

    // Verify EPUB 3 stores uncompressed mimetype and honors language tags
    const tamilBlob = await buildBookEpubBlob(
      makeProject({ language: 'Tamil' }),
      sampleChapters,
      sampleMeta,
      new Map(),
    );
    const tamilBytes = new Uint8Array(await tamilBlob.arrayBuffer());
    const asciiHead = new TextDecoder().decode(tamilBytes.slice(0, 120));
    expect(asciiHead).toContain('mimetypeapplication/epub+zip');
    const tamilZip = await JSZip.loadAsync(tamilBytes);
    const opf = await tamilZip.file('OEBPS/content.opf')?.async('string');
    expect(opf).toContain('<dc:language>ta</dc:language>');
  });

  it('embeds bundled TTF fonts cleanly for Tamil, accented Latin, and 40-chapter multi-page TOC PDFs', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const unicodeChapters = [
      createBlankChapter(1, {
        title: 'Café Naïve — தமிழ் கதை',
        summary: 'Opening scene in Chennai & Paris.',
        content: 'Elena ordered café crème and crème brûlée.\n\nகடல் அலைகள் அமைதியாக கரையைத் தொட்டன.',
      }),
    ];
    const unicodePdf = await buildBookPdfBlob(
      makeProject({ title: 'Café & தமிழ் Anthology', language: 'Tamil' }),
      unicodeChapters,
      { ...sampleMeta, layout: { ...DEFAULT_BOOK_LAYOUT, pageSize: 'a5' } },
      new Map(),
    );
    const loadedUnicode = await pdfjs.getDocument({
      data: new Uint8Array(await unicodePdf.arrayBuffer()),
      verbosity: 0,
    }).promise;
    let extractedUnicode = '';
    for (let p = 1; p <= loadedUnicode.numPages; p++) {
      const page = await loadedUnicode.getPage(p);
      const tc = await page.getTextContent();
      extractedUnicode += tc.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
    }
    expect(extractedUnicode).toContain('Elena');
    expect(extractedUnicode).toMatch(/Caf[eé]/);
    // Bundled NotoSansTamil glyphs extract rather than mangled Latin fallback garbage
    expect(extractedUnicode).toMatch(/[\u0B80-\u0BFF]/);

    // Verify 40-chapter multi-page TOC renders cleanly without overwriting page bottom
    const fortyChapters = Array.from({ length: 40 }, (_, idx) =>
      createBlankChapter(idx + 1, {
        title: `Milestone Chapter ${idx + 1}`,
        content: `Content of milestone chapter ${idx + 1}.`,
      }),
    );
    const fortyPdf = await buildBookPdfBlob(
      makeProject({ title: 'Forty Chapter Odyssey' }),
      fortyChapters,
      { ...sampleMeta, layout: { ...DEFAULT_BOOK_LAYOUT, showToc: true, pageSize: 'a5' } },
      new Map(),
    );
    const loadedForty = await pdfjs.getDocument({
      data: new Uint8Array(await fortyPdf.arrayBuffer()),
      verbosity: 0,
    }).promise;
    let extractedForty = '';
    for (let p = 1; p <= Math.min(8, loadedForty.numPages); p++) {
      const page = await loadedForty.getPage(p);
      const tc = await page.getTextContent();
      extractedForty += tc.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
    }
    expect(extractedForty).toContain('Milestone Chapter 1');
    expect(extractedForty).toContain('Milestone Chapter 40');
    expect(loadedForty.numPages).toBeGreaterThanOrEqual(42);
  });
});
