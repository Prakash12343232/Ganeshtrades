import { useState, useEffect, useCallback } from 'react';
import {
  scanSupplierBill,
  getSupplierBills,
  getSupplierBill,
  approveSupplierBill,
  rejectSupplierBill,
  getSuppliers,
  getProducts
} from '../../services/api';
import toast from 'react-hot-toast';
import {
  FiUploadCloud,
  FiFileText,
  FiCheckCircle,
  FiAlertTriangle,
  FiXCircle,
  FiImage,
  FiRefreshCw,
  FiCheck,
  FiX
} from 'react-icons/fi';
import { TableSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

const BILL_STATUS_BADGE = {
  pending_review: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
  approved: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  rejected: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
  failed: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35'
};

const MATCH_BADGE = {
  matched: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  uncertain: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
  new: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35',
  new_product: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35'
};

function formatScanError(rawError, fallback = 'AI extraction failed') {
  const text = String(rawError || '').trim();
  if (!text) return fallback;

  const jsonStart = text.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(text.slice(jsonStart));
      const msg = String(parsed?.error?.message || parsed?.message || '').replace(/\s+/g, ' ').trim();
      if (msg) {
        const prefix = text.slice(0, jsonStart).replace(/:\s*$/, '').trim();
        const combined = prefix ? `${prefix}: ${msg}` : msg;
        return combined.length > 160 ? `${combined.slice(0, 157)}...` : combined;
      }
    } catch {
      // ignore partial JSON and normalize whitespace below
    }
  }

  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > 160 ? `${normalized.slice(0, 157)}...` : normalized;
}

