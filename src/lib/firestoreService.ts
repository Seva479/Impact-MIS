import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

export interface FirestoreNgo {
  id: string;
  name: string;
  slug: string;
  registrationNumber: string;
  email: string;
  phone: string;
  district: string;
  state: string;
  mission: string;
  status: 'ACTIVE' | 'SUSPENDED';
  subscriptionTier: 'STANDARD' | 'ENTERPRISE';
  adminFullName: string;
  adminEmail: string;
  ownerId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface FirestoreCustomFormField {
  fieldKey: string;
  label: string;
  fieldType: string;
  isRequired: boolean;
  options?: string[];
}

export interface FirestoreCustomForm {
  id: string;
  ngoId: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  title: string;
  description: string;
  fields: FirestoreCustomFormField[];
  ownerId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface FirestoreCustomFormSubmission {
  id: string;
  formId: string;
  formTitle: string;
  ngoId: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  submittedAt: string;
  fields: Record<string, string | number | boolean | null>;
  source: 'form_submission' | 'excel_upload';
  uploadedBy: string;
  ownerId: string;
  createdAt?: unknown;
}

export interface FirestoreGrant {
  id: string;
  ngoId: string;
  ngoName: string;
  grantCode: string;
  name: string;
  donorName: string;
  theme: string;
  budgetHead: string;
  fundType: 'RESTRICTED' | 'UNRESTRICTED';
  sanctionedAmount: number;
  periodStart: string;
  periodEnd: string;
  projectId: string;
  openingBalance: number;
  interestEarned: number;
  cashInHand: number;
  cashAtBank: number;
  fixedDeposits: number;
  advances: number;
  othersPayables: number;
  ownerId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface FirestoreExpense {
  id: string;
  ngoId: string;
  grantId: string;
  projectId: string;
  category: string;
  ucCategory: 'SALARY_PROGRAM' | 'SALARY_ADMIN' | 'TDS_DEDUCTION' | 'CAPEX' | 'TRAVEL' | 'PROGRAM' | 'ADMIN';
  amount: number;
  transactionDate: string;
  voucherNumber: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'REJECTED';
  ownerId: string;
  createdAt?: unknown;
}

export interface FirestoreFundRelease {
  id: string;
  ngoId: string;
  grantId: string;
  amount: number;
  releaseDate: string;
  trancheLabel: string;
  ownerId: string;
  createdAt?: unknown;
}

export function sanitizeId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  if (cleaned.length >= 2) return cleaned;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function isFirebaseReadyAndSignedIn(): boolean {
  return Boolean(auth.currentUser?.uid && auth.currentUser?.emailVerified);
}

function clampStr(val: string | null | undefined, max: number): string {
  return (val ?? '').trim().slice(0, max);
}

// --- NGOS COLLECTION ---

export function subscribeNgos(
  onData: (ngos: FirestoreNgo[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    onData([]);
    return () => {};
  }
  const path = 'ngos';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const rows: FirestoreNgo[] = snap.docs.map((d) => ({
        ...(d.data() as FirestoreNgo),
        id: d.id,
      }));
      rows.sort((a, b) => a.name.localeCompare(b.name));
      onData(rows);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // surfaced via onError
      }
    }
  );
}

export async function createNgoInFirestore(input: {
  id?: string;
  name: string;
  slug: string;
  registrationNumber?: string;
  email: string;
  phone?: string;
  district?: string;
  state?: string;
  mission?: string;
  subscriptionTier?: 'STANDARD' | 'ENTERPRISE';
  adminFullName?: string;
  adminEmail?: string;
}): Promise<FirestoreNgo | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const id = sanitizeId(input.id || `ngo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, 'ngo');
  const slug = clampStr(input.slug, 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/(^-|-$)/g, '') || id.toLowerCase();
  const payload = {
    id,
    name: clampStr(input.name, 160),
    slug,
    registrationNumber: clampStr(input.registrationNumber, 100),
    email: clampStr(input.email, 160).toLowerCase(),
    phone: clampStr(input.phone, 40),
    district: clampStr(input.district, 100),
    state: clampStr(input.state || 'Maharashtra', 100),
    mission: clampStr(input.mission, 1000),
    status: 'ACTIVE' as const,
    subscriptionTier: (input.subscriptionTier === 'ENTERPRISE' ? 'ENTERPRISE' : 'STANDARD') as 'STANDARD' | 'ENTERPRISE',
    adminFullName: clampStr(input.adminFullName, 120),
    adminEmail: clampStr(input.adminEmail, 160).toLowerCase(),
    ownerId: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const path = `ngos/${id}`;
  try {
    await setDoc(doc(db, 'ngos', id), payload);
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateNgoInFirestore(
  id: string,
  patch: Partial<{
    name: string;
    registrationNumber: string;
    email: string;
    phone: string;
    district: string;
    state: string;
    mission: string;
    status: 'ACTIVE' | 'SUSPENDED';
    subscriptionTier: 'STANDARD' | 'ENTERPRISE';
    adminFullName: string;
    adminEmail: string;
  }>
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const safeId = sanitizeId(id, 'ngo');
  const updatePayload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.name !== undefined) updatePayload.name = clampStr(patch.name, 160);
  if (patch.registrationNumber !== undefined) updatePayload.registrationNumber = clampStr(patch.registrationNumber, 100);
  if (patch.email !== undefined) updatePayload.email = clampStr(patch.email, 160).toLowerCase();
  if (patch.phone !== undefined) updatePayload.phone = clampStr(patch.phone, 40);
  if (patch.district !== undefined) updatePayload.district = clampStr(patch.district, 100);
  if (patch.state !== undefined) updatePayload.state = clampStr(patch.state, 100);
  if (patch.mission !== undefined) updatePayload.mission = clampStr(patch.mission, 1000);
  if (patch.status !== undefined) updatePayload.status = patch.status;
  if (patch.subscriptionTier !== undefined) updatePayload.subscriptionTier = patch.subscriptionTier;
  if (patch.adminFullName !== undefined) updatePayload.adminFullName = clampStr(patch.adminFullName, 120);
  if (patch.adminEmail !== undefined) updatePayload.adminEmail = clampStr(patch.adminEmail, 160).toLowerCase();

  const path = `ngos/${safeId}`;
  try {
    await updateDoc(doc(db, 'ngos', safeId), updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteNgoInFirestore(id: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const safeId = sanitizeId(id, 'ngo');
  const path = `ngos/${safeId}`;
  try {
    await deleteDoc(doc(db, 'ngos', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- CUSTOM FORMS & SUBMISSIONS ---

export function subscribeCustomForms(
  ngoId: string | null,
  onData: (forms: FirestoreCustomForm[]) => void
): Unsubscribe {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    onData([]);
    return () => {};
  }
  const path = 'custom_forms';
  const constraints = ngoId
    ? [where('ownerId', '==', uid), where('ngoId', '==', ngoId), limit(200)]
    : [where('ownerId', '==', uid), limit(200)];
  const q = query(collection(db, path), ...constraints);
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({ ...(d.data() as FirestoreCustomForm), id: d.id }));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function saveCustomFormInFirestore(input: {
  id?: string;
  ngoId: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  title: string;
  description?: string;
  fields: FirestoreCustomFormField[];
}): Promise<FirestoreCustomForm | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const id = sanitizeId(input.id || `frm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, 'frm');
  const safeFields = input.fields.slice(0, 50).map((f) => ({
    fieldKey: sanitizeId(f.fieldKey || f.label, 'fld'),
    label: clampStr(f.label, 120),
    fieldType: clampStr(f.fieldType || 'TEXT', 30),
    isRequired: Boolean(f.isRequired),
    ...(f.options && f.options.length > 0 ? { options: f.options.slice(0, 40).map((o) => clampStr(o, 80)) } : {}),
  }));
  const payload = {
    id,
    ngoId: sanitizeId(input.ngoId || 'org_workspace', 'org'),
    ngoName: clampStr(input.ngoName, 160),
    projectId: sanitizeId(input.projectId || 'general', 'prj'),
    projectName: clampStr(input.projectName, 160),
    title: clampStr(input.title, 180),
    description: clampStr(input.description, 1000),
    fields: safeFields,
    ownerId: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const path = `custom_forms/${id}`;
  try {
    const ref = doc(db, 'custom_forms', id);
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, {
        ngoName: payload.ngoName,
        projectId: payload.projectId,
        projectName: payload.projectName,
        title: payload.title,
        description: payload.description,
        fields: payload.fields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, payload);
    }
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeCustomFormSubmissions(
  ngoId: string | null,
  onData: (subs: FirestoreCustomFormSubmission[]) => void
): Unsubscribe {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    onData([]);
    return () => {};
  }
  const path = 'custom_form_submissions';
  const constraints = ngoId
    ? [where('ownerId', '==', uid), where('ngoId', '==', ngoId), limit(1000)]
    : [where('ownerId', '==', uid), limit(1000)];
  const q = query(collection(db, path), ...constraints);
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        ...(d.data() as FirestoreCustomFormSubmission),
        id: d.id,
      }));
      items.sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

