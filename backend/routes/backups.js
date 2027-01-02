const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { backupLimiter } = require('../middleware/rateLimiters');
const { performBackup, restoreBackup, verifyBackupIntegrity, getBackupDownloadInfo } = require('../services/backupService');
const { enqueueJob } = require('../services/jobQueue');
const Backup = require('../models/Backup');
const { parsePagination } = require('../utils/security');

// Protect all backup routes and restrict full database snapshots to admins
router.use(protect);
router.use(authorize('admin'));

// @desc    Get all backups
// @route   GET /api/backups
// @access  Private/Admin
router.get('/', async (req, res, next) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const [total, backups] = await Promise.all([
      Backup.countDocuments(),
      Backup.find().sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean()
    ]);
    res.status(200).json({
      success: true,
      count: backups.length,
      data: backups,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) { next(error); }
});

// @desc    Trigger manual backup (supports ?async=true to offload to job queue)
// @route   POST /api/backups/trigger
// @access  Private/Admin
router.post('/trigger', backupLimiter, async (req, res, next) => {
  try {
    if (req.query.async === 'true' || req.body?.async === true) {
      const { job } = await enqueueJob('backup_database', { type: 'manual' }, {
        maxAttempts: 3,
        backoffMs: 5000,
        createdBy: req.user._id
      });
      return res.status(202).json({
        success: true,
        queued: true,
        message: 'Backup queued for background processing',
        job
      });
    }
    const backup = await performBackup('manual');
    res.status(201).json({ success: true, message: 'Backup completed successfully', data: backup });
  } catch (error) { next(error); }
});

// @desc    Verify integrity (checksum & JSON structure) of a stored backup snapshot
// @route   POST /api/backups/verify/:filename
// @access  Private/Admin
router.post('/verify/:filename', backupLimiter, async (req, res, next) => {
  try {
    const result = await verifyBackupIntegrity(req.params.filename);
    res.status(200).json({ success: true, message: 'Backup verified successfully', data: result });
  } catch (error) { next(error); }
});

// @desc    Restore database from a backup (admin only — destructive operation)
// @route   POST /api/backups/restore/:filename
// @access  Private/Admin
router.post('/restore/:filename', backupLimiter, async (req, res, next) => {
  try {
    await restoreBackup(req.params.filename);
    res.status(200).json({ success: true, message: 'Database restored successfully' });
  } catch (error) { next(error); }
});

// @desc    Download backup file (streams from shared GridFS or local fallback)
// @route   GET /api/backups/download/:filename
// @access  Private/Admin
router.get('/download/:filename', backupLimiter, async (req, res) => {
  try {
    const info = await getBackupDownloadInfo(req.params.filename);
    if (!info) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }
    if (info.source === 'gridfs') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${info.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      info.stream.on('error', () => {
        if (!res.headersSent) {
          res.status(404).json({ success: false, message: 'File not found' });
        }
      });
      return info.stream.pipe(res);
    }
    return res.download(info.filepath);
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
});

module.exports = router;