export default function AdminBillScanner() {
  const [suppliers, setSuppliers] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [bills, setBills] = useState([]);
  const [billsLoading, setBillsLoading] = useState(true);
  const [billsError, setBillsError] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Upload state
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [scanning, setScanning] = useState(false);

  // Active review bill state
  const [activeBill, setActiveBill] = useState(null);
  const [reviewItems, setReviewItems] = useState([]);
  const [reviewSupplierId, setReviewSupplierId] = useState('');
  const [reviewInvoiceNumber, setReviewInvoiceNumber] = useState('');
  const [createPurchaseOrder, setCreatePurchaseOrder] = useState(true);
  const [committing, setCommitting] = useState(false);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  const hydrateBillForReview = useCallback((bill) => {
    setActiveBill(bill);
    setReviewSupplierId(bill?.supplier?._id || bill?.supplier || '');
    setReviewInvoiceNumber(bill?.invoiceNumber || '');
    setCreatePurchaseOrder(true);
    setReviewItems(
      (bill?.items || []).map((item, idx) => ({
        ...item,
        lineIndex: item.lineIndex || idx + 1,
        matchedProduct: item.matchedProduct || '',
        approvePriceUpdate: Boolean(item.approvePriceUpdate),
        customImageUrl: item.customImageUrl || item.imageSearch?.imageUrl || ''
      }))
    );
  }, []);

  const fetchBills = useCallback(async () => {
    setBillsLoading(true);
    setBillsError('');
    try {
      const { data } = await getSupplierBills({ status: statusFilter, limit: 25 });
      setBills(data.data || []);
    } catch (err) {
      const msg = err?.response?.data?.message || 'Failed to load scanned bills history';
      setBillsError(msg);
      toast.error(msg, { id: 'supplier-bills-history-error' });
    } finally {
      setBillsLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    Promise.all([
      getSuppliers().then(res => setSuppliers(res.data.data || [])).catch(() => {}),
      getProducts({ limit: 100 }).then(res => setCatalogProducts(res.data.data || [])).catch(() => {})
    ]);
  }, []);

  useEffect(() => {
    fetchBills();
  }, [fetchBills]);

  const executeScan = async (fileToScan, supplierIdToUse) => {
    if (!fileToScan) {
      toast.error('Please select a supplier bill image or PDF first', { id: 'supplier-bill-scan-error' });
      return;
    }
    setScanning(true);
    try {
      const formData = new FormData();
      formData.append('bill', fileToScan);
      if (supplierIdToUse) formData.append('supplierId', supplierIdToUse);

      const { data } = await scanSupplierBill(formData);
      const bill = data.data;
      hydrateBillForReview(bill);
      if (bill.extractionStatus === 'failed') {
        toast.error(formatScanError(bill.extractionError), { id: 'supplier-bill-scan-error' });
      } else {
        setSelectedFile(null);
        toast.success('Bill scanned! Please review matched items before approving.');
      }
      fetchBills();
    } catch (err) {
      toast.error(formatScanError(err.response?.data?.message, 'Bill scan failed'), { id: 'supplier-bill-scan-error' });
    } finally {
      setScanning(false);
    }
  };

  const handleScanUpload = async (e) => {
    e.preventDefault();
    await executeScan(selectedFile, selectedSupplierId);
  };

  const handleSelectHistoryBill = async (billId) => {
    try {
      const { data } = await getSupplierBill(billId);
      hydrateBillForReview(data.data);
    } catch {
      toast.error('Failed to load bill details');
    }
  };

  const updateItemField = (idx, patch) => {
    setReviewItems(prev => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const handleApproveCommit = async () => {
    if (!activeBill) return;
    setCommitting(true);
    try {
      const payload = {
        ...(reviewSupplierId && { supplierId: reviewSupplierId }),
        invoiceNumber: reviewInvoiceNumber.trim(),
        createPurchaseOrder,
        items: reviewItems.map((it) => ({
          ...it,
          matchedProduct: it.matchedProduct || undefined,
          quantityPurchased: Number(it.quantityPurchased) || 0,
          purchasePrice: Number(it.purchasePrice) || 0,
          mrp: Number(it.mrp) || 0,
          suggestedSellingPrice: Number(it.suggestedSellingPrice) || 0,
          suggestedWholesalePrice: Number(it.suggestedWholesalePrice) || 0,
          stockGramsToAdd: Number(it.stockGramsToAdd) || 0,
          approvePriceUpdate: Boolean(it.approvePriceUpdate)
        }))
      };
      const { data } = await approveSupplierBill(activeBill._id, payload);
      hydrateBillForReview(data.data);
      const summary = data.data?.approvalSummary;
      toast.success(
        `Inventory updated: ${summary?.restockedCount || 0} restocked, ${summary?.createdCount || 0} created, ${summary?.priceUpdatedCount || 0} price updates.`
      );
      fetchBills();
      getProducts({ limit: 100 }).then(res => setCatalogProducts(res.data.data || [])).catch(() => {});
    } catch (err) {
      toast.error(err.response?.data?.message || 'Approval failed');
    } finally {
      setCommitting(false);
    }
  };

  const handleRejectBill = async (e) => {
    e.preventDefault();
    if (!activeBill) return;
    setCommitting(true);
    try {
      const { data } = await rejectSupplierBill(activeBill._id, {
        rejectionReason: rejectReason.trim() || 'Rejected by admin'
      });
      hydrateBillForReview(data.data);
      setRejectModalOpen(false);
      setRejectReason('');
      toast.success('Supplier bill rejected (inventory unchanged)');
      fetchBills();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Rejection failed');
    } finally {
      setCommitting(false);
    }
  };

  const isEditable = activeBill?.status === 'pending_review';

  return (
    <div className="space-y-6 animate-fadeIn">
      <div>
        <h1 className="text-2xl font-bold text-white">AI Supplier Bill Scanner</h1>
        <p className="text-sm text-slate-400">
          Upload supplier invoices (PDF/Image), verify AI-extracted items &amp; catalog matches, and commit inventory updates safely
        </p>
      </div>

      {/* Upload & Scan Card */}
      <form onSubmit={handleScanUpload} className="bg-navy-900 border border-navy-800 rounded-2xl p-6 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Supplier (Optional)</label>
            <select
              value={selectedSupplierId}
              onChange={e => setSelectedSupplierId(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
            >
              <option value="">Auto-detect from bill</option>
              {suppliers.map(s => (
                <option key={s._id} value={s._id}>{s.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Supplier Bill File (PDF, JPG, PNG, WebP) *</label>
            <input
              type="file"
              accept=".pdf,image/jpeg,image/png,image/webp"
              onChange={e => setSelectedFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-navy-800 file:text-mint-300 hover:file:bg-navy-700 bg-navy-950 border border-navy-700 rounded-xl p-1"
            />
          </div>

          <button
            type="submit"
            disabled={scanning || !selectedFile}
            className="w-full py-2.5 px-5 rounded-xl bg-mint-500 hover:bg-mint-400 text-navy-950 font-extrabold text-sm disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-mint-500/20"
          >
            {scanning ? <><FiRefreshCw className="animate-spin" /> Scanning with AI...</> : <><FiUploadCloud className="w-4 h-4" /> Scan Supplier Bill</>}
          </button>
        </div>
      </form>

      {/* Active Review Workspace */}
      {activeBill && (
        <div className="bg-navy-900 border border-mint-500/30 rounded-2xl p-6 space-y-5 shadow-xl">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-navy-800 pb-4">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <FiFileText className="text-mint-400" />
                  {activeBill.fileName || 'Scanned Bill'}
                </h2>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border uppercase ${BILL_STATUS_BADGE[activeBill.status] || BILL_STATUS_BADGE.pending_review}`}>
                  {activeBill.status?.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Extracted Supplier: <strong className="text-slate-200">{activeBill.supplierNameExtracted || 'Unknown'}</strong>
                {activeBill.supplierGstinExtracted ? ` · GSTIN: ${activeBill.supplierGstinExtracted}` : ''}
                {activeBill.totalBillAmount > 0 ? ` · Total: ₹${activeBill.totalBillAmount.toLocaleString('en-IN')}` : ''}
              </p>
            </div>

            {isEditable && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setRejectModalOpen(true)}
                  disabled={committing}
                  className="px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/35 text-xs font-bold flex items-center gap-1.5"
                >
                  <FiX /> Reject Bill
                </button>
                <button
                  type="button"
                  onClick={handleApproveCommit}
                  disabled={committing || reviewItems.length === 0}
                  className="px-5 py-2 rounded-xl bg-mint-500 hover:bg-mint-400 text-navy-950 text-xs font-extrabold flex items-center gap-1.5 disabled:opacity-50 shadow-lg shadow-mint-500/20"
                >
                  <FiCheck /> {committing ? 'Updating Inventory...' : 'Approve & Update Inventory'}
                </button>
              </div>
            )}
          </div>

          {activeBill.extractionStatus === 'failed' && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-sm text-rose-800 dark:text-rose-200 flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 flex-1 min-w-[200px]">
                <FiAlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5 text-rose-700 dark:text-rose-300" />
                <div>
                  <p className="font-bold">AI Extraction Failed</p>
                  <p className="text-xs mt-0.5 text-rose-700 dark:text-rose-200">
                    {formatScanError(activeBill.extractionError)}
                  </p>
                </div>
              </div>
              {selectedFile && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => executeScan(selectedFile, selectedSupplierId)}
                  className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 flex-shrink-0"
                >
                  <FiRefreshCw className={scanning ? 'animate-spin' : ''} />
                  {scanning ? 'Retrying...' : 'Retry Scan'}
                </button>
              )}
            </div>
          )}

          {activeBill.status === 'approved' && activeBill.approvalSummary && (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-800 dark:text-emerald-300 flex flex-wrap gap-4">
              <span className="font-bold flex items-center gap-1"><FiCheckCircle /> Committed to Inventory:</span>
              <span>Restocked: <strong>{activeBill.approvalSummary.restockedCount}</strong></span>
              <span>New Products: <strong>{activeBill.approvalSummary.createdCount}</strong></span>
              <span>Price Updates: <strong>{activeBill.approvalSummary.priceUpdatedCount}</strong></span>
              {activeBill.approvalSummary.purchaseOrderNumber && (
                <span>PO Created: <strong>#{activeBill.approvalSummary.purchaseOrderNumber}</strong></span>
              )}
            </div>
          )}

          {activeBill.extractionStatus !== 'failed' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-navy-950 border border-navy-800 rounded-xl p-4">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-400 mb-1">Link Supplier Account</label>
                  <select
                    disabled={!isEditable}
                    value={reviewSupplierId}
                    onChange={e => setReviewSupplierId(e.target.value)}
                    className="w-full px-3 py-2 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                  >
                    <option value="">No Supplier PO Link</option>
                    {suppliers.map(s => <option key={s._id} value={s._id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-400 mb-1">Invoice Number</label>
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={reviewInvoiceNumber}
                    onChange={e => setReviewInvoiceNumber(e.target.value)}
                    className="w-full px-3 py-2 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!isEditable || !reviewSupplierId}
                      checked={createPurchaseOrder && Boolean(reviewSupplierId)}
                      onChange={e => setCreatePurchaseOrder(e.target.checked)}
                      className="rounded text-mint-500"
                    />
                    Record Purchase Order &amp; Supplier Balance
                  </label>
                </div>
              </div>

              <div className="space-y-3">
                {reviewItems.map((item, idx) => {
                  const candidateIds = new Set((item.candidateMatches || []).map(c => String(c.product)));
                  return (
                    <div key={item.lineIndex || idx} className="bg-navy-950 border border-navy-800 rounded-xl p-4 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-slate-400">#{item.lineIndex || idx + 1}</span>
                            <h4 className="font-bold text-white text-sm">{item.rawName}</h4>
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${MATCH_BADGE[item.matchStatus] || MATCH_BADGE.new_product}`}>
                              {item.matchStatus === 'matched' ? `Matched (${item.matchConfidence}%)` : item.matchStatus === 'uncertain' ? `Uncertain (${item.matchConfidence}%) — Verify` : 'New Product'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5">
                            {item.brand ? `Brand: ${item.brand} · ` : ''}
                            {item.packSize ? `Pack: ${item.packSize} · ` : ''}
                            Purchase ₹{item.purchasePrice} · MRP ₹{item.mrp || '—'} · GST {item.gstPercent || 0}%
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <select
                            disabled={!isEditable}
                            aria-label={`Action for ${item.rawName}`}
                            value={item.recommendedAction}
                            onChange={e => updateItemField(idx, { recommendedAction: e.target.value })}
                            className="px-3 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs font-bold text-white disabled:opacity-60"
                          >
                            <option value="restock">Restock Existing</option>
                            <option value="create_new">Create New Product</option>
                            <option value="skip">Skip Item</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        {item.recommendedAction === 'restock' && (
                          <div className="md:col-span-2">
                            <label className="block text-[11px] text-slate-400 mb-1">Matched Catalog Product *</label>
                            <select
                              disabled={!isEditable}
                              value={item.matchedProduct || ''}
                              onChange={e => updateItemField(idx, { matchedProduct: e.target.value })}
                              className="w-full px-3 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                            >
                              <option value="">Select catalog product...</option>
                              {(item.candidateMatches || []).map(c => (
                                <option key={c.product} value={c.product}>
                                  {c.name} (Match {c.score ?? c.confidence ?? 0}% · Stock {c.stock ?? c.currentStock ?? 0} · ₹{c.price ?? c.currentPrice ?? 0})
                                </option>
                              ))}
                              {catalogProducts
                                .filter(p => !candidateIds.has(String(p._id)))
                                .map(p => (
                                  <option key={p._id} value={p._id}>
                                    {p.name} (Stock {p.allowLooseSelling ? `${p.stockGrams}g` : p.stock} · ₹{p.price})
                                  </option>
                                ))}
                            </select>
                          </div>
                        )}

                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">
                            {item.isLooseRestock ? 'Qty (unit) / Grams to add' : `Qty (${item.unit || 'unit'})`}
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min="0"
                              disabled={!isEditable}
                              value={item.quantityPurchased}
                              onChange={e => updateItemField(idx, { quantityPurchased: e.target.value })}
                              className="w-24 px-2.5 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                            />
                            {item.isLooseRestock && (
                              <input
                                type="number"
                                min="0"
                                disabled={!isEditable}
                                value={item.stockGramsToAdd || 0}
                                onChange={e => updateItemField(idx, { stockGramsToAdd: e.target.value })}
                                title="Grams to add"
                                className="w-24 px-2.5 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs text-mint-300 disabled:opacity-60"
                              />
                            )}
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Suggested Selling Price (₹)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={!isEditable}
                            value={item.suggestedSellingPrice || ''}
                            onChange={e => updateItemField(idx, { suggestedSellingPrice: e.target.value })}
                            className="w-full px-2.5 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                          />
                        </div>
                      </div>

                      {/* Price Update Opt-in & New Product Image Check */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-navy-800/70">
                        {item.recommendedAction === 'restock' ? (
                          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!isEditable}
                              checked={Boolean(item.approvePriceUpdate)}
                              onChange={e => updateItemField(idx, { approvePriceUpdate: e.target.checked })}
                              className="rounded text-mint-500"
                            />
                            <span>
                              Approve Price Update to ₹{item.suggestedSellingPrice || 0}
                              <span className="text-slate-500 ml-1">(off by default to protect existing prices)</span>
                            </span>
                          </label>
                        ) : item.recommendedAction === 'create_new' ? (
                          <div className="flex flex-wrap items-center gap-3 w-full">
                            {item.customImageUrl ? (
                              <img src={item.customImageUrl} alt={item.rawName} width={40} height={40} loading="lazy" className="w-10 h-10 rounded-lg object-cover border border-navy-700" />
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px] font-semibold">
                                <FiImage className="w-3.5 h-3.5" /> Photo not found (optional)
                              </span>
                            )}
                            {item.imageSearch?.source === 'open_food_facts' && item.imageSearch?.found && item.customImageUrl === item.imageSearch.imageUrl && (
                              <span className="text-xs text-mint-300">Auto-matched · Open Food Facts (CC BY-SA)</span>
                            )}
                            {!item.customImageUrl && isEditable && item.imageSearch?.source === 'google_images' && item.imageSearch?.suggestedImageUrl && (
                              <div className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-amber-500/30 p-2">
                                <img src={item.imageSearch.suggestedImageUrl} alt="Suggested product photo" width={72} height={72} loading="lazy" referrerPolicy="no-referrer" className="h-16 w-16 rounded object-contain" />
                                <div className="min-w-0 flex-1 text-xs">
                                  <p>Google Images suggestion: {item.imageSearch.candidateTitle}</p>
                                  <a href={item.imageSearch.sourcePage} target="_blank" rel="noreferrer" className="text-mint-500 underline">View source</a>
                                  <p className="text-slate-400">Confirm exact packaging and that you have permission to use this image.</p>
                                </div>
                                <button type="button" onClick={() => updateItemField(idx, { customImageUrl: item.imageSearch.suggestedImageUrl })} className="rounded-lg bg-mint-600 px-3 py-2 text-xs font-semibold text-white">Use photo</button>
                              </div>
                            )}
                            <input
                              type="url"
                              disabled={!isEditable}
                              value={item.customImageUrl || ''}
                              onChange={e => updateItemField(idx, { customImageUrl: e.target.value })}
                              placeholder="Optional: auto photos are copied on approval"
                              className="flex-1 min-w-[200px] px-3 py-1.5 bg-navy-900 border border-navy-700 rounded-lg text-xs text-white disabled:opacity-60"
                            />
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">This item will be skipped during commit.</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Scanned Bills History */}
      <div className="bg-navy-900 border border-navy-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-navy-800 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold text-white">Scanned Bills History</h2>
          <div className="flex flex-wrap gap-1.5">
            {['all', 'pending_review', 'approved', 'rejected', 'failed'].map(st => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-lg text-xs font-bold capitalize ${
                  statusFilter === st ? 'bg-mint-500 text-navy-950' : 'bg-navy-950 text-slate-400 border border-navy-800'
                }`}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {billsLoading ? (
          <TableSkeleton rows={4} cols={7} />
        ) : billsError ? (
          <EmptyState
            compact
            icon={<FiAlertTriangle />}
            title="Could not load scanned bills"
            description={billsError}
            action={{ label: 'Retry', onClick: fetchBills, icon: <FiRefreshCw /> }}
          />
        ) : bills.length === 0 ? (
          <EmptyState
            compact
            icon={<FiFileText />}
            title="No scanned supplier bills yet"
            description={statusFilter !== 'all' ? 'No bills match this status filter.' : 'Upload a supplier invoice PDF or photo above to extract items with AI.'}
            action={statusFilter !== 'all' ? { label: 'Show All Bills', onClick: () => setStatusFilter('all') } : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-slate-300">
              <thead>
                <tr className="bg-navy-950 border-b border-navy-800 text-xs text-slate-400">
                  <th className="text-left py-3 px-4 font-semibold">Date</th>
                  <th className="text-left py-3 px-4 font-semibold">File / Invoice</th>
                  <th className="text-left py-3 px-4 font-semibold">Supplier</th>
                  <th className="text-left py-3 px-4 font-semibold">Items</th>
                  <th className="text-left py-3 px-4 font-semibold">Amount</th>
                  <th className="text-left py-3 px-4 font-semibold">Status</th>
                  <th className="text-left py-3 px-4 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {bills.map(b => (
                  <tr key={b._id} className="border-b border-navy-800/60 hover:bg-navy-950/60">
                    <td className="py-3 px-4 text-xs text-slate-400">
                      {new Date(b.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-white text-xs">{b.invoiceNumber ? `Inv #${b.invoiceNumber}` : b.fileName}</p>
                      <p className="text-[11px] text-slate-500">{b.fileName}</p>
                    </td>
                    <td className="py-3 px-4 text-xs">{b.supplier?.name || b.supplierNameExtracted || '—'}</td>
                    <td className="py-3 px-4 text-xs tabular-nums">{b.items?.length || 0}</td>
                    <td className="py-3 px-4 font-bold text-mint-400 tabular-nums">₹{(b.totalBillAmount || 0).toLocaleString('en-IN')}</td>
                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border uppercase ${BILL_STATUS_BADGE[b.status] || BILL_STATUS_BADGE.pending_review}`}>
                        {b.status?.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => handleSelectHistoryBill(b._id)}
                        className="px-3 py-1 rounded-lg bg-navy-850 hover:bg-navy-800 text-mint-400 text-xs font-bold border border-navy-700"
                      >
                        {b.status === 'pending_review' ? 'Review & Approve' : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reject Bill Modal */}
      {rejectModalOpen && activeBill && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-navy-900 border border-navy-700 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <FiXCircle className="text-rose-400" /> Reject Scanned Bill
            </h3>
            <form onSubmit={handleRejectBill} className="space-y-3">
              <textarea
                rows={3}
                value={rejectReason}
                onChange={e => setRejectReason(e.target.value)}
                placeholder="Reason for rejecting this scan (e.g., unreadable bill, duplicate)"
                className="w-full px-3 py-2 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white"
              />
              <div className="flex gap-2">
                <button type="button" onClick={() => setRejectModalOpen(false)} className="flex-1 py-2.5 rounded-xl border border-navy-700 text-xs font-bold text-slate-300">
                  Cancel
                </button>
                <button type="submit" disabled={committing} className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-extrabold">
                  {committing ? 'Rejecting...' : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