function sanitizeFieldsMap(raw: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  const entries = Object.entries(raw).slice(0, 60);
  for (const [k, v] of entries) {
    const key = clampStr(k, 80);
    if (!key) continue;
    if (v === null || v === undefined) {
      out[key] = null;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else {
      out[key] = clampStr(String(v), 500);
    }
  }
  return out;
}

export async function addCustomFormSubmissionInFirestore(input: {
  id?: string;
  formId: string;
  formTitle: string;
  ngoId: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  submittedAt?: string;
  fields: Record<string, unknown>;
  source?: 'form_submission' | 'excel_upload';
  uploadedBy?: string;
}): Promise<FirestoreCustomFormSubmission | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const id = sanitizeId(
    input.id || `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    'sub'
  );
  const payload = {
    id,
    formId: sanitizeId(input.formId, 'frm'),
    formTitle: clampStr(input.formTitle, 180),
    ngoId: sanitizeId(input.ngoId || 'org_workspace', 'org'),
    ngoName: clampStr(input.ngoName, 160),
    projectId: sanitizeId(input.projectId || 'general', 'prj'),
    projectName: clampStr(input.projectName, 160),
    submittedAt: clampStr(input.submittedAt || new Date().toISOString(), 40),
    fields: sanitizeFieldsMap(input.fields),
    source: input.source === 'excel_upload' ? ('excel_upload' as const) : ('form_submission' as const),
    uploadedBy: clampStr(input.uploadedBy || auth.currentUser?.email || uid, 160),
    ownerId: uid,
    createdAt: serverTimestamp(),
  };
  const path = `custom_form_submissions/${id}`;
  try {
    await setDoc(doc(db, 'custom_form_submissions', id), payload);
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function batchWriteCustomFormSubmissions(
  rows: {
    id?: string;
    formId: string;
    formTitle: string;
    ngoId: string;
    ngoName: string;
    projectId: string;
    projectName: string;
    submittedAt: string;
    fields: Record<string, unknown>;
    uploadedBy: string;
  }[]
): Promise<number> {
  const uid = auth.currentUser?.uid;
  if (!uid || rows.length === 0) return 0;

  const CHUNK_SIZE = 500;
  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (let j = 0; j < chunk.length; j++) {
      const r = chunk[j];
      const id = sanitizeId(
        r.id || `xls_${Date.now().toString(36)}_${i + j}_${Math.random().toString(36).slice(2, 6)}`,
        'xls'
      );
      const docRef = doc(db, 'custom_form_submissions', id);
      batch.set(docRef, {
        id,
        formId: sanitizeId(r.formId, 'frm'),
        formTitle: clampStr(r.formTitle, 180),
        ngoId: sanitizeId(r.ngoId || 'org_workspace', 'org'),
        ngoName: clampStr(r.ngoName, 160),
        projectId: sanitizeId(r.projectId || 'general', 'prj'),
        projectName: clampStr(r.projectName, 160),
        submittedAt: clampStr(r.submittedAt || new Date().toISOString(), 40),
        fields: sanitizeFieldsMap(r.fields),
        source: 'excel_upload',
        uploadedBy: clampStr(r.uploadedBy || auth.currentUser?.email || uid, 160),
        ownerId: uid,
        createdAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
      written += chunk.length;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'custom_form_submissions');
    }
  }
  return written;
}

// --- GRANTS / EXPENSES / FUND RELEASES (UC PERSISTENCE) ---

export async function saveGrantUcMetadataInFirestore(input: {
  id: string;
  ngoId: string;
  ngoName: string;
  grantCode?: string;
  name: string;
  donorName: string;
  theme?: string;
  budgetHead?: string;
  fundType: 'RESTRICTED' | 'UNRESTRICTED';
  sanctionedAmount: number;
  periodStart: string;
  periodEnd: string;
  projectId: string;
  openingBalance?: number;
  interestEarned?: number;
  cashInHand?: number;
  cashAtBank?: number;
  fixedDeposits?: number;
  advances?: number;
  othersPayables?: number;
}): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const id = sanitizeId(input.id, 'grt');
  const path = `grants/${id}`;
  const commonFields = {
    ngoName: clampStr(input.ngoName, 160),
    grantCode: clampStr(input.grantCode || id.toUpperCase(), 80),
    name: clampStr(input.name, 180),
    donorName: clampStr(input.donorName, 160),
    theme: clampStr(input.theme || 'Rural Development & Impact', 120),
    budgetHead: clampStr(input.budgetHead || 'Program Expenses', 120),
    fundType: input.fundType === 'UNRESTRICTED' ? ('UNRESTRICTED' as const) : ('RESTRICTED' as const),
    sanctionedAmount: Number(input.sanctionedAmount) || 0,
    periodStart: clampStr(input.periodStart, 30),
    periodEnd: clampStr(input.periodEnd, 30),
    projectId: sanitizeId(input.projectId || 'general', 'prj'),
    openingBalance: Number(input.openingBalance) || 0,
    interestEarned: Number(input.interestEarned) || 0,
    cashInHand: Number(input.cashInHand) || 0,
    cashAtBank: Number(input.cashAtBank) || 0,
    fixedDeposits: Number(input.fixedDeposits) || 0,
    advances: Number(input.advances) || 0,
    othersPayables: Number(input.othersPayables) || 0,
    updatedAt: serverTimestamp(),
  };
  try {
    const ref = doc(db, 'grants', id);
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, commonFields);
    } else {
      await setDoc(ref, {
        id,
        ngoId: sanitizeId(input.ngoId || 'org_workspace', 'org'),
        ...commonFields,
        ownerId: uid,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadGrantUcMetadataFromFirestore(
  grantId: string
): Promise<FirestoreGrant | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const id = sanitizeId(grantId, 'grt');
  const path = `grants/${id}`;
  try {
    const snap = await getDoc(doc(db, 'grants', id));
    if (!snap.exists()) return null;
    return { ...(snap.data() as FirestoreGrant), id: snap.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// --- USER LANGUAGE PREFERENCE ---

export async function saveUserLanguagePreference(language: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const path = `user_preferences/${uid}`;
  try {
    await setDoc(doc(db, 'user_preferences', uid), {
      userId: uid,
      language,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // non-fatal for language preference
    }
  }
}

export async function loadUserLanguagePreference(): Promise<string | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const path = `user_preferences/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'user_preferences', uid));
    if (!snap.exists()) return null;
    const data = snap.data() as { language?: string };
    return data.language ?? null;
  } catch {
    return null;
  }
}

