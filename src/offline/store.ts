/**
 * The offline schedule's storage on this device (Sprint-07). Off by default.
 *
 * - Nothing is stored until the owner turns offline mode on in Settings. Until then not even the
 *   database exists; a one-character flag in localStorage records the choice.
 * - What is stored: the allowlisted schedule projection (shared/offline.ts) and queued completions.
 *   Never notes, access instructions, addresses, phone numbers, prices, full names or API responses.
 * - Browser storage is NOT encrypted by Veronica. Turning offline mode off, or signing out, deletes the
 *   whole database at once.
 * - Every open tab hears about changes (BroadcastChannel + the storage event), so a tab never keeps
 *   showing data another tab cleared.
 */
import { useSyncExternalStore } from 'react';
import { sanitizeSnapshot, type QueuedChange, type StoredSnapshot } from '../../shared/offline';

const DB_NAME = 'veronica-offline';
const FLAG_KEY = 'veronica.offline';
const CHANNEL = 'veronica-offline';

export interface OfflineState {
  /** Offline mode is on for this device. */
  enabled: boolean;
  /** Storage has been read at least once. */
  loaded: boolean;
  snapshot: StoredSnapshot | null;
  queue: QueuedChange[];
  /** Plain message when the browser refused storage. */
  storageError: string | null;
  /** Why the stored schedule was just deleted on this screen (too old, or the clock moved back). */
  purged: 'expired' | 'clock' | null;
}

export const STORAGE_REFUSED =
  "This browser won't let Veronica save the offline schedule (storage may be blocked, private, or full). Veronica keeps working online.";

let state: OfflineState = { enabled: false, loaded: false, snapshot: null, queue: [], storageError: null, purged: null };
const listeners = new Set<() => void>();

function setState(next: Partial<OfflineState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function getOfflineState(): OfflineState {
  return state;
}

function readFlag(): boolean {
  try {
    return window.localStorage.getItem(FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

// ---- IndexedDB, promise-style ----

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'requestId' });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab is deleting the database (sign out / turn off): let go at once.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

function run<T>(storeName: 'meta' | 'queue', mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const request = work(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request ? request.result : undefined);
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
      }),
  );
}

async function readAll(): Promise<{ snapshot: StoredSnapshot | null; queue: QueuedChange[] }> {
  const raw = await run<unknown>('meta', 'readonly', (store) => store.get('snapshot'));
  const queue = ((await run<QueuedChange[]>('queue', 'readonly', (store) => store.getAll())) ?? []).sort((a, b) => a.createdAt - b.createdAt);
  let snapshot: StoredSnapshot | null = null;
  if (raw && typeof raw === 'object') {
    const clean = sanitizeSnapshot(raw);
    const syncedAt = (raw as { syncedAt?: unknown }).syncedAt;
    if (clean && typeof syncedAt === 'number') snapshot = { ...clean, syncedAt };
  }
  return { snapshot, queue };
}

// ---- Telling other tabs ----

let channel: BroadcastChannel | null = null;

function announce() {
  try {
    channel?.postMessage('changed');
  } catch {
    // Another tab will still notice on its next sync.
  }
}

/** Read storage again (after another tab changed it, or at start). Never creates the database when off. */
export async function reloadOfflineState(): Promise<void> {
  if (!readFlag()) {
    setState({ enabled: false, loaded: true, snapshot: null, queue: [], storageError: null });
    return;
  }
  try {
    const { snapshot, queue } = await readAll();
    setState({ enabled: readFlag(), loaded: true, snapshot, queue, storageError: null });
  } catch {
    setState({ enabled: true, loaded: true, snapshot: null, queue: [], storageError: STORAGE_REFUSED });
  }
}

let started = false;
function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => void reloadOfflineState();
  }
  window.addEventListener('storage', (event) => {
    if (event.key === FLAG_KEY || event.key === null) void reloadOfflineState();
  });
  void reloadOfflineState();
}

export function useOfflineState(): OfflineState {
  start();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getOfflineState,
    getOfflineState,
  );
}

// ---- Changes ----

/** Turn offline mode on for this device. Throws STORAGE_REFUSED when the browser won't store anything. */
export async function enableOffline(): Promise<void> {
  try {
    await run('meta', 'readwrite', (store) => store.put({ enabledAt: Date.now() }, 'settings'));
    window.localStorage.setItem(FLAG_KEY, '1');
  } catch {
    await clearOffline().catch(() => undefined);
    setState({ storageError: STORAGE_REFUSED });
    throw new Error(STORAGE_REFUSED);
  }
  await reloadOfflineState();
  announce();
}

/** Delete everything offline mode stored on this device and turn it off (sign out, turn off). */
export async function clearOffline(): Promise<void> {
  try {
    window.localStorage.removeItem(FLAG_KEY);
  } catch {
    // Nothing stored there.
  }
  const open = dbPromise;
  dbPromise = null;
  if (open) await open.then((db) => db.close()).catch(() => undefined);
  await new Promise<void>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
  setState({ enabled: false, loaded: true, snapshot: null, queue: [], storageError: null, purged: null });
  announce();
}

export async function saveSnapshot(snapshot: StoredSnapshot): Promise<void> {
  if (!readFlag()) return;
  await run('meta', 'readwrite', (store) => store.put(snapshot, 'snapshot'));
  setState({ snapshot, purged: null });
  announce();
}

export async function deleteSnapshot(reason: 'expired' | 'clock' | null = null): Promise<void> {
  if (!readFlag()) return;
  await run('meta', 'readwrite', (store) => store.delete('snapshot'));
  setState({ snapshot: null, purged: reason });
  announce();
}

export async function putChange(change: QueuedChange): Promise<void> {
  if (!readFlag()) throw new Error('Offline mode is off.');
  await run('queue', 'readwrite', (store) => store.put(change));
  const queue = [...state.queue.filter((c) => c.requestId !== change.requestId), change].sort((a, b) => a.createdAt - b.createdAt);
  setState({ queue });
  announce();
}

export async function deleteChange(requestId: string): Promise<void> {
  if (!readFlag()) return;
  await run('queue', 'readwrite', (store) => store.delete(requestId));
  setState({ queue: state.queue.filter((c) => c.requestId !== requestId) });
  announce();
}

/** Read the queue straight from storage (another tab may have changed it). */
export async function readQueue(): Promise<QueuedChange[]> {
  if (!readFlag()) return [];
  return (await readAll()).queue;
}

export function isOfflineEnabled(): boolean {
  return readFlag();
}
