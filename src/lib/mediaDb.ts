export interface StoredMediaAsset {
  id: string;
  projectId: string;
  ownerId?: string;
  kind: 'image' | 'audio' | 'music' | 'video';
  mimeType: string;
  name: string;
  dataUrl: string;
  createdAt: string;
}

export interface StoredLocalDraft<T = unknown> {
  id: string; // `${ownerId}::${projectId}` for V2, or legacy `projectId`
  projectId: string;
  ownerId: string;
  data: T;
  localRevision: number;
  baseCloudRevision: number;
  dirty: boolean;
  updatedAt: number;
  cloudBaseline?: T;
  conflictReason?: 'cloud_newer' | 'legacy_richer_local';
}

const DB_NAME = 'storyframe_media_v1';
const STORE_MEDIA = 'media_assets';
const STORE_DRAFTS = 'local_drafts';
const DB_VERSION = 2;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        const mediaStore = db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
        mediaStore.createIndex('by_project', 'projectId', { unique: false });
        mediaStore.createIndex('by_owner', 'ownerId', { unique: false });
      } else {
        const tx = req.transaction;
        const mediaStore = tx?.objectStore(STORE_MEDIA);
        if (mediaStore && !mediaStore.indexNames.contains('by_owner')) {
          mediaStore.createIndex('by_owner', 'ownerId', { unique: false });
        }
      }
      if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
        db.createObjectStore(STORE_DRAFTS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Track current authenticated UID so every local media read/write is isolated per user
let activeOwnerUid: string | null = null;

export function setMediaOwnerUid(uid: string | null): void {
  activeOwnerUid = uid || null;
}

export function getMediaOwnerUid(): string | null {
  return activeOwnerUid;
}

export function canUserAccessMediaAsset(
  asset: StoredMediaAsset | null | undefined,
  uid: string | null,
): boolean {
  if (!asset) return false;
  // Untagged legacy assets remain readable only when no specific different owner is recorded
  if (!asset.ownerId) return true;
  if (!uid) return false;
  return asset.ownerId === uid;
}

export function makeDraftStorageId(uid: string, projectId: string): string {
  return `${uid}::${projectId}`;
}

export async function saveMediaAsset(asset: StoredMediaAsset): Promise<void> {
  const stamped: StoredMediaAsset = {
    ...asset,
    ownerId: asset.ownerId ?? activeOwnerUid ?? undefined,
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).put(stamped);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getMediaAsset(id: string, ownerOverride?: string | null): Promise<StoredMediaAsset | null> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const req = tx.objectStore(STORE_MEDIA).get(id);
    req.onsuccess = () => {
      const found = (req.result as StoredMediaAsset) || null;
      resolve(canUserAccessMediaAsset(found, owner) ? found : null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function listMediaForProject(
  projectId: string,
  ownerOverride?: string | null,
): Promise<StoredMediaAsset[]> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const idx = tx.objectStore(STORE_MEDIA).index('by_project');
    const req = idx.getAll(projectId);
    req.onsuccess = () => {
      const all = (req.result as StoredMediaAsset[]) || [];
      resolve(all.filter((item) => canUserAccessMediaAsset(item, owner)));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function listAllMediaAssets(ownerOverride?: string | null): Promise<StoredMediaAsset[]> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const req = tx.objectStore(STORE_MEDIA).getAll();
    req.onsuccess = () => {
      const all = (req.result as StoredMediaAsset[]) || [];
      resolve(
        all
          .filter((item) => canUserAccessMediaAsset(item, owner))
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
      );
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteMediaAsset(id: string, ownerOverride?: string | null): Promise<void> {
  const existing = await getMediaAsset(id, ownerOverride);
  if (!existing) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteMediaForProject(projectId: string, ownerOverride?: string | null): Promise<number> {
  const assets = await listMediaForProject(projectId, ownerOverride);
  if (assets.length === 0) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    for (const a of assets) {
      store.delete(a.id);
    }
    tx.oncomplete = () => resolve(assets.length);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Copies every media asset belonging to `sourceProjectId` for `ownerOverride` under `targetProjectId`
 * with independent asset IDs, returning a map `oldAssetId -> newAssetId`.
 */
export async function copyAllMediaAssetsForProject(
  sourceProjectId: string,
  targetProjectId: string,
  ownerOverride?: string | null,
): Promise<Map<string, string>> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const assets = await listMediaForProject(sourceProjectId, owner);
  const idMap = new Map<string, string>();
  if (assets.length === 0) return idMap;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    for (const src of assets) {
      const prefix =
        src.kind === 'image'
          ? 'img'
          : src.kind === 'music'
            ? 'music'
            : src.kind === 'video'
              ? 'vid'
              : 'aud';
      const newId = `${prefix}_dup_${targetProjectId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      idMap.set(src.id, newId);
      store.put({
        ...src,
        id: newId,
        projectId: targetProjectId,
        ownerId: owner ?? src.ownerId ?? undefined,
        createdAt: new Date().toISOString(),
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return idMap;
}

/**
 * Moves local-draft media assets from a `local_*` project ID to a newly created cloud `prj_*` ID.
 */
export async function remapMediaAssetsProjectId(
  fromProjectId: string,
  toProjectId: string,
  ownerOverride?: string | null,
): Promise<Map<string, string>> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const assets = await listMediaForProject(fromProjectId, owner);
  const idMap = new Map<string, string>();
  if (assets.length === 0) return idMap;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    for (const src of assets) {
      // Keep the asset ID stable if possible so references inside scenes/chapters remain valid
      idMap.set(src.id, src.id);
      store.put({
        ...src,
        projectId: toProjectId,
        ownerId: owner ?? src.ownerId ?? undefined,
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return idMap;
}

export async function saveLocalDraft<T>(
  projectId: string,
  data: T,
  meta?: {
    ownerId?: string;
    localRevision?: number;
    baseCloudRevision?: number;
    dirty?: boolean;
    cloudBaseline?: T;
    conflictReason?: 'cloud_newer' | 'legacy_richer_local';
  },
): Promise<void> {
  const ownerId =
    meta?.ownerId ||
    ((data as { ownerId?: string } | null)?.ownerId) ||
    activeOwnerUid ||
    'anon';
  const storageId = makeDraftStorageId(ownerId, projectId);
  const record: StoredLocalDraft<T> = {
    id: storageId,
    projectId,
    ownerId,
    data,
    localRevision: meta?.localRevision ?? 1,
    baseCloudRevision: meta?.baseCloudRevision ?? ((data as { version?: number } | null)?.version || 1),
    dirty: meta?.dirty ?? false,
    updatedAt: Date.now(),
    ...(meta?.cloudBaseline !== undefined ? { cloudBaseline: meta.cloudBaseline } : {}),
    ...(meta?.conflictReason ? { conflictReason: meta.conflictReason } : {}),
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    tx.objectStore(STORE_DRAFTS).put(record);
    // Clean legacy unprefixed draft key if present so there are never duplicate entries
    if (storageId !== projectId) {
      tx.objectStore(STORE_DRAFTS).delete(projectId);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLocalDrafts<T>(ownerOverride?: string | null): Promise<Array<StoredLocalDraft<T>>> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readonly');
    const req = tx.objectStore(STORE_DRAFTS).getAll();
    req.onsuccess = () => {
      const raw = (req.result as Array<Record<string, unknown>>) || [];
      const parsed: Array<StoredLocalDraft<T>> = [];
      for (const item of raw) {
        const dataObj = item.data as (T & { ownerId?: string; id?: string; version?: number }) | undefined;
        const itemOwner = (item.ownerId as string | undefined) || dataObj?.ownerId || '';
        if (owner && itemOwner !== owner) continue;
        const projId = (item.projectId as string | undefined) || dataObj?.id || String(item.id || '');
        parsed.push({
          id: String(item.id || makeDraftStorageId(itemOwner, projId)),
          projectId: projId,
          ownerId: itemOwner,
          data: item.data as T,
          localRevision: typeof item.localRevision === 'number' ? item.localRevision : 1,
          baseCloudRevision:
            typeof item.baseCloudRevision === 'number'
              ? item.baseCloudRevision
              : dataObj?.version || 1,
          dirty: typeof item.dirty === 'boolean' ? item.dirty : projId.startsWith('local_'),
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
          cloudBaseline: item.cloudBaseline as T | undefined,
          conflictReason: item.conflictReason as 'cloud_newer' | 'legacy_richer_local' | undefined,
        });
      }
      resolve(parsed);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteLocalDraft(projectId: string, ownerOverride?: string | null): Promise<void> {
  const owner = ownerOverride !== undefined ? ownerOverride : activeOwnerUid;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    const store = tx.objectStore(STORE_DRAFTS);
    if (owner) {
      store.delete(makeDraftStorageId(owner, projectId));
    }
    store.delete(projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Deletes ALL local IndexedDB drafts, local media assets, and localStorage entries scoped exclusively to `uid`.
 * Safe for shared devices: does not delete records belonging to other user UIDs.
 */
export async function clearAllLocalDataForUser(uid: string): Promise<{
  deletedMedia: number;
  deletedDrafts: number;
}> {
  if (!uid) return { deletedMedia: 0, deletedDrafts: 0 };
  const db = await openDb();

  const mediaIdsToDelete: string[] = [];
  const draftKeysToDelete: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_MEDIA, STORE_DRAFTS], 'readonly');
    const mReq = tx.objectStore(STORE_MEDIA).getAll();
    const dReq = tx.objectStore(STORE_DRAFTS).getAll();
    tx.oncomplete = () => {
      const mediaAll = (mReq.result as StoredMediaAsset[]) || [];
      for (const m of mediaAll) {
        if (m.ownerId === uid) mediaIdsToDelete.push(m.id);
      }
      const draftsAll = (dReq.result as Array<Record<string, unknown>>) || [];
      for (const d of draftsAll) {
        const dOwner =
          (d.ownerId as string | undefined) ||
          ((d.data as { ownerId?: string } | undefined)?.ownerId);
        if (dOwner === uid && d.id) draftKeysToDelete.push(String(d.id));
      }
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });

  if (mediaIdsToDelete.length > 0 || draftKeysToDelete.length > 0) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_MEDIA, STORE_DRAFTS], 'readwrite');
      const mStore = tx.objectStore(STORE_MEDIA);
      const dStore = tx.objectStore(STORE_DRAFTS);
      for (const id of mediaIdsToDelete) mStore.delete(id);
      for (const id of draftKeysToDelete) dStore.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.includes(uid)) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage unavailability (e.g., SSR/tests)
  }

  return {
    deletedMedia: mediaIdsToDelete.length,
    deletedDrafts: draftKeysToDelete.length,
  };
}

// Shared Free Audio Library (isolated per authenticated user on shared devices)
export const FREE_AUDIO_LIBRARY_PROJECT_ID = '__free_audio_library__';

export async function listFreeAudioLibrary(ownerOverride?: string | null): Promise<StoredMediaAsset[]> {
  const items = await listMediaForProject(FREE_AUDIO_LIBRARY_PROJECT_ID, ownerOverride);
  return items
    .filter((a) => a.kind === 'audio')
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function renameMediaAsset(id: string, newName: string): Promise<StoredMediaAsset | null> {
  const existing = await getMediaAsset(id);
  if (!existing) return null;
  const updated: StoredMediaAsset = { ...existing, name: newName.trim() || existing.name };
  await saveMediaAsset(updated);
  return updated;
}

export async function importLibraryAudioToProject(
  libraryAssetId: string,
  targetProjectId: string,
): Promise<StoredMediaAsset | null> {
  const src = await getMediaAsset(libraryAssetId);
  if (!src) return null;
  const copyId = `audio_imp_${targetProjectId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const copy: StoredMediaAsset = {
    ...src,
    id: copyId,
    projectId: targetProjectId,
    ownerId: src.ownerId ?? activeOwnerUid ?? undefined,
    createdAt: new Date().toISOString(),
  };
  await saveMediaAsset(copy);
  return copy;
}

export async function copyMediaAssetToProject(
  assetId: string,
  targetProjectId: string,
): Promise<StoredMediaAsset | null> {
  const src = await getMediaAsset(assetId);
  if (!src) return null;
  const prefix =
    src.kind === 'image'
      ? 'img_lib'
      : src.kind === 'music'
        ? 'music_lib'
        : src.kind === 'video'
          ? 'vid_lib'
          : 'aud_lib';
  const copy: StoredMediaAsset = {
    ...src,
    id: `${prefix}_${targetProjectId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: targetProjectId,
    ownerId: src.ownerId ?? activeOwnerUid ?? undefined,
    createdAt: new Date().toISOString(),
  };
  await saveMediaAsset(copy);
  return copy;
}
