const mongoose = require('mongoose');

const khataAuditLogSchema = new mongoose.Schema({
  customer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  action: {
    type: String,
    enum: ['locked', 'unlocked'],
    required: true
  },
  reason: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  outstandingBalanceAtAction: {
    type: Number,
    default: 0
  },
  creditLimitAtAction: {
    type: Number,
    default: 0
  },
  performedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  notificationStatus: {
    inAppSent: { type: Boolean, default: false },
    whatsappAttempted: { type: Boolean, default: false },
    whatsappSent: { type: Boolean, default: false },
    whatsappStatus: { type: String, default: 'not_attempted' },
    whatsappError: { type: String, default: '' }
  }
}, {
  timestamps: true
});

khataAuditLogSchema.index({ customer: 1, createdAt: -1 });
khataAuditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('KhataAuditLog', khataAuditLogSchema);
