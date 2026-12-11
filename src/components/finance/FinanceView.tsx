import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Coins,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Landmark,
  Loader2,
  Plus,
  Receipt,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, fileToBase64 } from '../../lib/api';
import {
  getActiveDataOwnerId,
  purgeCachedFinanceRecords,
} from '../../lib/persistentDataStore';
import { saveGrantUcMetadataInFirestore } from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { UcPreviewModal } from './UcPreviewModal';
import { ExpenditureBulkImportModal } from './ExpenditureBulkImportModal';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { downloadExpenditureTemplate } from '../../utils/expenditureBulkExcel';
import {
  UC_CATEGORIES,
  classifyUcCategory,
  type UcCategoryKey,
} from '../../utils/ucExcelGenerator';
import type { GrantMetricsSummary } from '../../utils/dynamicEngine';
import type {
  AuthUser,
  FinancialTransaction,
  GrantConfig,
  Project,
  TransactionStatus,
  TransactionType,
} from '../../types/mis';

interface UcBudgetHeadItem {
  id?: string;
  name: string;
  ucCategory: UcCategoryKey;
  isCustom: boolean;
}

interface ExpenditureSchema {
  schemaVersion: string;
  generatedAt: string;
  grants: GrantConfig[];
  summary: GrantMetricsSummary;
  budgetHeads: string[];
  ucBudgetHeads?: UcBudgetHeadItem[];
  projects: { id: string; code: string; name: string }[];
  districts: { id: string; name: string }[];
  villages: { id: string; name: string; districtId: string; districtName: string; talukaName: string }[];
  approvers: { id: string; fullName: string; email?: string; role: string }[];
  paymentModes: string[];
  workflowStages: string[];
}

function getUcCategoryLabel(key?: string | null): string {
  if (!key) return '';
  const found = UC_CATEGORIES.find((c) => c.key === key);
  return found ? found.label : key;
}

function getEntryTypeMeta(type: TransactionType) {
  if (type === 'FUND_GRANT') {
    return {
      shortLabel: 'Grant',
      badge: 'GRANT',
      vendorLabel: 'Grant Agency / Donor',
      vendorPlaceholder: 'e.g. Tata Trusts / CSR Foundation',
      remarksLabel: 'Remarks / Grant Tranche Details',
      remarksPlaceholder: 'Sanction letter ref, tranche number, or bank credit note...',
      submitLabel: 'Submit Grant Entry',
      draftNotice: 'Grant entry saved as Draft in ledger.',
      submitNotice: 'Grant entry submitted to finance ledger.',
    };
  }
  if (type === 'INCOME') {
    return {
      shortLabel: 'Income',
      badge: 'INCOME',
      vendorLabel: 'Income Source / Donor',
      vendorPlaceholder: 'e.g. Bank Interest / Local Donation',
      remarksLabel: 'Remarks / Income Details',
      remarksPlaceholder: 'Interest credit period, donor receipt ref, or income note...',
      submitLabel: 'Submit Income Entry',
      draftNotice: 'Income entry saved as Draft in ledger.',
      submitNotice: 'Income entry submitted to finance ledger.',
    };
  }
  return {
    shortLabel: 'Expenditure',
    badge: 'EXPENDITURE',
    vendorLabel: 'Vendor / Payee',
    vendorPlaceholder: 'e.g. JalTest Labs',
    remarksLabel: 'Remarks / Utilization Justification',
    remarksPlaceholder: 'Invoice reference, milestone justification, or field audit note...',
    submitLabel: 'Submit Expenditure',
    draftNotice: 'Expenditure saved as Draft in ledger.',
    submitNotice: 'Expenditure submitted for finance approval workflow.',
  };
}

