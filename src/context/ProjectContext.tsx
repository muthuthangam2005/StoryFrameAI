import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';
import {
  countWords,
  createProjectDoc,
  deleteProjectCompletely,
  listUserProjectsPage,
  loadProjectChapters,
  reconstructProjectFromVersion,
  saveProjectVersionSnapshot,
  updateProjectDoc,
} from '../lib/projectService';
import {
  isLocalProjectRicherThanCloud,
  measureProjectContentCompleteness,
  normalizeBookMeta,
  readBookChapters,
} from '../lib/bookModel';
import {
  copyAllMediaAssetsForProject,
  deleteLocalDraft,
  deleteMediaForProject,
  listLocalDrafts,
  remapMediaAssetsProjectId,
  saveLocalDraft,
  type StoredLocalDraft,
} from '../lib/mediaDb';
import {
  BOOK_WORKSPACE_TAG,
  classifyProjectDomain,
  DEFAULT_MUSIC_CONFIG,
  MUSIC_WORKSPACE_TAG,
  serializeMusicConfig,
  type WorkspaceDomain,
} from '../lib/workspaceDomains';
import type {
  BookChapter,
  ComicPage,
  ProjectSyncInfo,
  ProjectType,
  ProjectVersion,
  SceneItem,
  StoryProject,
} from '../types/storyframe';

interface DomainActiveIds {
  video: string | null;
  book: string | null;
  music: string | null;
}

function activeIdKey(uid: string, domain: WorkspaceDomain): string {
  return `storyframe_active_${domain}_${uid}`;
}

function readStoredActiveId(uid: string, domain: WorkspaceDomain): string | null {
  try {
    return localStorage.getItem(activeIdKey(uid, domain)) || null;
  } catch {
    return null;
  }
}

function writeStoredActiveId(uid: string, domain: WorkspaceDomain, id: string | null): void {
  try {
    if (id) localStorage.setItem(activeIdKey(uid, domain), id);
    else localStorage.removeItem(activeIdKey(uid, domain));
  } catch {
    // Ignore storage error
  }
}

function remapProjectAssetReferences(project: StoryProject, idMap: Map<string, string>): StoryProject {
  if (idMap.size === 0) return project;
  const mapId = (id?: string) => (id ? idMap.get(id) ?? id : undefined);

  const nextScenes: SceneItem[] | undefined = project.scenes?.map((sc) => ({
    ...sc,
    mediaAssetId: mapId(sc.mediaAssetId),
    audioAssetId: mapId(sc.audioAssetId),
  }));

  const nextChapters: BookChapter[] | undefined = project.bookChapters?.map((ch) => ({
    ...ch,
    mediaAssetId: mapId(ch.mediaAssetId),
  }));

  const nextPages: ComicPage[] | undefined = project.comicPages?.map((pg) => ({
    ...pg,
    mediaAssetId: mapId(pg.mediaAssetId),
    panels: pg.panels?.map((pn) => ({
      ...pn,
      mediaAssetId: mapId(pn.mediaAssetId),
    })),
  }));

  const nextBookMeta = project.bookMeta
    ? {
        ...project.bookMeta,
        coverMediaAssetId: mapId(project.bookMeta.coverMediaAssetId),
      }
    : undefined;

  const nextVideoSettings = project.videoSettings
    ? {
        ...project.videoSettings,
        bgMusicAssetId: mapId(project.videoSettings.bgMusicAssetId),
        fullStoryAudioAssetId: mapId(project.videoSettings.fullStoryAudioAssetId),
      }
    : undefined;

  return {
    ...project,
    ...(nextScenes ? { scenes: nextScenes } : {}),
    ...(nextChapters ? { bookChapters: nextChapters } : {}),
    ...(nextPages ? { comicPages: nextPages } : {}),
    ...(nextBookMeta ? { bookMeta: nextBookMeta } : {}),
    ...(nextVideoSettings ? { videoSettings: nextVideoSettings } : {}),
  };
}

function summarizeProjectForConflict(p: StoryProject): string {
  const m = measureProjectContentCompleteness(p);
  const words = countWords(p.storyBody || p.summary || '') || p.wordCount || 0;
  if (classifyProjectDomain(p) === 'book') {
    return `${m.chapterCount} ch · ${m.totalContentChars.toLocaleString()} prose chars · v${p.version || 1}`;
  }
  return `${words.toLocaleString()} words · ${(p.scenes || []).length} scenes · v${p.version || 1}`;
}

