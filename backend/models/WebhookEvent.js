const mongoose = require('mongoose');

const webhookEventSchema = new mongoose.Schema({
  provider: {
    type: String,
    required: true,
    enum: ['cashfree'],
    default: 'cashfree'
  },
  eventKey: {
    type: String,
    required: true
  },
  eventType: {
    type: String,
    default: ''
  },
  gatewayOrderId: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    enum: ['processing', 'processed', 'ignored'],
    default: 'processing'
  },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  }
}, {
  timestamps: true
});

webhookEventSchema.index({ provider: 1, eventKey: 1 }, { unique: true });
webhookEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('WebhookEvent', webhookEventSchema);
