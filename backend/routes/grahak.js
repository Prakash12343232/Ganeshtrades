'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { createRateLimitStore } = require('../middleware/rateLimiters');
const grahakController = require('../controllers/grahakController');

// Stricter rate limit for simulation start requests
const startLimiter = process.env.NODE_ENV === 'test'
  ? (req, res, next) => next()
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 10,
      standardHeaders: true,
      legacyHeaders: false,
      store: createRateLimitStore('gt:rl:grahak:'),
      message: { success: false, message: 'Too many GRAHAK simulation starts. Please wait before launching another run.' }
    });

// All GRAHAK AI endpoints require authenticated admin role; no public report endpoints.
router.use(protect, authorize('admin'));

router.get('/status', grahakController.getStatus);
router.get('/settings', grahakController.getSettings);
router.get('/personas', grahakController.getPersonas);
router.get('/results', grahakController.getResults);

router.get('/runs', grahakController.listRuns);
router.post('/runs', startLimiter, grahakController.startRun);
router.get('/runs/:id', grahakController.getRunById);
router.get('/runs/:id/report', grahakController.getRunReport);
router.post('/runs/:id/pause', grahakController.pauseRun);
router.post('/runs/:id/resume', grahakController.resumeRun);
router.post('/runs/:id/cancel', grahakController.cancelRun);

module.exports = router;
