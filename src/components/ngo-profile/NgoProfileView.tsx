import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { apiFetch } from '../../lib/api';

export const NgoProfileView: React.FC<{ onOrgNameUpdated?: () => void }> = ({
  onOrgNameUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState('');
  const [tier, setTier] = useState('');

  const [form, setForm] = useState({
    name: '',
    registrationNumber: '',
    panOrTaxId: '',
    email: '',
    phone: '',
    website: '',
    mission: '',
    vision: '',
    addressLine1: '',
    city: '',
    district: '',
    state: '',
    country: 'India',
    postalCode: '',
  });

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch<{ organization: Record<string, string> }>('/api/ngo-profile');
        const o = res.organization;
        setSlug(o.slug);
        setTier(o.subscriptionTier);
        setForm({
          name: o.name ?? '',
          registrationNumber: o.registrationNumber ?? '',
          panOrTaxId: o.panOrTaxId ?? '',
          email: o.email ?? '',
          phone: o.phone ?? '',
          website: o.website ?? '',
          mission: o.mission ?? '',
          vision: o.vision ?? '',
          addressLine1: o.addressLine1 ?? '',
          city: o.city ?? '',
          district: o.district ?? '',
          state: o.state ?? '',
          country: o.country ?? 'India',
          postalCode: o.postalCode ?? '',
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load profile');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      await apiFetch('/api/ngo-profile', {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      setSavedNotice(true);
      onOrgNameUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update NGO profile');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="text-sm text-slate-500">Loading NGO profile...</div>;
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm">
        <h1 className="text-2xl font-bold text-white">NGO Profile &amp; Governance</h1>
        <p className="text-sm text-emerald-200/90 mt-0.5">
          Workspace <span className="font-mono text-emerald-300">{slug}</span> · Plan {tier}
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}
        {savedNotice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
          >
            <CheckCircle2 className="h-4 w-4" />
            NGO profile saved successfully.
          </div>
        )}

        <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-emerald-950">Legal &amp; Contact Details</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="np-name" className="text-xs font-medium text-slate-700">
                NGO Legal Name *
              </label>
              <input
                id="np-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-email" className="text-xs font-medium text-slate-700">
                Official Email *
              </label>
              <input
                id="np-email"
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-reg" className="text-xs font-medium text-slate-700">
                Registration Number
              </label>
              <input
                id="np-reg"
                value={form.registrationNumber}
                onChange={(e) => setForm({ ...form, registrationNumber: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-tax" className="text-xs font-medium text-slate-700">
                PAN / 12A / 80G ID
              </label>
              <input
                id="np-tax"
                value={form.panOrTaxId}
                onChange={(e) => setForm({ ...form, panOrTaxId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-phone" className="text-xs font-medium text-slate-700">
                Phone
              </label>
              <input
                id="np-phone"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-web" className="text-xs font-medium text-slate-700">
                Website URL
              </label>
              <input
                id="np-web"
                type="url"
                value={form.website}
                onChange={(e) => setForm({ ...form, website: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-emerald-950">Headquarters &amp; Mission</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-3 space-y-1">
              <label htmlFor="np-addr" className="text-xs font-medium text-slate-700">
                Address
              </label>
              <input
                id="np-addr"
                value={form.addressLine1}
                onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-city" className="text-xs font-medium text-slate-700">City</label>
              <input
                id="np-city"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-dist" className="text-xs font-medium text-slate-700">District</label>
              <input
                id="np-dist"
                value={form.district}
                onChange={(e) => setForm({ ...form, district: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="np-state" className="text-xs font-medium text-slate-700">State</label>
              <input
                id="np-state"
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="np-mission" className="text-xs font-medium text-slate-700">
              Mission Statement
            </label>
            <textarea
              id="np-mission"
              rows={2}
              value={form.mission}
              onChange={(e) => setForm({ ...form, mission: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="np-vision" className="text-xs font-medium text-slate-700">
              Vision Statement
            </label>
            <textarea
              id="np-vision"
              rows={2}
              value={form.vision}
              onChange={(e) => setForm({ ...form, vision: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60 transition-colors"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save NGO Profile
          </button>
        </div>
      </form>
    </div>
  );
};
