import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearAllUserDataExplicitly,
  deletePersistentRecordExplicitly,
  getExplicitDeletions,
  loadPersistentRecord,
  mergeApiPayloads,
  recordExplicitDeletion,
  savePersistentRecord,
  subscribeVaultUpdates,
} from '../lib/persistentDataStore';

export interface PersistentSyncOptions<T> {
  /** Optional server loader used when syncing with backend (never wipes local if server is empty). */
  fetchFromServer?: () => Promise<T>;
  /** Optional server writer used when saving or pushing local data back to an empty server. */
  pushToServer?: (value: T) => Promise<void>;
  /** Optional server single-record deleter called ONLY by explicit `remove(id)`. */
  deleteOnServer?: (id: string) => Promise<void>;
}

export interface UsePersistentDataResult<T> {
  data: T;
  hydrated: boolean;
  syncing: boolean;
  lastSavedAt: string | null;
  syncWarning: string | null;
  /** Reads existing data from IndexedDB first (instant render), then safely merges with server if configured. */
  load: () => Promise<T>;
  /** Writes to IndexedDB immediately and syncs to server if online (queues locally if offline). */
  save: (next: T | ((prev: T) => T)) => Promise<void>;
  /** Alias for `save` for drop-in state ergonomics. */
  setData: (next: T | ((prev: T) => T)) => void;
  /** EXPLICIT DELETE ONLY: removes a SINGLE record by `id` (never called by logout/login). */
  remove: (id: string) => Promise<void>;
  /** EXPLICIT DELETE ONLY: clears ALL local data for this user (only on confirmed "Delete My Data" button). */
  clearAll: () => Promise<void>;
  /** EXPLICIT DELETE ONLY: removes only this specific key. */
  deleteDataExplicitly: () => Promise<void>;
}

/**
 * Decoupled React hook backed by IndexedDB (`ImpactMIS_PersistentVault`) keyed by `userId`.
 *
 * - Hydrates immediately from IndexedDB on mount/re-login (NEVER resets to empty on auth events).
 * - Merges local + server records by `id` + `updatedAt` (latest wins); NEVER overwrites local data
 *   with an empty server response.
 * - Synchronizes across browser tabs via BroadcastChannel.
 */
