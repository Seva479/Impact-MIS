import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { GoogleDriveBackupPanel } from './GoogleDriveBackupPanel';

export interface NgoBrandingPatch {
  organizationName?: string;
  organizationLogoUrl?: string | null;
  organizationPhotoUrl?: string | null;
}

export const NgoProfileView: React.FC<{
  onProfileUpdated?: (patch: NgoBrandingPatch) => void;
}> = ({ onProfileUpdated }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingKind, setUploadingKind] = useState<'logo' | 'photo' | null>(null);
  const [removingKind, setRemovingKind] = useState<'logo' | 'photo' | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState('');
  const [tier, setTier] = useState('');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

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
        const res = await apiFetch<{ organization: Record<string, string | null> }>(
          '/api/ngo-profile'
        );
        const o = res.organization;
        setSlug(o.slug ?? '');
        setTier(o.subscriptionTier ?? '');
        setLogoUrl(o.logoUrl ?? null);
        setPhotoUrl(o.photoUrl ?? null);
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

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.readAsDataURL(file);
    });
  }

  async function handleMediaUpload(kind: 'logo' | 'photo', file: File | undefined) {
    if (!file) return;
    setError(null);
    setSavedNotice(null);

    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.type)) {
      setError('Only PNG, JPG, and WebP images are supported.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Please select an image of 2 MB or smaller.');
      return;
    }

    setUploadingKind(kind);
    try {
      const imageData = await readFileAsDataUrl(file);
      const res = await apiFetch<{ ok: boolean; kind: 'logo' | 'photo'; url: string }>(
        '/api/ngo-profile/media',
        {
          method: 'POST',
          body: JSON.stringify({ kind, imageData }),
        }
      );

      if (kind === 'logo') {
        setLogoUrl(res.url);
        onProfileUpdated?.({ organizationLogoUrl: res.url });
        setSavedNotice('NGO Logo uploaded successfully.');
      } else {
        setPhotoUrl(res.url);
        onProfileUpdated?.({ organizationPhotoUrl: res.url });
        setSavedNotice('NGO Photo uploaded successfully.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to upload ${kind}`);
    } finally {
      setUploadingKind(null);
      if (kind === 'logo' && logoInputRef.current) logoInputRef.current.value = '';
      if (kind === 'photo' && photoInputRef.current) photoInputRef.current.value = '';
    }
  }

  async function handleRemoveMedia(kind: 'logo' | 'photo') {
    setRemovingKind(kind);
    setError(null);
    setSavedNotice(null);
    try {
      await apiFetch(`/api/ngo-profile/media/${kind}`, { method: 'DELETE' });
      if (kind === 'logo') {
        setLogoUrl(null);
        onProfileUpdated?.({ organizationLogoUrl: null });
        setSavedNotice('NGO Logo removed.');
      } else {
        setPhotoUrl(null);
        onProfileUpdated?.({ organizationPhotoUrl: null });
        setSavedNotice('NGO Photo removed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to remove ${kind}`);
    } finally {
      setRemovingKind(null);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      await apiFetch('/api/ngo-profile', {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      setSavedNotice('NGO profile saved successfully.');
      onProfileUpdated?.({ organizationName: form.name.trim() });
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
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          {logoUrl && (
            <div className="h-12 w-12 shrink-0 rounded-xl bg-white p-1.5 shadow-sm overflow-hidden flex items-center justify-center">
              <img
                src={logoUrl}
                alt="NGO Logo"
                className="h-full w-full object-contain"
              />
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-white">NGO Profile &amp; Branding</h1>
            <p className="text-sm text-emerald-200/90 mt-0.5">
              Workspace <span className="font-mono text-emerald-300">{slug}</span> · Plan {tier}
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}
      {savedNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {savedNotice}
        </div>
      )}

      {/* Private Google Drive Storage & Backup Settings */}
      <GoogleDriveBackupPanel />

      {/* NGO Logo & Featured Photo Upload Card */}
      <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
        <div>
          <h2 className="text-base font-bold text-emerald-950">NGO Logo &amp; Panel Photo</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Upload your NGO logo and one featured photo (PNG, JPG, or WebP · max 2 MB each). They appear automatically across your NGO sidebar and dashboard header.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* NGO Logo Box */}
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50/40 p-4 flex flex-col justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border border-emerald-200 bg-white p-1.5 shadow-xs overflow-hidden">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt="Uploaded NGO Logo"
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <ImageIcon className="h-7 w-7 text-emerald-300" />
                )}
              </div>
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-bold text-emerald-950">NGO Logo</div>
                <p className="text-xs text-slate-600">
                  Displayed in the dark green sidebar and executive dashboard banner.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="Upload NGO Logo"
                className="hidden"
                onChange={(e) => void handleMediaUpload('logo', e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={uploadingKind === 'logo' || removingKind === 'logo'}
                onClick={() => logoInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
              >
                {uploadingKind === 'logo' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {logoUrl ? 'Change Logo' : 'Upload Logo'}
              </button>
              {logoUrl && (
                <button
                  type="button"
                  disabled={removingKind === 'logo' || uploadingKind === 'logo'}
                  onClick={() => void handleRemoveMedia('logo')}
                  className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60 transition-colors"
                >
                  {removingKind === 'logo' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Remove
                </button>
              )}
            </div>
          </div>

          {/* NGO Featured Photo Box */}
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50/40 p-4 flex flex-col justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="flex h-20 w-32 shrink-0 items-center justify-center rounded-2xl border border-emerald-200 bg-white shadow-xs overflow-hidden">
                {photoUrl ? (
                  <img
                    src={photoUrl}
                    alt="Uploaded NGO Featured Photo"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Camera className="h-7 w-7 text-emerald-300" />
                )}
              </div>
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-bold text-emerald-950">NGO Featured Photo</div>
                <p className="text-xs text-slate-600">
                  Showcase your field work, team, or center right on your NGO dashboard panel.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="Upload NGO Photo"
                className="hidden"
                onChange={(e) => void handleMediaUpload('photo', e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={uploadingKind === 'photo' || removingKind === 'photo'}
                onClick={() => photoInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
              >
                {uploadingKind === 'photo' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {photoUrl ? 'Change Photo' : 'Upload Photo'}
              </button>
              {photoUrl && (
                <button
                  type="button"
                  disabled={removingKind === 'photo' || uploadingKind === 'photo'}
                  onClick={() => void handleRemoveMedia('photo')}
                  className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60 transition-colors"
                >
                  {removingKind === 'photo' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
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
