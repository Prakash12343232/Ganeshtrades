const mongoose = require('mongoose');

const backgroundJobSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  payload: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  status: {
    type: String,
    enum: ['pending', 'processing', 'completed', 'failed', 'dead_letter'],
    default: 'pending',
    index: true
  },
  priority: {
    type: Number,
    default: 0
  },
  attempts: {
    type: Number,
    default: 0
  },
  maxAttempts: {
    type: Number,
    default: 4,
    min: 1,
    max: 20
  },
  backoffMs: {
    type: Number,
    default: 2000,
    min: 50
  },
  nextRunAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  lockedBy: {
    type: String,
    default: null
  },
  lockedUntil: {
    type: Date,
    default: null
  },
  dedupeKey: {
    type: String,
    trim: true
  },
  lastError: {
    type: String,
    default: ''
  },
  result: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  startedAt: Date,
  completedAt: Date
}, {
  timestamps: true
});

backgroundJobSchema.index({ status: 1, nextRunAt: 1, priority: -1, createdAt: 1 });
backgroundJobSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('BackgroundJob', backgroundJobSchema);