export function usePersistentData<T>(
  userId: string | null | undefined,
  key: string,
  initialValue: T,
  options: PersistentSyncOptions<T> = {}
): UsePersistentDataResult<T> {
  const effectiveOwner = userId?.trim() || 'default';
  const [data, setDataState] = useState<T>(initialValue);
  const [hydrated, setHydrated] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);

  const initialRef = useRef<T>(initialValue);
  const dataRef = useRef<T>(data);
  const optionsRef = useRef(options);
  dataRef.current = data;
  optionsRef.current = options;

  const load = useCallback(async (): Promise<T> => {
    // 1. Always read from IndexedDB FIRST for instant render without blank flash
    const existing = await loadPersistentRecord<T>(effectiveOwner, key);
    let currentValue = existing ? existing.value : initialRef.current;
    if (existing) {
      setDataState(existing.value);
      setLastSavedAt(existing.updatedAt);
    }
    setHydrated(true);

    // 2. If a server loader is provided & online, fetch and MERGE (never overwrite local with empty!)
    const fetchFromServer = optionsRef.current.fetchFromServer;
    if (fetchFromServer && (typeof navigator === 'undefined' || navigator.onLine)) {
      setSyncing(true);
      try {
        const serverValue = await fetchFromServer();
        const deletedIds = await getExplicitDeletions(effectiveOwner);
        const { merged, needsServerSync } = mergeApiPayloads<T>(
          existing ? existing.value : null,
          serverValue,
          deletedIds
        );

        currentValue = merged;
        setDataState(merged);
        const saved = await savePersistentRecord(effectiveOwner, key, merged);
        setLastSavedAt(saved.updatedAt);

        if (needsServerSync) {
          setSyncWarning('Local data found, syncing...');
          if (optionsRef.current.pushToServer) {
            try {
              await optionsRef.current.pushToServer(merged);
              setSyncWarning(null);
            } catch {
              setSyncWarning('Local data preserved. Will retry syncing to server when available.');
            }
          }
        } else {
          setSyncWarning(null);
        }
      } catch {
        // Offline or server error — keep local IndexedDB data safely rendered
      } finally {
        setSyncing(false);
      }
    }

    return currentValue;
  }, [effectiveOwner, key]);

  // Hydrate on mount / owner switch (never wipes previous owner's IndexedDB store)
  useEffect(() => {
    let cancelled = false;
    void load().then(() => {
      if (cancelled) return;
    });

    // Keep multiple open browser tabs in sync seamlessly
    const unsubscribe = subscribeVaultUpdates(effectiveOwner, key, () => {
      void loadPersistentRecord<T>(effectiveOwner, key).then((latest) => {
        if (!cancelled && latest) {
          setDataState(latest.value);
          setLastSavedAt(latest.updatedAt);
        }
      });
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [effectiveOwner, key, load]);

  const save = useCallback(
    async (next: T | ((prev: T) => T)): Promise<void> => {
      const resolved =
        typeof next === 'function' ? (next as (p: T) => T)(dataRef.current) : next;
      dataRef.current = resolved;
      setDataState(resolved);

      // Write to IndexedDB immediately
      const env = await savePersistentRecord(effectiveOwner, key, resolved);
      setLastSavedAt(env.updatedAt);

      // Push to server if online; otherwise stay safely persisted in IndexedDB
      if (optionsRef.current.pushToServer && (typeof navigator === 'undefined' || navigator.onLine)) {
        try {
          await optionsRef.current.pushToServer(resolved);
          setSyncWarning(null);
        } catch {
          setSyncWarning('Saved locally on this device. Server sync pending.');
        }
      }
    },
    [effectiveOwner, key]
  );

  const setData = useCallback(
    (next: T | ((prev: T) => T)) => {
      void save(next);
    },
    [save]
  );

  // EXPLICIT SINGLE-RECORD DELETE ONLY
  const remove = useCallback(
    async (id: string): Promise<void> => {
      const cleanId = String(id || '').trim();
      if (!cleanId) return;

      await recordExplicitDeletion(effectiveOwner, cleanId);

      const prev = dataRef.current;
      if (Array.isArray(prev)) {
        const filtered = prev.filter((item) => {
          if (!item || typeof item !== 'object') return true;
          const rec = item as Record<string, unknown>;
          return String(rec.id ?? '') !== cleanId;
        }) as unknown as T;
        dataRef.current = filtered;
        setDataState(filtered);
        const env = await savePersistentRecord(effectiveOwner, key, filtered);
        setLastSavedAt(env.updatedAt);
      }

      if (optionsRef.current.deleteOnServer && (typeof navigator === 'undefined' || navigator.onLine)) {
        await optionsRef.current.deleteOnServer(cleanId);
      }
    },
    [effectiveOwner, key]
  );

  // EXPLICIT DELETE SINGLE KEY ONLY
  const deleteDataExplicitly = useCallback(async (): Promise<void> => {
    await deletePersistentRecordExplicitly(effectiveOwner, key);
    dataRef.current = initialRef.current;
    setDataState(initialRef.current);
    setLastSavedAt(null);
  }, [effectiveOwner, key]);

  // EXPLICIT "DELETE MY DATA" ONLY
  const clearAll = useCallback(async (): Promise<void> => {
    await clearAllUserDataExplicitly(effectiveOwner);
    dataRef.current = initialRef.current;
    setDataState(initialRef.current);
    setLastSavedAt(null);
    setSyncWarning(null);
  }, [effectiveOwner]);

  return {
    data,
    hydrated,
    syncing,
    lastSavedAt,
    syncWarning,
    load,
    save,
    setData,
    remove,
    clearAll,
    deleteDataExplicitly,
  };
}
