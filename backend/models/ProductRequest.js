const mongoose = require('mongoose');

function normalizeProductRequestKey({ productName = '', brand = '', packSize = '' }) {
  const clean = (v) =>
    String(v || '')
      .toLowerCase()
      .replace(/(\d+)\s+(kgs?|kilograms?|gms?|grams?|ltrs?|litres?|liters?|l|ml|pcs?|pieces?)\b/g, '$1$2')
      .replace(/(\d+)(?:kilograms?|kgs)\b/g, '$1kg')
      .replace(/(\d+)(?:grams?|gms)\b/g, '$1g')
      .replace(/(\d+)(?:litres?|liters?|ltrs?)\b/g, '$1l')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const tokens = [clean(brand), clean(productName), clean(packSize)]
    .filter(Boolean)
    .join(' ')
    .split(/\s+/)
    .filter(Boolean);

  // Deduplicate repeated brand tokens (e.g. brand="Samrat", productName="Samrat Atta")
  const seen = new Set();
  const unique = [];
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t);
      unique.push(t);
    }
  }
  return unique.join(' ').trim();
}

const productRequestSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  productName: {
    type: String,
    required: [true, 'Product name is required'],
    trim: true,
    maxlength: 200
  },
  brand: {
    type: String,
    trim: true,
    maxlength: 100,
    default: ''
  },
  packSize: {
    type: String,
    trim: true,
    maxlength: 60,
    default: ''
  },
  quantityRequested: {
    type: Number,
    required: true,
    min: 1,
    max: 10000,
    default: 1
  },
  unit: {
    type: String,
    trim: true,
    maxlength: 30,
    default: 'packet'
  },
  expectedPrice: {
    type: Number,
    min: 0
  },
  notes: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  normalizedKey: {
    type: String,
    required: true,
    index: true
  },
  whatsappConsent: {
    type: Boolean,
    default: false
  },
  contactMobile: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'fulfilled'],
    default: 'pending',
    index: true
  },
  expectedAvailabilityDate: Date,
  availabilityText: {
    type: String,
    trim: true,
    maxlength: 120,
    default: ''
  },
  rejectionReason: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  adminNotes: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  reviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  reviewedAt: Date,
  fulfilledAt: Date,
  notificationLog: {
    inAppSent: { type: Boolean, default: false },
    whatsappAttempted: { type: Boolean, default: false },
    whatsappSent: { type: Boolean, default: false },
    whatsappStatus: {
      type: String,
      enum: ['not_attempted', 'sent', 'not_configured', 'skipped_no_consent', 'invalid_number', 'failed'],
      default: 'not_attempted'
    },
    whatsappMessageId: { type: String, default: '' },
    whatsappError: { type: String, default: '' },
    attemptedAt: Date
  }
}, {
  timestamps: true
});

productRequestSchema.index({ normalizedKey: 1, status: 1 });
productRequestSchema.index({ user: 1, createdAt: -1 });

productRequestSchema.statics.normalizeKey = normalizeProductRequestKey;

module.exports = mongoose.model('ProductRequest', productRequestSchema);
