import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CloudOff,
  Download,
  FileSpreadsheet,
  Loader2,
  MapPin,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiFetch, fileToBase64 } from '../../lib/api';
import { addCustomFormSubmissionInFirestore } from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '../../utils/dateFormat';
import { downloadFieldActivityTemplate } from '../../utils/fieldActivityBulkExcel';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import { FieldActivityBulkImportModal } from './FieldActivityBulkImportModal';
import {
  cacheDefaultFieldSchema,
  cacheFormsAndVillages,
  getCachedDefaultFieldSchema,
  getCachedFormsAndVillages,
  getOfflineDailyActivityQueue,
  getOfflineQueue,
  markDailyActivityFailed,
  markQueueItemFailed,
  queueOfflineDailyActivity,
  queueOfflineSubmission,
  removeSyncedDailyActivities,
  removeSyncedFromQueue,
  type QueuedDailyActivity,
  type QueuedSubmission,
} from '../../lib/offlineDb';
import {
  validateDailyActivityEntry,
  type FieldActivitySchemaPayload,
  type GeoLevel,
} from '../../utils/dynamicEngine';
import type {
  AuthUser,
  DailyActivityEntry,
  FormSubmission,
  FormTemplate,
  Village,
} from '../../types/mis';

export const FieldCollectView: React.FC<{
  user: AuthUser;
  isOnline: boolean;
  simulatedOffline: boolean;
  onToggleSimulatedOffline: () => void;
}> = ({ user, isOnline, simulatedOffline, onToggleSimulatedOffline }) => {
  const { lang, t } = useI18n();
  const [activeTab, setActiveTab] = useState<'default' | 'custom'>('default');
  const [entryMode, setEntryMode] = useState<'DAILY' | 'ACTIVITY'>('DAILY');

  // Dynamic Default Form Schema (driven by Admin Targets / Projects / Villages)
  const [schema, setSchema] = useState<FieldActivitySchemaPayload | null>(null);
  const [existingKeys, setExistingKeys] = useState<
    { targetId: string; villageId: string | null; activityDate: string }[]
  >([]);
  const [recentActivities, setRecentActivities] = useState<DailyActivityEntry[]>([]);
  const [activityQueue, setActivityQueue] = useState<QueuedDailyActivity[]>([]);

  // Default form state
  const [targetId, setTargetId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [activityId, setActivityId] = useState('');
  const [geoLevel, setGeoLevel] = useState<GeoLevel>('VILLAGE');
  const [districtId, setDistrictId] = useState('');
  const [talukaId, setTalukaId] = useState('');
  const [villageId, setVillageId] = useState('');
  const [activityDate, setActivityDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [achievedQty, setAchievedQty] = useState('');
  const [beneficiariesCount, setBeneficiariesCount] = useState('');
  const [remarks, setRemarks] = useState('');
  const [photoBase64, setPhotoBase64] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState<string | null>(null);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);

  // Custom forms state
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
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  const refreshQueues = useCallback(async () => {
    const [qForms, qActs] = await Promise.all([
      getOfflineQueue(user.id),
      getOfflineDailyActivityQueue(user.id),
    ]);
    setQueue(qForms);
    setActivityQueue(qActs);
  }, [user.id]);

  const hydrateDefaultsFromSchema = useCallback(
    (loaded: FieldActivitySchemaPayload) => {
      setSchema(loaded);
      if (loaded.targets.length > 0 && !targetId) {
        const first = loaded.targets[0];
        setTargetId(first.id);
        setProjectId(first.projectId);
        setActivityId(first.activityId ?? '');
        setGeoLevel((first.geoLevel as GeoLevel) || 'VILLAGE');
      }
      if (loaded.villages.length > 0 && !villageId) {
        const v0 = loaded.villages[0];
        setDistrictId(v0.districtId);
        setTalukaId(v0.talukaId);
        setVillageId(v0.id);
      } else if (loaded.districts.length > 0 && !districtId) {
        setDistrictId(loaded.districts[0].id);
      }
    },
    [districtId, targetId, villageId]
  );

  const loadMetadata = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isOnline) {
        const [dynRes, actRes, fRes, gRes, sRes] = await Promise.all([
          apiFetch<{
            schema: FieldActivitySchemaPayload;
            existingKeys: { targetId: string; villageId: string | null; activityDate: string }[];
          }>('/api/default-forms/field-activity'),
          apiFetch<{ entries: DailyActivityEntry[] }>('/api/daily-activities'),
          apiFetch<{ forms: FormTemplate[] }>('/api/forms'),
          apiFetch<{ villages: Village[] }>('/api/geography'),
          apiFetch<{ submissions: FormSubmission[] }>('/api/submissions?mode=mine'),
        ]);

        hydrateDefaultsFromSchema(dynRes.schema);
        setExistingKeys(dynRes.existingKeys ?? []);
        setRecentActivities(actRes.entries.slice(0, 8));
        await cacheDefaultFieldSchema(user.id, dynRes.schema);

        const published = fRes.forms.filter((f) => f.isPublished);
        setForms(published);
        setVillages(gRes.villages);
        setMySubmissions(sRes.submissions.slice(0, 6));
        await cacheFormsAndVillages(user.id, published, gRes.villages);
        if (published[0] && !selectedFormId) setSelectedFormId(published[0].id);
        if (gRes.villages[0] && !selectedVillageId) setSelectedVillageId(gRes.villages[0].id);
      } else {
        const [cachedSchema, cachedForms] = await Promise.all([
          getCachedDefaultFieldSchema(user.id),
          getCachedFormsAndVillages(user.id),
        ]);
        if (cachedSchema?.schema) hydrateDefaultsFromSchema(cachedSchema.schema);
        if (cachedForms) {
          setForms(cachedForms.forms);
          setVillages(cachedForms.villages);
          if (cachedForms.forms[0] && !selectedFormId) setSelectedFormId(cachedForms.forms[0].id);
          if (cachedForms.villages[0] && !selectedVillageId) {
            setSelectedVillageId(cachedForms.villages[0].id);
          }
        }
      }
    } catch {
      const [cachedSchema, cachedForms] = await Promise.all([
        getCachedDefaultFieldSchema(user.id),
        getCachedFormsAndVillages(user.id),
      ]);
      if (cachedSchema?.schema) hydrateDefaultsFromSchema(cachedSchema.schema);
      if (cachedForms) {
        setForms(cachedForms.forms);
        setVillages(cachedForms.villages);
      }
      if (!cachedSchema && !cachedForms) {
        setError('Unable to load field forms. Connect once to cache forms for offline fieldwork.');
      }
    } finally {
      await refreshQueues();
      setLoading(false);
    }
  }, [hydrateDefaultsFromSchema, isOnline, refreshQueues, selectedFormId, selectedVillageId, user.id]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  const syncAllPendingQueues = useCallback(async () => {
    if (!isOnline) return;
    const [pendingForms, pendingActs] = await Promise.all([
      getOfflineQueue(user.id),
      getOfflineDailyActivityQueue(user.id),
    ]);
    if (pendingForms.length === 0 && pendingActs.length === 0) return;

    setSyncing(true);
    setError(null);
    let syncedCount = 0;

    try {
      if (pendingActs.length > 0) {
        const aRes = await apiFetch<{
          syncedIds: string[];
          skippedIds: string[];
          errors: { clientEntryId: string; message: string }[];
        }>('/api/daily-activities/sync', {
          method: 'POST',
          body: JSON.stringify({ entries: pendingActs }),
        });
        const doneActs = [...aRes.syncedIds, ...aRes.skippedIds];
        if (doneActs.length > 0) {
          await removeSyncedDailyActivities(doneActs);
          syncedCount += doneActs.length;
        }
        for (const e of aRes.errors) {
          await markDailyActivityFailed(e.clientEntryId, e.message);
        }
      }

      if (pendingForms.length > 0) {
        const fRes = await apiFetch<{
          syncedIds: string[];
          skippedIds: string[];
          errors: { clientSubmissionId: string; message: string }[];
        }>('/api/submissions/sync', {
          method: 'POST',
          body: JSON.stringify({ submissions: pendingForms }),
        });
        const doneForms = [...fRes.syncedIds, ...fRes.skippedIds];
        if (doneForms.length > 0) {
          await removeSyncedFromQueue(doneForms);
          syncedCount += doneForms.length;
        }
        for (const e of fRes.errors) {
          await markQueueItemFailed(e.clientSubmissionId, e.message);
        }
      }

      await refreshQueues();
      if (syncedCount > 0) {
        setNotice(`Synced ${syncedCount} offline field record(s) to the MIS server.`);
        void loadMetadata();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed; items remain safely in IndexedDB');
    } finally {
      setSyncing(false);
    }
  }, [isOnline, loadMetadata, refreshQueues, user.id]);

  // Auto-sync immediately when connectivity returns
  useEffect(() => {
    if (isOnline && (queue.length > 0 || activityQueue.length > 0) && !syncing) {
      void syncAllPendingQueues();
    }
  }, [isOnline, queue.length, activityQueue.length, syncing, syncAllPendingQueues]);

  // Derived dynamic bindings for Auto-Default Activity Form
  const selectedTarget = useMemo(
    () => schema?.targets.find((item) => item.id === targetId) ?? null,
    [schema, targetId]
  );

  const filteredActivities = useMemo(
    () => (schema?.activities ?? []).filter((a) => !projectId || a.projectId === projectId),
    [schema, projectId]
  );

  const filteredTalukas = useMemo(
    () => (schema?.talukas ?? []).filter((tk) => !districtId || tk.districtId === districtId),
    [schema, districtId]
  );

  const filteredVillages = useMemo(
    () =>
      (schema?.villages ?? []).filter(
        (v) =>
          (!districtId || v.districtId === districtId) &&
          (!talukaId || v.talukaId === talukaId)
      ),
    [schema, districtId, talukaId]
  );

  // Live validation: non-blocking target overflow warning + duplicate check
  const liveValidation = useMemo(() => {
    if (!selectedTarget) return null;
    return validateDailyActivityEntry({
      targetId: selectedTarget.id,
      villageId: villageId || null,
      activityDate,
      achievedQty: Number(achievedQty || 0),
      beneficiariesCount: Number(beneficiariesCount || 0),
      targetQuantity: selectedTarget.targetQuantity,
      targetBeneficiaries: selectedTarget.targetBeneficiaries,
      priorAchievedQty: selectedTarget.cumulativeAchieved,
      priorBeneficiaries: selectedTarget.cumulativeBeneficiaries,
      existingKeys,
    });
  }, [selectedTarget, villageId, activityDate, achievedQty, beneficiariesCount, existingKeys]);

  function handleSelectTarget(nextTargetId: string) {
    setTargetId(nextTargetId);
    setConfirmDuplicate(false);
    const tgt = schema?.targets.find((item) => item.id === nextTargetId);
    if (tgt) {
      setProjectId(tgt.projectId);
      setActivityId(tgt.activityId ?? '');
      if (tgt.geoLevel) setGeoLevel(tgt.geoLevel);
      if (tgt.villageId) {
        const matchedVillage = schema?.villages.find((v) => v.id === tgt.villageId);
        if (matchedVillage) {
          setDistrictId(matchedVillage.districtId);
          setTalukaId(matchedVillage.talukaId);
          setVillageId(matchedVillage.id);
        }
      }
    }
  }

  function handleDistrictChange(nextDistrictId: string) {
    setDistrictId(nextDistrictId);
    const firstTaluka = (schema?.talukas ?? []).find((tk) => tk.districtId === nextDistrictId);
    setTalukaId(firstTaluka?.id ?? '');
    const firstVil = (schema?.villages ?? []).find(
      (v) => v.districtId === nextDistrictId && (!firstTaluka || v.talukaId === firstTaluka.id)
    );
    setVillageId(firstVil?.id ?? '');
    setConfirmDuplicate(false);
  }

  function handleTalukaChange(nextTalukaId: string) {
    setTalukaId(nextTalukaId);
    const firstVil = (schema?.villages ?? []).find((v) => v.talukaId === nextTalukaId);
    setVillageId(firstVil?.id ?? '');
    setConfirmDuplicate(false);
  }

  async function handlePhotoPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Field photo must be under 2 MB.');
      e.target.value = '';
      return;
    }
    const base64 = await fileToBase64(file);
    setPhotoBase64(base64);
    setPhotoName(file.name);
    setError(null);
  }

  function captureGps() {
    const fallbackVillage =
      (schema?.villages ?? villages).find(
        (v) => v.id === (activeTab === 'default' ? villageId : selectedVillageId)
      ) ?? null;
    if (!navigator.geolocation) {
      setGps({ lat: fallbackVillage?.latitude ?? 18.297, lng: fallbackVillage?.longitude ?? 73.635 });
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
        setGps({
          lat: fallbackVillage?.latitude ?? 18.297,
          lng: fallbackVillage?.longitude ?? 73.635,
        });
      },
      { timeout: 3500 }
    );
  }

  async function handleSubmitDefaultActivity(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTarget) return;
    if (liveValidation?.isDuplicate && !confirmDuplicate) {
      setError(
        'Duplicate entry detected for the same Indicator, Village, and Date. Check the confirmation box below if you intend to log an additional entry.'
      );
      return;
    }

    setSubmitting(true);
    setNotice(null);
    setError(null);

    const villageObj = (schema?.villages ?? []).find((v) => v.id === villageId) ?? null;
    const clientEntryId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `dae_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const payload = {
      clientEntryId,
      entryMode,
      targetId: selectedTarget.id,
      projectId: projectId || selectedTarget.projectId,
      activityId: activityId || null,
      geoLevel,
      districtId: districtId || null,
      talukaId: talukaId || null,
      villageId: villageId || null,
      activityDate,
      achievedQty: Number(achievedQty || 0),
      beneficiariesCount: Number(beneficiariesCount || 0),
      remarks: remarks.trim(),
      gpsLat: gps.lat ?? villageObj?.latitude ?? null,
      gpsLng: gps.lng ?? villageObj?.longitude ?? null,
      photoBase64,
      allowDuplicate: confirmDuplicate,
    };

    try {
      if (isOnline) {
        const res = await apiFetch<{ id: string; warnings?: string[] }>('/api/daily-activities', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const warnNote =
          res.warnings && res.warnings.length > 0 ? ` Note: ${res.warnings[0]}` : '';
        setNotice(`Activity record saved & synced.${warnNote}`);
        setAchievedQty('');
        setBeneficiariesCount('');
        setRemarks('');
        setPhotoBase64(null);
        setPhotoName(null);
        setConfirmDuplicate(false);
        await loadMetadata();
      } else {
        const queued: QueuedDailyActivity = {
          clientEntryId,
          userId: user.id,
          entryMode,
          targetId: selectedTarget.id,
          targetTitle: selectedTarget.title,
          projectId: payload.projectId,
          activityId: payload.activityId,
          geoLevel,
          districtId: payload.districtId,
          talukaId: payload.talukaId,
          villageId: payload.villageId,
          villageName: villageObj?.name ?? null,
          activityDate,
          achievedQty: payload.achievedQty,
          beneficiariesCount: payload.beneficiariesCount,
          remarks: payload.remarks,
          gpsLat: payload.gpsLat,
          gpsLng: payload.gpsLng,
          photoBase64,
          collectedAt: new Date().toISOString(),
          syncStatus: 'PENDING_SYNC',
        };
        await queueOfflineDailyActivity(queued);
        await refreshQueues();
        setAchievedQty('');
        setBeneficiariesCount('');
        setRemarks('');
        setPhotoBase64(null);
        setPhotoName(null);
        setConfirmDuplicate(false);
        setNotice(
          'Saved offline to IndexedDB queue. It will auto-sync automatically once internet returns.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit activity record');
    } finally {
      setSubmitting(false);
    }
  }

  const activeForm = forms.find((f) => f.id === selectedFormId) ?? forms[0] ?? null;

  async function handleSubmitCustomForm(e: React.FormEvent) {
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
      await refreshQueues();
      setValues({});
      if (isOnline) {
        await syncAllPendingQueues();
        await addCustomFormSubmissionInFirestore({
          id: item.clientSubmissionId,
          formId: activeForm.id,
          formTitle: activeForm.title,
          ngoId: user.organizationId ?? 'org_workspace',
          ngoName: user.organizationName ?? 'NGO Workspace',
          projectId: activeForm.projectId,
          projectName: activeForm.projectName ?? 'General Program',
          submittedAt: item.collectedAt,
          fields: parsedData,
          source: 'form_submission',
          uploadedBy: user.email,
        }).catch(() => {});
        window.dispatchEvent(new Event('impactmis:submissions-updated'));
        setNotice('Submitted and synced custom form record to server & Firestore.');
      } else {
        setNotice('Saved offline to IndexedDB queue. It will auto-sync once internet returns.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save submission');
    } finally {
      setSubmitting(false);
    }
  }

  const totalPending = queue.length + activityQueue.length;
  const targetPct = selectedTarget
    ? Math.min(
        100,
        Math.round(
          ((selectedTarget.cumulativeAchieved + Number(achievedQty || 0)) /
            Math.max(1, selectedTarget.targetQuantity)) *
            100
        )
      )
    : 0;

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* Header Banner */}
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('field.title')}</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">{t('field.subtitle')}</p>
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
          {isOnline ? (
            <Wifi className="h-4 w-4 text-emerald-300" />
          ) : (
            <WifiOff className="h-4 w-4 text-amber-300" />
          )}
          {simulatedOffline
            ? 'Simulated Offline (Click to Reconnect)'
            : isOnline
              ? 'Online · Simulate Offline'
              : 'Browser Offline'}
        </button>
      </div>

      {/* Form Type Switcher: Auto-Default Activity Form vs Custom MIS Forms */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 pb-3">
        <div className="flex items-center gap-1 rounded-xl bg-emerald-100/70 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('default')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              activeTab === 'default'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-emerald-900 hover:bg-white/70'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t('field.defaultTab')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('custom')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              activeTab === 'custom'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-emerald-900 hover:bg-white/70'
            }`}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {t('field.customTab')} ({forms.length})
          </button>
        </div>

        {activeTab === 'default' && (
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-xl border border-emerald-200 bg-white p-1">
              <button
                type="button"
                onClick={() => setEntryMode('DAILY')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  entryMode === 'DAILY'
                    ? 'bg-emerald-700 text-white'
                    : 'text-emerald-900 hover:bg-emerald-50'
                }`}
              >
                {t('field.dailyMode')}
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('ACTIVITY')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  entryMode === 'ACTIVITY'
                    ? 'bg-emerald-700 text-white'
                    : 'text-emerald-900 hover:bg-emerald-50'
                }`}
              >
                {t('field.activityMode')}
              </button>
            </div>
            <button
              type="button"
              onClick={() => void loadMetadata()}
              aria-label="Refresh schema from Admin config"
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync Schema
            </button>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading dynamic field schema &amp; assigned areas...</div>
      ) : activeTab === 'default' ? (
        /* MODULE 1.2: AUTO-GENERATED DEFAULT FIELD STAFF FORM */
        <form
          onSubmit={handleSubmitDefaultActivity}
          className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-emerald-50 pb-4">
            <div>
              <h2 className="text-base font-bold text-emerald-950">
                {entryMode === 'DAILY'
                  ? lang === 'mr'
                    ? 'दैनिक उपक्रम डेटा नोंद फॉर्म (स्वयंचलित)'
                    : 'Daily Activity Data Entry Form (Auto-Generated)'
                  : lang === 'mr'
                    ? 'उपक्रम-आधारित डेटा नोंद फॉर्म (स्वयंचलित)'
                    : 'Activity-Based Progress Entry Form (Auto-Generated)'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live-bound to Admin Targets, Projects &amp; Villages ({schema?.targets.length ?? 0}{' '}
                assigned indicators · {schema?.villages.length ?? 0} assigned villages)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadFieldActivityTemplate(schema)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap transition-colors cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-emerald-700" />
                Download Excel Template
              </button>
              <button
                type="button"
                onClick={() => setBulkModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 whitespace-nowrap transition-colors cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Excel File
              </button>
            </div>
          </div>

          {!schema || schema.targets.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-600">
              No indicators or targets have been assigned to your projects yet. Ask your NGO Admin
              to configure Indicators &amp; Targets in Projects &amp; Areas.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Indicator / Target Dropdown */}
                <div className="space-y-1 md:col-span-2">
                  <label htmlFor="dyn-target" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'निर्देशांक / उद्दिष्ट *' : 'Indicator / Target *'}
                  </label>
                  <select
                    id="dyn-target"
                    required
                    value={targetId}
                    onChange={(e) => handleSelectTarget(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-emerald-200 bg-white px-3.5 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    {schema.targets.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title} — Target: {item.targetQuantity.toLocaleString('en-IN')}{' '}
                        {item.unit} ({formatDateDDMMYYYY(item.periodStart)} to {formatDateDDMMYYYY(item.periodEnd)})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Project Dropdown */}
                <div className="space-y-1">
                  <label htmlFor="dyn-project" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'प्रकल्प *' : 'Project *'}
                  </label>
                  <select
                    id="dyn-project"
                    required
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {schema.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Activity Dropdown */}
                <div className="space-y-1">
                  <label htmlFor="dyn-activity" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'उपक्रम / क्रियाकलाप' : 'Project Activity'}
                  </label>
                  <select
                    id="dyn-activity"
                    value={activityId}
                    onChange={(e) => setActivityId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">All / General Activity</option>
                    {filteredActivities.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.unit})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Cascading Level + District -> Taluka -> Village */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4 border-t border-emerald-50 pt-4">
                <div className="space-y-1">
                  <label htmlFor="dyn-geo-level" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'स्तर *' : 'Level *'}
                  </label>
                  <select
                    id="dyn-geo-level"
                    value={geoLevel}
                    onChange={(e) => setGeoLevel(e.target.value as GeoLevel)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="VILLAGE">Village</option>
                    <option value="TALUKA">Taluka</option>
                    <option value="DISTRICT">District</option>
                    <option value="STATE">State</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="dyn-district" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'जिल्हा *' : 'District *'}
                  </label>
                  <select
                    id="dyn-district"
                    value={districtId}
                    onChange={(e) => handleDistrictChange(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {schema.districts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="dyn-taluka" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'तालुका' : 'Taluka'}
                  </label>
                  <select
                    id="dyn-taluka"
                    value={talukaId}
                    onChange={(e) => handleTalukaChange(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">All Talukas</option>
                    {filteredTalukas.map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        {tk.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="dyn-village" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'गाव *' : 'Village *'}
                  </label>
                  <select
                    id="dyn-village"
                    required={geoLevel === 'VILLAGE'}
                    value={villageId}
                    onChange={(e) => {
                      setVillageId(e.target.value);
                      setConfirmDuplicate(false);
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {filteredVillages.length === 0 && <option value="">No assigned villages</option>}
                    {filteredVillages.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Live Target vs Achieved Comparison Strip */}
              {selectedTarget && (
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-emerald-950">
                      Target Attainment Preview · {selectedTarget.title}
                    </span>
                    <span className="tabular-nums font-semibold text-emerald-800">
                      {(selectedTarget.cumulativeAchieved + Number(achievedQty || 0)).toLocaleString(
                        'en-IN'
                      )}{' '}
                      / {selectedTarget.targetQuantity.toLocaleString('en-IN')} {selectedTarget.unit}{' '}
                      ({targetPct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-emerald-100 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        liveValidation?.exceedsTargetQty ? 'bg-amber-500' : 'bg-emerald-600'
                      }`}
                      style={{ width: `${Math.min(100, targetPct)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-600 tabular-nums">
                    <span>
                      Prior Logged: {selectedTarget.cumulativeAchieved.toLocaleString('en-IN')}{' '}
                      {selectedTarget.unit}
                    </span>
                    <span>
                      Beneficiaries Target:{' '}
                      {selectedTarget.cumulativeBeneficiaries.toLocaleString('en-IN')} /{' '}
                      {selectedTarget.targetBeneficiaries.toLocaleString('en-IN')}
                    </span>
                    <span>
                      Period: {formatDateDDMMYYYY(selectedTarget.periodStart)} → {formatDateDDMMYYYY(selectedTarget.periodEnd)}
                    </span>
                  </div>
                </div>
              )}

              {/* Date, Achieved Qty & Beneficiaries */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1">
                  <label htmlFor="dyn-date" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'उपक्रमाची तारीख *' : 'Date of Activity *'}
                  </label>
                  <DateInputDDMMYYYY
                    id="dyn-date"
                    required
                    aria-label="Date of Activity"
                    value={activityDate}
                    onChange={(iso) => {
                      setActivityDate(iso);
                      setConfirmDuplicate(false);
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="dyn-achieved" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'साध्य प्रमाण *' : `Achieved Qty (${selectedTarget?.unit ?? 'Units'}) *`}
                  </label>
                  <input
                    id="dyn-achieved"
                    type="number"
                    min="0"
                    step="any"
                    required
                    placeholder="e.g. 25"
                    value={achievedQty}
                    onChange={(e) => setAchievedQty(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="dyn-beneficiaries" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'लाभार्थी संख्या *' : 'Beneficiaries Reached *'}
                  </label>
                  <input
                    id="dyn-beneficiaries"
                    type="number"
                    min="0"
                    required
                    placeholder="e.g. 110"
                    value={beneficiariesCount}
                    onChange={(e) => setBeneficiariesCount(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
                  />
                </div>
              </div>

              {/* Validation Warnings (Warn, Don't Block + Duplicate Check) */}
              {liveValidation && liveValidation.warnings.length > 0 && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2 text-xs text-amber-900"
                >
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                    Validation Alert (Non-Blocking Warning)
                  </div>
                  <ul className="list-disc pl-5 space-y-1">
                    {liveValidation.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                  {liveValidation.isDuplicate && (
                    <label className="inline-flex items-center gap-2 pt-1 font-semibold text-amber-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmDuplicate}
                        onChange={(e) => setConfirmDuplicate(e.target.checked)}
                        className="h-4 w-4 rounded border-amber-400"
                      />
                      Confirm additional entry for the same Indicator, Village, and Date
                    </label>
                  )}
                </div>
              )}

              {/* Remarks + Photo Upload */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2 space-y-1">
                  <label htmlFor="dyn-remarks" className="text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'शेरा / क्षेत्र नोंदी' : 'Remarks / Field Notes'}
                  </label>
                  <textarea
                    id="dyn-remarks"
                    rows={2}
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="Key field observations, community feedback, or attendance summary..."
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div className="space-y-1">
                  <span className="block text-xs font-semibold text-slate-700">
                    {lang === 'mr' ? 'फोटो अपलोड' : 'Field Photo (Optional)'}
                  </span>
                  <label className="flex min-h-[70px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 px-3 py-2 text-center hover:bg-emerald-50 transition-colors">
                    <Camera className="h-4 w-4 text-emerald-700" />
                    <span className="mt-1 text-xs font-medium text-emerald-900 truncate max-w-full">
                      {photoName ?? 'Attach Photo (JPG/PNG)'}
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handlePhotoPick}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {/* Action Row */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-50 pt-4">
                <button
                  type="button"
                  onClick={captureGps}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition-colors"
                >
                  <MapPin className="h-4 w-4 text-emerald-700" />
                  {gps.lat ? `GPS: ${gps.lat}, ${gps.lng}` : 'Capture Village Geo-Tag'}
                </button>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isOnline ? (
                    <Send className="h-4 w-4" />
                  ) : (
                    <CloudOff className="h-4 w-4" />
                  )}
                  {isOnline ? t('field.submit') : t('field.saveOffline')}
                </button>
              </div>
            </>
          )}
        </form>
      ) : forms.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          No published custom forms available for your assigned projects yet.
        </div>
      ) : (
        /* CUSTOM MIS FORMS COLLECTION */
        <form
          onSubmit={handleSubmitCustomForm}
          className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="fc-form" className="text-xs font-semibold text-slate-700">
                Select Custom MIS Form *
              </label>
              <select
                id="fc-form"
                value={activeForm?.id ?? ''}
                onChange={(e) => {
                  setSelectedFormId(e.target.value);
                  setValues({});
                }}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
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
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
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
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                    />
                  ) : fld.fieldType === 'SELECT' || fld.fieldType === 'RADIO' ? (
                    <select
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.value })}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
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
                        className="h-5 w-5 rounded border-slate-300 text-emerald-700"
                      />
                      Yes / Verified
                    </label>
                  ) : fld.fieldType === 'DATE' ? (
                    <DateInputDDMMYYYY
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      aria-label={fld.label}
                      placeholder={fld.placeholder || 'DD/MM/YYYY'}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(iso) => setValues({ ...values, [fld.fieldKey]: iso })}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                    />
                  ) : (
                    <input
                      id={`fld-${fld.fieldKey}`}
                      required={fld.isRequired}
                      type={
                        fld.fieldType === 'NUMBER' || fld.fieldType === 'DECIMAL'
                          ? 'number'
                          : 'text'
                      }
                      step={fld.fieldType === 'DECIMAL' ? '0.01' : undefined}
                      value={String(values[fld.fieldKey] ?? '')}
                      onChange={(e) => setValues({ ...values, [fld.fieldKey]: e.target.value })}
                      placeholder={fld.placeholder ?? ''}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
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

      {/* Unified Offline Sync Queue */}
      <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-emerald-950">
              Offline Sync Queue ({totalPending})
            </h2>
            <p className="text-xs text-slate-500">
              Stored safely in browser IndexedDB until online auto-sync completes.
            </p>
          </div>
          {totalPending > 0 && (
            <button
              type="button"
              disabled={!isOnline || syncing}
              onClick={() => void syncAllPendingQueues()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-50 transition-colors"
            >
              {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Sync Now
            </button>
          )}
        </div>

        {totalPending === 0 ? (
          <p className="text-xs text-slate-500">All field records are synced with the server.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {activityQueue.map((item) => (
              <div key={item.clientEntryId} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">
                    {item.targetTitle} ({item.entryMode})
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    {item.villageName ?? 'Unassigned'} · {formatDateDDMMYYYY(item.activityDate)} · Achieved:{' '}
                    {item.achievedQty}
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
            {queue.map((item) => (
              <div key={item.clientSubmissionId} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">{item.formTitle}</div>
                  <div className="text-xs text-slate-500">
                    {item.villageName ?? 'Unassigned'} · {formatDateTimeDDMMYYYY(item.collectedAt)}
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

      {/* Recent Synced Daily Activities */}
      {recentActivities.length > 0 && activeTab === 'default' && (
        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3">
          <div>
            <h2 className="text-base font-bold text-emerald-950">
              Recent Activity Progress Logs ({recentActivities.length})
            </h2>
            <p className="text-xs text-slate-500">
              Synced entries captured through the Auto-Generated Default Field Form.
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {recentActivities.map((e) => (
              <div key={e.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-emerald-950 truncate">
                    {e.targetTitle}{' '}
                    <span className="text-xs font-normal text-slate-500">· {e.entryMode}</span>
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    {e.villageName ?? e.districtName ?? 'Area'} · {formatDateDDMMYYYY(e.activityDate)} · Achieved{' '}
                    <strong className="text-emerald-800">
                      {e.achievedQty} {e.targetUnit}
                    </strong>{' '}
                    · {e.beneficiariesCount.toLocaleString('en-IN')} beneficiaries
                    {e.exceededTargetWarning ? ' · Over-Target Flagged' : ''}
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold whitespace-nowrap ${
                    e.status === 'APPROVED'
                      ? 'text-emerald-700'
                      : e.status === 'REJECTED'
                        ? 'text-red-600'
                        : 'text-slate-600'
                  }`}
                >
                  {e.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent Synced Custom Form Submissions */}
      {mySubmissions.length > 0 && activeTab === 'custom' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              My Synced Custom Submissions ({mySubmissions.length})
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
                    {s.villageName ?? 'Unassigned'} · {formatDateDDMMYYYY(s.collectedAt)} ·{' '}
                    {s.beneficiaryCount.toLocaleString('en-IN')} beneficiaries
                  </div>
                  {s.reviewNotes && (
                    <div className="mt-1 text-xs text-slate-600">Officer note: {s.reviewNotes}</div>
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

      <FieldActivityBulkImportModal
        open={bulkModalOpen}
        isOnline={isOnline}
        schema={schema}
        existingKeys={existingKeys}
        onClose={() => setBulkModalOpen(false)}
        onImported={(summaryMessage) => {
          setNotice(summaryMessage);
          void loadMetadata();
        }}
      />
    </div>
  );
};
