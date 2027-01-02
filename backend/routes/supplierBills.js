const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const SupplierBill = require('../models/SupplierBill');
const Supplier = require('../models/Supplier');
const Product = require('../models/Product');
const PurchaseOrder = require('../models/PurchaseOrder');
const Notification = require('../models/Notification');
const { protect, authorize } = require('../middleware/auth');
const { billScanLimiter } = require('../middleware/rateLimiters');
const { billUpload, validateBillMagicBytes } = require('../middleware/billUpload');
const { createAuditLog } = require('../utils/auditLogger');
const { withTransaction } = require('../utils/transaction');
const { parsePagination } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { invalidateCache } = require('../utils/cache');
const { searchProductImage } = require('../services/imageSearchService');
const {
  round2,
  normalizeUnit,
  normalizeCategory,
  buildBillKey,
  computeFileHash,
  extractBillWithAI,
  enrichBillItems
} = require('../services/billScannerService');

const sessionOptions = (session) => (session ? { session } : {});

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.exposed = true;
  Object.assign(err, extra);
  return err;
}

function safeImageUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/uploads/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? trimmed : '';
  } catch {
    return '';
  }
}

function handleBillUploadMiddleware(req, res, next) {
  billUpload.single('bill')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'Supplier bill file exceeds the 15 MB upload limit.'
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Invalid supplier bill file'
      });
    }
    next();
  });
}