// --- FULL WORKSPACE CLOUD BACKUP & AUTO-RESTORE (ADMIN ONLY) ---

export interface FirestoreWorkspaceBackupChunk {
  id: string;
  ngoId: string;
  tableName: string;
  chunkIndex: number;
  rowCount: number;
  rows: Record<string, string | number | boolean | null>[];
  ownerId?: string;
}

export async function loadWorkspaceBackupChunksFromFirestore(): Promise<FirestoreWorkspaceBackupChunk[]> {
  if (!isFirebaseReadyAndSignedIn()) return [];
  const uid = auth.currentUser!.uid;
  const path = 'workspace_records';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as FirestoreWorkspaceBackupChunk;
      return {
        id: d.id,
        ngoId: data.ngoId,
        tableName: data.tableName,
        chunkIndex: Number(data.chunkIndex ?? 0),
        rowCount: Number(data.rowCount ?? (Array.isArray(data.rows) ? data.rows.length : 0)),
        rows: Array.isArray(data.rows) ? data.rows : [],
        ownerId: data.ownerId,
      };
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.LIST, path);
    } catch {
      // non-admin or transient error — return empty safely
    }
    return [];
  }
}

export async function saveWorkspaceBackupChunksToFirestore(
  chunks: FirestoreWorkspaceBackupChunk[]
): Promise<number> {
  if (!isFirebaseReadyAndSignedIn()) return 0;
  const uid = auth.currentUser!.uid;
  const path = 'workspace_records';

  try {
    // Load existing backup doc IDs so we update immutable-key docs in place and prune obsolete chunks
    const existingSnap = await getDocs(
      query(collection(db, path), where('ownerId', '==', uid), limit(500))
    );
    const existingIds = new Set<string>(existingSnap.docs.map((d) => d.id));
    const nextIds = new Set<string>();

    const sanitizedChunks = chunks.slice(0, 500).map((chunk) => {
      const safeId = sanitizeId(chunk.id, 'ws');
      const safeNgoId = sanitizeId(chunk.ngoId || 'global', 'org');
      const safeRows = (Array.isArray(chunk.rows) ? chunk.rows : []).slice(0, 200);
      const safeChunkIndex = Math.max(0, Math.min(50, Math.trunc(Number(chunk.chunkIndex) || 0)));
      nextIds.add(safeId);
      return {
        id: safeId,
        ngoId: safeNgoId,
        tableName: String(chunk.tableName),
        chunkIndex: safeChunkIndex,
        rowCount: safeRows.length,
        rows: safeRows,
      };
    });

    // Commit in small batches (8 docs per commit) so payload stays well under Firestore's 10MB request limit
    const BATCH_LIMIT = 8;
    let savedCount = 0;

    for (let i = 0; i < sanitizedChunks.length; i += BATCH_LIMIT) {
      const slice = sanitizedChunks.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const item of slice) {
        const ref = doc(db, path, item.id);
        if (existingIds.has(item.id)) {
          batch.update(ref, {
            rowCount: item.rowCount,
            rows: item.rows,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(ref, {
            id: item.id,
            ngoId: item.ngoId,
            tableName: item.tableName,
            chunkIndex: item.chunkIndex,
            rowCount: item.rowCount,
            rows: item.rows,
            ownerId: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
      savedCount += slice.length;
    }

    // Prune obsolete chunks (e.g., deleted NGO or shrunk table chunk count)
    const obsoleteIds = Array.from(existingIds).filter((id) => !nextIds.has(id));
    for (let i = 0; i < obsoleteIds.length; i += 100) {
      const delSlice = obsoleteIds.slice(i, i + 100);
      const delBatch = writeBatch(db);
      for (const id of delSlice) {
        delBatch.delete(doc(db, path, id));
      }
      await delBatch.commit();
    }

    return savedCount;
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // logged by handleFirestoreError
    }
    return 0;
  }
}

