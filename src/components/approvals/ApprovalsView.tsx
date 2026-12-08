import React, { useEffect, useState } from 'react';
import { Check, Edit3, Loader2, RotateCcw, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import type { FormSubmission } from '../../types/mis';

export const ApprovalsView: React.FC = () => {
  const [submissions, setSubmissions] = useState<FormSubmission[]>([]);
  const [statusFilter, setStatusFilter] = useState<'SUBMITTED' | 'ALL' | 'APPROVED' | 'REVISION_REQUESTED'>('SUBMITTED');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inspecting, setInspecting] = useState<FormSubmission | null>(null);
  const [editedJson, setEditedJson] = useState<Record<string, unknown>>({});
  const [reviewNotes, setReviewNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function loadQueue(status = statusFilter) {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ submissions: FormSubmission[] }>(
        `/api/submissions?mode=review&status=${status}`
      );
      setSubmissions(res.submissions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load approvals queue');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadQueue(statusFilter);
  }, [statusFilter]);

  function openReview(sub: FormSubmission) {
    setInspecting(sub);
    setEditedJson({ ...sub.dataJson });
    setReviewNotes(sub.reviewNotes ?? '');
  }

  async function submitDecision(status: 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED') {
    if (!inspecting) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/api/submissions/${inspecting.id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          reviewNotes,
          dataJson: editedJson,
        }),
      });
      setInspecting(null);
      await loadQueue(statusFilter);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification update failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Reporting Officer Approvals Queue</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            Verify, edit field values if needed, approve, or return subordinate submissions.
          </p>
        </div>

        <select
          aria-label="Filter queue by review status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="rounded-xl border border-emerald-700 bg-emerald-900 px-3.5 py-2 text-sm font-medium text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
        >
          <option value="SUBMITTED">Pending Verification</option>
          <option value="REVISION_REQUESTED">Revision Requested</option>
          <option value="APPROVED">Approved</option>
          <option value="ALL">All Subordinate Records</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading subordinate submissions...</div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
              <tr>
                <th className="px-4 py-3 font-semibold">Form &amp; Project</th>
                <th className="px-4 py-3 font-semibold">Village</th>
                <th className="px-4 py-3 font-semibold">Submitted By</th>
                <th className="px-4 py-3 font-semibold text-right">Beneficiaries</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {submissions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No submissions found for this filter.
                  </td>
                </tr>
              ) : (
                submissions.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{s.formTitle}</div>
                      <div className="text-xs text-slate-500">{s.projectName}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {s.villageName ? `${s.villageName}, ${s.talukaName}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-800">{s.submittedByName}</div>
                      <div className="text-xs tabular-nums text-slate-500">
                        {formatDateDDMMYYYY(s.collectedAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                      {s.beneficiaryCount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700">
                      {s.status.replaceAll('_', ' ')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openReview(s)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap transition-colors"
                      >
                        <Edit3 className="h-3.5 w-3.5 text-emerald-700" />
                        Review &amp; Verify
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {inspecting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">{inspecting.formTitle}</h2>
                <p className="text-xs text-slate-500">
                  {inspecting.submittedByName} · {inspecting.villageName ?? 'No Village'} ·{' '}
                  {formatDateDDMMYYYY(inspecting.collectedAt)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close review modal"
                onClick={() => setInspecting(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase text-slate-500">
                Submitted Field Responses (Editable Before Approval)
              </div>
              {Object.entries(editedJson).map(([k, v]) => (
                <div key={k} className="grid grid-cols-3 items-center gap-3">
                  <label className="text-xs font-medium text-slate-700 truncate">{k}</label>
                  <input
                    value={String(v ?? '')}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      setEditedJson({
                        ...editedJson,
                        [k]:
                          typeof v === 'number' && !Number.isNaN(num) && e.target.value !== ''
                            ? num
                            : e.target.value,
                      });
                    }}
                    className="col-span-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              ))}
            </div>

            <div className="space-y-1">
              <label htmlFor="rev-notes" className="text-xs font-semibold text-slate-700">
                Verification Remarks
              </label>
              <textarea
                id="rev-notes"
                rows={2}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Optional verification notes or revision instructions..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('REJECTED')}
                className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                Reject
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('REVISION_REQUESTED')}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Request Revision
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('APPROVED')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-800 transition-colors"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                Save &amp; Approve
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