// POST /api/supplier-bills/scan - Upload and AI-scan a supplier bill (image or PDF)
router.post('/scan', protect, authorize('admin', 'manager'), billScanLimiter, handleBillUploadMiddleware, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'Please upload a supplier bill (PDF, JPG, PNG, or WebP).' });
    }

    const detectedMime = validateBillMagicBytes(req.file.buffer);
    if (!detectedMime) {
      return res.status(400).json({
        success: false,
        message: 'File content validation failed. Only authentic PDF, JPG, PNG, or WebP bills are supported.'
      });
    }

    const supplierId = req.body?.supplierId && mongoose.Types.ObjectId.isValid(req.body.supplierId)
      ? req.body.supplierId
      : undefined;

    const fileHash = computeFileHash(req.file.buffer);
    const existingByHash = await SupplierBill.findOne({
      fileHash,
      status: { $in: ['pending_review', 'approved'] }
    }).select('_id invoiceNumber status createdAt');

    if (existingByHash) {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_BILL',
        existingBillId: existingByHash._id,
        message: `Duplicate bill detected: this exact file was already scanned (${existingByHash.status.replace('_', ' ')}).`
      });
    }

    if (req.query.async === 'true' || req.body?.async === 'true' || req.body?.async === true) {
      const { enqueueJob } = require('../services/jobQueue');
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'supplier_bills' });
      const uploadStream = bucket.openUploadStream(req.file.originalname || 'bill', {
        contentType: detectedMime,
        metadata: { fileHash, uploadedBy: req.user._id, uploadedAt: new Date() }
      });
      await new Promise((resolve, reject) => {
        uploadStream.on('error', reject);
        uploadStream.on('finish', resolve);
        uploadStream.end(req.file.buffer);
      });

      const { job } = await enqueueJob(
        'supplier_bill_ocr',
        {
          billFileId: String(uploadStream.id),
          mimeType: detectedMime,
          originalName: req.file.originalname || 'bill',
          fileHash,
          supplierId: supplierId ? String(supplierId) : null,
          uploadedBy: String(req.user._id)
        },
        { maxAttempts: 3, backoffMs: 3000, createdBy: req.user._id }
      );

      return res.status(202).json({
        success: true,
        queued: true,
        message: 'Supplier bill queued for background OCR processing.',
        job
      });
    }

    const extraction = await extractBillWithAI({
      buffer: req.file.buffer,
      mimeType: detectedMime,
      originalName: req.file.originalname
    });

    if (!extraction.ok) {
      const failedBill = await SupplierBill.create({
        supplier: supplierId,
        fileHash,
        fileName: req.file.originalname || 'bill',
        fileMimeType: detectedMime,
        fileSize: req.file.size,
        extractionProvider: extraction.provider || 'none',
        extractionStatus: 'failed',
        extractionError: extraction.error,
        status: 'failed',
        uploadedBy: req.user._id
      });

      await createAuditLog(
        req.user._id,
        'bill_scan',
        'supplier_bill',
        failedBill._id,
        { extractionStatus: 'failed', error: extraction.error },
        req
      );

      return res.status(201).json({
        success: true,
        message: extraction.error,
        data: failedBill
      });
    }

    const parsed = extraction.data;
    const billKey = buildBillKey({
      supplierId,
      supplierNameExtracted: parsed.supplierNameExtracted,
      invoiceNumber: parsed.invoiceNumber,
      invoiceDate: parsed.invoiceDate,
      totalBillAmount: parsed.totalBillAmount
    });

    if (billKey) {
      const existingByKey = await SupplierBill.findOne({
        billKey,
        status: { $in: ['pending_review', 'approved'] }
      }).select('_id invoiceNumber status createdAt');

      if (existingByKey) {
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_BILL',
          existingBillId: existingByKey._id,
          message: `Duplicate invoice detected: Invoice #${parsed.invoiceNumber} for this supplier is already ${existingByKey.status.replace('_', ' ')}.`
        });
      }
    }

    const allProducts = await Product.find({ status: { $ne: 'inactive' } })
      .select('name brand sku category unit price wholesalePrice stock minStock allowLooseSelling stockGrams pricePerKg')
      .lean();

    const enrichedItems = await enrichBillItems(parsed.items, allProducts, { runImageSearch: true });
    const hasUncertain = enrichedItems.some((it) => it.matchStatus === 'uncertain');

    const billDoc = await SupplierBill.create({
      supplier: supplierId,
      supplierNameExtracted: parsed.supplierNameExtracted,
      supplierGstinExtracted: parsed.supplierGstinExtracted,
      invoiceNumber: parsed.invoiceNumber,
      invoiceDate: parsed.invoiceDate || undefined,
      totalBillAmount: parsed.totalBillAmount,
      billKey: billKey || undefined,
      fileHash,
      fileName: req.file.originalname || 'bill',
      fileMimeType: detectedMime,
      fileSize: req.file.size,
      extractionProvider: extraction.provider,
      extractionStatus: hasUncertain || enrichedItems.length === 0 ? 'needs_review' : 'parsed',
      items: enrichedItems,
      status: 'pending_review',
      uploadedBy: req.user._id
    });

    await createAuditLog(
      req.user._id,
      'bill_scan',
      'supplier_bill',
      billDoc._id,
      {
        invoiceNumber: billDoc.invoiceNumber,
        itemCount: enrichedItems.length,
        provider: extraction.provider
      },
      req
    );

    const populated = await SupplierBill.findById(billDoc._id)
      .populate('supplier', 'name mobile')
      .populate('uploadedBy', 'name role');

    res.status(201).json({
      success: true,
      message: 'Supplier bill scanned and staged for admin review.',
      data: populated
    });
  } catch (error) {
    console.error('❌ supplier-bills scan error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/supplier-bills - List scanned supplier bills
router.get('/', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { status = 'all', page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);

    const query = {};
    if (status && status !== 'all' && ['pending_review', 'approved', 'rejected', 'failed'].includes(status)) {
      query.status = status;
    }

    const [total, bills] = await Promise.all([
      SupplierBill.countDocuments(query),
      SupplierBill.find(query)
        .populate('supplier', 'name mobile')
        .populate('uploadedBy', 'name role')
        .populate('approvedBy', 'name role')
        .populate('rejectedBy', 'name role')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: bills,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ supplier-bills list error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/supplier-bills/:id - Get detailed scanned bill for review
router.get('/:id', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid bill ID' });
    }
    const bill = await SupplierBill.findById(req.params.id)
      .populate('supplier', 'name mobile gstNumber')
      .populate('uploadedBy', 'name role')
      .populate('approvedBy', 'name role')
      .populate('rejectedBy', 'name role')
      .lean();

    if (!bill) {
      return res.status(404).json({ success: false, message: 'Scanned bill not found' });
    }

    res.json({ success: true, data: bill });
  } catch (error) {
    console.error('❌ supplier-bills detail error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/supplier-bills/:id/approve - Admin explicitly approves & commits inventory/product updates
router.post('/:id/approve', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid bill ID' });
    }

    const reviewedItemsInput = Array.isArray(req.body?.items) ? req.body.items : null;
    const supplierIdInput = req.body?.supplierId && mongoose.Types.ObjectId.isValid(req.body.supplierId)
      ? req.body.supplierId
      : undefined;
    const createPO = req.body?.createPurchaseOrder !== false;

    // Retry photo lookup for older pending bills and uncertain lines changed to
    // create_new. Do not call third-party services inside the inventory transaction.
    const photoBill = await SupplierBill.findById(req.params.id).select('status items').lean();
    const pendingPhotos = new Map();
    if (photoBill?.status === 'pending_review') {
      const candidates = reviewedItemsInput?.length ? reviewedItemsInput : photoBill.items;
      for (let idx = 0; idx < candidates.length; idx++) {
        const item = candidates[idx];
        if (item.recommendedAction !== 'create_new' || !(Number(item.quantityPurchased) > 0) ||
            item.imageSearch?.suggestedImageUrl || safeImageUrl(item.customImageUrl || item.imageSearch?.imageUrl)) continue;
        const imageSearch = await searchProductImage({ name: item.rawName, brand: item.brand, packSize: item.packSize }, { allowWebFallback: false });
        if (imageSearch.found) pendingPhotos.set(idx, imageSearch);
      }
    }

    const result = await withTransaction(async (session) => {
      const existingQuery = SupplierBill.findById(req.params.id);
      if (session) existingQuery.session(session);
      const existing = await existingQuery;

      if (!existing) {
        throw httpError(404, 'Scanned bill not found');
      }
      if (existing.status === 'approved') {
        throw httpError(409, 'This supplier bill has already been approved and committed.');
      }
      if (existing.status === 'rejected') {
        throw httpError(400, 'Rejected supplier bills cannot be approved.');
      }
      if (existing.status !== 'pending_review') {
        throw httpError(400, 'Failed OCR bills without reviewed line items cannot be approved.');
      }

      const itemsToProcess = reviewedItemsInput && reviewedItemsInput.length > 0
        ? reviewedItemsInput
        : existing.items;

      if (!Array.isArray(itemsToProcess) || itemsToProcess.length === 0) {
        throw httpError(400, 'No bill items to approve.');
      }

      const targetSupplierId = supplierIdInput || existing.supplier;
      const invoiceNumber = String(req.body?.invoiceNumber ?? existing.invoiceNumber ?? '').trim();
      const billKey = buildBillKey({
        supplierId: targetSupplierId,
        supplierNameExtracted: existing.supplierNameExtracted,
        invoiceNumber,
        invoiceDate: existing.invoiceDate,
        totalBillAmount: existing.totalBillAmount
      });

      if (billKey) {
        const dupQuery = SupplierBill.findOne({
          _id: { $ne: existing._id },
          billKey,
          status: 'approved'
        });
        if (session) dupQuery.session(session);
        const dup = await dupQuery;
        if (dup) {
          throw httpError(409, `Duplicate invoice: Invoice #${invoiceNumber} was already approved.`);
        }
      }

      // Pre-validate all items & supplier before claiming the bill or mutating inventory
      const restockProductIds = [...new Set(
        itemsToProcess
          .filter((item) => {
            const action = ['restock', 'create_new', 'skip'].includes(item.recommendedAction) ? item.recommendedAction : 'skip';
            const qty = Math.max(0, Number(item.quantityPurchased) || 0);
            return action === 'restock' && qty > 0 && item.matchedProduct && mongoose.Types.ObjectId.isValid(item.matchedProduct);
          })
          .map((item) => String(item.matchedProduct))
      )];
      const prefetchQuery = restockProductIds.length
        ? Product.find({ _id: { $in: restockProductIds } })
        : null;
      if (prefetchQuery && session) prefetchQuery.session(session);
      const fetchedProducts = prefetchQuery ? await prefetchQuery : [];
      const prefetchedProducts = new Map(fetchedProducts.map((p) => [String(p._id), p]));

      let hasCommitItems = false;
      for (let idx = 0; idx < itemsToProcess.length; idx++) {
        const item = itemsToProcess[idx];
        const action = ['restock', 'create_new', 'skip'].includes(item.recommendedAction)
          ? item.recommendedAction
          : 'skip';
        const qty = Math.max(0, Number(item.quantityPurchased) || 0);
        if (action === 'skip' || qty <= 0) continue;
        hasCommitItems = true;

        if (action === 'restock') {
          if (!item.matchedProduct || !mongoose.Types.ObjectId.isValid(item.matchedProduct)) {
            throw httpError(400, `Line ${idx + 1} (${item.rawName}): matched product is required for restock.`);
          }
          const product = prefetchedProducts.get(String(item.matchedProduct));
          if (!product) {
            throw httpError(404, `Matched product for "${item.rawName}" no longer exists.`);
          }
          if (product.allowLooseSelling || item.isLooseRestock) {
            const gramsToAdd = Math.max(
              0,
              Math.round(Number(item.stockGramsToAdd) || (item.unit === 'kg' ? qty * 1000 : qty))
            );
            if (gramsToAdd <= 0) {
              throw httpError(400, `Line ${idx + 1} (${item.rawName}): loose stock grams to add must be positive.`);
            }
          }
        } else if (action === 'create_new') {
          const newName = String(item.rawName || '').trim();
          if (!newName) {
            throw httpError(400, `Line ${idx + 1}: product name is required to create a new product.`);
          }
          const purchasePrice = Math.max(0, round2(item.purchasePrice));
          const sellingPrice = round2(item.suggestedSellingPrice || item.mrp || purchasePrice);
          if (sellingPrice <= 0) {
            throw httpError(400, `Line ${idx + 1} (${newName}): a positive selling price is required.`);
          }
        }
      }

      let prefetchedSupplier = null;
      if (createPO && targetSupplierId && hasCommitItems) {
        const supQuery = Supplier.findById(targetSupplierId);
        if (session) supQuery.session(session);
        prefetchedSupplier = await supQuery;
        if (!prefetchedSupplier) {
          throw httpError(404, 'Selected supplier not found.');
        }
      }

      // Atomically transition bill from pending_review -> approved so concurrent requests cannot double-commit
      const claimQuery = SupplierBill.findOneAndUpdate(
        { _id: existing._id, status: 'pending_review' },
        {
          $set: {
            status: 'approved',
            approvedBy: req.user._id,
            approvedAt: new Date(),
            ...(targetSupplierId ? { supplier: targetSupplierId } : {}),
            ...(invoiceNumber ? { invoiceNumber } : {}),
            ...(billKey ? { billKey } : {})
          }
        },
        { new: true, ...sessionOptions(session) }
      );
      const claimed = await claimQuery;
      if (!claimed) {
        throw httpError(409, 'Bill approval is already in progress or completed.');
      }

      let restockedCount = 0;
      let createdCount = 0;
      let priceUpdatedCount = 0;
      let skippedCount = 0;
      let totalCommittedAmount = 0;
      const poItems = [];
      const updatedItemsSnapshot = [];
      const touchedRestockIds = new Set();
      const pendingNewItems = [];

      for (let idx = 0; idx < itemsToProcess.length; idx++) {
        const item = itemsToProcess[idx];
        const action = ['restock', 'create_new', 'skip'].includes(item.recommendedAction)
          ? item.recommendedAction
          : 'skip';

        const qty = Math.max(0, Number(item.quantityPurchased) || 0);
        const purchasePrice = Math.max(0, round2(item.purchasePrice));

        if (action === 'skip' || qty <= 0) {
          skippedCount += 1;
          updatedItemsSnapshot.push({ ...item, lineIndex: item.lineIndex || idx + 1, recommendedAction: 'skip' });
          continue;
        }

        const lineCost = round2(item.lineTotal > 0 ? item.lineTotal : qty * purchasePrice);
        totalCommittedAmount = round2(totalCommittedAmount + lineCost);

        if (action === 'restock') {
          const product = prefetchedProducts.get(String(item.matchedProduct));

          if (product.allowLooseSelling || item.isLooseRestock) {
            const gramsToAdd = Math.max(
              0,
              Math.round(Number(item.stockGramsToAdd) || (item.unit === 'kg' ? qty * 1000 : qty))
            );
            product.stockGrams = (product.stockGrams || 0) + gramsToAdd;
          } else {
            product.stock = (product.stock || 0) + Math.round(qty);
          }

          // Safeguard: NEVER overwrite existing selling price unless admin explicitly checked approvePriceUpdate
          if (item.approvePriceUpdate === true && Number(item.suggestedSellingPrice) > 0) {
            product.price = round2(item.suggestedSellingPrice);
            if (Number(item.suggestedWholesalePrice) > 0) {
              product.wholesalePrice = round2(item.suggestedWholesalePrice);
            }
            priceUpdatedCount += 1;
          }

          touchedRestockIds.add(String(product._id));
          restockedCount += 1;
          poItems.push({
            product: product._id,
            name: product.name,
            quantity: Math.max(1, Math.round(qty)),
            unitPrice: purchasePrice,
            total: lineCost
          });
          updatedItemsSnapshot.push({
            ...item,
            lineIndex: item.lineIndex || idx + 1,
            recommendedAction: 'restock',
            matchedProduct: product._id
          });
        } else if (action === 'create_new') {
          const newName = String(item.rawName || '').trim();
          const sellingPrice = round2(item.suggestedSellingPrice || item.mrp || purchasePrice);
          const wholesalePrice = round2(item.suggestedWholesalePrice || purchasePrice || sellingPrice);
          const newPhoto = pendingPhotos.get(idx);
          // An admin can clear a suggested photo without having it silently restored.
          const photoCleared = item.customImageUrl === '' && Boolean(item.imageSearch?.imageUrl);
          const customImg = photoCleared ? '' : safeImageUrl(item.customImageUrl || item.imageSearch?.imageUrl || newPhoto?.imageUrl);

          const payload = {
            name: item.packSize && !newName.toLowerCase().includes(item.packSize.toLowerCase())
              ? `${newName} ${item.packSize}`.trim()
              : newName,
            brand: String(item.brand || '').trim() || undefined,
            category: normalizeCategory(item.category, newName),
            unit: normalizeUnit(item.unit),
            price: sellingPrice,
            wholesalePrice: wholesalePrice > 0 && wholesalePrice <= sellingPrice ? wholesalePrice : undefined,
            stock: Math.max(0, Math.round(qty)),
            image: customImg,
            images: customImg ? [customImg] : [],
            status: qty > 0 ? 'active' : 'out_of_stock'
          };

          const poIndex = poItems.length;
          poItems.push({
            product: null,
            name: payload.name,
            quantity: Math.max(1, Math.round(qty)),
            unitPrice: purchasePrice,
            total: lineCost
          });
          const snapshotIndex = updatedItemsSnapshot.length;
          updatedItemsSnapshot.push({
            ...item,
            lineIndex: item.lineIndex || idx + 1,
            recommendedAction: 'create_new',
            matchedProduct: null,
            ...(photoCleared ? { imageSearch: { ...item.imageSearch, imageUrl: '', found: false, manualImageRequired: true } }
              : newPhoto ? { imageSearch: newPhoto } : {})
          });
          pendingNewItems.push({ payload, poIndex, snapshotIndex });
          createdCount += 1;
        }
      }

      if (touchedRestockIds.size > 0) {
        const restockBulkOps = [];
        for (const prodId of touchedRestockIds) {
          const product = prefetchedProducts.get(prodId);
          const outOfStock = product.allowLooseSelling
            ? !(product.stockGrams > 0)
            : Number(product.stock || 0) === 0;
          const nextStatus = outOfStock
            ? 'out_of_stock'
            : (product.status === 'out_of_stock' ? 'active' : product.status);

          const setFields = {
            stock: product.stock,
            stockGrams: product.stockGrams,
            price: product.price,
            status: nextStatus
          };
          if (product.wholesalePrice !== undefined) {
            setFields.wholesalePrice = product.wholesalePrice;
          }

          restockBulkOps.push({
            updateOne: {
              filter: { _id: product._id },
              update: { $set: setFields }
            }
          });
        }
        await Product.bulkWrite(restockBulkOps, sessionOptions(session));
      }

      if (pendingNewItems.length > 0) {
        const createdProducts = await Product.insertMany(
          pendingNewItems.map((entry) => entry.payload),
          sessionOptions(session)
        );
        pendingNewItems.forEach((entry, i) => {
          const created = createdProducts[i];
          poItems[entry.poIndex].product = created._id;
          poItems[entry.poIndex].name = created.name;
          updatedItemsSnapshot[entry.snapshotIndex].matchedProduct = created._id;
        });
      }

      let purchaseOrderId;
      let purchaseOrderNumber = '';

      if (createPO && prefetchedSupplier && poItems.length > 0) {
        const [po] = await PurchaseOrder.create([{
          supplier: prefetchedSupplier._id,
          items: poItems,
          totalAmount: totalCommittedAmount,
          status: 'received',
          receivedAt: new Date(),
          notes: `Auto-generated from AI Supplier Bill${invoiceNumber ? ` #${invoiceNumber}` : ''}`,
          createdBy: req.user._id
        }], sessionOptions(session));

        prefetchedSupplier.balance = round2((prefetchedSupplier.balance || 0) + totalCommittedAmount);
        await prefetchedSupplier.save(session ? { session } : undefined);

        purchaseOrderId = po._id;
        purchaseOrderNumber = po.poNumber || '';
      }

      claimed.items = updatedItemsSnapshot;
      claimed.approvalSummary = {
        restockedCount,
        createdCount,
        priceUpdatedCount,
        skippedCount,
        purchaseOrderId,
        purchaseOrderNumber,
        totalCommittedAmount
      };
      await claimed.save(session ? { session } : undefined);

      return claimed;
    });

    await Notification.create({
      title: 'Supplier Bill Inventory Updated',
      message: `Bill${result.invoiceNumber ? ` #${result.invoiceNumber}` : ''} approved: ${result.approvalSummary.restockedCount} restocked, ${result.approvalSummary.createdCount} new products created, ${result.approvalSummary.priceUpdatedCount} price updates.`,
      type: 'stock',
      priority: 'normal',
      recipientRole: 'admin',
      link: '/admin/bill-scanner',
      metadata: { billId: result._id, summary: result.approvalSummary }
    });

    await invalidateCache('products', 'dashboard');

    await createAuditLog(
      req.user._id,
      'bill_approve',
      'supplier_bill',
      result._id,
      {
        invoiceNumber: result.invoiceNumber,
        ...result.approvalSummary
      },
      req
    );

    res.json({
      success: true,
      message: 'Supplier bill approved and inventory updated.',
      data: result
    });
  } catch (error) {
    console.error('❌ supplier-bills approve error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/supplier-bills/:id/reject - Admin rejects scanned bill without altering inventory
router.post('/:id/reject', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid bill ID' });
    }
    const reason = String(req.body?.rejectionReason || 'Rejected by admin').trim().slice(0, 500);

    const bill = await SupplierBill.findById(req.params.id);
    if (!bill) {
      return res.status(404).json({ success: false, message: 'Scanned bill not found' });
    }
    if (bill.status === 'approved') {
      return res.status(400).json({ success: false, message: 'Approved bills cannot be rejected.' });
    }
    if (bill.status === 'rejected') {
      return res.status(400).json({ success: false, message: 'Bill is already rejected.' });
    }

    bill.status = 'rejected';
    bill.rejectedBy = req.user._id;
    bill.rejectedAt = new Date();
    bill.rejectionReason = reason;
    await bill.save();

    await createAuditLog(
      req.user._id,
      'bill_reject',
      'supplier_bill',
      bill._id,
      { invoiceNumber: bill.invoiceNumber, reason },
      req
    );

    res.json({
      success: true,
      message: 'Scanned supplier bill rejected.',
      data: bill
    });
  } catch (error) {
    console.error('❌ supplier-bills reject error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