export const FinanceView: React.FC<{ user?: AuthUser }> = ({ user }) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'entry' | 'grants' | 'ledger'>('entry');
  const [ucModalOpen, setUcModalOpen] = useState(false);
  const [expBulkModalOpen, setExpBulkModalOpen] = useState(false);
  const [schema, setSchema] = useState<ExpenditureSchema | null>(null);
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | TransactionType>('ALL');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Explicit delete selection & confirmation modal state (Grant Master & Ledger)
  const [selectedGrantIds, setSelectedGrantIds] = useState<string[]>([]);
  const [selectedTxIds, setSelectedTxIds] = useState<string[]>([]);
  const [deleteLinkedTx, setDeleteLinkedTx] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    kind: 'grant' | 'grants_bulk' | 'tx' | 'tx_bulk';
    ids: string[];
    allMode?: boolean;
    title: string;
    description: string;
  } | null>(null);
  const [manageDeleteOpen, setManageDeleteOpen] = useState(false);

  // Auto-Default Finance Entry Form state (supports Expenditure, Grant, and Income + UC Budget Head)
  const [expForm, setExpForm] = useState({
    type: 'EXPENDITURE' as TransactionType,
    grantId: '',
    ucCategory: 'PROGRAM' as UcCategoryKey,
    budgetHead: '',
    projectId: '',
    villageId: '',
    voucherNumber: '',
    transactionDate: new Date().toISOString().slice(0, 10),
    amount: '',
    paymentMode: 'NEFT_RTGS',
    vendorOrDonor: '',
    approvedById: '',
    remarks: '',
  });
  const [receiptBase64, setReceiptBase64] = useState<string | null>(null);
  const [receiptName, setReceiptName] = useState<string | null>(null);

  // Inline UC Budget Head Creator state
  const [showNewHeadForm, setShowNewHeadForm] = useState(false);
  const [newHeadName, setNewHeadName] = useState('');
  const [newHeadUcCategory, setNewHeadUcCategory] = useState<UcCategoryKey>('PROGRAM');
  const [savingHead, setSavingHead] = useState(false);

  // Grant Master Config form state
  const [grantForm, setGrantForm] = useState({
    name: '',
    donorName: '',
    budgetHead: '',
    fundType: 'RESTRICTED' as 'RESTRICTED' | 'UNRESTRICTED',
    sanctionedAmount: '',
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    projectId: '',
    districtId: '',
    villageId: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, fRes, pRes] = await Promise.all([
        apiFetch<ExpenditureSchema>('/api/default-forms/expenditure'),
        apiFetch<{ transactions: FinancialTransaction[] }>(
          `/api/finance?projectId=${projectFilter}`
        ),
        apiFetch<{ projects: Project[] }>('/api/projects'),
      ]);
      setSchema(sRes);
      setTransactions(fRes.transactions);
      setProjects(pRes.projects);

      if (sRes.grants.length > 0 && !expForm.grantId && !expForm.projectId) {
        const g0 = sRes.grants[0];
        const matchedHead = (sRes.ucBudgetHeads ?? []).find(
          (h) => h.name.toLowerCase() === g0.budgetHead.toLowerCase()
        );
        setExpForm((prev) => ({
          ...prev,
          grantId: g0.id,
          budgetHead: g0.budgetHead,
          ucCategory: matchedHead?.ucCategory ?? classifyUcCategory(g0.budgetHead),
          projectId: g0.projectId,
          villageId: g0.villageId ?? '',
          approvedById: sRes.approvers[0]?.id ?? '',
        }));
      } else if (pRes.projects[0] && !expForm.projectId) {
        setExpForm((prev) => ({
          ...prev,
          projectId: pRes.projects[0].id,
          approvedById: prev.approvedById || sRes.approvers[0]?.id || '',
        }));
      }
      if (pRes.projects[0] && !grantForm.projectId) {
        setGrantForm((prev) => ({ ...prev, projectId: pRes.projects[0].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load finance & grants module');
    } finally {
      setLoading(false);
    }
  }, [expForm.grantId, expForm.projectId, grantForm.projectId, projectFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const selectedGrant = useMemo(
    () => schema?.grants.find((g) => g.id === expForm.grantId) ?? null,
    [schema, expForm.grantId]
  );

  const entryTypeMeta = useMemo(() => getEntryTypeMeta(expForm.type), [expForm.type]);

  function handleSelectGrant(grantId: string) {
    const g = schema?.grants.find((item) => item.id === grantId);
    const matchedHead = g
      ? (schema?.ucBudgetHeads ?? []).find(
          (h) => h.name.toLowerCase() === g.budgetHead.toLowerCase()
        )
      : undefined;
    setExpForm((prev) => ({
      ...prev,
      grantId,
      budgetHead: g ? g.budgetHead : prev.budgetHead,
      ucCategory: g ? (matchedHead?.ucCategory ?? classifyUcCategory(g.budgetHead)) : prev.ucCategory,
      projectId: g ? g.projectId : prev.projectId,
      villageId: g?.villageId ?? prev.villageId,
    }));
  }

  function handleBudgetHeadChange(value: string) {
    const matched = (schema?.ucBudgetHeads ?? []).find(
      (h) => h.name.toLowerCase() === value.trim().toLowerCase()
    );
    setExpForm((prev) => ({
      ...prev,
      budgetHead: value,
      ucCategory: matched ? matched.ucCategory : prev.ucCategory,
    }));
  }

  async function handleCreateUcBudgetHead() {
    const trimmed = newHeadName.trim();
    if (trimmed.length < 2) {
      setError('Please enter a Budget Head name (at least 2 characters).');
      return;
    }
    setSavingHead(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiFetch<{ id: string; name: string; ucCategory: UcCategoryKey }>(
        '/api/finance/budget-heads',
        {
          method: 'POST',
          body: JSON.stringify({
            name: trimmed,
            ucCategory: newHeadUcCategory,
          }),
        }
      );
      setExpForm((prev) => ({
        ...prev,
        budgetHead: created.name,
        ucCategory: created.ucCategory,
      }));
      setNewHeadName('');
      setShowNewHeadForm(false);
      setNotice(
        `UC Budget Head "${created.name}" created under ${getUcCategoryLabel(created.ucCategory)}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create UC Budget Head');
    } finally {
      setSavingHead(false);
    }
  }

  async function handleDeleteUcBudgetHead(head: UcBudgetHeadItem) {
    if (!head.id) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/finance/budget-heads/${head.id}`, { method: 'DELETE' });
      setNotice(`Removed custom UC Budget Head "${head.name}".`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove UC Budget Head');
    }
  }

  async function handleReceiptPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Bill / Receipt file must be under 2 MB.');
      e.target.value = '';
      return;
    }
    const b64 = await fileToBase64(file);
    setReceiptBase64(b64);
    setReceiptName(file.name);
    setError(null);
  }

  async function handleSubmitExpenditure(status: 'DRAFT' | 'SUBMITTED') {
    if (!expForm.projectId || !expForm.budgetHead.trim() || !(Number(expForm.amount) > 0)) {
      setError('Please select a Project, Budget Head, and enter a positive Amount.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/finance/expenditure', {
        method: 'POST',
        body: JSON.stringify({
          ...expForm,
          budgetHead: expForm.budgetHead.trim(),
          amount: Number(expForm.amount),
          receiptBase64,
          status,
        }),
      });
      setExpForm((prev) => ({
        ...prev,
        voucherNumber: '',
        amount: '',
        vendorOrDonor: '',
        remarks: '',
      }));
      setReceiptBase64(null);
      setReceiptName(null);
      setNotice(status === 'DRAFT' ? entryTypeMeta.draftNotice : entryTypeMeta.submitNotice);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record finance entry');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateGrant(e: React.FormEvent) {
    e.preventDefault();
    if (grantForm.periodEnd < grantForm.periodStart) {
      setError('Grant Period End must be on or after Period Start.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const createdGrant = await apiFetch<{ grant?: { id: string }; id?: string }>('/api/grants', {
        method: 'POST',
        body: JSON.stringify({
          ...grantForm,
          sanctionedAmount: Number(grantForm.sanctionedAmount),
          districtId: grantForm.districtId || null,
          villageId: grantForm.villageId || null,
        }),
      });
      try {
        await saveGrantUcMetadataInFirestore({
          id: createdGrant?.grant?.id || createdGrant?.id || `grt_${Date.now().toString(36)}`,
          ngoId: user?.organizationId || 'org_workspace',
          ngoName: user?.organizationName || 'Partner NGO',
          name: grantForm.name,
          donorName: grantForm.donorName,
          budgetHead: grantForm.budgetHead,
          fundType: grantForm.fundType,
          sanctionedAmount: Number(grantForm.sanctionedAmount) || 0,
          periodStart: grantForm.periodStart,
          periodEnd: grantForm.periodEnd,
          projectId: grantForm.projectId || 'general',
        });
      } catch {
        // Non-fatal if user is on local NGO staff session
      }
      setGrantForm({
        name: '',
        donorName: '',
        budgetHead: '',
        fundType: 'RESTRICTED',
        sanctionedAmount: '',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        projectId: projects[0]?.id ?? '',
        districtId: '',
        villageId: '',
      });
      setNotice('Grant configured! It now reflects immediately in the Auto-Default Expenditure Form.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to configure grant');
    } finally {
      setSaving(false);
    }
  }

  async function handleWorkflowUpdate(id: string, status: TransactionStatus) {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/finance/${id}/workflow`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(`Voucher status updated to ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update workflow status');
    }
  }

  const visibleTransactions = transactions.filter(
    (item) => typeFilter === 'ALL' || item.type === typeFilter
  );

  const visibleGrants = schema?.grants ?? [];
  const allVisibleGrantsSelected =
    visibleGrants.length > 0 && visibleGrants.every((g) => selectedGrantIds.includes(g.id));
  const allVisibleTxSelected =
    visibleTransactions.length > 0 &&
    visibleTransactions.every((tx) => selectedTxIds.includes(tx.id));

  function toggleGrantSelected(id: string) {
    setSelectedGrantIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function toggleAllVisibleGrants() {
    if (allVisibleGrantsSelected) {
      setSelectedGrantIds([]);
    } else {
      setSelectedGrantIds(visibleGrants.map((g) => g.id));
    }
  }

  function toggleTxSelected(id: string) {
    setSelectedTxIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function toggleAllVisibleTransactions() {
    if (allVisibleTxSelected) {
      setSelectedTxIds([]);
    } else {
      setSelectedTxIds(visibleTransactions.map((tx) => tx.id));
    }
  }

  function openSingleGrantDelete(grant: GrantConfig) {
    setDeleteLinkedTx(false);
    setDeleteConfirm({
      kind: 'grant',
      ids: [grant.id],
      title: `Delete Grant "${grant.name}"?`,
      description: `This permanently deletes "${grant.name}" (${grant.donorName}) from Grant Master.`,
    });
  }

  function openBulkGrantsDelete(ids: string[], allMode = false) {
    if (ids.length === 0) return;
    setDeleteLinkedTx(false);
    setDeleteConfirm({
      kind: 'grants_bulk',
      ids,
      allMode,
      title: allMode ? `Delete All ${ids.length} Grant(s)?` : `Delete ${ids.length} Selected Grant(s)?`,
      description: `This permanently removes ${ids.length} grant configuration(s) from Grant Master.`,
    });
  }

  function openSingleTxDelete(tx: FinancialTransaction) {
    const label = tx.voucherNumber || tx.budgetHead || tx.category || tx.id;
    setDeleteLinkedTx(false);
    setDeleteConfirm({
      kind: 'tx',
      ids: [tx.id],
      title: `Delete Ledger Entry "${label}"?`,
      description: `This permanently deletes the ₹${tx.amount.toLocaleString('en-IN')} ${tx.type.replaceAll('_', ' ').toLowerCase()} entry from your ledger and UC reports.`,
    });
  }

  function openBulkTxDelete(ids: string[], allMode = false) {
    if (ids.length === 0) return;
    setDeleteLinkedTx(false);
    setDeleteConfirm({
      kind: 'tx_bulk',
      ids,
      allMode,
      title: allMode
        ? `Delete All ${ids.length} Shown Ledger Entries?`
        : `Delete ${ids.length} Selected Ledger Entries?`,
      description: `This permanently deletes ${ids.length} uploaded/recorded finance entr${ids.length === 1 ? 'y' : 'ies'} from the ledger and UC reports.`,
    });
  }

  async function executeConfirmedDelete() {
    if (!deleteConfirm) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    const ownerId = getActiveDataOwnerId(user);
    try {
      if (deleteConfirm.kind === 'grant') {
        const grantId = deleteConfirm.ids[0];
        let deletedTxIds: string[] = [];
        try {
          const res = await apiFetch<{ ok: boolean; id: string; deletedTxIds?: string[] }>(
            `/api/grants/${grantId}?deleteLinkedTransactions=${deleteLinkedTx ? 'true' : 'false'}`,
            { method: 'DELETE' }
          );
          deletedTxIds = res.deletedTxIds ?? [];
        } catch (err) {
          // If the grant only existed in local cache (already gone on server), still purge it locally
          const msg = err instanceof Error ? err.message : '';
          if (!msg.toLowerCase().includes('not found')) throw err;
        }
        await purgeCachedFinanceRecords(ownerId, {
          grantIds: [grantId],
          transactionIds: deletedTxIds,
        }).catch(() => {});
        setSelectedGrantIds((prev) => prev.filter((id) => id !== grantId));
        if (expForm.grantId === grantId) {
          setExpForm((prev) => ({ ...prev, grantId: '' }));
        }
        setNotice(
          deletedTxIds.length > 0
            ? `Grant and ${deletedTxIds.length} linked ledger entry(s) permanently deleted.`
            : 'Grant permanently deleted.'
        );
      } else if (deleteConfirm.kind === 'grants_bulk') {
        let serverDeletedGrants = 0;
        const allDeletedGrantIds = new Set<string>(deleteConfirm.ids);
        const allDeletedTxIds = new Set<string>();
        if (deleteConfirm.allMode) {
          const res = await apiFetch<{
            ok: boolean;
            deletedCount: number;
            deletedGrantIds: string[];
            deletedTxIds?: string[];
          }>('/api/grants/bulk-delete', {
            method: 'POST',
            body: JSON.stringify({
              deleteAll: true,
              deleteLinkedTransactions: deleteLinkedTx,
            }),
          });
          serverDeletedGrants = res.deletedCount ?? 0;
          for (const gid of res.deletedGrantIds ?? []) allDeletedGrantIds.add(gid);
          for (const txId of res.deletedTxIds ?? []) allDeletedTxIds.add(txId);
        } else {
          const batchSize = 500;
          for (let i = 0; i < deleteConfirm.ids.length; i += batchSize) {
            const chunk = deleteConfirm.ids.slice(i, i + batchSize);
            const res = await apiFetch<{
              ok: boolean;
              deletedCount: number;
              deletedGrantIds: string[];
              deletedTxIds?: string[];
            }>('/api/grants/bulk-delete', {
              method: 'POST',
              body: JSON.stringify({
                ids: chunk,
                deleteLinkedTransactions: deleteLinkedTx,
              }),
            });
            serverDeletedGrants += res.deletedCount ?? 0;
            for (const gid of res.deletedGrantIds ?? []) allDeletedGrantIds.add(gid);
            for (const txId of res.deletedTxIds ?? []) allDeletedTxIds.add(txId);
          }
        }
        await purgeCachedFinanceRecords(ownerId, {
          grantIds: Array.from(allDeletedGrantIds),
          transactionIds: Array.from(allDeletedTxIds),
          deleteAllGrants: Boolean(deleteConfirm.allMode),
          deleteAllTransactions: Boolean(deleteConfirm.allMode && deleteLinkedTx),
        }).catch(() => {});
        setSelectedGrantIds([]);
        if (deleteConfirm.ids.includes(expForm.grantId)) {
          setExpForm((prev) => ({ ...prev, grantId: '' }));
        }
        const effectiveDeletedGrants = Math.max(serverDeletedGrants, deleteConfirm.ids.length);
        setNotice(
          allDeletedTxIds.size > 0
            ? `Deleted ${effectiveDeletedGrants} grant(s) and ${allDeletedTxIds.size} linked ledger entry(s).`
            : `Deleted ${effectiveDeletedGrants} grant(s) permanently.`
        );
      } else if (deleteConfirm.kind === 'tx') {
        const txId = deleteConfirm.ids[0];
        try {
          await apiFetch(`/api/finance/${txId}`, { method: 'DELETE' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (!msg.toLowerCase().includes('not found')) throw err;
        }
        await purgeCachedFinanceRecords(ownerId, { transactionIds: [txId] }).catch(() => {});
        setSelectedTxIds((prev) => prev.filter((id) => id !== txId));
        setNotice('Ledger entry permanently deleted.');
      } else if (deleteConfirm.kind === 'tx_bulk') {
        let serverDeleted = 0;
        const allDeletedIds = new Set<string>(deleteConfirm.ids);
        const isUnfilteredAll =
          Boolean(deleteConfirm.allMode) &&
          typeFilter === 'ALL' &&
          (projectFilter === 'ALL' || deleteConfirm.ids.length === transactions.length);

        if (isUnfilteredAll) {
          const res = await apiFetch<{
            ok: boolean;
            deletedCount: number;
            deletedIds: string[];
          }>('/api/finance/bulk-delete', {
            method: 'POST',
            body: JSON.stringify({
              deleteAll: true,
              projectId: projectFilter,
            }),
          });
          serverDeleted = res.deletedCount ?? 0;
          for (const txId of res.deletedIds ?? []) allDeletedIds.add(txId);
        } else {
          const batchSize = 500;
          for (let i = 0; i < deleteConfirm.ids.length; i += batchSize) {
            const chunk = deleteConfirm.ids.slice(i, i + batchSize);
            const res = await apiFetch<{
              ok: boolean;
              deletedCount: number;
              deletedIds: string[];
            }>('/api/finance/bulk-delete', {
              method: 'POST',
              body: JSON.stringify({ ids: chunk }),
            });
            serverDeleted += res.deletedCount ?? 0;
            for (const txId of res.deletedIds ?? []) allDeletedIds.add(txId);
          }
        }
        await purgeCachedFinanceRecords(ownerId, {
          transactionIds: Array.from(allDeletedIds),
          deleteAllTransactions: isUnfilteredAll && projectFilter === 'ALL',
        }).catch(() => {});
        setSelectedTxIds([]);
        const effectiveDeleted = Math.max(serverDeleted, deleteConfirm.ids.length);
        setNotice(
          `Deleted ${effectiveDeleted} ledger entr${effectiveDeleted === 1 ? 'y' : 'ies'} permanently.`
        );
      }
      setDeleteConfirm(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete selected finance records.');
    } finally {
      setDeleting(false);
    }
  }

  function handleExportExcel() {
    const rows = visibleTransactions.map((item) => ({
      Date: formatDateDDMMYYYY(item.transactionDate),
      'Entry Type':
        item.type === 'FUND_GRANT' ? 'GRANT' : item.type === 'INCOME' ? 'INCOME' : 'EXPENDITURE',
      Grant: item.grantName ?? item.vendorOrDonor ?? 'Direct',
      'UC Budget Head Category': getUcCategoryLabel(item.ucCategory),
      'Budget Head': item.budgetHead ?? item.category,
      'Fund Type': item.fundType ?? 'RESTRICTED',
      Project: item.projectName ?? '',
      Village: item.villageName ?? '',
      Voucher: item.voucherNumber ?? '',
      'Payment Mode': item.paymentMode ?? '',
      Status: item.status,
      'Amount (INR)': item.amount,
      'Approved By': item.approvedByName ?? '',
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Finance Ledger');
    XLSX.writeFile(wb, `impactmis-finance-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const summary = schema?.summary;

  const expenditureTemplateContext = useMemo(
    () => ({
      projects: schema?.projects ?? projects.map((p) => ({ code: p.code, name: p.name })),
      grants: (schema?.grants ?? []).map((g) => ({
        name: g.name,
        donorName: g.donorName,
        budgetHead: g.budgetHead,
      })),
      districts: schema?.districts ?? [],
      villages: schema?.villages ?? [],
      approvers: schema?.approvers ?? [],
      budgetHeads: schema?.budgetHeads ?? [],
      ucBudgetHeads: (schema?.ucBudgetHeads ?? []).map((h) => ({
        name: h.name,
        ucCategory: h.ucCategory,
      })),
    }),
    [schema, projects]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('finance.title')}</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">{t('finance.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setUcModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/70 bg-emerald-800 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap transition-colors"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-300" />
            {t('finance.downloadUc', 'Download UC')}
          </button>
          <button
            type="button"
            disabled={visibleTransactions.length === 0}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            {t('common.exportExcel')}
          </button>
        </div>
      </div>

      {/* Live Auto-Computed Financial KPI Strip */}
      {summary && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Total Sanctioned Grants</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-950">
              ₹{summary.totalSanctioned.toLocaleString('en-IN')}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {schema?.grants.length ?? 0} active grant allocations
            </div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Utilized &amp; Burn Rate</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-emerald-950">
                ₹{summary.totalUtilized.toLocaleString('en-IN')}
              </span>
              <span className="text-xs font-bold tabular-nums text-emerald-700">
                {summary.overallBurnRatePct}% burn
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-emerald-100 overflow-hidden">
              <div
                className="h-full bg-emerald-600"
                style={{ width: `${Math.min(100, summary.overallBurnRatePct)}%` }}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Available Grant Balance</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">
              ₹{summary.totalBalance.toLocaleString('en-IN')}
            </div>
            <div className="mt-1 text-xs text-slate-500">Remaining across active grants</div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Restricted vs Unrestricted</div>
            <div className="mt-1.5 space-y-1 text-xs tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Restricted</span>
                <span className="font-bold text-emerald-950">
                  ₹{summary.restrictedSanctioned.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Unrestricted</span>
                <span className="font-bold text-emerald-700">
                  ₹{summary.unrestrictedSanctioned.toLocaleString('en-IN')}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sub-Tabs & 3-in-1 Excel Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-emerald-100/70 p-1 w-fit">
          <button
            type="button"
            onClick={() => setSubTab('entry')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'entry'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-emerald-900 hover:bg-white/70'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t('finance.tabEntry')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('grants')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'grants'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-emerald-900 hover:bg-white/70'
            }`}
          >
            <Landmark className="h-3.5 w-3.5" />
            {t('finance.tabGrants')} ({schema?.grants.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('ledger')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'ledger'
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'text-emerald-900 hover:bg-white/70'
            }`}
          >
            <Receipt className="h-3.5 w-3.5" />
            {t('finance.tabLedger')} ({transactions.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadExpenditureTemplate(expenditureTemplateContext)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-emerald-700" />
            3-in-1 Excel Template (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => setExpBulkModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 whitespace-nowrap transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            Upload Excel Data
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={() => setManageDeleteOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50 whitespace-nowrap transition-colors cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete Data
          </button>
        </div>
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
        <div className="text-sm text-slate-500">Loading Finance &amp; Grants schema...</div>
      ) : subTab === 'entry' ? (
        /* AUTO-GENERATED FINANCE ENTRY DEFAULT FORM (INCOME, GRANT & EXPENDITURE + UC BUDGET HEADS) */
        <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-5">
          <div className="border-b border-emerald-50 pb-4">
            <h2 className="text-base font-bold text-emerald-950">
              Finance Entry Default Form — Income, Grant &amp; Expenditure (Auto-Generated from Grants Master)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Record Income, Grant receipts, or Expenditure vouchers with UC-aligned Budget Heads, or use the 3-in-1 Excel Template above to bulk upload Grants, Entries, and Approvals together.
            </p>
          </div>

          {/* Entry Type Selector: Income, Grant, Expenditure */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">
              Entry Type (Income / Grant / Expenditure) *
            </span>
            <div
              role="radiogroup"
              aria-label="Finance Entry Type"
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
            >
              {(
                [
                  {
                    value: 'INCOME' as TransactionType,
                    title: 'Income',
                    subtitle: 'Bank interest, local donation, or other inflow',
                    icon: Coins,
                    activeClass: 'border-sky-600 bg-sky-50 text-sky-950 ring-1 ring-sky-600',
                    iconClass: 'text-sky-700',
                  },
                  {
                    value: 'FUND_GRANT' as TransactionType,
                    title: 'Grant',
                    subtitle: 'Donor grant tranche or sanctioned fund receipt',
                    icon: ArrowDownLeft,
                    activeClass: 'border-emerald-700 bg-emerald-50 text-emerald-950 ring-1 ring-emerald-700',
                    iconClass: 'text-emerald-700',
                  },
                  {
                    value: 'EXPENDITURE' as TransactionType,
                    title: 'Expenditure',
                    subtitle: 'Program, salary, CAPEX, travel, or admin voucher',
                    icon: ArrowUpRight,
                    activeClass: 'border-amber-600 bg-amber-50 text-amber-950 ring-1 ring-amber-600',
                    iconClass: 'text-amber-700',
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = expForm.type === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setExpForm((prev) => ({ ...prev, type: opt.value }))}
                    className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all cursor-pointer ${
                      active
                        ? opt.activeClass
                        : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50/30'
                    }`}
                  >
                    <Icon
                      className={`mt-0.5 h-4 w-4 shrink-0 ${active ? opt.iconClass : 'text-slate-400'}`}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-bold leading-tight">{opt.title}</div>
                      <div className="text-[11px] opacity-80 mt-0.5 leading-snug">{opt.subtitle}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1">
              <div className="flex min-h-[24px] items-center">
                <label htmlFor="exp-grant" className="text-xs font-semibold text-slate-700">
                  Grant &amp; Donor {expForm.type === 'INCOME' ? '(Optional)' : '*'}
                </label>
              </div>
              <select
                id="exp-grant"
                value={expForm.grantId}
                onChange={(e) => handleSelectGrant(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
              >
                <option value="">
                  {expForm.type === 'INCOME'
                    ? 'General / Unrestricted Income'
                    : expForm.type === 'FUND_GRANT'
                    ? 'Direct / General Grant Receipt'
                    : 'Direct / Unmapped Project Expense'}
                </option>
                {(schema?.grants ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.donorName} · {g.fundType} · Bal: ₹
                    {g.balanceAmount.toLocaleString('en-IN')})
                  </option>
                ))}
              </select>
            </div>

            {/* Dedicated UC Budget Head Column with Create UC Head option */}
            <div className="space-y-1">
              <div className="flex min-h-[24px] items-center justify-between gap-2">
                <label htmlFor="exp-uc-category" className="text-xs font-semibold text-slate-700">
                  UC Budget Head (As per UC) *
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setNewHeadUcCategory(expForm.ucCategory);
                    setShowNewHeadForm((v) => !v);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 transition-colors cursor-pointer"
                >
                  <FolderPlus className="h-3 w-3" />
                  {showNewHeadForm ? 'Close' : '+ Create UC Head'}
                </button>
              </div>
              <select
                id="exp-uc-category"
                value={expForm.ucCategory}
                onChange={(e) =>
                  setExpForm({ ...expForm, ucCategory: e.target.value as UcCategoryKey })
                }
                className="w-full min-h-[44px] rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
              >
                {UC_CATEGORIES.map((cat) => (
                  <option key={cat.key} value={cat.key}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <div className="flex min-h-[24px] items-center">
                <label htmlFor="exp-head" className="text-xs font-semibold text-slate-700">
                  Budget Head / Line Item *
                </label>
              </div>
              <input
                id="exp-head"
                list="budget-heads-list"
                required
                value={expForm.budgetHead}
                onChange={(e) => handleBudgetHeadChange(e.target.value)}
                placeholder="e.g. Civil Works & Pipelines"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Inline Create UC-Aligned Budget Head Panel */}
          {showNewHeadForm && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                  <FolderPlus className="h-4 w-4 text-emerald-700" />
                  Create New Budget Head (Mapped to Utilization Certificate Line)
                </div>
                <button
                  type="button"
                  aria-label="Close create UC budget head panel"
                  onClick={() => setShowNewHeadForm(false)}
                  className="rounded-md p-1 text-slate-500 hover:bg-emerald-100 hover:text-emerald-900 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="space-y-1">
                  <label htmlFor="new-uc-cat" className="text-[11px] font-semibold text-slate-700">
                    UC Category *
                  </label>
                  <select
                    id="new-uc-cat"
                    value={newHeadUcCategory}
                    onChange={(e) => setNewHeadUcCategory(e.target.value as UcCategoryKey)}
                    className="w-full min-h-[40px] rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
                  >
                    {UC_CATEGORIES.map((cat) => (
                      <option key={cat.key} value={cat.key}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="new-uc-head-name" className="text-[11px] font-semibold text-slate-700">
                    New Budget Head Name *
                  </label>
                  <input
                    id="new-uc-head-name"
                    value={newHeadName}
                    onChange={(e) => setNewHeadName(e.target.value)}
                    placeholder="e.g. Solar Pump Civil Works"
                    className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                </div>

                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    disabled={savingHead}
                    onClick={() => void handleCreateUcBudgetHead()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {savingHead ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    Save UC Head
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowNewHeadForm(false)}
                    className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>

              {(schema?.ucBudgetHeads ?? []).some((h) => h.isCustom) && (
                <div className="pt-2 border-t border-emerald-200/70 space-y-1.5">
                  <div className="text-[11px] font-semibold text-emerald-900">
                    Saved Custom UC Budget Heads (click to apply):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(schema?.ucBudgetHeads ?? [])
                      .filter((h) => h.isCustom)
                      .map((h) => (
                        <div
                          key={h.id ?? h.name}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-[11px]"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpForm((prev) => ({
                                ...prev,
                                budgetHead: h.name,
                                ucCategory: h.ucCategory,
                              }))
                            }
                            className="font-semibold text-emerald-950 hover:text-emerald-700 cursor-pointer"
                          >
                            {h.name}
                          </button>
                          <span className="text-slate-400">·</span>
                          <span className="text-emerald-700 font-medium">
                            {UC_CATEGORIES.find((c) => c.key === h.ucCategory)?.code ?? h.ucCategory}
                          </span>
                          {h.id && (
                            <button
                              type="button"
                              aria-label={`Delete custom UC budget head ${h.name}`}
                              onClick={() => void handleDeleteUcBudgetHead(h)}
                              className="text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Live Selected Grant Utilization Bar */}
          {selectedGrant && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-emerald-950">
                  {selectedGrant.name} · {selectedGrant.fundType}
                </span>
                <span className="tabular-nums font-semibold text-emerald-800">
                  Utilized ₹{selectedGrant.utilizedAmount.toLocaleString('en-IN')} / ₹
                  {selectedGrant.sanctionedAmount.toLocaleString('en-IN')} (
                  {selectedGrant.burnRatePct}% burn)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-emerald-100 overflow-hidden">
                <div
                  className={`h-full ${
                    selectedGrant.burnRatePct >= 90 ? 'bg-amber-500' : 'bg-emerald-600'
                  }`}
                  style={{ width: `${Math.min(100, selectedGrant.burnRatePct)}%` }}
                />
              </div>
              <div className="flex flex-wrap justify-between text-[11px] text-slate-600 tabular-nums">
                <span>Balance: ₹{selectedGrant.balanceAmount.toLocaleString('en-IN')}</span>
                <span>
                  Grant Period: {formatDateDDMMYYYY(selectedGrant.periodStart)} → {formatDateDDMMYYYY(selectedGrant.periodEnd)}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="exp-project" className="text-xs font-semibold text-slate-700">
                Project *
              </label>
              <select
                id="exp-project"
                required
                value={expForm.projectId}
                onChange={(e) => setExpForm({ ...expForm, projectId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Project *</option>
                {(schema?.projects ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-village" className="text-xs font-semibold text-slate-700">
                Allocated Village
              </label>
              <select
                id="exp-village"
                value={expForm.villageId}
                onChange={(e) => setExpForm({ ...expForm, villageId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Organization / Multi-Village</option>
                {(schema?.villages ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.districtName})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-voucher" className="text-xs font-semibold text-slate-700">
                Voucher No. *
              </label>
              <input
                id="exp-voucher"
                required
                placeholder="e.g. VCH-2026-205"
                value={expForm.voucherNumber}
                onChange={(e) => setExpForm({ ...expForm, voucherNumber: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-date" className="text-xs font-semibold text-slate-700">
                Date *
              </label>
              <DateInputDDMMYYYY
                id="exp-date"
                required
                aria-label="Expenditure Date"
                value={expForm.transactionDate}
                onChange={(iso) => setExpForm({ ...expForm, transactionDate: iso })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-amount" className="text-xs font-semibold text-slate-700">
                Amount (INR) *
              </label>
              <input
                id="exp-amount"
                type="number"
                min="1"
                step="0.01"
                required
                placeholder="e.g. 45000"
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-mode" className="text-xs font-semibold text-slate-700">
                Payment Mode *
              </label>
              <select
                id="exp-mode"
                value={expForm.paymentMode}
                onChange={(e) => setExpForm({ ...expForm, paymentMode: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {(schema?.paymentModes ?? ['NEFT_RTGS', 'PFMS', 'UPI', 'CHEQUE', 'CASH']).map(
                  (m) => (
                    <option key={m} value={m}>
                      {m.replaceAll('_', ' / ')}
                    </option>
                  )
                )}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-vendor" className="text-xs font-semibold text-slate-700">
                {entryTypeMeta.vendorLabel}
              </label>
              <input
                id="exp-vendor"
                placeholder={entryTypeMeta.vendorPlaceholder}
                value={expForm.vendorOrDonor}
                onChange={(e) => setExpForm({ ...expForm, vendorOrDonor: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-approver" className="text-xs font-semibold text-slate-700">
                Approved By
              </label>
              <select
                id="exp-approver"
                value={expForm.approvedById}
                onChange={(e) => setExpForm({ ...expForm, approvedById: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Pending Approval</option>
                {(schema?.approvers ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.fullName} ({a.role.replaceAll('_', ' ')})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="exp-remarks" className="text-xs font-semibold text-slate-700">
                {entryTypeMeta.remarksLabel}
              </label>
              <input
                id="exp-remarks"
                placeholder={entryTypeMeta.remarksPlaceholder}
                value={expForm.remarks}
                onChange={(e) => setExpForm({ ...expForm, remarks: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-xs font-semibold text-slate-700">
                Bill / Receipt Upload (PDF/JPG/PNG)
              </span>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 transition-colors">
                <Upload className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                <span className="truncate">{receiptName ?? 'Attach Bill / Receipt'}</span>
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleReceiptPick}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-emerald-50 pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmitExpenditure('DRAFT')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              Save as Draft
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmitExpenditure('SUBMITTED')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {entryTypeMeta.submitLabel}
            </button>
          </div>
        </div>
      ) : subTab === 'grants' ? (
        /* GRANT MASTER CONFIG */
        <div className="space-y-5">
          <form
            onSubmit={handleCreateGrant}
            className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-4"
          >
            <div className="text-sm font-bold text-emerald-950">
              Configure New Grant (Auto-Updates Expenditure Default Form)
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <input
                required
                placeholder="Grant Name *"
                value={grantForm.name}
                onChange={(e) => setGrantForm({ ...grantForm, name: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="Donor Name *"
                value={grantForm.donorName}
                onChange={(e) => setGrantForm({ ...grantForm, donorName: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                required
                list="budget-heads-list"
                placeholder="Budget Head *"
                value={grantForm.budgetHead}
                onChange={(e) => setGrantForm({ ...grantForm, budgetHead: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                aria-label="Fund restriction type"
                value={grantForm.fundType}
                onChange={(e) =>
                  setGrantForm({
                    ...grantForm,
                    fundType: e.target.value as 'RESTRICTED' | 'UNRESTRICTED',
                  })
                }
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="RESTRICTED">Restricted Fund</option>
                <option value="UNRESTRICTED">Unrestricted Fund</option>
              </select>
              <input
                required
                type="number"
                min="1"
                placeholder="Sanctioned Amount (INR) *"
                value={grantForm.sanctionedAmount}
                onChange={(e) => setGrantForm({ ...grantForm, sanctionedAmount: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
              <select
                required
                aria-label="Mapped Project"
                value={grantForm.projectId}
                onChange={(e) => setGrantForm({ ...grantForm, projectId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Mapped Project *</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Allocated District"
                value={grantForm.districtId}
                onChange={(e) => setGrantForm({ ...grantForm, districtId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Districts</option>
                {(schema?.districts ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Allocated Village"
                value={grantForm.villageId}
                onChange={(e) => setGrantForm({ ...grantForm, villageId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Villages</option>
                {(schema?.villages ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <DateInputDDMMYYYY
                aria-label="Grant Period Start"
                placeholder="Start (DD/MM/YYYY)"
                value={grantForm.periodStart}
                onChange={(iso) => setGrantForm({ ...grantForm, periodStart: iso })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <DateInputDDMMYYYY
                aria-label="Grant Period End"
                placeholder="End (DD/MM/YYYY)"
                min={grantForm.periodStart || undefined}
                value={grantForm.periodEnd}
                onChange={(iso) => setGrantForm({ ...grantForm, periodEnd: iso })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <div className="md:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  Save Grant Allocation
                </button>
              </div>
            </div>
          </form>

          {visibleGrants.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-100 bg-white px-4 py-3 shadow-xs">
              <div className="text-xs font-medium text-slate-600">
                {selectedGrantIds.length > 0
                  ? `${selectedGrantIds.length} of ${visibleGrants.length} grant(s) selected`
                  : `${visibleGrants.length} configured grant(s)`}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedGrantIds.length > 0 && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => openBulkGrantsDelete(selectedGrantIds, false)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Selected ({selectedGrantIds.length})
                  </button>
                )}
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() =>
                    openBulkGrantsDelete(
                      visibleGrants.map((g) => g.id),
                      true
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete All Grants
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs text-emerald-900">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all grants"
                      checked={allVisibleGrantsSelected}
                      onChange={toggleAllVisibleGrants}
                      className="h-4 w-4 rounded border-emerald-300 text-emerald-700 focus:ring-emerald-600"
                    />
                  </th>
                  <th className="px-4 py-3 font-semibold">Grant &amp; Donor</th>
                  <th className="px-4 py-3 font-semibold">Budget Head · Fund</th>
                  <th className="px-4 py-3 font-semibold">Project / Area</th>
                  <th className="px-4 py-3 font-semibold text-right">Sanctioned</th>
                  <th className="px-4 py-3 font-semibold text-right">Utilized</th>
                  <th className="px-4 py-3 font-semibold text-right">Balance</th>
                  <th className="px-4 py-3 font-semibold text-right">Burn %</th>
                  <th className="sticky right-0 bg-emerald-50 px-4 py-3 font-semibold text-right border-l border-emerald-100">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleGrants.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                      No grants configured yet. Add one above or upload via 3-in-1 Excel Template.
                    </td>
                  </tr>
                ) : (
                  visibleGrants.map((g) => (
                    <tr key={g.id} className="hover:bg-emerald-50/30">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select grant ${g.name}`}
                          checked={selectedGrantIds.includes(g.id)}
                          onChange={() => toggleGrantSelected(g.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-emerald-950">{g.name}</div>
                        <div className="text-xs text-slate-500">
                          {g.donorName} · {formatDateDDMMYYYY(g.periodStart)} → {formatDateDDMMYYYY(g.periodEnd)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-medium text-slate-800">{g.budgetHead}</div>
                        <div className="text-emerald-700 font-semibold">{g.fundType}</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{g.projectName}</div>
                        <div>{g.villageName || g.districtName || 'Org-wide'}</div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">
                        ₹{g.sanctionedAmount.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                        ₹{g.utilizedAmount.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold text-emerald-800">
                        ₹{g.balanceAmount.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-emerald-950">
                        {g.burnRatePct}%
                      </td>
                      <td className="sticky right-0 bg-white px-4 py-3 text-right border-l border-slate-100">
                        <button
                          type="button"
                          disabled={deleting}
                          aria-label={`Delete grant ${g.name}`}
                          onClick={() => openSingleGrantDelete(g)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* LEDGER & APPROVAL WORKFLOW (DRAFT -> SUBMITTED -> APPROVED -> PAID) */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter finance by project"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
              >
                <option value="ALL">All Projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter finance by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'ALL' | TransactionType)}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
              >
                <option value="ALL">All Entry Types</option>
                <option value="EXPENDITURE">Expenditures</option>
                <option value="FUND_GRANT">Fund Grants</option>
                <option value="INCOME">Income</option>
              </select>
            </div>

            {visibleTransactions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {selectedTxIds.length > 0 && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => openBulkTxDelete(selectedTxIds, false)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Selected ({selectedTxIds.length})
                  </button>
                )}
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() =>
                    openBulkTxDelete(
                      visibleTransactions.map((tx) => tx.id),
                      true
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete All Shown ({visibleTransactions.length})
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs text-emerald-900">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all visible ledger entries"
                      checked={allVisibleTxSelected}
                      onChange={toggleAllVisibleTransactions}
                      className="h-4 w-4 rounded border-emerald-300 text-emerald-700 focus:ring-emerald-600"
                    />
                  </th>
                  <th className="px-4 py-3 font-semibold">Date &amp; Voucher</th>
                  <th className="px-4 py-3 font-semibold">Grant &amp; Budget Head</th>
                  <th className="px-4 py-3 font-semibold">Project / Village</th>
                  <th className="px-4 py-3 font-semibold">Mode &amp; Bill</th>
                  <th className="px-4 py-3 font-semibold">Workflow Stage</th>
                  <th className="px-4 py-3 font-semibold text-right">Amount (INR)</th>
                  <th className="sticky right-0 bg-emerald-50 px-4 py-3 font-semibold text-right border-l border-emerald-100">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-500">
                      No ledger entries found for the selected filter.
                    </td>
                  </tr>
                ) : (
                  visibleTransactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-emerald-50/30">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select entry ${tx.voucherNumber || tx.budgetHead || tx.category}`}
                          checked={selectedTxIds.includes(tx.id)}
                          onChange={() => toggleTxSelected(tx.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="tabular-nums text-xs font-medium text-slate-900">
                          {formatDateDDMMYYYY(tx.transactionDate)}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {tx.voucherNumber || '—'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              tx.type === 'INCOME'
                                ? 'bg-sky-100 text-sky-800'
                                : tx.type === 'FUND_GRANT'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {tx.type === 'FUND_GRANT'
                              ? 'GRANT'
                              : tx.type === 'INCOME'
                              ? 'INCOME'
                              : 'EXPENDITURE'}
                          </span>
                          <span className="font-semibold text-emerald-950">
                            {tx.grantName || tx.vendorOrDonor || tx.type.replaceAll('_', ' ')}
                          </span>
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          {tx.budgetHead || tx.category} · {tx.fundType || 'RESTRICTED'}
                        </div>
                        {tx.ucCategory && (
                          <div className="text-[11px] font-medium text-emerald-700 mt-0.5">
                            UC: {getUcCategoryLabel(tx.ucCategory)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>{tx.projectName}</div>
                        <div className="text-slate-500">{tx.villageName || 'Org-wide'}</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{tx.paymentMode ? tx.paymentMode.replaceAll('_', '/') : '—'}</div>
                        {tx.receiptUrl && (
                          <a
                            href={tx.receiptUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                          >
                            Receipt <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Workflow status for ${tx.voucherNumber || tx.category}`}
                            value={
                              ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED'].includes(
                                tx.status
                              )
                                ? tx.status
                                : 'APPROVED'
                            }
                            onChange={(e) =>
                              void handleWorkflowUpdate(tx.id, e.target.value as TransactionStatus)
                            }
                            className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-950"
                          >
                            <option value="DRAFT">DRAFT</option>
                            <option value="SUBMITTED">SUBMITTED</option>
                            <option value="APPROVED">APPROVED</option>
                            <option value="PAID">PAID</option>
                            <option value="REJECTED">REJECTED</option>
                          </select>
                        </div>
                      </td>
                      <td
                        className={`px-4 py-3 text-right tabular-nums font-semibold ${
                          tx.type === 'EXPENDITURE' ? 'text-slate-900' : 'text-emerald-700'
                        }`}
                      >
                        {tx.type === 'EXPENDITURE' ? '-' : '+'}₹{tx.amount.toLocaleString('en-IN')}
                      </td>
                      <td className="sticky right-0 bg-white px-4 py-3 text-right border-l border-slate-100">
                        <button
                          type="button"
                          disabled={deleting}
                          aria-label={`Delete entry ${tx.voucherNumber || tx.budgetHead || tx.category}`}
                          onClick={() => openSingleTxDelete(tx)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <datalist id="budget-heads-list">
        {(schema?.ucBudgetHeads ?? []).map((h) => (
          <option key={h.name} value={h.name}>
            {getUcCategoryLabel(h.ucCategory)}
          </option>
        ))}
      </datalist>

      <UcPreviewModal
        open={ucModalOpen}
        onClose={() => setUcModalOpen(false)}
        user={user}
        grants={schema?.grants ?? []}
        transactions={transactions}
        initialGrantId={expForm.grantId || undefined}
      />

      <ExpenditureBulkImportModal
        open={expBulkModalOpen}
        context={expenditureTemplateContext}
        onClose={() => setExpBulkModalOpen(false)}
        onImported={(summaryMessage) => {
          setNotice(summaryMessage);
          void loadAll();
        }}
      />

      {manageDeleteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manage-finance-delete-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-red-200 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="rounded-xl bg-red-50 p-2.5 text-red-600 shrink-0">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h2
                    id="manage-finance-delete-title"
                    className="text-base font-bold text-slate-900"
                  >
                    Delete Uploaded Finance Data
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Remove uploaded or recorded Grants and Expenditure/Ledger entries individually or in bulk.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close delete data dialog"
                onClick={() => setManageDeleteOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-slate-900">
                    Ledger &amp; Expenditure Entries ({transactions.length})
                  </div>
                  <div className="text-xs text-slate-500">
                    All uploaded Income, Grant receipts, and Expenditure vouchers
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setManageDeleteOpen(false);
                      setSubTab('ledger');
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Select Rows
                  </button>
                  <button
                    type="button"
                    disabled={transactions.length === 0 || deleting}
                    onClick={() => {
                      setManageDeleteOpen(false);
                      openBulkTxDelete(
                        transactions.map((tx) => tx.id),
                        true
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete All ({transactions.length})
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-slate-900">
                    Grant Master Allocations ({visibleGrants.length})
                  </div>
                  <div className="text-xs text-slate-500">
                    Sanctioned grants &amp; donor budget allocations
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setManageDeleteOpen(false);
                      setSubTab('grants');
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Select Rows
                  </button>
                  <button
                    type="button"
                    disabled={visibleGrants.length === 0 || deleting}
                    onClick={() => {
                      setManageDeleteOpen(false);
                      openBulkGrantsDelete(
                        visibleGrants.map((g) => g.id),
                        true
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete All ({visibleGrants.length})
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setManageDeleteOpen(false)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="finance-delete-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-red-50 p-2.5 text-red-600 shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2
                  id="finance-delete-dialog-title"
                  className="text-base font-bold text-slate-900"
                >
                  {deleteConfirm.title}
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {deleteConfirm.description} This action cannot be undone.
                </p>
              </div>
            </div>

            {(deleteConfirm.kind === 'grant' || deleteConfirm.kind === 'grants_bulk') && (
              <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteLinkedTx}
                  onChange={(e) => setDeleteLinkedTx(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 text-red-600 focus:ring-red-600"
                />
                <span>
                  Also delete linked ledger entries attached to{' '}
                  {deleteConfirm.kind === 'grant' ? 'this grant' : 'these grants'} (if unchecked,
                  ledger entries stay safe as unmapped project entries).
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteConfirm(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void executeConfirmedDelete()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 transition-colors"
              >
                {deleting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
