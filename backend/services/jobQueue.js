const crypto = require('crypto');
const mongoose = require('mongoose');
const BackgroundJob = require('../models/BackgroundJob');

const WORKER_ID = `${process.env.HOSTNAME || 'node'}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
const LEASE_MS = 60 * 1000;
const handlers = new Map();

let pollTimer = null;
let isPolling = false;
let defaultsRegistered = false;

function registerJobHandler(type, handlerFn) {
  if (!type || typeof handlerFn !== 'function') {
    throw new Error('Job type and handler function are required');
  }
  handlers.set(String(type), handlerFn);
}

function registerDefaultJobHandlers() {
  if (defaultsRegistered) return;
  defaultsRegistered = true;

  registerJobHandler('backup_database', async (payload) => {
    const { performBackup } = require('./backupService');
    const backup = await performBackup(payload?.type || 'manual');
    return { backupId: backup._id, filename: backup.filename, size: backup.size, fileId: backup.fileId || null };
  });

  registerJobHandler('whatsapp_notification', async (payload) => {
    const { sendWhatsAppMessage } = require('../utils/whatsapp');
    const result = await sendWhatsAppMessage({
      mobile: payload.mobile,
      hasConsent: Boolean(payload.hasConsent),
      text: payload.text,
      templateName: payload.templateName || '',
      templateParams: Array.isArray(payload.templateParams) ? payload.templateParams : [],
      skipAutoRetryQueue: true
    });

    if (!result.sent && result.retryable) {
      throw new Error(result.error || 'WhatsApp delivery failed transiently');
    }

    // Update target audit/request document if referenced
    if (payload.targetModel === 'ProductRequest' && payload.targetId && mongoose.Types.ObjectId.isValid(payload.targetId)) {
      const ProductRequest = require('../models/ProductRequest');
      await ProductRequest.updateOne(
        { _id: payload.targetId },
        {
          $set: {
            notificationLog: {
              inAppSent: true,
              whatsappAttempted: result.attempted,
              whatsappSent: result.sent,
              whatsappStatus: result.status,
              whatsappMessageId: result.messageId || '',
              whatsappError: result.error || '',
              attemptedAt: result.attemptedAt
            }
          }
        }
      );
    } else if (payload.targetModel === 'KhataAuditLog' && payload.targetId && mongoose.Types.ObjectId.isValid(payload.targetId)) {
      const KhataAuditLog = require('../models/KhataAuditLog');
      await KhataAuditLog.updateOne(
        { _id: payload.targetId },
        {
          $set: {
            'notificationStatus.whatsappAttempted': result.attempted,
            'notificationStatus.whatsappSent': result.sent,
            'notificationStatus.whatsappStatus': result.status,
            'notificationStatus.whatsappError': result.error || ''
          }
        }
      );
    }

    return result;
  });

  registerJobHandler('notification_batch', async (payload) => {
    const Notification = require('../models/Notification');
    const items = Array.isArray(payload?.notifications) ? payload.notifications : [];
    if (items.length === 0) return { inserted: 0 };
    const created = await Notification.insertMany(items);
    return { inserted: created.length };
  });

  registerJobHandler('image_optimize', async (payload) => {
    const { optimizeImage } = require('./storageService');
    const fs = require('fs');
    const path = require('path');
    if (!payload?.localPath) return { skipped: true };
    const absPath = path.resolve(payload.localPath);
    const uploadsRoot = path.resolve(__dirname, '../uploads');
    if (!absPath.startsWith(uploadsRoot + path.sep) || !fs.existsSync(absPath)) {
      return { skipped: true };
    }
    const buf = fs.readFileSync(absPath);
    const out = await optimizeImage(buf);
    return { format: out.format, width: out.width, height: out.height, size: out.size };
  });

  registerJobHandler('supplier_bill_ocr', async (payload) => {
    const SupplierBill = require('../models/SupplierBill');
    const Product = require('../models/Product');
    const { createAuditLog } = require('../utils/auditLogger');
    const { extractBillWithAI, enrichBillItems, buildBillKey } = require('./billScannerService');

    if (!payload?.billFileId || !mongoose.connection?.db) {
      throw new Error('Missing billFileId or database connection for supplier_bill_ocr');
    }

    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
      bucketName: 'supplier_bills'
    });
    const fileId = new mongoose.Types.ObjectId(payload.billFileId);
    const chunks = [];
    await new Promise((resolve, reject) => {
      const stream = bucket.openDownloadStream(fileId);
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', resolve);
    });
    const buffer = Buffer.concat(chunks);

    const extraction = await extractBillWithAI({
      buffer,
      mimeType: payload.mimeType,
      originalName: payload.originalName
    });

    if (!extraction.ok) {
      if (extraction.retryable) {
        throw new Error(extraction.error || 'AI OCR temporary error');
      }
      const failedBill = await SupplierBill.create({
        supplier: payload.supplierId || undefined,
        fileHash: payload.fileHash,
        fileName: payload.originalName || 'bill',
        fileMimeType: payload.mimeType,
        fileSize: buffer.length,
        extractionProvider: extraction.provider || 'none',
        extractionStatus: 'failed',
        extractionError: extraction.error,
        status: 'failed',
        uploadedBy: payload.uploadedBy
      });
      return { supplierBillId: failedBill._id, status: 'failed', error: extraction.error };
    }

    const parsed = extraction.data;
    const billKey = buildBillKey({
      supplierId: payload.supplierId,
      supplierNameExtracted: parsed.supplierNameExtracted,
      invoiceNumber: parsed.invoiceNumber,
      invoiceDate: parsed.invoiceDate,
      totalBillAmount: parsed.totalBillAmount
    });

    const allProducts = await Product.find({ status: { $ne: 'inactive' } })
      .select('name brand sku category unit price wholesalePrice stock minStock allowLooseSelling stockGrams pricePerKg')
      .lean();
    const enrichedItems = await enrichBillItems(parsed.items, allProducts, { runImageSearch: true });
    const hasUncertain = enrichedItems.some((it) => it.matchStatus === 'uncertain');

    const billDoc = await SupplierBill.create({
      supplier: payload.supplierId || undefined,
      supplierNameExtracted: parsed.supplierNameExtracted,
      supplierGstinExtracted: parsed.supplierGstinExtracted,
      invoiceNumber: parsed.invoiceNumber,
      invoiceDate: parsed.invoiceDate || undefined,
      totalBillAmount: parsed.totalBillAmount,
      billKey: billKey || undefined,
      fileHash: payload.fileHash,
      fileName: payload.originalName || 'bill',
      fileMimeType: payload.mimeType,
      fileSize: buffer.length,
      extractionProvider: extraction.provider,
      extractionStatus: hasUncertain || enrichedItems.length === 0 ? 'needs_review' : 'parsed',
      items: enrichedItems,
      status: 'pending_review',
      uploadedBy: payload.uploadedBy
    });

    await createAuditLog(
      payload.uploadedBy,
      'bill_scan',
      'supplier_bill',
      billDoc._id,
      { invoiceNumber: billDoc.invoiceNumber, itemCount: enrichedItems.length, provider: extraction.provider, queued: true },
      null
    );

    return { supplierBillId: billDoc._id, status: billDoc.status, itemCount: enrichedItems.length };
  });
}

let lastJobIndexDb = null;

async function ensureJobIndexes() {
  const db = mongoose.connection?.db;
  if (!db || lastJobIndexDb === db) return;
  await BackgroundJob.collection.createIndex({ dedupeKey: 1 }, { unique: true, sparse: true });
  await BackgroundJob.collection.createIndex({ status: 1, nextRunAt: 1, priority: -1, createdAt: 1 });
  lastJobIndexDb = db;
}

/**
 * Enqueue a persistent background job.
 * Supports deduplication via `dedupeKey` for idempotent cron/retry scheduling.
 */
async function enqueueJob(type, payload = {}, options = {}) {
  registerDefaultJobHandlers();

  const maxAttempts = Math.max(1, Math.min(20, Number(options.maxAttempts) || 4));
  const backoffMs = Math.max(50, Number(options.backoffMs) || 2000);
  const priority = Number(options.priority) || 0;
  const delayMs = Math.max(0, Number(options.delayMs) || 0);
  const nextRunAt = new Date(Date.now() + delayMs);

  const docData = {
    type: String(type),
    payload,
    status: 'pending',
    priority,
    maxAttempts,
    backoffMs,
    nextRunAt,
    createdBy: options.createdBy || undefined,
    ...(options.dedupeKey ? { dedupeKey: String(options.dedupeKey).slice(0, 180) } : {})
  };

  if (options.dedupeKey) {
    try {
      await ensureJobIndexes();
      const existing = await BackgroundJob.findOne({ dedupeKey: docData.dedupeKey });
      if (existing) {
        return { job: existing, deduplicated: true };
      }
      const created = await BackgroundJob.create(docData);
      return { job: created, deduplicated: false };
    } catch (err) {
      if (err && err.code === 11000) {
        const existing = await BackgroundJob.findOne({ dedupeKey: docData.dedupeKey });
        return { job: existing, deduplicated: true };
      }
      throw err;
    }
  }

  const job = await BackgroundJob.create(docData);
  return { job, deduplicated: false };
}

function computeNextRetryDelayMs(job) {
  const attemptExponent = Math.max(0, (job.attempts || 1) - 1);
  return Math.min(60 * 60 * 1000, (job.backoffMs || 2000) * (2 ** attemptExponent));
}

async function claimNextJob(now = new Date()) {
  const leaseUntil = new Date(now.getTime() + LEASE_MS);
  return BackgroundJob.findOneAndUpdate(
    {
      $or: [
        { status: { $in: ['pending', 'failed'] }, nextRunAt: { $lte: now } },
        { status: 'processing', lockedUntil: { $lte: now } }
      ]
    },
    {
      $set: {
        status: 'processing',
        lockedBy: WORKER_ID,
        lockedUntil: leaseUntil,
        startedAt: now
      },
      $inc: { attempts: 1 }
    },
    {
      sort: { priority: -1, nextRunAt: 1, createdAt: 1 },
      new: true
    }
  );
}

/**
 * Claim and execute a single due job.
 * Returns `{ processed: false }` when queue is idle, or `{ processed: true, job }` otherwise.
 */
async function processNextJob(options = {}) {
  registerDefaultJobHandlers();
  if (mongoose.connection?.readyState !== 1) {
    return { processed: false, reason: 'db_disconnected' };
  }

  const now = options.now instanceof Date ? options.now : new Date();
  const job = await claimNextJob(now);
  if (!job) {
    return { processed: false };
  }

  const handler = handlers.get(job.type);
  if (!handler) {
    job.status = 'dead_letter';
    job.lastError = `No handler registered for job type '${job.type}'`;
    job.lockedBy = null;
    job.lockedUntil = null;
    await job.save();
    return { processed: true, job };
  }

  try {
    const result = await handler(job.payload, job);
    job.status = 'completed';
    job.result = result ?? null;
    job.lastError = '';
    job.completedAt = new Date();
    job.lockedBy = null;
    job.lockedUntil = null;
    await job.save();
    return { processed: true, job };
  } catch (err) {
    const errorMsg = err?.message ? String(err.message).slice(0, 1000) : 'Job execution error';
    job.lastError = errorMsg;
    job.lockedBy = null;
    job.lockedUntil = null;

    if (job.attempts >= job.maxAttempts) {
      job.status = 'dead_letter';
    } else {
      job.status = 'failed';
      job.nextRunAt = new Date(Date.now() + computeNextRetryDelayMs(job));
    }
    await job.save();
    return { processed: true, job, error: errorMsg };
  }
}

async function drainQueue({ maxJobs = 50, now } = {}) {
  const processed = [];
  for (let i = 0; i < maxJobs; i++) {
    const outcome = await processNextJob({ now });
    if (!outcome.processed) break;
    processed.push(outcome.job);
  }
  return processed;
}

async function getQueueMetrics() {
  if (mongoose.connection?.readyState !== 1) {
    return { pending: 0, processing: 0, completed: 0, failed: 0, dead_letter: 0 };
  }
  const rows = await BackgroundJob.aggregate([
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);
  const counts = { pending: 0, processing: 0, completed: 0, failed: 0, dead_letter: 0 };
  for (const row of rows) {
    counts[row._id] = row.count;
  }
  return counts;
}

function startWorkerLoop(intervalMs = 5000) {
  if (pollTimer) return;
  registerDefaultJobHandlers();
  const safeInterval = Math.max(500, Number(intervalMs) || 5000);

  pollTimer = setInterval(async () => {
    if (isPolling || mongoose.connection?.readyState !== 1) return;
    isPolling = true;
    try {
      await drainQueue({ maxJobs: 10 });
    } catch (err) {
      console.error('⚠️ Job worker loop error:', err.message);
    } finally {
      isPolling = false;
    }
  }, safeInterval);

  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
  console.log(`⚙️ Background job worker started (interval ${safeInterval}ms, id ${WORKER_ID})`);
}

function stopWorkerLoop() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = {
  WORKER_ID,
  registerJobHandler,
  registerDefaultJobHandlers,
  enqueueJob,
  processNextJob,
  drainQueue,
  getQueueMetrics,
  computeNextRetryDelayMs,
  startWorkerLoop,
  stopWorkerLoop
};
