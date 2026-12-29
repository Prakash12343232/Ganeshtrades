'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const GrahakTestRun = require('../models/GrahakTestRun');
const { createAuditLog } = require('../utils/auditLogger');
const { clientErrorMessage } = require('../utils/errors');
const { escapeRegex, parsePagination } = require('../utils/security');
const {
  getSafetyConfig,
  validateSimulationRequest,
  redactSecrets,
  ALLOWED_SEGMENTS
} = require('../services/grahak/safetyGuard');
const { generatePersonas, getSegmentSummary, SEGMENT_DEFINITIONS } = require('../services/grahak/personaGenerator');
const { OpenRouterProvider } = require('../services/grahak/openRouterProvider');
const { BrowserTestService } = require('../services/grahak/browserTestService');
const { CustomerSimulator } = require('../services/grahak/customerSimulator');
const { calculateScores, compareRuns, DEFAULT_WEIGHTS, WEIGHT_LABELS } = require('../services/grahak/scoringEngine');
const { buildJsonReport, buildHtmlReport } = require('../services/grahak/reportGenerator');
const { getAnalyticsConfig } = require('../services/grahak/analyticsService');

const ACTIVE_STATUSES = ['queued', 'running', 'paused'];

// Active run controllers kept in memory for responsive pause/resume/cancel.
const activeControllers = new Map();
const openRouterInstance = new OpenRouterProvider();
const browserServiceInstance = new BrowserTestService();
let simulatorInstance = new CustomerSimulator({
  openRouter: openRouterInstance,
  browserTester: browserServiceInstance
});

function setSimulatorForTesting(customSimulator) {
  simulatorInstance = customSimulator || new CustomerSimulator({
    openRouter: openRouterInstance,
    browserTester: browserServiceInstance
  });
}

function resetActiveControllersForTesting() {
  for (const ctrl of activeControllers.values()) {
    ctrl.cancelled = true;
    ctrl.abortController.abort();
  }
  activeControllers.clear();
}

function buildRunQuery(id) {
  if (!id || typeof id !== 'string') return null;
  const clean = id.trim();
  if (mongoose.Types.ObjectId.isValid(clean) && String(new mongoose.Types.ObjectId(clean)) === clean) {
    return { _id: clean };
  }
  if (/^GRH-[A-Z0-9-]+$/i.test(clean)) {
    return { runId: clean.toUpperCase() };
  }
  return null;
}

function summarizeRunDoc(doc) {
  return {
    _id: doc._id,
    runId: doc.runId,
    label: doc.label,
    status: doc.status,
    stage: doc.stage,
    seed: doc.seed,
    mode: doc.mode,
    readOnly: true,
    targetUrl: doc.targetUrl,
    apiBaseUrl: doc.apiBaseUrl,
    personaLimit: doc.personaLimit,
    concurrency: doc.concurrency,
    segments: doc.segments,
    includeBrowserChecks: doc.includeBrowserChecks,
    progress: doc.progress,
    startedAt: doc.startedAt,
    completedAt: doc.completedAt,
    cancelledAt: doc.cancelledAt,
    errorMessage: doc.errorMessage,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    overallScores: doc.scores?.overall || null,
    decisions: doc.scores?.decisions || null,
    browserSummary: doc.browserResults?.summary || null,
    openRouterStats: doc.openRouterStats || null
  };
}

function generateRunId() {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 12);
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `GRH-${stamp}-${rand}`;
}

