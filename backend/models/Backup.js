const mongoose = require('mongoose');

const backupSchema = new mongoose.Schema({
  filename: {
    type: String,
    required: true
  },
  type: {
    type: String,
    enum: ['manual', 'daily', 'weekly', 'monthly'],
    required: true
  },
  status: {
    type: String,
    enum: ['pending', 'completed', 'failed'],
    default: 'pending'
  },
  size: {
    type: Number,
    default: 0
  },
  storageProvider: {
    type: String,
    enum: ['gridfs', 'local'],
    default: 'gridfs'
  },
  fileId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null
  },
  checksum: {
    type: String,
    default: null
  },
  documentCount: {
    type: Number,
    default: 0
  },
  verifiedAt: {
    type: Date,
    default: null
  },
  verificationStatus: {
    type: String,
    enum: ['unverified', 'verified', 'corrupted'],
    default: 'unverified'
  },
  error: {
    type: String
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('Backup', backupSchema);
