import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deletePersistentRecordExplicitly,
  loadPersistentRecord,
  savePersistentRecord,
} from '../lib/persistentDataStore';

export interface UsePersistentDataResult<T> {
  data: T;
  setData: (next: T | ((prev: T) => T)) => void;
  hydrated: boolean;
  lastSavedAt: string | null;
  /**
   * EXPLICIT DELETE ONLY — call this strictly from a user-triggered "Delete" button.
   * Logout and session expiration MUST NEVER call this function.
   */
  deleteDataExplicitly: () => Promise<void>;
}

/**
 * Decoupled React hook backed by IndexedDB (`ImpactMIS_PersistentVault`).
 *
 * - Hydrates immediately on load regardless of auth/session state.
 * - Persists every update keyed by `ownerId` (userId / organizationId).
 * - NEVER clears or resets data when the user logs out or their session expires.
 */
export function usePersistentData<T>(
  ownerId: string | null | undefined,
  key: string,
  initialValue: T
): UsePersistentDataResult<T> {
  const effectiveOwner = ownerId?.trim() || 'default';
  const [data, setDataState] = useState<T>(initialValue);
  const [hydrated, setHydrated] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const initialRef = useRef<T>(initialValue);

  useEffect(() => {
    let cancelled = false;
    setHydrated(false);
    void (async () => {
      const existing = await loadPersistentRecord<T>(effectiveOwner, key);
      if (cancelled) return;
      if (existing) {
        setDataState(existing.value);
        setLastSavedAt(existing.updatedAt);
      }
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveOwner, key]);

  const setData = useCallback(
    (next: T | ((prev: T) => T)) => {
      setDataState((prev) => {
        const resolved =
          typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        void savePersistentRecord(effectiveOwner, key, resolved).then((env) => {
          setLastSavedAt(env.updatedAt);
        });
        return resolved;
      });
    },
    [effectiveOwner, key]
  );

  const deleteDataExplicitly = useCallback(async () => {
    await deletePersistentRecordExplicitly(effectiveOwner, key);
    setDataState(initialRef.current);
    setLastSavedAt(null);
  }, [effectiveOwner, key]);

  return {
    data,
    setData,
    hydrated,
    lastSavedAt,
    deleteDataExplicitly,
  };
}