async function executeRunInBackground(runDocId, runId, validated) {
  const abortController = new AbortController();
  const state = {
    runId,
    paused: false,
    cancelled: false,
    abortController
  };
  activeControllers.set(runId, state);

  try {
    await GrahakTestRun.findByIdAndUpdate(runDocId, {
      status: 'running',
      stage: 'starting',
      startedAt: new Date()
    });

    const outcome = await simulatorInstance.runSimulation(
      { ...validated, runId },
      {
        signal: abortController.signal,
        isPaused: () => state.paused,
        isCancelled: () => state.cancelled,
        onProgress: async progressInfo => {
          const pct = progressInfo.total > 0
            ? Math.round((progressInfo.completed / progressInfo.total) * 100)
            : 0;
          const update = {
            stage: progressInfo.stage,
            progress: {
              completed: progressInfo.completed,
              total: progressInfo.total,
              percentage: pct
            }
          };
          if (progressInfo.personas) update.personas = progressInfo.personas;
          if (progressInfo.segmentSummary) update.segmentSummary = progressInfo.segmentSummary;
          await GrahakTestRun.findByIdAndUpdate(runDocId, update).catch(() => {});
        }
      }
    );

    if (outcome.status === 'cancelled' || state.cancelled) {
      await GrahakTestRun.findByIdAndUpdate(runDocId, {
        status: 'cancelled',
        stage: 'cancelled',
        cancelledAt: new Date(),
        personas: outcome.personas || [],
        results: outcome.results || [],
        segmentSummary: outcome.segmentSummary || [],
        catalogSnapshot: outcome.catalogSnapshot || null,
        browserResults: outcome.browserResults || null,
        openRouterStats: outcome.openRouterStats || null
      });
      return;
    }

    const scores = calculateScores(outcome.results, {
      businessChecks: outcome.catalogSnapshot?.checks || [],
      browserChecks: outcome.browserResults?.checks || []
    });

    await GrahakTestRun.findByIdAndUpdate(runDocId, {
      status: 'completed',
      stage: 'completed',
      completedAt: new Date(),
      progress: {
        completed: outcome.results.length,
        total: outcome.personas.length,
        percentage: 100
      },
      personas: outcome.personas,
      results: outcome.results,
      segmentSummary: outcome.segmentSummary,
      catalogSnapshot: outcome.catalogSnapshot,
      browserResults: outcome.browserResults,
      scores,
      openRouterStats: outcome.openRouterStats
    });
  } catch (err) {
    const safeMsg = redactSecrets(err?.message || 'Simulation failed unexpectedly').slice(0, 300);
    await GrahakTestRun.findByIdAndUpdate(runDocId, {
      status: 'failed',
      stage: 'failed',
      completedAt: new Date(),
      errorMessage: safeMsg
    }).catch(() => {});
  } finally {
    activeControllers.delete(runId);
  }
}

