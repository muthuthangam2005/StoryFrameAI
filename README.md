# StoryFrame AI

StoryFrame AI is a full-stack storytelling and multimedia studio built with React, TypeScript, Vite, Express, Firebase Auth/Firestore, IndexedDB, FFmpeg.wasm, Free Neural TTS (`msedge-tts`), and **AI Horde** free image generation.

## Key Features

- **Continuous Creative Workflow Bar**: Persistent 5-stage navigation (`Start → Story & Edit → Visuals → Audio → Video & Export`) with progress states and Back/Next links across studio pages.
- **Clean Neutral & Indigo Theme**: Consistent light and dark studio themes with accessible focus states, progressive disclosure, and global quick finder (`Cmd/Ctrl + K`).
- **AI Horde Default Free Image Generation**:
  - Enabled by default without requiring a user API key (uses official AI Horde v2 anonymous access via the backend proxy).
  - Live model discovery (`GET /api/ai/horde/models`), asynchronous submit/check/status polling with progressive backoff, queue/ETA display when returned by AI Horde, cancellation (`DELETE /api/ai/horde/cancel/:id`), and safe server-side R2 image fetching.
  - Default **20 free anonymous images/day per authenticated user** (UTC reset), configurable by administrators in the Admin Panel (`/app/admin`). Completed non-faulted, uncensored jobs are charged once; failed, censored, and cancelled jobs are not charged.
  - No silent fallback to paid providers. Optional BYOK keys remain supported in Provider Settings (`/app/vault`).
- **Free Stock Image Search (Pixabay & Unsplash)**:
  - Integrated into **Image Studio** (**Generate** and **Search** tabs), **Video Scene Board** (auto-suggested visual query per scene), and **Book Studio** (page artwork picker).
  - API keys (`PIXABAY_API_KEY`, `UNSPLASH_ACCESS_KEY`) stay strictly on the backend and can be configured in the Admin Panel (`/app/admin`) or via server environment variables.
  - **Pixabay**: Enforces `safesearch=true`, caches search responses up to 24 hours, and guards the 100 requests / 60s limit.
  - **Unsplash**: Hotlinks official `urls.*`, displays photographer & referral attribution (`utm_source=storyframe_ai&utm_medium=referral`), tracks `download_location` via backend proxy on insert, and guards the 50 requests / hour demo limit.
  - Graceful fallback: if one provider is unconfigured, times out, or hits a rate limit, results from the other provider still load with a clear status notice.
- **Unified Media Library (`/app/media`)**: Per-user UID-scoped IndexedDB library for images, narration clips, background music, and video exports with inline preview, search, filter, rename, download, copy-to-project, and delete.
- **Standalone Free Audio Generator (`/app/free-audio`)**: Upload PDF, DOCX, TXT, or images, paste text, choose a supported language and voice, preview, download, and import into video projects.
- **Book Studio (`/app/book`)**:
  - 3-pane responsive workspace (collapsible left chapters/books panel, center studio, collapsible right AI model & writing assistant panel).
  - Full AI model selection (`ModelSelectWithQuota`) supporting all 34 backend-verified text models across Gemini, Groq, OpenRouter (incl. DeepSeek), NVIDIA NIM, Cloudflare Workers AI, Cohere, Mistral, Z.AI, Pollinations, GitHub Models, and Hugging Face — persisted per project with **zero silent fallback**.
  - Dedicated Book AI endpoints (`/api/ai/book/outline`, `/api/ai/book/chapter`, `/api/ai/book/assist`) with field-level Zod diagnostics, continuity summaries across chapters, cancel/abort support, and safe suggestion preview (no silent overwrites).
  - Supports up to **40 chapters**, starter templates, PDF/DOCX/TXT import, rich block editor (headings, bold/italic, quotes, lists, undo/redo, live preview, whole-book Find & Replace), chapter & cover illustrations (AI Horde free default, Cloudflare Workers AI BYOK, Pixabay/Unsplash stock search with attribution, upload + crop).
  - Front/back matter, Table of Contents, print sizes (**A4, A5, 6×9, Letter**), live paginated preview, and client-side export to **PDF, Print-Friendly PDF, DOCX, and EPUB 3**.
- **Video & Storyboard Studios**: Scene ordering (drag-and-drop, up/down, shuffle), include/exclude selection, manual durations, image crop/resize/adjust modal, batch scene generation, and in-browser MP4 export via FFmpeg.wasm.

## Local Development

Requires **Node.js >= 22.0.0** (for built-in `node:sqlite`) and **npm >= 10.0.0**.

```bash
npm install
cp .env.example .env
npm run dev
```

The server listens on `http://localhost:3000`.

## Environment Variables

See `.env.example` for supported variables (never commit secrets):

- `GEMINI_API_KEY`: Optional server-side Gemini API key for story/text generation.
- `APP_URL`: Public application URL.
- `VAULT_ENCRYPTION_KEY`: Optional 32-byte key/passphrase for encrypting in-memory BYOK provider keys (AES-256-GCM).
- `AI_HORDE_CLIENT_AGENT`: Client-Agent identifier sent to AI Horde API v2 (default `StoryFrameAI:1.0.0:https://storyframe-ai.ai.studio`).
- `AI_HORDE_DAILY_LIMIT`: Daily free anonymous AI Horde image limit per authenticated user (default `20`).
- `PIXABAY_API_KEY`: Optional server-side Pixabay API key (obtain from https://pixabay.com/api/docs/).
- `UNSPLASH_ACCESS_KEY`: Optional server-side Unsplash Access Key (obtain from https://unsplash.com/developers).
- `STORYFRAME_DB_PATH`: Optional SQLite database file path for durable contact inquiries, AI Horde jobs, daily quotas, and runtime settings (default `./data/storyframe.sqlite`).
- `STORYFRAME_FIRESTORE_SYNC`: Optional boolean (`true`/`false`) to also mirror SQLite contact submissions to Firestore when toggled on in `/app/admin`.

## Scripts

- `npm run dev` — Start development server (`tsx server.ts`) with Vite middleware.
- `npm run build` — Build production frontend bundle (`vite build`).
- `npm run start` — Run production Express server (`node server.ts`).
- `npm run lint` — Type-check TypeScript (`tsc --noEmit`).
- `npm test` — Run automated Vitest suite (`vitest run tests`).

## Known Limitations

- **AI Horde volunteer GPU queues**: Generation times and worker availability depend on the public AI Horde network and cannot be guaranteed.
- **BYOK key vault storage**: Provider keys are encrypted in server memory with AES-256-GCM and reset when the server process restarts (contact inquiries, AI Horde jobs, daily quotas, and admin runtime settings persist in SQLite WAL on disk).
- **Prompt-guided scene consistency**: AI Horde storyboard consistency is prompt-guided (style + character descriptions), not locked identity conditioning.
