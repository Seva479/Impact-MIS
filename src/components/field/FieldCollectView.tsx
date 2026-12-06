import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CloudOff,
  Loader2,
  MapPin,
  RefreshCw,
  Send,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  cacheFormsAndVillages,
  getCachedFormsAndVillages,
  getOfflineQueue,
  markQueueItemFailed,
  queueOfflineSubmission,
  removeSyncedFromQueue,
  type QueuedSubmission,
} from '../../lib/offlineDb';
import type { AuthUser, FormSubmission, FormTemplate, Village } from '../../types/mis';

export const FieldCollectView: React.FC<{
  user: AuthUser;
  isOnline: boolean;
  simulatedOffline: boolean;
  onToggleSimulatedOffline: () => void;
}> = ({ user, isOnline, simulatedOffline, onToggleSimulatedOffline }) => {
  const [forms, setForms] = useState<FormTemplate[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);
  const [queue, setQueue] = useState<QueuedSubmission[]>([]);
  const [mySubmissions, setMySubmissions] = useState<FormSubmission[]>([]);

  const [selectedFormId, setSelectedFormId] = useState('');
  const [selectedVillageId, setSelectedVillageId] = useState('');
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [gps, setGps] = useState<{ lat: number | null; lng: number | null }>({
    lat: null,
    lng: null,
  });

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshQueue = useCallback(async () => {
    const items = await getOfflineQueue(user.id);
    setQueue(items);
  }, [user.id]);

  const loadMetadata = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isOnline) {
        const [fRes, gRes, sRes] = await Promise.all([
          apiFetch<{ forms: FormTemplate[] }>('/api/forms'),
          apiFetch<{ villages: Village[] }>('/api/geography'),
          apiFetch<{ submissions: FormSubmission[] }>('/api/submissions?mode=mine'),
        ]);
        const published = fRes.forms.filter((f) => f.isPublished);
        setForms(published);
        setVillages(gRes.villages);
        setMySubmissions(sRes.submissions.slice(0, 6));
        await cacheFormsAndVillages(user.id, published, gRes.villages);
        if (published[0] && !selectedFormId) setSelectedFormId(published[0].id);
        if (gRes.villages[0] && !selectedVillageId) setSelectedVillageId(gRes.villages[0].id);
      } else {
        const cached = await getCachedFormsAndVillages(user.id);
        if (cached) {
          setForms(cached.forms);
          setVillages(cached.villages);
          if (cached.forms[0] && !selectedFormId) setSelectedFormId(cached.forms[0].id);
          if (cached.villages[0] && !selectedVillageId) setSelectedVillageId(cached.villages[0].id);
        }
      }
    } catch {
      const cached = await getCachedFormsAndVillages(user.id);
      if (cached) {
        setForms(cached.forms);
        setVillages(cached.villages);
        if (cached.forms[0] && !selectedFormId) setSelectedFormId(cached.forms[0].id);
        if (cached.villages[0] && !selectedVillageId) setSelectedVillageId(cached.villages[0].id);
      } else {
        setError('Unable to load forms. Connect once to cache forms for offline fieldwork.');
      }
    } finally {
      await refreshQueue();
      setLoading(false);
    }
  }, [isOnline, refreshQueue, selectedFormId, selectedVillageId, user.id]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  const syncPendingQueue = useCallback(async () => {
    if (!isOnline) return;
    const pending = await getOfflineQueue(user.id);
    if (pending.length === 0) return;

    setSyncing(true);
    setError(null);
    try {
      const res = await apiFetch<{
        syncedIds: string[];
        skippedIds: string[];
        errors: { clientSubmissionId: string; message: string }[];
      }>('/api/submissions/sync', {
        method: 'POST',
        body: JSON.stringify({ submissions: pending }),
      });

      const doneIds = [...res.syncedIds, ...res.skippedIds];
      if (doneIds.length > 0) {
        await removeSyncedFromQueue(doneIds);
      }
      for (const e of res.errors) {
        await markQueueItemFailed(e.clientSubmissionId, e.message);
      }
      await refreshQueue();
      if (doneIds.length > 0) {
        setNotice(`Synced ${doneIds.length} offline record(s) to the MIS server.`);
        apiFetch<{ submissions: FormSubmission[] }>('/api/submissions?mode=mine')
          .then((sRes) => setMySubmissions(sRes.submissions.slice(0, 6)))
          .catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed; items remain safely in IndexedDB');
    } finally {
      setSyncing(false);
    }
  }, [isOnline, refreshQueue, user.id]);

  // Auto-sync immediately whenever connectivity returns
  useEffect(() => {
    if (isOnline && queue.length > 0 && !syncing) {
      syncPendingQueue();
    }
  }, [isOnline, queue.length, syncing, syncPendingQueue]);

  const activeForm = forms.find((f) => f.id === selectedFormId) ?? forms[0] ?? null;

  function captureGps() {
    if (!navigator.geolocation) {
      setGps({ lat: 18.297, lng: 73.635 });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          lat: Number(pos.coords.latitude.toFixed(5)),
          lng: Number(pos.coords.longitude.toFixed(5)),
        });
      },
      () => {
        const v = villages.find((vil) => vil.id === selectedVillageId);
        setGps({
          lat: v?.latitude ?? 18.297,
          lng: v?.longitude ?? 73.635,
        });
      },
      { timeout: 4000 }
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeForm) return;
    setSubmitting(true);
    setNotice(null);
    setError(null);

    const parsedData: Record<string, unknown> = {};
    for (const fld of activeForm.fields) {
      const raw = values[fld.fieldKey];
      if (fld.fieldType === 'NUMBER' || fld.fieldType === 'DECIMAL') {
        parsedData[fld.fieldKey] = raw !== undefined && raw !== '' ? Number(raw) : 0;
      } else if (fld.fieldType === 'CHECKBOX') {
        parsedData[fld.fieldKey] = Boolean(raw);
      } else {
        parsedData[fld.fieldKey] = raw ?? '';
      }
    }

    const village = villages.find((v) => v.id === selectedVillageId) ?? null;
    const item: QueuedSubmission = {
      clientSubmissionId:
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      userId: user.id,
      formId: activeForm.id,
      formTitle: activeForm.title,
      projectId: activeForm.projectId,
      villageId: village?.id ?? null,
      villageName: village?.name ?? null,
      dataJson: parsedData,
      gpsLat: gps.lat ?? village?.latitude ?? null,
      gpsLng: gps.lng ?? village?.longitude ?? null,
      collectedAt: new Date().toISOString(),
      syncStatus: 'PENDING_SYNC',
    };

    try {
      await queueOfflineSubmission(item);
      await refreshQueue();
      setValues({});
      if (isOnline) {
        await syncPendingQueue();
        setNotice('Submitted and synced to server.');
      } else {
        setNotice('Saved offline to IndexedDB queue. It will auto-sync once internet returns.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save submission');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Mobile Field Data Collection</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            Offline-first form entry backed by IndexedDB automatic sync.
          </p>
        </div>

        <button
          type="button"
          onClick={onToggleSimulatedOffline}
          className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors min-h-[40px] whitespace-nowrap shrink-0 ${
            simulatedOffline || !isOnline
              ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
              : 'border-emerald-500/50 bg-emerald-800/80 text-emerald-100 hover:bg-emerald-700'
          }`}
        >
          {isOnline ? <Wifi className="h-4 w-4 text-emerald-300" /> : <WifiOff className="h-4 w-4 text-amber-300" />}
          {simulatedOffline ? 'Simulated Offline Mode (Click to Reconnect)' : isOnline ? 'Online · Simulate Offline' : 'Browser Offline'}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading assigned forms &amp; villages...</div>
      ) : forms.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          No published forms available for your assigned projects yet.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="fc-form" className="text-xs font-semibold text-slate-700">
                Select MIS Form *
              </label>
              <select
                id="fc-form"
                value={activeForm?.id ?? ''}
                onChange={(e) => {
                  setSelectedFormId(e.target.value);
                  setValues({});
                }}
                className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title} ({f.projectCode})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="fc-village" className="text-xs font-semibold text-slate-700">
                Assigned Village *
              </label>
              <select
                id="fc-village"
                required
                value={selectedVillageId}
                onChange={(e) => setSelectedVillageId(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {villages.length === 0 && <option value="">No assigned villages</option>}
                {villages.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.talukaName})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {activeForm && (
            <div className="space-y-4 border-t border-slate-100 pt-4">
              {activeForm.fields.map((fld) => (
                <div key={fld.fieldKey} className="space-y-1">
                  <label
                    htmlFor={`fld-${fld.fieldKey}`}
                    className="block text-sm font-medium text-slate-800"
                  >
                    {fld.label}
                    {fld.isRequired && <span className="text-red-600 ml-0.5">*</span>}
                  </label>

                  {fld.fieldType === 'TEXTAREA' ? (
                    <textarea
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      rows={3}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
                    />
                  ) : fld.fieldType === 'SELECT' || fld.fieldType === 'RADIO' ? (
                    <select
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.value })}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">Select an option...</option>
                      {(fld.optionsJson ?? []).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : fld.fieldType === 'CHECKBOX' ? (
                    <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-slate-700">
                      <input
                        id={`fld-${fld.fieldKey}`}
                        type="checkbox"
                        checked={Boolean(values[fld.fieldKey])}
                        onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.checked })}
                        className="h-5 w-5 rounded border-slate-300 text-teal-700"
                      />
                      Yes / Verified
                    </label>
                  ) : (
                    <input
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      type={
                        fld.fieldType === 'NUMBER' || fld.fieldType === 'DECIMAL'
                          ? 'number'
                          : fld.fieldType === 'DATE'
                            ? 'date'
                            : 'text'
                      }
                      step={fld.fieldType === 'DECIMAL' ? '0.01' : undefined}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.value })}
                      placeholder={fld.placeholder ?? ''}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-50 pt-4">
            <button
              type="button"
              onClick={captureGps}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition-colors"
            >
              <MapPin className="h-4 w-4 text-emerald-700" />
              {gps.lat ? `GPS: ${gps.lat}, ${gps.lng}` : 'Capture Village GPS'}
            </button>

            <button
              type="submit"
              disabled={submitting || !selectedVillageId}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60 transition-colors"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isOnline ? (
                <Send className="h-4 w-4" />
              ) : (
                <CloudOff className="h-4 w-4" />
              )}
              {isOnline ? 'Submit Field Record' : 'Save Offline to Device'}
            </button>
          </div>
        </form>
      )}

      <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-emerald-950">
              Offline Sync Queue ({queue.length})
            </h2>
            <p className="text-xs text-slate-500">
              Stored safely in browser IndexedDB until online sync completes.
            </p>
          </div>
          {queue.length > 0 && (
            <button
              type="button"
              disabled={!isOnline || syncing}
              onClick={syncPendingQueue}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-50 transition-colors"
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Sync Now
            </button>
          )}
        </div>

        {queue.length === 0 ? (
          <p className="text-xs text-slate-500">All field records are synced with the server.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {queue.map((item) => (
              <div key={item.clientSubmissionId} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">{item.formTitle}</div>
                  <div className="text-xs text-slate-500">
                    {item.villageName ?? 'Unassigned'} · {item.collectedAt.slice(0, 16).replace('T', ' ')}
                  </div>
                  {item.errorMessage && (
                    <div className="text-xs text-red-600 mt-0.5">{item.errorMessage}</div>
                  )}
                </div>
                <span className="text-xs font-semibold text-amber-700 whitespace-nowrap">
                  {item.syncStatus === 'FAILED' ? 'Sync Error' : 'Pending Sync'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {mySubmissions.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              My Synced Submissions ({mySubmissions.length})
            </h2>
            <p className="text-xs text-slate-500">
              Live approval status and verification notes from your Reporting Officer.
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {mySubmissions.map((s) => (
              <div key={s.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">{s.formTitle}</div>
                  <div className="text-xs text-slate-500">
                    {s.villageName ?? 'Unassigned'} · {s.collectedAt.slice(0, 10)} ·{' '}
                    {s.beneficiaryCount.toLocaleString('en-IN')} beneficiaries
                  </div>
                  {s.reviewNotes && (
                    <div className="mt-1 text-xs text-slate-600">
                      Officer note: {s.reviewNotes}
                    </div>
                  )}
                </div>
                <span
                  className={`text-xs font-semibold whitespace-nowrap ${
                    s.status === 'APPROVED'
                      ? 'text-emerald-700'
                      : s.status === 'REJECTED'
                        ? 'text-red-600'
                        : s.status === 'REVISION_REQUESTED'
                          ? 'text-amber-700'
                          : 'text-slate-600'
                  }`}
                >
                  {s.status.replaceAll('_', ' ')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
