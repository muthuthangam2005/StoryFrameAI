import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  BOOK_MAX_CHAPTERS,
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../../shared/studioLimits';
import { auth, db } from './firebase';
import {
  chaptersToScenes,
  countBookWords,
  normalizeBookMeta,
  normalizeChapter,
  readBookChapters,
  renumberChapters,
  sanitizeAttributionForStorage,
} from './bookModel';
import { handleFirestoreError, OperationType } from './firestoreError';
import { BOOK_WORKSPACE_TAG } from './workspaceDomains';
import type {
  AdminConfig,
  BookChapter,
  BookDocumentMeta,
  ProjectVersion,
  SceneItem,
  StoryProject,
  UserProfile,
} from '../types/storyframe';

function safeId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function clampStr(val: string | undefined, max: number): string | undefined {
  if (val === undefined) return undefined;
  return val.slice(0, max);
}

/**
 * Recursively strips `undefined` values from objects/arrays before writing to Firestore.
 */
function stripUndefined<T>(input: T): T {
  if (Array.isArray(input)) {
    return input
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (input !== null && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return input;
}

export function countWords(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

function isBookProject(project: Pick<StoryProject, 'type' | 'narrationStyle' | 'bookSchemaVersion' | 'bookMeta' | 'bookChapters'>): boolean {
  return (
    project.type === 'comic' ||
    project.narrationStyle === BOOK_WORKSPACE_TAG ||
    Boolean(project.bookSchemaVersion && project.bookSchemaVersion >= 2) ||
    Boolean(project.bookChapters && project.bookChapters.length > 0) ||
    Boolean(project.bookMeta)
  );
}

// Track remote chapter IDs + hashes per project so incremental autosave updates existing docs safely
// without overwriting `createdAt` or rewriting unchanged chapters.
const syncedChapterCache = new Map<string, Map<string, string>>();

function chapterSyncHash(ch: BookChapter): string {
  return JSON.stringify(
    stripUndefined({
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      summary: ch.summary,
      keyEvents: ch.keyEvents,
      content: ch.content,
      authorNotes: ch.authorNotes,
      imagePrompt: ch.imagePrompt,
      mediaAssetId: ch.mediaAssetId,
      imageAttribution: ch.imageAttribution,
      imagePosition: ch.imagePosition,
      imageCaption: ch.imageCaption,
      characters: ch.characters,
      revision: ch.revision || 1,
    }),
  );
}

function buildChapterWriteFields(
  projectId: string,
  ownerId: string,
  rawChapter: Partial<BookChapter>,
  idx: number,
): Record<string, unknown> {
  const ch = normalizeChapter(rawChapter, idx);
  return stripUndefined({
    projectId,
    ownerId,
    chapterNumber: Math.max(1, Math.min(BOOK_MAX_CHAPTERS, ch.chapterNumber)),
    title: ch.title.trim() || `Chapter ${idx + 1}`,
    summary: ch.summary,
    keyEvents: ch.keyEvents,
    content: ch.content,
    authorNotes: ch.authorNotes,
    imagePrompt: ch.imagePrompt,
    ...(ch.mediaAssetId ? { mediaAssetId: ch.mediaAssetId } : {}),
    ...(ch.imageAttribution ? { imageAttribution: sanitizeAttributionForStorage(ch.imageAttribution) } : {}),
    imagePosition: ch.imagePosition,
    imageCaption: ch.imageCaption,
    characters: ch.characters,
    revision: Math.max(1, Math.round(ch.revision || 1)),
  });
}

type BatchOp =
  | { kind: 'set'; ref: DocumentReference<DocumentData>; data: Record<string, unknown> }
  | { kind: 'update'; ref: DocumentReference<DocumentData>; data: Record<string, unknown> }
  | { kind: 'delete'; ref: DocumentReference<DocumentData> };

async function commitBatchOps(ops: BatchOp[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.kind === 'set') batch.set(op.ref, op.data);
      else if (op.kind === 'update') batch.update(op.ref, op.data);
      else batch.delete(op.ref);
    }
    await batch.commit();
  }
}

export async function ensureUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  emailVerified: boolean;
}): Promise<UserProfile> {
  const userPath = `users/${params.uid}`;
  const privatePath = `users/${params.uid}/private/info`;
  try {
    const snap = await getDoc(doc(db, 'users', params.uid));
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
    const fallbackProfile: UserProfile = {
      uid: params.uid,
      displayName: (params.displayName || 'Creator').slice(0, 100),
      photoURL: (params.photoURL || '').slice(0, 500),
      theme: 'dark',
      defaultLanguage: 'English',
      defaultAudience: 'General',
      role: 'user',
    };
    if (!params.emailVerified) {
      return fallbackProfile;
    }
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', params.uid), {
      uid: params.uid,
      displayName: fallbackProfile.displayName,
      photoURL: fallbackProfile.photoURL,
      theme: 'dark',
      defaultLanguage: 'English',
      defaultAudience: 'General',
      role: 'user',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', params.uid, 'private', 'info'), {
      uid: params.uid,
      email: (params.email || 'user@example.com').slice(0, 254),
      adFreeOptOut: false,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return fallbackProfile;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${userPath} / ${privatePath}`);
  }
}

export async function updateUserProfileFields(
  uid: string,
  updates: Partial<Pick<UserProfile, 'displayName' | 'photoURL' | 'theme' | 'defaultLanguage' | 'defaultAudience'>>,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.displayName !== undefined) payload.displayName = updates.displayName.trim().slice(0, 100) || 'Creator';
    if (updates.photoURL !== undefined) payload.photoURL = updates.photoURL.slice(0, 500);
    if (updates.theme === 'dark' || updates.theme === 'light') payload.theme = updates.theme;
    if (updates.defaultLanguage !== undefined) payload.defaultLanguage = updates.defaultLanguage.slice(0, 32);
    if (updates.defaultAudience !== undefined) payload.defaultAudience = updates.defaultAudience.slice(0, 48);
    await writeBatchCommitUpdate(doc(db, 'users', uid), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

async function writeBatchCommitUpdate(
  ref: DocumentReference<DocumentData>,
  data: Record<string, unknown>,
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(ref, data);
  await batch.commit();
}

export function buildSanitizedScenesForParentDoc(rawScenes: SceneItem[] = []): SceneItem[] {
  return rawScenes.slice(0, VIDEO_MAX_SCENES).map((s, idx) =>
    stripUndefined({
      id: s.id || `sc_${idx + 1}`,
      sceneNumber: s.sceneNumber || idx + 1,
      title: (s.title || `Scene ${idx + 1}`).slice(0, 200),
      description: (s.description || '').slice(0, 3000),
      characters: (s.characters || []).slice(0, 12),
      location: (s.location || '').slice(0, 500),
      cameraAngle: (s.cameraAngle || '').slice(0, 160),
      visualComposition: (s.visualComposition || '').slice(0, 600),
      dialogue: (s.dialogue || '').slice(0, 4000),
      narration: (s.narration || '').slice(0, 8000),
      imagePrompt: (s.imagePrompt || '').slice(0, 1600),
      durationSec: Math.max(
        SCENE_MIN_DURATION_SEC,
        Math.min(SCENE_MAX_DURATION_SEC, Math.round((Number(s.durationSec) || 6) * 10) / 10),
      ),
      ...(s.mediaAssetId ? { mediaAssetId: s.mediaAssetId } : {}),
      ...(s.imageAttribution ? { imageAttribution: sanitizeAttributionForStorage(s.imageAttribution) } : {}),
      ...(s.audioAssetId ? { audioAssetId: s.audioAssetId } : {}),
      ...(typeof s.audioDurationSec === 'number' && Number.isFinite(s.audioDurationSec)
        ? { audioDurationSec: Math.max(0, Number(s.audioDurationSec.toFixed(2))) }
        : {}),
      ...(typeof s.includeInVideo === 'boolean' ? { includeInVideo: s.includeInVideo } : {}),
    }),
  );
}

function buildProjectWriteFields(project: StoryProject) {
  const isBook = isBookProject(project);
  const bookChapters = isBook ? readBookChapters(project) : [];
  const bookMeta: BookDocumentMeta | undefined = isBook
    ? normalizeBookMeta(project.bookMeta || undefined, project)
    : undefined;

  // For V2 Book projects, full chapter text, author notes, and attributions live in
  // `/projects/{id}/chapters/{chapterId}` so parent documents never truncate or exceed 1 MiB.
  const scenes = isBook ? [] : buildSanitizedScenesForParentDoc(project.scenes || []);
  const computedWordCount = isBook
    ? bookChapters.reduce((sum, ch) => sum + countBookWords(ch.content || ''), 0)
    : Math.max(0, Math.round(project.wordCount || countWords(project.storyBody || '')));

  const payload: Record<string, unknown> = {
    ownerId: project.ownerId,
    title: (project.title.trim() || 'Untitled Project').slice(0, 160),
    type: project.type,
    summary: clampStr(project.summary, 1200) || '',
    wordCount: Math.max(0, Math.min(5_000_000, computedWordCount)),
    sceneCount: isBook ? bookChapters.length : scenes.length,
    version: Math.max(1, Math.min(100_000, Math.round(project.version || 1))),
    characters: (project.characters || []).slice(0, 20),
    scenes,
    comicPages: (project.comicPages || []).slice(0, 12).map((pg) =>
      stripUndefined({
        ...pg,
        ...(pg.imageAttribution ? { imageAttribution: sanitizeAttributionForStorage(pg.imageAttribution) } : {}),
      }),
    ),
  };

  if (isBook && bookMeta) {
    payload.bookSchemaVersion = 2;
    payload.bookMeta = stripUndefined(bookMeta);
  } else if (project.bookSchemaVersion) {
    payload.bookSchemaVersion = Math.max(1, Math.min(10, Math.round(project.bookSchemaVersion)));
  }

  if (project.sourceText !== undefined) payload.sourceText = clampStr(project.sourceText, 40000);
  if (project.sourceFidelity) payload.sourceFidelity = project.sourceFidelity;
  if (project.style !== undefined) payload.style = clampStr(project.style, 64);
  if (project.tone !== undefined) payload.tone = clampStr(project.tone, 64);
  if (project.audience !== undefined) payload.audience = clampStr(project.audience, 64);
  if (project.language !== undefined) payload.language = clampStr(project.language, 32);
  if (project.narrationStyle !== undefined) payload.narrationStyle = clampStr(project.narrationStyle, 64);
  if (project.storyBody !== undefined) payload.storyBody = clampStr(project.storyBody, 60000);
  if (project.beginning !== undefined) payload.beginning = clampStr(project.beginning, 8000);
  if (project.mainEvents !== undefined) payload.mainEvents = clampStr(project.mainEvents, 16000);
  if (project.climax !== undefined) payload.climax = clampStr(project.climax, 8000);
  if (project.ending !== undefined) {
    const cleanEnding =
      isBook && project.ending.startsWith('__STORYFRAME_BOOK_META_V1__:')
        ? bookMeta?.bookEndingText || ''
        : project.ending;
    payload.ending = clampStr(cleanEnding, 8000);
  }
  if (project.videoSettings) payload.videoSettings = stripUndefined(project.videoSettings);
  if (project.providerMeta) payload.providerMeta = stripUndefined(project.providerMeta);

  return stripUndefined(payload);
}

export async function loadProjectChapters(projectId: string, uid: string): Promise<BookChapter[]> {
  const path = `projects/${projectId}/chapters`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'chapters'),
      where('ownerId', '==', uid),
      orderBy('chapterNumber', 'asc'),
    );
    const snap = await getDocs(q);
    const cache = new Map<string, string>();
    const chapters: BookChapter[] = snap.docs.map((d, idx) => {
      const normalized = normalizeChapter({ ...(d.data() as Partial<BookChapter>), id: d.id }, idx);
      cache.set(d.id, chapterSyncHash(normalized));
      return normalized;
    });
    syncedChapterCache.set(projectId, cache);
    return chapters;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

async function syncProjectChapters(
  projectId: string,
  ownerId: string,
  rawChapters: BookChapter[],
  isNewProject = false,
): Promise<BookChapter[]> {
  const normalized = renumberChapters(rawChapters);
  let remoteCache = syncedChapterCache.get(projectId);

  if (!remoteCache) {
    remoteCache = new Map<string, string>();
    if (!isNewProject) {
      const existingSnap = await getDocs(
        query(collection(db, 'projects', projectId, 'chapters'), where('ownerId', '==', ownerId)),
      );
      for (const d of existingSnap.docs) {
        const parsed = normalizeChapter({ ...(d.data() as Partial<BookChapter>), id: d.id }, 0);
        remoteCache.set(d.id, chapterSyncHash(parsed));
      }
    }
    syncedChapterCache.set(projectId, remoteCache);
  }

  const ops: BatchOp[] = [];
  const nextIds = new Set<string>();
  const nextCache = new Map<string, string>();

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    nextIds.add(ch.id);
    const hash = chapterSyncHash(ch);
    nextCache.set(ch.id, hash);
    const ref = doc(db, 'projects', projectId, 'chapters', ch.id);
    const prevHash = remoteCache.get(ch.id);
    if (prevHash === undefined) {
      ops.push({
        kind: 'set',
        ref,
        data: {
          ...buildChapterWriteFields(projectId, ownerId, ch, i),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    } else if (prevHash !== hash) {
      ops.push({
        kind: 'update',
        ref,
        data: {
          ...buildChapterWriteFields(projectId, ownerId, ch, i),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  for (const oldId of remoteCache.keys()) {
    if (!nextIds.has(oldId)) {
      ops.push({
        kind: 'delete',
        ref: doc(db, 'projects', projectId, 'chapters', oldId),
      });
    }
  }

  if (ops.length > 0) {
    await commitBatchOps(ops);
  }
  syncedChapterCache.set(projectId, nextCache);
  return normalized;
}

export interface ProjectPageResult {
  projects: StoryProject[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export async function listUserProjectsPage(
  uid: string,
  options?: {
    pageSize?: number;
    cursorDoc?: QueryDocumentSnapshot<DocumentData> | null;
  },
): Promise<ProjectPageResult> {
  const path = 'projects';
  const pageSize = Math.max(1, Math.min(100, options?.pageSize ?? 24));
  try {
    const constraints = options?.cursorDoc
      ? [
          where('ownerId', '==', uid),
          orderBy('updatedAt', 'desc'),
          startAfter(options.cursorDoc),
          limit(pageSize + 1),
        ]
      : [where('ownerId', '==', uid), orderBy('updatedAt', 'desc'), limit(pageSize + 1)];

    const q = query(collection(db, 'projects'), ...constraints);
    const snap = await getDocs(q);
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const nextCursor = hasMore && docs.length > 0 ? docs[docs.length - 1] : null;
    const projects = docs.map((d) => ({ ...(d.data() as StoryProject), id: d.id }));
    return { projects, nextCursor, hasMore };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listUserProjects(uid: string): Promise<StoryProject[]> {
  const page = await listUserProjectsPage(uid, { pageSize: 50 });
  return page.projects;
}

export async function getProjectById(projectId: string): Promise<StoryProject | null> {
  const path = `projects/${projectId}`;
  try {
    const snap = await getDoc(doc(db, 'projects', projectId));
    if (!snap.exists()) return null;
    return { ...(snap.data() as StoryProject), id: snap.id };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function getProjectWithChapters(projectId: string, uid: string): Promise<StoryProject | null> {
  const proj = await getProjectById(projectId);
  if (!proj) return null;
  if (isBookProject(proj)) {
    const chapters = await loadProjectChapters(projectId, uid);
    if (chapters.length > 0) {
      return { ...proj, bookChapters: chapters };
    }
  }
  return proj;
}

export async function createProjectDoc(project: Omit<StoryProject, 'id'>): Promise<StoryProject> {
  const id = `prj_${safeId()}`;
  const path = `projects/${id}`;
  try {
    const full: StoryProject = { ...project, id };
    const fields = buildProjectWriteFields(full);
    const batch = writeBatch(db);
    batch.set(doc(db, 'projects', id), {
      ...fields,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    if (isBookProject(full)) {
      const chapters = await syncProjectChapters(id, full.ownerId, readBookChapters(full), true);
      return {
        ...full,
        bookSchemaVersion: 2,
        bookMeta: fields.bookMeta as BookDocumentMeta | undefined,
        bookChapters: chapters,
        scenes: chaptersToScenes(chapters),
      };
    }

    return full;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateProjectDoc(project: StoryProject): Promise<void> {
  const path = `projects/${project.id}`;
  try {
    const fields = buildProjectWriteFields(project);
    delete fields.ownerId; // immutable ownerId excluded from affectedKeys
    await writeBatchCommitUpdate(doc(db, 'projects', project.id), {
      ...fields,
      updatedAt: serverTimestamp(),
    });
    if (isBookProject(project)) {
      await syncProjectChapters(project.id, project.ownerId, readBookChapters(project), false);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteProjectCompletely(projectId: string, uid?: string): Promise<void> {
  const path = `projects/${projectId}`;
  const resolvedUid = uid || auth.currentUser?.uid;
  try {
    const ops: BatchOp[] = [];
    if (resolvedUid) {
      const versionsSnap = await getDocs(
        query(collection(db, 'projects', projectId, 'versions'), where('ownerId', '==', resolvedUid)),
      );
      for (const vDoc of versionsSnap.docs) {
        const vChaptersSnap = await getDocs(
          query(
            collection(db, 'projects', projectId, 'versions', vDoc.id, 'chapters'),
            where('ownerId', '==', resolvedUid),
          ),
        );
        for (const vcDoc of vChaptersSnap.docs) {
          ops.push({ kind: 'delete', ref: vcDoc.ref });
        }
        ops.push({ kind: 'delete', ref: vDoc.ref });
      }

      const chaptersSnap = await getDocs(
        query(collection(db, 'projects', projectId, 'chapters'), where('ownerId', '==', resolvedUid)),
      );
      for (const cDoc of chaptersSnap.docs) {
        ops.push({ kind: 'delete', ref: cDoc.ref });
      }
    }

    if (ops.length > 0) {
      await commitBatchOps(ops);
    }
    await commitBatchOps([{ kind: 'delete', ref: doc(db, 'projects', projectId) }]);
    syncedChapterCache.delete(projectId);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteProjectDoc(projectId: string, uid?: string): Promise<void> {
  await deleteProjectCompletely(projectId, uid);
}

export async function saveProjectVersionSnapshot(
  project: StoryProject,
  note: string,
): Promise<ProjectVersion> {
  const versionId = `ver_${safeId()}`;
  const path = `projects/${project.id}/versions/${versionId}`;
  try {
    const isBook = isBookProject(project);
    const chapters = isBook ? readBookChapters(project) : [];
    const bookMeta = isBook ? normalizeBookMeta(project.bookMeta || undefined, project) : undefined;
    const payload = stripUndefined({
      projectId: project.id,
      ownerId: project.ownerId,
      versionNumber: project.version || 1,
      title: (project.title.trim() || 'Untitled Project').slice(0, 160),
      summary: (project.summary || '').slice(0, 1200),
      storyBody: (project.storyBody || '').slice(0, 60000),
      ...(project.beginning !== undefined ? { beginning: project.beginning.slice(0, 8000) } : {}),
      ...(project.mainEvents !== undefined ? { mainEvents: project.mainEvents.slice(0, 16000) } : {}),
      ...(project.climax !== undefined ? { climax: project.climax.slice(0, 8000) } : {}),
      ...(project.ending !== undefined ? { ending: project.ending.slice(0, 8000) } : {}),
      ...(project.characters ? { characters: project.characters.slice(0, 20) } : {}),
      scenes: isBook ? [] : buildSanitizedScenesForParentDoc(project.scenes || []),
      ...(project.comicPages ? { comicPages: project.comicPages.slice(0, 12) } : {}),
      ...(project.videoSettings ? { videoSettings: stripUndefined(project.videoSettings) } : {}),
      ...(project.providerMeta ? { providerMeta: stripUndefined(project.providerMeta) } : {}),
      ...(isBook ? { bookSchemaVersion: 2, bookMeta: stripUndefined(bookMeta) } : {}),
      note: note.slice(0, 200),
      createdAt: serverTimestamp(),
    });

    const ops: BatchOp[] = [
      {
        kind: 'set',
        ref: doc(db, 'projects', project.id, 'versions', versionId),
        data: payload,
      },
    ];

    for (let i = 0; i < chapters.length; i += 1) {
      const ch = chapters[i];
      ops.push({
        kind: 'set',
        ref: doc(db, 'projects', project.id, 'versions', versionId, 'chapters', ch.id),
        data: {
          ...buildChapterWriteFields(project.id, project.ownerId, ch, i),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    await commitBatchOps(ops);
    return {
      ...(payload as unknown as Omit<ProjectVersion, 'id'>),
      id: versionId,
      chapters,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function listProjectVersions(projectId: string, uid: string): Promise<ProjectVersion[]> {
  const path = `projects/${projectId}/versions`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'versions'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ ...(d.data() as ProjectVersion), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function loadVersionChapters(
  projectId: string,
  versionId: string,
  uid: string,
): Promise<BookChapter[]> {
  const path = `projects/${projectId}/versions/${versionId}/chapters`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'versions', versionId, 'chapters'),
      where('ownerId', '==', uid),
      orderBy('chapterNumber', 'asc'),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d, idx) =>
      normalizeChapter({ ...(d.data() as Partial<BookChapter>), id: d.id }, idx),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function reconstructProjectFromVersion(
  current: StoryProject,
  version: ProjectVersion,
  uid: string,
): Promise<StoryProject> {
  const isBook = isBookProject({ ...current, ...version });
  let restoredChapters: BookChapter[] | undefined = version.chapters;
  if (isBook && (!restoredChapters || restoredChapters.length === 0)) {
    restoredChapters = await loadVersionChapters(current.id, version.id, uid);
  }
  const hasRestoredChapters = Boolean(restoredChapters && restoredChapters.length > 0);
  const nextBookMeta =
    version.bookMeta
      ? normalizeBookMeta(version.bookMeta, current)
      : current.bookMeta;

  const nextScenes =
    isBook && hasRestoredChapters
      ? chaptersToScenes(restoredChapters!)
      : version.scenes ?? current.scenes ?? [];

  const nextStoryBody =
    isBook && hasRestoredChapters
      ? restoredChapters!.map((ch) => `## ${ch.title}\n\n${ch.content}`.trim()).join('\n\n').slice(0, 60000)
      : version.storyBody ?? current.storyBody;

  return {
    ...current,
    title: version.title || current.title,
    summary: version.summary ?? current.summary,
    storyBody: nextStoryBody,
    beginning: version.beginning ?? current.beginning,
    mainEvents: version.mainEvents ?? current.mainEvents,
    climax: version.climax ?? current.climax,
    ending: version.ending ?? current.ending,
    characters: version.characters ?? current.characters,
    scenes: nextScenes,
    comicPages: version.comicPages ?? current.comicPages,
    videoSettings: version.videoSettings ?? current.videoSettings,
    providerMeta: version.providerMeta ?? current.providerMeta,
    bookSchemaVersion: version.bookSchemaVersion ?? current.bookSchemaVersion,
    bookMeta: nextBookMeta,
    bookChapters: hasRestoredChapters ? restoredChapters : current.bookChapters,
    version: Math.max((current.version || 1) + 1, (version.versionNumber || 1) + 1),
    sceneCount: isBook && hasRestoredChapters ? restoredChapters!.length : nextScenes.length,
    wordCount:
      isBook && hasRestoredChapters
        ? restoredChapters!.reduce((sum, ch) => sum + countBookWords(ch.content || ''), 0)
        : countWords(nextStoryBody || version.summary || ''),
  };
}

export async function submitUserFeedback(params: {
  authorId: string;
  category: 'bug' | 'feature' | 'general' | 'licensing';
  subject: string;
  message: string;
}): Promise<void> {
  const id = `fb_${safeId()}`;
  const path = `feedback/${id}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'feedback', id), {
      authorId: params.authorId,
      category: params.category,
      subject: params.subject.trim().slice(0, 160),
      message: params.message.trim().slice(0, 3000),
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function submitModerationReport(params: {
  reporterId: string;
  targetType: 'prompt' | 'output' | 'template' | 'other';
  reason: string;
  details?: string;
}): Promise<void> {
  const id = `rep_${safeId()}`;
  const path = `reports/${id}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', id), {
      reporterId: params.reporterId,
      targetType: params.targetType,
      reason: params.reason.trim().slice(0, 500),
      details: (params.details || '').trim().slice(0, 2000),
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function loadGlobalAdminConfig(): Promise<AdminConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'adminConfig', 'global'));
    if (!snap.exists()) return null;
    return snap.data() as AdminConfig;
  } catch {
    return null;
  }
}

