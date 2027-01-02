const mongoose = require('mongoose');

const candidateMatchSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  name: String,
  brand: String,
  unit: String,
  price: Number,
  stock: Number,
  score: Number
}, { _id: false });

const billItemSchema = new mongoose.Schema({
  lineIndex: { type: Number, required: true },
  rawName: { type: String, required: true, trim: true, maxlength: 250 },
  brand: { type: String, trim: true, maxlength: 100, default: '' },
  packSize: { type: String, trim: true, maxlength: 60, default: '' },
  category: { type: String, default: 'other' },
  unit: {
    type: String,
    enum: ['kg', 'g', 'l', 'ml', 'piece', 'packet', 'dozen', 'box'],
    default: 'packet'
  },
  quantityPurchased: { type: Number, required: true, min: 0 },
  purchasePrice: { type: Number, required: true, min: 0 },
  mrp: { type: Number, min: 0, default: 0 },
  gstPercent: { type: Number, min: 0, max: 100, default: 0 },
  discountAmount: { type: Number, min: 0, default: 0 },
  lineTotal: { type: Number, min: 0, default: 0 },

  matchStatus: {
    type: String,
    enum: ['matched', 'uncertain', 'new'],
    default: 'new'
  },
  matchConfidence: { type: Number, min: 0, max: 100, default: 0 },
  matchedProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  matchedProductSnapshot: {
    name: String,
    brand: String,
    sku: String,
    unit: String,
    currentPrice: Number,
    currentWholesalePrice: Number,
    currentStock: Number,
    allowLooseSelling: Boolean,
    stockGrams: Number
  },
  candidateMatches: [candidateMatchSchema],

  recommendedAction: {
    type: String,
    enum: ['restock', 'create_new', 'skip'],
    default: 'create_new'
  },
  isLooseRestock: { type: Boolean, default: false },
  stockGramsToAdd: { type: Number, min: 0, default: 0 },

  suggestedSellingPrice: { type: Number, min: 0, default: 0 },
  suggestedWholesalePrice: { type: Number, min: 0, default: 0 },
  pricingRuleNote: { type: String, default: '' },
  // Crucial safeguard: existing selling prices are NEVER overwritten unless admin explicitly approves.
  approvePriceUpdate: { type: Boolean, default: false },

  imageSearch: {
    searched: { type: Boolean, default: false },
    found: { type: Boolean, default: false },
    imageUrl: { type: String, default: '' },
    suggestedImageUrl: { type: String, default: '' },
    sourcePage: { type: String, default: '' },
    candidateTitle: { type: String, default: '' },
    source: { type: String, default: '' },
    confidence: { type: String, default: 'none' },
    manualImageRequired: { type: Boolean, default: false },
    message: { type: String, default: '' }
  }
}, { _id: false });

const supplierBillSchema = new mongoose.Schema({
  supplier: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Supplier'
  },
  supplierNameExtracted: { type: String, trim: true, default: '' },
  supplierGstinExtracted: { type: String, trim: true, default: '' },
  invoiceNumber: { type: String, trim: true, default: '' },
  invoiceDate: Date,
  totalBillAmount: { type: Number, min: 0, default: 0 },
  billKey: { type: String, index: true },
  fileHash: { type: String, index: true },
  fileName: { type: String, default: '' },
  fileMimeType: { type: String, default: '' },
  fileSize: { type: Number, default: 0 },

  extractionProvider: { type: String, default: 'none' },
  extractionStatus: {
    type: String,
    enum: ['parsed', 'needs_review', 'failed'],
    default: 'needs_review'
  },
  extractionError: { type: String, default: '' },

  duplicateWarning: {
    isDuplicate: { type: Boolean, default: false },
    reason: { type: String, default: '' },
    existingBillId: { type: mongoose.Schema.Types.ObjectId, ref: 'SupplierBill' }
  },

  items: [billItemSchema],
  notes: { type: String, trim: true, maxlength: 1000, default: '' },

  status: {
    type: String,
    enum: ['pending_review', 'approved', 'rejected', 'failed'],
    default: 'pending_review',
    index: true
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  approvedAt: Date,
  rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  rejectedAt: Date,
  rejectionReason: { type: String, trim: true, maxlength: 500, default: '' },

  approvalSummary: {
    restockedCount: { type: Number, default: 0 },
    createdCount: { type: Number, default: 0 },
    priceUpdatedCount: { type: Number, default: 0 },
    skippedCount: { type: Number, default: 0 },
    purchaseOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    purchaseOrderNumber: { type: String, default: '' },
    totalCommittedAmount: { type: Number, default: 0 },
    errors: [String]
  }
}, {
  timestamps: true
});

supplierBillSchema.index({ createdAt: -1 });
supplierBillSchema.index({ supplier: 1, invoiceNumber: 1 });

module.exports = mongoose.model('SupplierBill', supplierBillSchema);