exports.getStatus = async (req, res) => {
  try {
    const safety = getSafetyConfig();
    const activeRun = await GrahakTestRun.findOne({ status: { $in: ACTIVE_STATUSES } })
      .sort({ createdAt: -1 })
      .lean();
    const lastCompleted = await GrahakTestRun.findOne({ status: 'completed' })
      .sort({ createdAt: -1 })
      .lean();
    const totalRuns = await GrahakTestRun.countDocuments();

    res.json({
      success: true,
      data: {
        module: 'GRAHAK AI',
        readOnlyEnforced: safety.readOnly,
        environment: safety.environment,
        totalRuns,
        activeRun: activeRun ? summarizeRunDoc(activeRun) : null,
        lastCompletedRun: lastCompleted ? summarizeRunDoc(lastCompleted) : null,
        aiProvider: openRouterInstance.checkModelAvailability(),
        browserCapabilities: browserServiceInstance.getCapabilities(),
        analytics: getAnalyticsConfig()
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to fetch GRAHAK AI status') });
  }
};

exports.getSettings = async (req, res) => {
  try {
    const safety = getSafetyConfig();
    res.json({
      success: true,
      data: {
        safety,
        aiProvider: openRouterInstance.checkModelAvailability(),
        browserCapabilities: browserServiceInstance.getCapabilities(),
        analytics: getAnalyticsConfig(),
        scoring: {
          defaultWeights: DEFAULT_WEIGHTS,
          weightLabels: WEIGHT_LABELS
        },
        segments: ALLOWED_SEGMENTS.map(key => ({
          key,
          label: SEGMENT_DEFINITIONS[key].label,
          code: SEGMENT_DEFINITIONS[key].code,
          count: SEGMENT_DEFINITIONS[key].count,
          mappedCustomerType: SEGMENT_DEFINITIONS[key].mappedCustomerType,
          description: SEGMENT_DEFINITIONS[key].description
        }))
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to fetch GRAHAK AI settings') });
  }
};

exports.listRuns = async (req, res) => {
  try {
    const paging = parsePagination(req.query.page || 1, req.query.limit || 20, 50);
    const [total, docs] = await Promise.all([
      GrahakTestRun.countDocuments({}),
      GrahakTestRun.find({})
        .select('-personas -results')
        .sort({ createdAt: -1 })
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: docs.map(summarizeRunDoc),
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to load simulation runs') });
  }
};

exports.getRunById = async (req, res) => {
  try {
    const query = buildRunQuery(req.params.id);
    if (!query) {
      return res.status(400).json({ success: false, message: 'Invalid run identifier' });
    }
    const doc = await GrahakTestRun.findOne(query).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Simulation run not found' });
    }

    let comparison = null;
    if (req.query.compareTo) {
      const prevQuery = buildRunQuery(String(req.query.compareTo));
      if (prevQuery) {
        const prevDoc = await GrahakTestRun.findOne(prevQuery).lean();
        if (prevDoc) comparison = compareRuns(doc, prevDoc);
      }
    }

    res.json({
      success: true,
      data: {
        ...doc,
        readOnly: true,
        comparison
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to load simulation run') });
  }
};

exports.startRun = async (req, res) => {
  try {
    const validated = validateSimulationRequest(req.body || {});

    // Prevent duplicate active runs (DB + in-memory guard)
    const existingActive = await GrahakTestRun.findOne({ status: { $in: ACTIVE_STATUSES } }).lean();
    if (existingActive || activeControllers.size > 0) {
      return res.status(409).json({
        success: false,
        code: 'GRAHAK_RUN_ACTIVE',
        message: 'A GRAHAK AI simulation run is already active. Pause/cancel it or wait for completion.',
        activeRunId: existingActive?.runId || Array.from(activeControllers.keys())[0]
      });
    }

    const runId = generateRunId();
    const doc = await GrahakTestRun.create({
      runId,
      label: validated.label,
      createdBy: req.user._id,
      status: 'queued',
      stage: 'queued',
      seed: validated.seed,
      mode: validated.mode,
      readOnly: true,
      targetUrl: validated.targetUrl,
      apiBaseUrl: validated.apiBaseUrl,
      personaLimit: validated.personaLimit,
      concurrency: validated.concurrency,
      segments: validated.segments,
      includeBrowserChecks: validated.includeBrowserChecks,
      progress: { completed: 0, total: validated.personaLimit, percentage: 0 }
    });

    await createAuditLog(req.user._id, 'grahak_run_start', 'grahak_test_run', doc._id, {
      runId,
      seed: validated.seed,
      mode: validated.mode,
      personaLimit: validated.personaLimit,
      readOnly: true
    }, req);

    // Optional synchronous wait strictly only used if explicitly requested in tests
    if (req.body?.waitForCompletion === true && process.env.NODE_ENV === 'test') {
      await executeRunInBackground(doc._id, runId, validated);
      const finished = await GrahakTestRun.findById(doc._id).lean();
      return res.status(201).json({ success: true, data: summarizeRunDoc(finished) });
    }

    setImmediate(() => {
      executeRunInBackground(doc._id, runId, validated).catch(() => {});
    });

    res.status(202).json({
      success: true,
      message: 'GRAHAK AI read-only simulation queued.',
      data: summarizeRunDoc(doc.toObject())
    });
  } catch (error) {
    const status = error.statusCode || (error.exposed ? 400 : 500);
    res.status(status).json({
      success: false,
      code: error.code || undefined,
      message: clientErrorMessage(error, 'Failed to start simulation run')
    });
  }
};

exports.pauseRun = async (req, res) => {
  try {
    const query = buildRunQuery(req.params.id);
    if (!query) return res.status(400).json({ success: false, message: 'Invalid run identifier' });
    const doc = await GrahakTestRun.findOne(query);
    if (!doc) return res.status(404).json({ success: false, message: 'Simulation run not found' });
    if (!['running', 'queued'].includes(doc.status)) {
      return res.status(400).json({ success: false, message: `Cannot pause run in status "${doc.status}".` });
    }

    const ctrl = activeControllers.get(doc.runId);
    if (ctrl) ctrl.paused = true;

    doc.status = 'paused';
    doc.stage = 'paused';
    await doc.save();

    await createAuditLog(req.user._id, 'grahak_run_pause', 'grahak_test_run', doc._id, { runId: doc.runId }, req);
    res.json({ success: true, data: summarizeRunDoc(doc.toObject()) });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to pause run') });
  }
};

exports.resumeRun = async (req, res) => {
  try {
    const query = buildRunQuery(req.params.id);
    if (!query) return res.status(400).json({ success: false, message: 'Invalid run identifier' });
    const doc = await GrahakTestRun.findOne(query);
    if (!doc) return res.status(404).json({ success: false, message: 'Simulation run not found' });
    if (doc.status !== 'paused') {
      return res.status(400).json({ success: false, message: `Cannot resume run in status "${doc.status}".` });
    }

    const ctrl = activeControllers.get(doc.runId);
    if (ctrl) ctrl.paused = false;

    doc.status = 'running';
    doc.stage = 'simulating';
    await doc.save();

    await createAuditLog(req.user._id, 'grahak_run_resume', 'grahak_test_run', doc._id, { runId: doc.runId }, req);
    res.json({ success: true, data: summarizeRunDoc(doc.toObject()) });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to resume run') });
  }
};

exports.cancelRun = async (req, res) => {
  try {
    const query = buildRunQuery(req.params.id);
    if (!query) return res.status(400).json({ success: false, message: 'Invalid run identifier' });
    const doc = await GrahakTestRun.findOne(query);
    if (!doc) return res.status(404).json({ success: false, message: 'Simulation run not found' });
    if (!ACTIVE_STATUSES.includes(doc.status)) {
      return res.status(400).json({ success: false, message: `Cannot cancel run in status "${doc.status}".` });
    }

    const ctrl = activeControllers.get(doc.runId);
    if (ctrl) {
      ctrl.cancelled = true;
      ctrl.paused = false;
      ctrl.abortController.abort();
    }

    doc.status = 'cancelled';
    doc.stage = 'cancelled';
    doc.cancelledAt = new Date();
    await doc.save();

    await createAuditLog(req.user._id, 'grahak_run_cancel', 'grahak_test_run', doc._id, { runId: doc.runId }, req);
    res.json({ success: true, data: summarizeRunDoc(doc.toObject()) });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to cancel run') });
  }
};

exports.getRunReport = async (req, res) => {
  try {
    const query = buildRunQuery(req.params.id);
    if (!query) return res.status(400).json({ success: false, message: 'Invalid run identifier' });
    const doc = await GrahakTestRun.findOne(query).lean();
    if (!doc) return res.status(404).json({ success: false, message: 'Simulation run not found' });

    const format = String(req.query.format || 'json').toLowerCase();
    if (format === 'html') {
      const html = buildHtmlReport(doc);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${doc.runId}-report.html"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(html);
    }

    const report = buildJsonReport(doc);
    if (req.query.download === 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${doc.runId}-report.json"`);
    }
    return res.json({ success: true, data: report });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to generate report') });
  }
};

exports.getPersonas = async (req, res) => {
  try {
    let personas = [];
    let sourceRunId = null;

    if (req.query.runId) {
      const query = buildRunQuery(String(req.query.runId));
      if (!query) return res.status(400).json({ success: false, message: 'Invalid runId' });
      const doc = await GrahakTestRun.findOne(query).select('runId personas').lean();
      if (!doc) return res.status(404).json({ success: false, message: 'Simulation run not found' });
      personas = doc.personas || [];
      sourceRunId = doc.runId;
    } else {
      const latest = await GrahakTestRun.findOne({ 'personas.0': { $exists: true } })
        .sort({ createdAt: -1 })
        .select('runId personas')
        .lean();
      if (latest) {
        personas = latest.personas || [];
        sourceRunId = latest.runId;
      } else {
        const seed = /^[a-zA-Z0-9._-]{1,64}$/.test(String(req.query.seed || ''))
          ? String(req.query.seed)
          : 'ganesh-trades-2026';
        personas = generatePersonas({ seed, limit: 100 });
        sourceRunId = 'preview';
      }
    }

    const segmentFilter = req.query.segment ? String(req.query.segment).toLowerCase() : '';
    const searchRaw = req.query.search ? String(req.query.search).trim() : '';
    const searchRegex = searchRaw ? new RegExp(escapeRegex(searchRaw), 'i') : null;

    const filtered = personas.filter(p => {
      if (segmentFilter && p.segment !== segmentFilter) return false;
      if (searchRegex && !(searchRegex.test(p.name) || searchRegex.test(p.customerId) || searchRegex.test(p.locality || '') || searchRegex.test(p.shoppingObjective || ''))) {
        return false;
      }
      return true;
    });

    res.json({
      success: true,
      data: {
        sourceRunId,
        total: personas.length,
        filteredCount: filtered.length,
        segmentSummary: getSegmentSummary(personas),
        personas: filtered
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to fetch personas') });
  }
};

exports.getResults = async (req, res) => {
  try {
    let doc = null;
    if (req.query.runId) {
      const query = buildRunQuery(String(req.query.runId));
      if (!query) return res.status(400).json({ success: false, message: 'Invalid runId' });
      doc = await GrahakTestRun.findOne(query).lean();
    } else {
      doc = await GrahakTestRun.findOne({ status: { $in: ['completed', 'cancelled'] } })
        .sort({ createdAt: -1 })
        .lean();
    }

    if (!doc) {
      return res.json({
        success: true,
        data: { run: null, results: [], filteredCount: 0 }
      });
    }

    const segmentFilter = req.query.segment ? String(req.query.segment).toLowerCase() : '';
    const decisionFilter = req.query.decision ? String(req.query.decision).toLowerCase() : '';
    const searchRaw = req.query.search ? String(req.query.search).trim() : '';
    const searchRegex = searchRaw ? new RegExp(escapeRegex(searchRaw), 'i') : null;

    const filtered = (doc.results || []).filter(r => {
      if (segmentFilter && r.segment !== segmentFilter) return false;
      if (decisionFilter && r.decision !== decisionFilter) return false;
      if (searchRegex && !(searchRegex.test(r.name || '') || searchRegex.test(r.customerId || '') || searchRegex.test(r.feedback || ''))) {
        return false;
      }
      return true;
    });

    res.json({
      success: true,
      data: {
        run: summarizeRunDoc(doc),
        filteredCount: filtered.length,
        results: filtered
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to fetch simulation results') });
  }
};

exports._testHelpers = {
  setSimulatorForTesting,
  resetActiveControllersForTesting
};
