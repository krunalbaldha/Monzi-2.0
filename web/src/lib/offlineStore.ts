'use client';

export type OfflineSyncStatus = 'PENDING' | 'RETRY_SCHEDULED' | 'FAILED' | 'SYNCED';

export interface OfflineSnapshotRecord<T = unknown> {
  key: string;
  data: T;
  cachedAt: string;
}

export interface BrowserSyncQueueItem {
  id: string;
  endpoint?: string;
  method?: 'POST' | 'PATCH' | 'DELETE';
  payload: Record<string, unknown>;
  sync_status: OfflineSyncStatus;
  retry_count: number;
  last_attempt_at: string | null;
  next_retry_at?: string | null;
  last_error?: string | null;
  created_at: string;
}

const DB_NAME = 'monzi_offline_db';
const DB_VERSION = 2;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_SYNC_QUEUE = 'sync_queue';
const BROADCAST_CHANNEL_NAME = 'monetra_sync_bus';

let dbPromise: Promise<IDBDatabase> | null = null;
let activeFlushPromise: Promise<{ synced: number; failed: number }> | null = null;

function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openOfflineDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
          const queueStore = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
          queueStore.createIndex('sync_status', 'sync_status', { unique: false });
          queueStore.createIndex('created_at', 'created_at', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB'));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

function generateLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sync_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function broadcastSyncMessage(type: string, detail?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      ch.postMessage({ type, detail, ts: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel unavailability
  }
}

export function subscribeSyncBroadcast(
  onMessage: (msg: { type: string; detail?: Record<string, unknown>; ts: number }) => void
): () => void {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) {
    return () => {};
  }
  try {
    const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    const handler = (ev: MessageEvent) => {
      if (ev.data && typeof ev.data.type === 'string') {
        onMessage(ev.data);
      }
    };
    ch.addEventListener('message', handler);
    return () => {
      ch.removeEventListener('message', handler);
      ch.close();
    };
  } catch {
    return () => {};
  }
}

export async function saveOfflineSnapshot<T>(key: string, data: T): Promise<void> {
  if (!isIndexedDbAvailable() || !key) return;
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      const store = tx.objectStore(STORE_SNAPSHOTS);
      const record: OfflineSnapshotRecord<T> = {
        key,
        data,
        cachedAt: new Date().toISOString(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[offlineStore] saveOfflineSnapshot failed:', err);
  }
}

export async function loadOfflineSnapshot<T>(
  key: string
): Promise<{ data: T; cachedAt: string } | null> {
  if (!isIndexedDbAvailable() || !key) return null;
  try {
    const db = await openOfflineDb();
    return await new Promise<{ data: T; cachedAt: string } | null>((resolve) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const store = tx.objectStore(STORE_SNAPSHOTS);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as OfflineSnapshotRecord<T> | undefined;
        if (record && record.data !== undefined) {
          resolve({ data: record.data, cachedAt: record.cachedAt });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearOfflineSnapshots(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      tx.objectStore(STORE_SNAPSHOTS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function enqueueBrowserSync(
  payload: Record<string, unknown>,
  opts?: { endpoint?: string; method?: 'POST' | 'PATCH' | 'DELETE' }
): Promise<string> {
  const id = generateLocalId();
  if (!isIndexedDbAvailable()) return id;

  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
      const store = tx.objectStore(STORE_SYNC_QUEUE);
      const item: BrowserSyncQueueItem = {
        id,
        endpoint: opts?.endpoint || '/api/sync',
        method: opts?.method || 'POST',
        payload,
        sync_status: 'PENDING',
        retry_count: 0,
        last_attempt_at: null,
        next_retry_at: null,
        last_error: null,
        created_at: new Date().toISOString(),
      };
      store.put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[offlineStore] enqueueBrowserSync failed:', err);
  }

  return id;
}

export async function getBrowserSyncQueue(): Promise<BrowserSyncQueueItem[]> {
  if (!isIndexedDbAvailable()) return [];
  try {
    const db = await openOfflineDb();
    return await new Promise<BrowserSyncQueueItem[]>((resolve) => {
      const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
      const store = tx.objectStore(STORE_SYNC_QUEUE);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? (req.result as BrowserSyncQueueItem[]) : [];
        items.sort((a, b) => a.created_at.localeCompare(b.created_at));
        resolve(items);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

function isPendingStatus(status: OfflineSyncStatus): boolean {
  return status === 'PENDING' || status === 'RETRY_SCHEDULED' || status === 'FAILED';
}

export async function getPendingBrowserSyncCount(): Promise<number> {
  const items = await getBrowserSyncQueue();
  return items.filter((item) => isPendingStatus(item.sync_status)).length;
}

async function putQueueItem(item: BrowserSyncQueueItem): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    tx.objectStore(STORE_SYNC_QUEUE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteQueueItem(id: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    tx.objectStore(STORE_SYNC_QUEUE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function flushBrowserSyncQueue(force = false): Promise<{ synced: number; failed: number }> {
  if (!isIndexedDbAvailable() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { synced: 0, failed: 0 };
  }

  if (activeFlushPromise) {
    return activeFlushPromise;
  }

  activeFlushPromise = (async () => {
    let synced = 0;
    let failed = 0;

    try {
      const queue = await getBrowserSyncQueue();
      const nowMs = Date.now();
      const pendingItems = queue.filter((item) => {
        if (!isPendingStatus(item.sync_status)) return false;
        if (!force && item.next_retry_at) {
          const retryMs = new Date(item.next_retry_at).getTime();
          if (!Number.isNaN(retryMs) && retryMs > nowMs) return false;
        }
        return true;
      });

      for (const item of pendingItems) {
        const nowIso = new Date().toISOString();
        const endpoint = item.endpoint || '/api/sync';
        const method = item.method || 'POST';
        try {
          const res = await fetch(endpoint, {
            method,
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: method === 'DELETE' ? undefined : JSON.stringify(item.payload),
          });

          if (res.ok) {
            await deleteQueueItem(item.id);
            synced += 1;
            continue;
          }

          const isClientPayloadError =
            res.status >= 400 &&
            res.status < 500 &&
            res.status !== 401 &&
            res.status !== 408 &&
            res.status !== 429;
          const nextRetries = item.retry_count + 1;
          const backoffMs = Math.min(300_000, 5_000 * Math.pow(2, Math.min(nextRetries, 6)));
          await putQueueItem({
            ...item,
            sync_status: isClientPayloadError ? 'FAILED' : 'RETRY_SCHEDULED',
            retry_count: nextRetries,
            last_attempt_at: nowIso,
            next_retry_at: isClientPayloadError ? null : new Date(Date.now() + backoffMs).toISOString(),
            last_error: `HTTP ${res.status}`,
          });
          failed += 1;
        } catch (err) {
          const nextRetries = item.retry_count + 1;
          const backoffMs = Math.min(300_000, 5_000 * Math.pow(2, Math.min(nextRetries, 6)));
          await putQueueItem({
            ...item,
            sync_status: 'RETRY_SCHEDULED',
            retry_count: nextRetries,
            last_attempt_at: nowIso,
            next_retry_at: new Date(Date.now() + backoffMs).toISOString(),
            last_error: err instanceof Error ? err.message : 'Network error',
          });
          failed += 1;
        }
      }
    } finally {
      activeFlushPromise = null;
    }

    if (synced > 0) {
      broadcastSyncMessage('QUEUE_FLUSHED', { synced });
    }

    return { synced, failed };
  })();

  return activeFlushPromise;
}
