'use strict';

const mongoose = require('mongoose');

const grahakTestRunSchema = new mongoose.Schema({
  runId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  label: {
    type: String,
    default: 'GRAHAK AI Simulation',
    maxlength: 100
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  status: {
    type: String,
    enum: ['queued', 'running', 'paused', 'completed', 'cancelled', 'failed'],
    default: 'queued',
    index: true
  },
  stage: {
    type: String,
    default: 'initialized'
  },
  seed: {
    type: String,
    required: true,
    default: 'ganesh-trades-2026'
  },
  mode: {
    type: String,
    enum: ['auto', 'ai', 'offline'],
    default: 'auto'
  },
  readOnly: {
    type: Boolean,
    default: true,
    immutable: true
  },
  targetUrl: {
    type: String,
    default: 'https://ganeshtrades.vercel.app'
  },
  apiBaseUrl: {
    type: String,
    default: 'https://ganeshtrades1.onrender.com'
  },
  personaLimit: {
    type: Number,
    default: 100,
    min: 1,
    max: 100
  },
  concurrency: {
    type: Number,
    default: 3,
    min: 1,
    max: 5
  },
  segments: {
    type: [String],
    default: ['retail', 'hotel', 'pg', 'family', 'wholesale']
  },
  includeBrowserChecks: {
    type: Boolean,
    default: true
  },
  progress: {
    completed: { type: Number, default: 0 },
    total: { type: Number, default: 100 },
    percentage: { type: Number, default: 0 }
  },
  startedAt: Date,
  completedAt: Date,
  cancelledAt: Date,
  errorMessage: {
    type: String,
    default: null
  },
  personas: {
    type: [mongoose.Schema.Types.Mixed],
    default: []
  },
  results: {
    type: [mongoose.Schema.Types.Mixed],
    default: []
  },
  segmentSummary: {
    type: [mongoose.Schema.Types.Mixed],
    default: []
  },
  catalogSnapshot: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  browserResults: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  scores: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  openRouterStats: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  }
}, {
  timestamps: true
});

grahakTestRunSchema.index({ createdAt: -1 });
grahakTestRunSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('GrahakTestRun', grahakTestRunSchema);
