import React, { useState, useEffect } from 'react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { Offer } from '../types';
import { Percent, Plus, CheckCircle, X, Edit, Trash2, Power } from 'lucide-react';

export const OffersPage: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'OWNER';

  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [discountType, setDiscountType] = useState<'PERCENTAGE' | 'FIXED_AMOUNT'>('PERCENTAGE');
  const [discountValue, setDiscountValue] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [eligibleCategories, setEligibleCategories] = useState('Staples & Grains, Oils & Dairy');

  const [formLoading, setFormLoading] = useState(false);
  const [formSuccess, setFormSuccess] = useState('');
  const [formError, setFormError] = useState('');

  const loadOffers = async () => {
    setLoading(true);
    try {
      const res = await api.get('/offers');
      setOffers(res.data.data || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOffers();
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setDiscountType('PERCENTAGE');
    setDiscountValue('');
    setStartDate('');
    setEndDate('');
    setEligibleCategories('Staples & Grains, Oils & Dairy');
    setFormError('');
  };

  const openCreate = () => {
    resetForm();
    setShowModal(true);
  };

  const openEdit = (off: Offer) => {
    setEditingId(off.id);
    setTitle(off.title || '');
    setDescription(off.description || '');
    setDiscountType(off.discountType || 'PERCENTAGE');
    setDiscountValue(off.discountValue.toString());
    setStartDate(new Date(off.startDate).toISOString().slice(0, 10));
    setEndDate(new Date(off.endDate).toISOString().slice(0, 10));
    setEligibleCategories((off.eligibleCategories || []).join(', '));
    setFormError('');
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    resetForm();
  };

  const handleSaveOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormLoading(true);

    try {
      const catList = eligibleCategories.split(',').map((c) => c.trim()).filter(Boolean);
      const startIso = new Date(`${startDate}T00:00:00`).toISOString();
      const endIso = new Date(`${endDate}T23:59:59.999`).toISOString();
      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        discountType,
        discountValue: parseFloat(discountValue),
        startDate: startIso,
        endDate: endIso,
        eligibleCategories: catList,
      };

      if (editingId) {
        await api.put(`/offers/${editingId}`, payload);
        setFormSuccess(`Offer "${payload.title}" updated successfully.`);
      } else {
        await api.post('/offers', payload);
        setFormSuccess('Offer created and ready for POS checkout!');
      }

      closeModal();
      setTimeout(() => setFormSuccess(''), 5000);
      loadOffers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to save offer');
    } finally {
      setFormLoading(false);
    }
  };

  const handleToggleOffer = async (off: Offer) => {
    setFormError('');
    try {
      await api.put(`/offers/${off.id}`, { isActive: !off.isActive });
      setFormSuccess(`Offer "${off.title}" ${!off.isActive ? 'activated' : 'paused'}.`);
      setTimeout(() => setFormSuccess(''), 4000);
      loadOffers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to update offer status');
    }
  };

  const handleDeleteOffer = async (off: Offer) => {
    if (!window.confirm(`Delete offer "${off.title}"? This cannot be undone.`)) return;
    setFormError('');
    try {
      await api.delete(`/offers/${off.id}`);
      setFormSuccess(`Offer "${off.title}" deleted.`);
      setTimeout(() => setFormSuccess(''), 4000);
      loadOffers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to delete offer');
    }
  };

  const getOfferStatus = (off: Offer) => {
    const now = new Date();
    if (!off.isActive) return { label: 'Paused', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' };
    if (new Date(off.endDate) < now) return { label: 'Expired', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300' };
    if (new Date(off.startDate) > now) return { label: 'Scheduled', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' };
    return { label: 'Active', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' };
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2">
            Discounts & Promotional Offers
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Create festival deals, category discounts, and apply them directly during POS checkout.
          </p>
        </div>

        {isOwner && (
          <button
            onClick={openCreate}
            className="px-4 py-2.5 btn-3d-primary flex items-center gap-2 text-xs"
          >
            <Plus className="w-4 h-4" /> Create Store Offer
          </button>
        )}
      </div>

      {formSuccess && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 text-xs font-semibold text-emerald-700 flex items-center gap-2">
          <CheckCircle className="w-4 h-4 text-emerald-500" />
          <span>{formSuccess}</span>
        </div>
      )}

      {formError && !showModal && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 text-xs font-semibold text-rose-700">
          {formError}
        </div>
      )}

      {/* Offers List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {loading ? (
          <div className="col-span-full py-8 text-center text-slate-400 text-xs">Loading offers...</div>
        ) : offers.length > 0 ? (
          offers.map((off) => {
            const status = getOfferStatus(off);
            return (
              <div
                key={off.id}
                className="card-3d card-3d-hover p-5 bg-white dark:bg-[#151d30] relative overflow-hidden"
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800">
                    {off.discountType === 'PERCENTAGE' ? `${off.discountValue}% OFF` : `₹${off.discountValue} FLAT OFF`}
                  </span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${status.cls}`}>
                    {status.label}
                  </span>
                </div>

                <h3 className="font-bold text-base text-slate-900 dark:text-white">{off.title}</h3>
                <p className="text-xs text-slate-500 mt-1">{off.description || 'Valid on all eligible items'}</p>

                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-400 flex items-center justify-between">
                  <span>
                    Valid:{' '}
                    <strong>{new Date(off.startDate).toLocaleDateString('en-IN')}</strong> to{' '}
                    <strong>{new Date(off.endDate).toLocaleDateString('en-IN')}</strong>
                  </span>
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    {off.eligibleCategories?.length || 0} categories
                  </span>
                </div>

                {isOwner && (
                  <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(off)}
                      className="flex-1 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center gap-1"
                    >
                      <Edit className="w-3.5 h-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleOffer(off)}
                      className="flex-1 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 flex items-center justify-center gap-1"
                    >
                      <Power className="w-3.5 h-3.5" /> {off.isActive ? 'Pause' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteOffer(off)}
                      className="py-1.5 px-2.5 rounded-lg border border-rose-200 dark:border-rose-900/70 text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center"
                      title="Delete Offer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <div className="col-span-full py-8 text-center text-slate-400 text-xs">
            No active promotional offers. Click &quot;Create Store Offer&quot; to launch a campaign.
          </div>
        )}
      </div>

      {/* Create / Edit Offer Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md card-3d p-6 bg-white dark:bg-[#151d30]">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-base text-slate-900 dark:text-white">
                {editingId ? 'Edit Offer' : 'Create Offer'}
              </h3>
              <button onClick={closeModal} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && <div className="mb-4 p-3 bg-red-50 text-red-600 text-xs rounded-xl">{formError}</div>}

            <form onSubmit={handleSaveOffer} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold mb-1">Offer Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ugadi Festival Special Discount"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Description / Banner Text</label>
                <textarea
                  rows={2}
                  placeholder="Flat discount on staples, Nandini ghee and masalas..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold mb-1">Discount Type</label>
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as any)}
                    className="w-full px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                  >
                    <option value="PERCENTAGE">Percentage (%)</option>
                    <option value="FIXED_AMOUNT">Fixed Amount (₹)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold mb-1">Discount Value *</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max={discountType === 'PERCENTAGE' ? '100' : undefined}
                    required
                    placeholder="e.g. 10 or 50"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold mb-1">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">End Date *</label>
                  <input
                    type="date"
                    required
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1">Eligible Categories (comma separated)</label>
                <input
                  type="text"
                  value={eligibleCategories}
                  onChange={(e) => setEligibleCategories(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="flex-1 py-2 btn-3d-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={formLoading}
                  className="flex-1 py-2 btn-3d-primary font-bold"
                >
                  {formLoading ? 'Saving...' : editingId ? 'Update Offer' : 'Launch Offer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
