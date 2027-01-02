const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const BackgroundJob = require('../models/BackgroundJob');
const { protect, authorize } = require('../middleware/auth');
const { parsePagination } = require('../utils/security');
const { enqueueJob, getQueueMetrics, processNextJob } = require('../services/jobQueue');
const { clientErrorMessage } = require('../utils/errors');

const ALLOWED_ENQUEUE_TYPES = new Set(['backup_database', 'whatsapp_notification', 'notification_batch', 'image_optimize']);

router.use(protect, authorize('admin', 'manager'));

// GET /api/jobs — List background jobs & queue metrics
router.get('/', async (req, res) => {
  try {
    const { status = 'all', type, page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (status && status !== 'all' && ['pending', 'processing', 'completed', 'failed', 'dead_letter'].includes(status)) {
      query.status = status;
    }
    if (type && typeof type === 'string') {
      query.type = type.trim();
    }

    const [total, jobs, metrics] = await Promise.all([
      BackgroundJob.countDocuments(query),
      BackgroundJob.find(query).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
      getQueueMetrics()
    ]);

    res.json({
      success: true,
      data: jobs,
      metrics,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/jobs/:id — Inspect a single background job
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }
    const job = await BackgroundJob.findById(req.params.id).lean();
    if (!job) {
      return res.status(404).json({ success: false, message: 'Job not found' });
    }
    res.json({ success: true, data: job });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/jobs — Admin enqueues a supported heavy background job
router.post('/', authorize('admin'), async (req, res) => {
  try {
    const type = String(req.body?.type || '').trim();
    if (!ALLOWED_ENQUEUE_TYPES.has(type)) {
      return res.status(400).json({
        success: false,
        message: `Unsupported job type. Allowed: ${Array.from(ALLOWED_ENQUEUE_TYPES).join(', ')}`
      });
    }

    const { job, deduplicated } = await enqueueJob(type, req.body?.payload || {}, {
      maxAttempts: req.body?.maxAttempts,
      backoffMs: req.body?.backoffMs,
      dedupeKey: req.body?.dedupeKey,
      createdBy: req.user._id
    });

    res.status(deduplicated ? 200 : 202).json({
      success: true,
      queued: true,
      deduplicated,
      data: job
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/jobs/:id/retry — Re-queue a failed or dead-letter job (admin only)
router.post('/:id/retry', authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }
    const job = await BackgroundJob.findById(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, message: 'Job not found' });
    }
    if (!['failed', 'dead_letter'].includes(job.status)) {
      return res.status(400).json({ success: false, message: `Only failed or dead_letter jobs can be retried (current: ${job.status})` });
    }

    job.status = 'pending';
    job.attempts = 0;
    job.nextRunAt = new Date();
    job.lastError = '';
    job.lockedBy = null;
    job.lockedUntil = null;
    await job.save();

    if (req.query.runNow === 'true') {
      await processNextJob();
    }

    const fresh = await BackgroundJob.findById(job._id).lean();
    res.json({ success: true, message: 'Job re-queued for execution', data: fresh });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
