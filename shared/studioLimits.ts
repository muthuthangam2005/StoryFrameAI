export const SCENE_MIN_DURATION_SEC = 2;
export const SCENE_MAX_DURATION_SEC = 600;
export const VIDEO_MAX_SCENES = 50;
export const VIDEO_MAX_DURATION_SEC = 600;
export const STORY_BATCH_SIZE = 12;

export const BOOK_MAX_CHAPTERS = 40;
export const BOOK_CHAPTER_TITLE_MAX = 200;
export const BOOK_CHAPTER_SUMMARY_MAX = 4000;
export const BOOK_CHAPTER_KEY_EVENTS_MAX = 4000;
export const BOOK_CHAPTER_AUTHOR_NOTES_MAX = 8000;
export const BOOK_CHAPTER_CONTENT_MAX = 120_000;
export const BOOK_CHAPTER_IMAGE_PROMPT_MAX = 2000;
export const BOOK_CHAPTER_IMAGE_CAPTION_MAX = 500;

export const BOOK_META_LIMITS = {
  subtitle: 300,
  authorName: 120,
  copyrightText: 600,
  dedication: 1500,
  preface: 12000,
  acknowledgements: 6000,
  authorBio: 3000,
  backCoverBlurb: 4000,
  genre: 64,
  perspective: 64,
  setting: 4000,
  middleArc: 4000,
  bookEndingText: 4000,
  selectedProvider: 40,
  selectedModel: 120,
  coverMediaAssetId: 160,
} as const;

export const TTS_SINGLE_MAX_CHARS = 12_000;
export const TTS_SPEAKER2_MAX_CHARS = 6_000;

// 8 MB raw file -> ~10.67 MB base64 (<= 11,000,000 base64 chars on backend)
export const OCR_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const OCR_MAX_BASE64_CHARS = 11_000_000;
export const DOCUMENT_MAX_FILE_BYTES = 10 * 1024 * 1024;

export const BOOK_ASSIST_MAX_SELECTION_CHARS = 18_000;
export const BOOK_IMPORT_MAX_CHARS = 400_000;