interface ProjectContextValue {
  projects: StoryProject[];
  videoProjects: StoryProject[];
  bookProjects: StoryProject[];
  musicProjects: StoryProject[];
  activeProject: StoryProject | null;
  activeVideoProject: StoryProject | null;
  activeBookProject: StoryProject | null;
  activeMusicProject: StoryProject | null;
  loadingProjects: boolean;
  loadingMoreProjects: boolean;
  hasMoreProjects: boolean;
  savingState: 'idle' | 'saving' | 'saved' | 'error';
  syncStates: Record<string, ProjectSyncInfo>;
  localDraftUploadCount: number;
  uploadingLocalDrafts: boolean;
  getSyncInfo: (projectId: string) => ProjectSyncInfo;
  setActiveProject: (project: StoryProject | null) => void;
  setActiveProjectForDomain: (domain: WorkspaceDomain, project: StoryProject | null) => void;
  getActiveProjectForDomain: (domain: WorkspaceDomain) => StoryProject | null;
  updateActiveProject: (updater: (prev: StoryProject) => StoryProject, immediate?: boolean) => void;
  updateProjectById: (projectId: string, updater: (prev: StoryProject) => StoryProject, immediate?: boolean) => void;
  createAndSelectProject: (draft: Omit<StoryProject, 'id' | 'ownerId' | 'wordCount' | 'sceneCount' | 'version'>) => Promise<StoryProject>;
  createEmptyProject: (type: ProjectType, title?: string) => Promise<StoryProject>;
  createEmptyWorkspaceProject: (domain: WorkspaceDomain, title?: string) => Promise<StoryProject>;
  saveNow: (note?: string, targetProjectId?: string) => Promise<void>;
  retryProjectSync: (projectId: string) => Promise<void>;
  uploadLocalDraftsToCloud: () => Promise<number>;
  resolveProjectConflict: (projectId: string, choice: 'keep_local' | 'use_cloud' | 'keep_both') => Promise<void>;
  restoreProjectVersion: (projectId: string, version: ProjectVersion) => Promise<StoryProject>;
  duplicateProject: (project: StoryProject) => Promise<StoryProject>;
  renameProject: (projectId: string, newTitle: string) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  loadMoreProjects: () => Promise<void>;
  refreshProjects: () => Promise<void>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: React.ReactNode }) {
  const { user, authReady } = useAuth();
  const { notify } = useToast();
  const [projects, setProjects] = useState<StoryProject[]>([]);
  const [activeIds, setActiveIds] = useState<DomainActiveIds>({
    video: null,
    book: null,
    music: null,
  });
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMoreProjects, setLoadingMoreProjects] = useState(false);
  const [hasMoreProjects, setHasMoreProjects] = useState(false);
  const [uploadingLocalDrafts, setUploadingLocalDrafts] = useState(false);
  const [syncStates, setSyncStates] = useState<Record<string, ProjectSyncInfo>>({});

  // Session & per-project concurrency guards
  const sessionTokenRef = useRef(0);
  const activeUidRef = useRef<string | null>(null);
  const saveTimersRef = useRef<Map<string, number>>(new Map());
  const retryTimersRef = useRef<Map<string, number>>(new Map());
  const retryAttemptsRef = useRef<Map<string, number>>(new Map());
  const pendingRef = useRef<Map<string, StoryProject>>(new Map());
  const writeQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const syncStatesRef = useRef<Record<string, ProjectSyncInfo>>({});
  const cloudCursorRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const projectsRef = useRef<StoryProject[]>([]);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => {
    syncStatesRef.current = syncStates;
  }, [syncStates]);

  const clearAllTimersAndQueues = useCallback(() => {
    sessionTokenRef.current += 1;
    for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
    for (const timer of retryTimersRef.current.values()) window.clearTimeout(timer);
    saveTimersRef.current.clear();
    retryTimersRef.current.clear();
    retryAttemptsRef.current.clear();
    pendingRef.current.clear();
    writeQueuesRef.current.clear();
    cloudCursorRef.current = null;
  }, []);

  useEffect(() => {
    const nextUid = user?.uid ?? null;
    if (activeUidRef.current !== nextUid) {
      activeUidRef.current = nextUid;
      clearAllTimersAndQueues();
    }
    return () => {
      // Clear timers cleanly on unmount
      for (const timer of saveTimersRef.current.values()) window.clearTimeout(timer);
      for (const timer of retryTimersRef.current.values()) window.clearTimeout(timer);
    };
  }, [user?.uid, clearAllTimersAndQueues]);

  const updateSyncState = useCallback(
    (projectId: string, reqSession: number, updater: (prev: ProjectSyncInfo) => ProjectSyncInfo) => {
      if (reqSession !== sessionTokenRef.current) return;
      setSyncStates((prev) => {
        const current: ProjectSyncInfo = prev[projectId] || {
          status: projectId.startsWith('local_') ? 'saved_local' : 'synced',
          dirty: projectId.startsWith('local_'),
          localRevision: 1,
          cloudRevision: 1,
        };
        return {
          ...prev,
          [projectId]: updater(current),
        };
      });
    },
    [],
  );

  const getSyncInfo = useCallback(
    (projectId: string): ProjectSyncInfo =>
      syncStates[projectId] || {
        status: projectId.startsWith('local_') ? 'saved_local' : 'synced',
        dirty: projectId.startsWith('local_'),
        localRevision: 1,
        cloudRevision: 1,
      },
    [syncStates],
  );

  const enqueueProjectRemoteWrite = useCallback(
    (projectId: string, task: () => Promise<void>): Promise<void> => {
      const prior = writeQueuesRef.current.get(projectId) || Promise.resolve();
      const next = prior.catch(() => {}).then(task);
      writeQueuesRef.current.set(projectId, next);
      void next.finally(() => {
        if (writeQueuesRef.current.get(projectId) === next) {
          writeQueuesRef.current.delete(projectId);
        }
      });
      return next;
    },
    [],
  );

  const persistProject = useCallback(
    async (
      proj: StoryProject,
      options?: { explicitRetry?: boolean; throwOnError?: boolean; localRevision?: number },
    ): Promise<void> => {
      if (!user) return;
      const reqUid = user.uid;
      const reqSession = sessionTokenRef.current;
      const projectId = proj.id;
      const rev =
        options?.localRevision ??
        syncStatesRef.current[projectId]?.localRevision ??
        (proj.version || 1);

      updateSyncState(projectId, reqSession, (s) => ({
        ...s,
        status: 'saving',
        localRevision: rev,
        dirty: true,
        lastError: undefined,
      }));

      try {
        await saveLocalDraft(projectId, proj, {
          ownerId: reqUid,
          localRevision: rev,
          baseCloudRevision: syncStatesRef.current[projectId]?.cloudRevision ?? (proj.version || 1),
          dirty: true,
        });
      } catch (localErr) {
        console.error('Local IndexedDB draft write failed:', localErr);
      }

      if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;

      if (!user.emailVerified || projectId.startsWith('local_')) {
        updateSyncState(projectId, reqSession, (s) => ({
          ...s,
          status: 'saved_local',
          dirty: true,
          localRevision: rev,
          lastError: undefined,
        }));
        return;
      }

      const writePromise = enqueueProjectRemoteWrite(projectId, async () => {
        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;
        const latestProj = pendingRef.current.get(projectId) || proj;

        updateSyncState(projectId, reqSession, (s) => ({
          ...s,
          status: 'syncing',
          lastError: undefined,
        }));

        await updateProjectDoc(latestProj);

        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;

        retryAttemptsRef.current.delete(projectId);
        const existingRetry = retryTimersRef.current.get(projectId);
        if (existingRetry) {
          window.clearTimeout(existingRetry);
          retryTimersRef.current.delete(projectId);
        }

        await saveLocalDraft(projectId, latestProj, {
          ownerId: reqUid,
          localRevision: rev,
          baseCloudRevision: latestProj.version || 1,
          dirty: false,
        });

        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;

        updateSyncState(projectId, reqSession, (s) => ({
          ...s,
          status: 'synced',
          dirty: false,
          localRevision: rev,
          cloudRevision: latestProj.version || s.cloudRevision,
          lastSyncedAt: new Date().toISOString(),
          lastError: undefined,
          conflict: undefined,
        }));
      });

      try {
        await writePromise;
      } catch (err) {
        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;
        const errMsg = err instanceof Error ? err.message : 'Cloud sync failed.';
        const friendly =
          errMsg.length > 160 && errMsg.startsWith('{')
            ? 'Could not sync to cloud. Draft is safely saved locally.'
            : errMsg;

        updateSyncState(projectId, reqSession, (s) => ({
          ...s,
          status: 'failed',
          dirty: true,
          lastError: friendly,
        }));

        // Schedule exponential backoff retry (max 3 attempts: 2.5s, 6s, 15s)
        const attempts = retryAttemptsRef.current.get(projectId) || 0;
        if (!options?.explicitRetry && attempts < 3) {
          const delayMs = attempts === 0 ? 2500 : attempts === 1 ? 6000 : 15000;
          retryAttemptsRef.current.set(projectId, attempts + 1);
          const prevTimer = retryTimersRef.current.get(projectId);
          if (prevTimer) window.clearTimeout(prevTimer);
          const retryId = window.setTimeout(() => {
            if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;
            const queued = pendingRef.current.get(projectId) || projectsRef.current.find((p) => p.id === projectId);
            if (queued) {
              void persistProject(queued, { localRevision: rev });
            }
          }, delayMs);
          retryTimersRef.current.set(projectId, retryId);
        }

        if (options?.throwOnError) {
          throw new Error(friendly);
        }
      }
    },
    [enqueueProjectRemoteWrite, updateSyncState, user],
  );

  const retryProjectSync = useCallback(
    async (projectId: string) => {
      const target = pendingRef.current.get(projectId) || projectsRef.current.find((p) => p.id === projectId);
      if (!target) return;
      retryAttemptsRef.current.delete(projectId);
      await persistProject(target, { explicitRetry: true, throwOnError: true });
      notify('Project synced to cloud.', 'success');
    },
    [notify, persistProject],
  );

  const hydrateBookProjects = useCallback(
    async (list: StoryProject[], uid: string, reqSession: number) => {
      const toHydrate = list.filter(
        (p) =>
          !p.id.startsWith('local_') &&
          (p.bookSchemaVersion === 2 || classifyProjectDomain(p) === 'book') &&
          (!p.bookChapters || p.bookChapters.length === 0),
      );
      if (toHydrate.length === 0) return;
      await Promise.allSettled(
        toHydrate.map(async (proj) => {
          try {
            const chapters = await loadProjectChapters(proj.id, uid);
            if (reqSession !== sessionTokenRef.current || chapters.length === 0) return;
            setProjects((prev) =>
              prev.map((item) => {
                if (item.id !== proj.id) return item;
                // Do not clobber if the user already has unsaved local edits or a detected conflict
                const info = syncStatesRef.current[item.id];
                if (info?.conflict || info?.dirty) return item;
                const hydrated: StoryProject = { ...item, bookChapters: chapters };
                void saveLocalDraft(hydrated.id, hydrated, {
                  ownerId: uid,
                  localRevision: info?.localRevision || hydrated.version || 1,
                  baseCloudRevision: hydrated.version || 1,
                  dirty: false,
                }).catch(() => {});
                return hydrated;
              }),
            );
          } catch {
            // Non-blocking background hydration
          }
        }),
      );
    },
    [],
  );

  const refreshProjects = useCallback(async () => {
    if (!authReady || !user) {
      setProjects([]);
      setSyncStates({});
      setHasMoreProjects(false);
      cloudCursorRef.current = null;
      setActiveIds({ video: null, book: null, music: null });
      return;
    }

    const reqUid = user.uid;
    const reqSession = sessionTokenRef.current;
    setLoadingProjects(true);

    try {
      const [localRes, cloudRes] = await Promise.allSettled([
        listLocalDrafts<StoryProject>(reqUid),
        user.emailVerified
          ? listUserProjectsPage(reqUid, { pageSize: 24 })
          : Promise.resolve({ projects: [] as StoryProject[], nextCursor: null, hasMore: false }),
      ]);

      if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;

      const localDrafts: Array<StoredLocalDraft<StoryProject>> =
        localRes.status === 'fulfilled'
          ? localRes.value.filter((d) => d.data && d.data.ownerId === reqUid)
          : [];

      const cloudPage =
        cloudRes.status === 'fulfilled'
          ? cloudRes.value
          : { projects: [] as StoryProject[], nextCursor: null, hasMore: false };

      if (cloudRes.status === 'rejected') {
        console.error(cloudRes.reason);
        notify('Could not reach cloud library. Showing locally cached projects.', 'error');
      }

      cloudCursorRef.current = cloudPage.nextCursor;
      setHasMoreProjects(cloudPage.hasMore);

      const localMap = new Map<string, StoredLocalDraft<StoryProject>>();
      for (const d of localDrafts) localMap.set(d.projectId, d);

      const cloudMap = new Map<string, StoryProject>();
      for (const p of cloudPage.projects) cloudMap.set(p.id, p);

      const mergedList: StoryProject[] = [];
      const nextSyncStates: Record<string, ProjectSyncInfo> = {};
      const seenIds = new Set<string>();

      // Reconcile cloud projects against local drafts safely (never drop richer local work!)
      for (const cloudProj of cloudPage.projects) {
        seenIds.add(cloudProj.id);
        let hydratedCloud = cloudProj;
        // For V2 books, load subcollection chapters before comparing richness if not already embedded
        if (
          cloudProj.bookSchemaVersion === 2 &&
          (!cloudProj.bookChapters || cloudProj.bookChapters.length === 0)
        ) {
          try {
            const loadedCh = await loadProjectChapters(cloudProj.id, reqUid);
            if (reqSession !== sessionTokenRef.current) return;
            if (loadedCh.length > 0) {
              hydratedCloud = { ...cloudProj, bookChapters: loadedCh };
            }
          } catch {
            // Proceed safely even if chapters fetch fails
          }
        }

        const localEntry = localMap.get(cloudProj.id);
        if (localEntry) {
          const localProj = localEntry.data;
          const cloudUpdatedMoreRecently = (hydratedCloud.version || 1) > (localEntry.baseCloudRevision || 1);
          const localRicher = isLocalProjectRicherThanCloud(localProj, hydratedCloud);

          if (localEntry.dirty && cloudUpdatedMoreRecently) {
            mergedList.push(localProj);
            nextSyncStates[cloudProj.id] = {
              status: 'conflict',
              dirty: true,
              localRevision: localEntry.localRevision,
              cloudRevision: hydratedCloud.version || 1,
              conflict: {
                reason: 'cloud_newer',
                cloudProject: hydratedCloud,
                localUpdatedAt: localEntry.updatedAt,
                cloudSummary: summarizeProjectForConflict(hydratedCloud),
                localSummary: summarizeProjectForConflict(localProj),
              },
            };
          } else if (localRicher && !localEntry.dirty) {
            // Legacy migration protection: cloud has truncated copy while local holds full prose
            mergedList.push(localProj);
            nextSyncStates[cloudProj.id] = {
              status: 'conflict',
              dirty: true,
              localRevision: localEntry.localRevision,
              cloudRevision: hydratedCloud.version || 1,
              conflict: {
                reason: 'legacy_richer_local',
                cloudProject: hydratedCloud,
                localUpdatedAt: localEntry.updatedAt,
                cloudSummary: summarizeProjectForConflict(hydratedCloud),
                localSummary: summarizeProjectForConflict(localProj),
              },
            };
          } else if (localEntry.dirty) {
            // Unsynced local edit preserved offline until next sync
            mergedList.push(localProj);
            nextSyncStates[cloudProj.id] = {
              status: 'saved_local',
              dirty: true,
              localRevision: localEntry.localRevision,
              cloudRevision: hydratedCloud.version || 1,
            };
          } else {
            mergedList.push(hydratedCloud);
            nextSyncStates[cloudProj.id] = {
              status: 'synced',
              dirty: false,
              localRevision: hydratedCloud.version || 1,
              cloudRevision: hydratedCloud.version || 1,
              lastSyncedAt: new Date().toISOString(),
            };
            void saveLocalDraft(hydratedCloud.id, hydratedCloud, {
              ownerId: reqUid,
              localRevision: hydratedCloud.version || 1,
              baseCloudRevision: hydratedCloud.version || 1,
              dirty: false,
            }).catch(() => {});
          }
        } else {
          mergedList.push(hydratedCloud);
          nextSyncStates[cloudProj.id] = {
            status: 'synced',
            dirty: false,
            localRevision: hydratedCloud.version || 1,
            cloudRevision: hydratedCloud.version || 1,
            lastSyncedAt: new Date().toISOString(),
          };
          void saveLocalDraft(hydratedCloud.id, hydratedCloud, {
            ownerId: reqUid,
            localRevision: hydratedCloud.version || 1,
            baseCloudRevision: hydratedCloud.version || 1,
            dirty: false,
          }).catch(() => {});
        }
      }

      // Include local-only drafts (`local_*`) or cached drafts whose cloud record isn't in page 1
      for (const localEntry of localDrafts) {
        if (seenIds.has(localEntry.projectId)) continue;
        mergedList.push(localEntry.data);
        nextSyncStates[localEntry.projectId] = {
          status: 'saved_local',
          dirty: true,
          localRevision: localEntry.localRevision,
          cloudRevision: localEntry.baseCloudRevision,
        };
      }

      if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;

      const mergedById = new Map(mergedList.map((p) => [p.id, p]));
      setProjects(mergedList);
      setSyncStates(nextSyncStates);

      const pickId = (domain: WorkspaceDomain): string | null => {
        const stored = readStoredActiveId(reqUid, domain);
        if (stored && mergedById.has(stored) && classifyProjectDomain(mergedById.get(stored)!) === domain) {
          return stored;
        }
        return mergedList.find((p) => classifyProjectDomain(p) === domain)?.id || null;
      };

      setActiveIds({
        video: pickId('video'),
        book: pickId('book'),
        music: pickId('music'),
      });
    } finally {
      if (reqSession === sessionTokenRef.current) {
        setLoadingProjects(false);
      }
    }
  }, [authReady, notify, user]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  const loadMoreProjects = useCallback(async () => {
    if (!user || !user.emailVerified || !cloudCursorRef.current || loadingMoreProjects) return;
    const reqUid = user.uid;
    const reqSession = sessionTokenRef.current;
    setLoadingMoreProjects(true);
    try {
      const page = await listUserProjectsPage(reqUid, {
        pageSize: 24,
        cursorDoc: cloudCursorRef.current,
      });
      if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return;
      cloudCursorRef.current = page.nextCursor;
      setHasMoreProjects(page.hasMore);

      if (page.projects.length > 0) {
        setProjects((prev) => {
          const existing = new Set(prev.map((p) => p.id));
          const additions = page.projects.filter((p) => !existing.has(p.id));
          return [...prev, ...additions];
        });
        void hydrateBookProjects(page.projects, reqUid, reqSession);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load more projects.', 'error');
    } finally {
      if (reqSession === sessionTokenRef.current) {
        setLoadingMoreProjects(false);
      }
    }
  }, [hydrateBookProjects, loadingMoreProjects, notify, user]);

  const uploadLocalDraftsToCloud = useCallback(async (): Promise<number> => {
    if (!user || !user.emailVerified) {
      throw new Error('Verify your email first to upload local drafts to your cloud workspace.');
    }
    const reqUid = user.uid;
    const reqSession = sessionTokenRef.current;
    const localDrafts = projectsRef.current.filter((p) => p.id.startsWith('local_') && p.ownerId === reqUid);
    if (localDrafts.length === 0) return 0;

    setUploadingLocalDrafts(true);
    let uploadedCount = 0;

    try {
      for (const localProj of localDrafts) {
        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) break;
        const oldId = localProj.id;
        const { id: _ignored, ...rest } = localProj;
        const created = await createProjectDoc(rest);
        const remappedIds = await remapMediaAssetsProjectId(oldId, created.id, reqUid);
        const finalProj = remapProjectAssetReferences(created, remappedIds);
        if (remappedIds.size > 0) {
          await updateProjectDoc(finalProj);
        }
        await saveLocalDraft(finalProj.id, finalProj, {
          ownerId: reqUid,
          localRevision: finalProj.version || 1,
          baseCloudRevision: finalProj.version || 1,
          dirty: false,
        });
        await deleteLocalDraft(oldId, reqUid);

        if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) break;

        setProjects((prev) => prev.map((p) => (p.id === oldId ? finalProj : p)));
        setSyncStates((prev) => {
          const next = { ...prev };
          delete next[oldId];
          next[finalProj.id] = {
            status: 'synced',
            dirty: false,
            localRevision: finalProj.version || 1,
            cloudRevision: finalProj.version || 1,
            lastSyncedAt: new Date().toISOString(),
          };
          return next;
        });
        setActiveIds((prev) => {
          const updated = { ...prev };
          (['video', 'book', 'music'] as WorkspaceDomain[]).forEach((domain) => {
            if (updated[domain] === oldId) {
              updated[domain] = finalProj.id;
              writeStoredActiveId(reqUid, domain, finalProj.id);
            }
          });
          return updated;
        });
        uploadedCount += 1;
      }

      if (uploadedCount > 0) {
        notify(`Uploaded ${uploadedCount} local draft${uploadedCount === 1 ? '' : 's'} to cloud.`, 'success');
      }
      return uploadedCount;
    } finally {
      if (reqSession === sessionTokenRef.current) {
        setUploadingLocalDrafts(false);
      }
    }
  }, [notify, user]);

  const setActiveProjectForDomain = useCallback(
    (domain: WorkspaceDomain, project: StoryProject | null) => {
      setActiveIds((prev) => ({ ...prev, [domain]: project?.id ?? null }));
      if (user) {
        writeStoredActiveId(user.uid, domain, project?.id ?? null);
        if (
          project &&
          user.emailVerified &&
          !project.id.startsWith('local_') &&
          domain === 'book' &&
          (!project.bookChapters || project.bookChapters.length === 0)
        ) {
          void hydrateBookProjects([project], user.uid, sessionTokenRef.current);
        }
      }
    },
    [hydrateBookProjects, user],
  );

  const setActiveProject = useCallback(
    (project: StoryProject | null) => {
      if (!project) {
        setActiveProjectForDomain('video', null);
        return;
      }
      setActiveProjectForDomain(classifyProjectDomain(project), project);
    },
    [setActiveProjectForDomain],
  );

  const videoProjects = useMemo(
    () => projects.filter((p) => classifyProjectDomain(p) === 'video'),
    [projects],
  );
  const bookProjects = useMemo(
    () => projects.filter((p) => classifyProjectDomain(p) === 'book'),
    [projects],
  );
  const musicProjects = useMemo(
    () => projects.filter((p) => classifyProjectDomain(p) === 'music'),
    [projects],
  );

  const activeVideoProject = useMemo(
    () => videoProjects.find((p) => p.id === activeIds.video) || videoProjects[0] || null,
    [videoProjects, activeIds.video],
  );
  const activeBookProject = useMemo(
    () => bookProjects.find((p) => p.id === activeIds.book) || bookProjects[0] || null,
    [bookProjects, activeIds.book],
  );
  const activeMusicProject = useMemo(
    () => musicProjects.find((p) => p.id === activeIds.music) || musicProjects[0] || null,
    [musicProjects, activeIds.music],
  );

  const activeProject = activeVideoProject;

  const getActiveProjectForDomain = useCallback(
    (domain: WorkspaceDomain): StoryProject | null => {
      if (domain === 'book') return activeBookProject;
      if (domain === 'music') return activeMusicProject;
      return activeVideoProject;
    },
    [activeBookProject, activeMusicProject, activeVideoProject],
  );

  const updateProjectById = useCallback(
    (projectId: string, updater: (prev: StoryProject) => StoryProject, immediate = false) => {
      const reqSession = sessionTokenRef.current;
      setProjects((list) => {
        const target = list.find((p) => p.id === projectId);
        if (!target) return list;
        const updated = updater(target);
        const domain = classifyProjectDomain(updated);
        const chapters = domain === 'book' ? readBookChapters(updated) : updated.bookChapters;
        const normalizedWordCount =
          domain === 'book' && chapters
            ? chapters.reduce((acc, ch) => acc + countWords(ch.content || ''), 0)
            : countWords(domain === 'music' ? updated.summary || '' : updated.storyBody || updated.summary || '');

        const normalized: StoryProject = {
          ...updated,
          ...(domain === 'book' ? { bookSchemaVersion: 2, bookChapters: chapters } : {}),
          wordCount: normalizedWordCount,
          sceneCount: domain === 'book' && chapters ? chapters.length : (updated.scenes || []).length,
        };

        const nextLocalRev = (syncStatesRef.current[projectId]?.localRevision || 1) + 1;
        pendingRef.current.set(projectId, normalized);
        const existingTimer = saveTimersRef.current.get(projectId);
        if (existingTimer) window.clearTimeout(existingTimer);

        if (immediate) {
          void persistProject(normalized, { localRevision: nextLocalRev });
        } else {
          updateSyncState(projectId, reqSession, (s) => ({
            ...s,
            status: 'saving',
            dirty: true,
            localRevision: nextLocalRev,
          }));
          const timerId = window.setTimeout(() => {
            saveTimersRef.current.delete(projectId);
            if (reqSession !== sessionTokenRef.current) return;
            const latest = pendingRef.current.get(projectId);
            if (latest) {
              void persistProject(latest, { localRevision: nextLocalRev });
            }
          }, 1200);
          saveTimersRef.current.set(projectId, timerId);
        }

        return list.map((p) => (p.id === projectId ? normalized : p));
      });
    },
    [persistProject, updateSyncState],
  );

  const updateActiveProject = useCallback(
    (updater: (prev: StoryProject) => StoryProject, immediate = false) => {
      if (!activeVideoProject) return;
      updateProjectById(activeVideoProject.id, updater, immediate);
    },
    [activeVideoProject, updateProjectById],
  );

  const createAndSelectProject = useCallback(
    async (
      draft: Omit<StoryProject, 'id' | 'ownerId' | 'wordCount' | 'sceneCount' | 'version'>,
    ): Promise<StoryProject> => {
      if (!user) throw new Error('Sign in required to save projects.');
      const reqUid = user.uid;
      const reqSession = sessionTokenRef.current;
      const domain = classifyProjectDomain(draft);
      const isBook = domain === 'book';
      const initialChapters = isBook ? readBookChapters(draft as StoryProject) : undefined;
      const basePayload: Omit<StoryProject, 'id'> = {
        ...draft,
        ownerId: reqUid,
        ...(isBook
          ? {
              bookSchemaVersion: 2,
              bookMeta: normalizeBookMeta(draft.bookMeta, draft as StoryProject),
              bookChapters: initialChapters,
            }
          : {}),
        wordCount:
          isBook && initialChapters
            ? initialChapters.reduce((sum, ch) => sum + countWords(ch.content || ''), 0)
            : countWords(domain === 'music' ? draft.summary || '' : draft.storyBody || draft.summary || ''),
        sceneCount: isBook && initialChapters ? initialChapters.length : (draft.scenes || []).length,
        version: 1,
      };

      let created: StoryProject;
      if (user.emailVerified) {
        created = await createProjectDoc(basePayload);
      } else {
        created = {
          ...basePayload,
          id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        };
      }

      if (reqSession !== sessionTokenRef.current || activeUidRef.current !== reqUid) return created;

      const isLocal = created.id.startsWith('local_');
      await saveLocalDraft(created.id, created, {
        ownerId: reqUid,
        localRevision: 1,
        baseCloudRevision: 1,
        dirty: isLocal,
      });

      setProjects((prev) => [created, ...prev]);
      setActiveIds((prev) => ({ ...prev, [domain]: created.id }));
      writeStoredActiveId(reqUid, domain, created.id);
      setSyncStates((prev) => ({
        ...prev,
        [created.id]: {
          status: isLocal ? 'saved_local' : 'synced',
          dirty: isLocal,
          localRevision: 1,
          cloudRevision: 1,
          ...(isLocal ? {} : { lastSyncedAt: new Date().toISOString() }),
        },
      }));
      return created;
    },
    [user],
  );

  const createEmptyProject = useCallback(
    async (type: ProjectType, title = 'Untitled Project') => {
      const isBook = type === 'comic';
      const isMusic = type === 'audio';
      return createAndSelectProject({
        title,
        type,
        summary: isMusic
          ? 'Custom synthesized or edited audio track.'
          : isBook
            ? 'New illustrated book project.'
            : 'New StoryFrame AI video project draft.',
        style: isMusic ? 'Music' : isBook ? 'Illustrated Book' : 'Editorial',
        tone: 'Balanced',
        audience: 'General',
        language: 'English',
        narrationStyle: isMusic ? MUSIC_WORKSPACE_TAG : isBook ? BOOK_WORKSPACE_TAG : 'Clear Storyteller',
        storyBody: isMusic ? serializeMusicConfig(DEFAULT_MUSIC_CONFIG) : '',
        characters: [],
        scenes: [],
        comicPages: [],
        ...(isBook ? { bookSchemaVersion: 2, bookMeta: normalizeBookMeta(null, null) } : {}),
        videoSettings: {
          aspectRatio: '16:9',
          transition: 'fade',
          showCaptions: true,
          showTextOverlay: true,
          bgMusicVolume: 0.25,
        },
      });
    },
    [createAndSelectProject],
  );

  const createEmptyWorkspaceProject = useCallback(
    async (domain: WorkspaceDomain, title?: string) => {
      if (domain === 'book') {
        return createEmptyProject('comic', title || 'Untitled Book');
      }
      if (domain === 'music') {
        return createEmptyProject('audio', title || 'Untitled Track');
      }
      return createEmptyProject('video', title || 'Untitled Video');
    },
    [createEmptyProject],
  );

  const saveNow = useCallback(
    async (note?: string, targetProjectId?: string) => {
      const id = targetProjectId || activeVideoProject?.id;
      if (!id || !user) return;
      const target = pendingRef.current.get(id) || projectsRef.current.find((p) => p.id === id);
      if (!target) return;
      const timer = saveTimersRef.current.get(id);
      if (timer) {
        window.clearTimeout(timer);
        saveTimersRef.current.delete(id);
      }

      const nextVersion: StoryProject = {
        ...target,
        version: (target.version || 1) + (note ? 1 : 0),
      };
      setProjects((prev) => prev.map((p) => (p.id === nextVersion.id ? nextVersion : p)));
      pendingRef.current.set(nextVersion.id, nextVersion);

      try {
        await persistProject(nextVersion, { explicitRetry: true, throwOnError: true });
        if (note && user.emailVerified && !nextVersion.id.startsWith('local_')) {
          await saveProjectVersionSnapshot(nextVersion, note);
        }
        notify(
          user.emailVerified && !nextVersion.id.startsWith('local_')
            ? 'Project saved & synced to cloud.'
            : 'Saved locally (verify email to sync to cloud).',
          'success',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed.';
        notify(msg, 'error');
        throw err;
      }
    },
    [activeVideoProject?.id, notify, persistProject, user],
  );

  const resolveProjectConflict = useCallback(
    async (projectId: string, choice: 'keep_local' | 'use_cloud' | 'keep_both') => {
      if (!user) return;
      const info = syncStatesRef.current[projectId];
      const conflict = info?.conflict;
      const localProj = projectsRef.current.find((p) => p.id === projectId);
      if (!conflict || !localProj) return;

      const cloudProj = conflict.cloudProject;
      if (choice === 'keep_local') {
        const nextLocal = {
          ...localProj,
          version: Math.max((localProj.version || 1) + 1, (cloudProj.version || 1) + 1),
        };
        setProjects((prev) => prev.map((p) => (p.id === projectId ? nextLocal : p)));
        pendingRef.current.set(projectId, nextLocal);
        await persistProject(nextLocal, { explicitRetry: true, throwOnError: true });
        notify('Kept local edits and updated cloud.', 'success');
      } else if (choice === 'use_cloud') {
        setProjects((prev) => prev.map((p) => (p.id === projectId ? cloudProj : p)));
        pendingRef.current.delete(projectId);
        await saveLocalDraft(projectId, cloudProj, {
          ownerId: user.uid,
          localRevision: cloudProj.version || 1,
          baseCloudRevision: cloudProj.version || 1,
          dirty: false,
        });
        setSyncStates((prev) => ({
          ...prev,
          [projectId]: {
            status: 'synced',
            dirty: false,
            localRevision: cloudProj.version || 1,
            cloudRevision: cloudProj.version || 1,
            lastSyncedAt: new Date().toISOString(),
          },
        }));
        notify('Restored cloud copy.', 'info');
      } else {
        // Keep both: save local as a fresh independent copy, restore cloud on original
        await createAndSelectProject({
          ...localProj,
          title: `${localProj.title} (Recovered Local)`.slice(0, 160),
        });
        setProjects((prev) => prev.map((p) => (p.id === projectId ? cloudProj : p)));
        pendingRef.current.delete(projectId);
        await saveLocalDraft(projectId, cloudProj, {
          ownerId: user.uid,
          localRevision: cloudProj.version || 1,
          baseCloudRevision: cloudProj.version || 1,
          dirty: false,
        });
        setSyncStates((prev) => ({
          ...prev,
          [projectId]: {
            status: 'synced',
            dirty: false,
            localRevision: cloudProj.version || 1,
            cloudRevision: cloudProj.version || 1,
            lastSyncedAt: new Date().toISOString(),
          },
        }));
        notify('Kept both copies safely.', 'success');
      }
    },
    [createAndSelectProject, notify, persistProject, user],
  );

  const restoreProjectVersion = useCallback(
    async (projectId: string, version: ProjectVersion): Promise<StoryProject> => {
      if (!user) throw new Error('Sign in required to restore snapshots.');
      const current = projectsRef.current.find((p) => p.id === projectId);
      if (!current) throw new Error('Project not found.');
      const restored = await reconstructProjectFromVersion(current, version, user.uid);
      setProjects((prev) => prev.map((p) => (p.id === projectId ? restored : p)));
      pendingRef.current.set(projectId, restored);
      await persistProject(restored, { explicitRetry: true, throwOnError: true });
      notify(`Restored snapshot v${version.versionNumber}.`, 'success');
      return restored;
    },
    [notify, persistProject, user],
  );

  const duplicateProject = useCallback(
    async (project: StoryProject) => {
      if (!user) throw new Error('Sign in required.');
      // Hydrate V2 book chapters if needed before cloning
      let sourceProj = project;
      if (
        classifyProjectDomain(sourceProj) === 'book' &&
        (!sourceProj.bookChapters || sourceProj.bookChapters.length === 0) &&
        !sourceProj.id.startsWith('local_') &&
        user.emailVerified
      ) {
        const chapters = await loadProjectChapters(sourceProj.id, user.uid).catch(() => []);
        if (chapters.length > 0) sourceProj = { ...sourceProj, bookChapters: chapters };
      }

      const initialCopy = await createAndSelectProject({
        title: `${sourceProj.title} (Copy)`.slice(0, 160),
        type: sourceProj.type,
        summary: sourceProj.summary,
        sourceText: sourceProj.sourceText,
        sourceFidelity: sourceProj.sourceFidelity,
        style: sourceProj.style,
        tone: sourceProj.tone,
        audience: sourceProj.audience,
        language: sourceProj.language,
        narrationStyle: sourceProj.narrationStyle,
        storyBody: sourceProj.storyBody,
        beginning: sourceProj.beginning,
        mainEvents: sourceProj.mainEvents,
        climax: sourceProj.climax,
        ending: sourceProj.ending,
        characters: sourceProj.characters || [],
        scenes: sourceProj.scenes || [],
        comicPages: sourceProj.comicPages || [],
        videoSettings: sourceProj.videoSettings,
        providerMeta: sourceProj.providerMeta,
        ...(sourceProj.bookSchemaVersion ? { bookSchemaVersion: sourceProj.bookSchemaVersion } : {}),
        ...(sourceProj.bookMeta ? { bookMeta: sourceProj.bookMeta } : {}),
        ...(sourceProj.bookChapters ? { bookChapters: sourceProj.bookChapters } : {}),
      });

      const idMap = await copyAllMediaAssetsForProject(sourceProj.id, initialCopy.id, user.uid).catch(
        () => new Map<string, string>(),
      );

      let finalCopy = initialCopy;
      if (idMap.size > 0) {
        finalCopy = remapProjectAssetReferences(initialCopy, idMap);
        setProjects((prev) => prev.map((p) => (p.id === finalCopy.id ? finalCopy : p)));
        pendingRef.current.set(finalCopy.id, finalCopy);
        await persistProject(finalCopy, { explicitRetry: true });
      }

      notify('Project & media assets duplicated.', 'success');
      return finalCopy;
    },
    [createAndSelectProject, notify, persistProject, user],
  );

  const renameProject = useCallback(
    async (projectId: string, newTitle: string) => {
      const clean = newTitle.trim().slice(0, 160);
      if (!clean) throw new Error('Project title cannot be empty.');
      const target = projectsRef.current.find((p) => p.id === projectId);
      if (!target) return;
      const updated = { ...target, title: clean };
      setProjects((prev) => prev.map((p) => (p.id === projectId ? updated : p)));
      pendingRef.current.set(projectId, updated);
      try {
        await persistProject(updated, { explicitRetry: true, throwOnError: true });
        notify('Project renamed.', 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Rename failed to sync to cloud.', 'error');
        throw err;
      }
    },
    [notify, persistProject],
  );

  const removeProject = useCallback(
    async (projectId: string) => {
      const timer = saveTimersRef.current.get(projectId);
      if (timer) {
        window.clearTimeout(timer);
        saveTimersRef.current.delete(projectId);
      }
      const retryTimer = retryTimersRef.current.get(projectId);
      if (retryTimer) {
        window.clearTimeout(retryTimer);
        retryTimersRef.current.delete(projectId);
      }
      pendingRef.current.delete(projectId);

      if (user?.emailVerified && !projectId.startsWith('local_')) {
        await deleteProjectCompletely(projectId, user.uid);
      }
      await deleteLocalDraft(projectId, user?.uid);
      await deleteMediaForProject(projectId, user?.uid).catch(() => 0);

      setSyncStates((prev) => {
        const next = { ...prev };
        delete next[projectId];
        return next;
      });
      setProjects((prev) => {
        const nextList = prev.filter((p) => p.id !== projectId);
        setActiveIds((curr) => {
          const updatedIds = { ...curr };
          (['video', 'book', 'music'] as WorkspaceDomain[]).forEach((domain) => {
            if (updatedIds[domain] === projectId) {
              const replacement = nextList.find((p) => classifyProjectDomain(p) === domain)?.id || null;
              updatedIds[domain] = replacement;
              if (user) writeStoredActiveId(user.uid, domain, replacement);
            }
          });
          return updatedIds;
        });
        return nextList;
      });
      notify('Project deleted.', 'info');
    },
    [notify, user],
  );

  // Derived legacy aggregate status
  const savingState = useMemo<'idle' | 'saving' | 'saved' | 'error'>(() => {
    const vals = Object.values(syncStates);
    if (vals.some((s) => s.status === 'failed' || s.status === 'conflict')) return 'error';
    if (vals.some((s) => s.status === 'saving' || s.status === 'syncing')) return 'saving';
    if (vals.some((s) => s.status === 'synced' || s.status === 'saved_local')) return 'saved';
    return 'idle';
  }, [syncStates]);

  const localDraftUploadCount = useMemo(
    () => (user ? projects.filter((p) => p.id.startsWith('local_') && p.ownerId === user.uid).length : 0),
    [projects, user],
  );

  return (
    <ProjectContext.Provider
      value={{
        projects,
        videoProjects,
        bookProjects,
        musicProjects,
        activeProject,
        activeVideoProject,
        activeBookProject,
        activeMusicProject,
        loadingProjects,
        loadingMoreProjects,
        hasMoreProjects,
        savingState,
        syncStates,
        localDraftUploadCount,
        uploadingLocalDrafts,
        getSyncInfo,
        setActiveProject,
        setActiveProjectForDomain,
        getActiveProjectForDomain,
        updateActiveProject,
        updateProjectById,
        createAndSelectProject,
        createEmptyProject,
        createEmptyWorkspaceProject,
        saveNow,
        retryProjectSync,
        uploadLocalDraftsToCloud,
        resolveProjectConflict,
        restoreProjectVersion,
        duplicateProject,
        renameProject,
        removeProject,
        loadMoreProjects,
        refreshProjects,
      }}
    >
      {children}
    </ProjectContext.Provider>
  );
}

export function useProjects() {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error('useProjects must be used inside ProjectProvider');
  return ctx;
}