export async function saveGlobalAdminConfig(uid: string, cfg: Omit<AdminConfig, 'updatedBy' | 'updatedAt'>): Promise<void> {
  const path = 'adminConfig/global';
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'adminConfig', 'global'), {
      announcement: (cfg.announcement || '').slice(0, 400),
      announcementEnabled: Boolean(cfg.announcementEnabled),
      adsEnabled: Boolean(cfg.adsEnabled),
      sponsorMessage: (cfg.sponsorMessage || '').slice(0, 240),
      sponsorUrl: (cfg.sponsorUrl || '').slice(0, 300),
      featureFlags: cfg.featureFlags || {
        videoStudio: true,
        comicCreator: true,
        byokVault: true,
        documentOcr: true,
      },
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchAdminFirestoreStats() {
  try {
    const [usersCount, projectsCount, feedbackSnap, reportsSnap] = await Promise.all([
      getCountFromServer(collection(db, 'users')),
      getCountFromServer(collection(db, 'projects')),
      getDocs(query(collection(db, 'feedback'), orderBy('createdAt', 'desc'), limit(25))),
      getDocs(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(25))),
    ]);
    return {
      userCount: usersCount.data().count,
      projectCount: projectsCount.data().count,
      feedbackList: feedbackSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })),
      reportList: reportsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'admin-stats');
  }
}

export async function updateFeedbackStatus(id: string, status: 'open' | 'reviewed' | 'resolved'): Promise<void> {
  const path = `feedback/${id}`;
  try {
    await writeBatchCommitUpdate(doc(db, 'feedback', id), { status, updatedAt: serverTimestamp() });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateReportStatus(id: string, status: 'pending' | 'reviewed' | 'dismissed'): Promise<void> {
  const path = `reports/${id}`;
  try {
    await writeBatchCommitUpdate(doc(db, 'reports', id), { status, updatedAt: serverTimestamp() });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Deletes ALL Firestore projects (including `/chapters`, `/versions`, and `/versions/{versionId}/chapters`
 * subcollections) across any number of pages (>100 projects supported), plus `users/{uid}/private/info`
 * and `users/{uid}`. Safe to retry if interrupted mid-way.
 */
export async function deleteAllUserFirestoreData(uid: string): Promise<{
  deletedProjects: number;
  remainingProjects: number;
}> {
  let deletedProjects = 0;
  try {
    while (true) {
      const snap = await getDocs(
        query(collection(db, 'projects'), where('ownerId', '==', uid), limit(25)),
      );
      if (snap.empty) break;
      for (const projDoc of snap.docs) {
        await deleteProjectCompletely(projDoc.id, uid);
        deletedProjects += 1;
      }
    }

    const remainingSnap = await getDocs(
      query(collection(db, 'projects'), where('ownerId', '==', uid), limit(1)),
    );
    const remainingProjects = remainingSnap.size;
    if (remainingProjects > 0) {
      throw new Error(`${remainingProjects} cloud project(s) could not be deleted. Please retry.`);
    }

    await commitBatchOps([
      { kind: 'delete', ref: doc(db, 'users', uid, 'private', 'info') },
      { kind: 'delete', ref: doc(db, 'users', uid) },
    ]);

    return { deletedProjects, remainingProjects: 0 };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
  }
}
