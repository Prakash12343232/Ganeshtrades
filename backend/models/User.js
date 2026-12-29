const mongoose = require('mongoose');
const { hashPassword, verifyPassword, needsPasswordUpgrade } = require('../utils/password');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true,
    maxlength: 100
  },
  mobile: {
    type: String,
    required: function() { return !this.googleId && this.authProvider !== 'google'; },
    unique: true,
    sparse: true,
    match: [/^[6-9]\d{9}$/, 'Please enter a valid 10-digit Indian mobile number']
  },
  email: {
    type: String,
    unique: true,
    sparse: true,
    lowercase: true,
    match: [/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/, 'Please enter a valid email']
  },
  password: {
    type: String,
    required: function() { return !this.googleId && this.authProvider !== 'google'; },
    minlength: 8,
    select: false
  },
  googleId: {
    type: String,
    unique: true,
    sparse: true
  },
  authProvider: {
    type: String,
    enum: ['local', 'google'],
    default: 'local'
  },
  address: {
    street: String,
    area: String,
    city: { type: String, default: 'Local' },
    pincode: String,
    lat: Number,
    lng: Number
  },
  distanceFromShop: { type: Number, default: 0 },
  customerType: {
    type: String,
    enum: ['public', 'hotel', 'pg_hostel'],
    default: 'public'
  },
  role: {
    type: String,
    enum: ['customer', 'admin', 'manager', 'staff'],
    default: 'customer'
  },
  isActive: {
    type: Boolean,
    default: true
  },
  deletedAt: Date,
  avatar: String,
  totalOrders: { type: Number, default: 0 },
  totalSpent: { type: Number, default: 0 },
  pendingAmount: { type: Number, default: 0 },
  creditLimit: { type: Number, default: 0 },
  creditBalance: { type: Number, default: 0 },
  khataLocked: { type: Boolean, default: false },
  khataLockReason: { type: String, trim: true, maxlength: 500, default: '' },
  khataLockedAt: Date,
  khataLockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  khataUnlockedAt: Date,
  khataUnlockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  whatsappConsent: { type: Boolean, default: false },
  whatsappNumber: {
    type: String,
    match: [/^[6-9]\d{9}$/, 'Please enter a valid 10-digit Indian mobile number']
  },
  loginAttempts: { type: Number, default: 0 },
  lockUntil: { type: Date },
  isEmailVerified: { type: Boolean, default: false },
  emailVerificationToken: String,
  emailVerificationExpires: Date,
  passwordResetToken: String,
  passwordResetExpires: Date
}, {
  timestamps: true
});

userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ customerType: 1, createdAt: -1 });
userSchema.index({ pendingAmount: -1 });
userSchema.index({ role: 1, khataLocked: 1 });

// Hash password before saving with Argon2id (skip if already hashed with Argon2id)
userSchema.pre('save', async function(next) {
  if (!this.password || !this.isModified('password')) return next();
  if (this.password.startsWith('$argon2id$')) return next();
  this.password = await hashPassword(this.password);
  next();
});

// Compare password method (supports Argon2id and legacy bcrypt hashes)
userSchema.methods.comparePassword = async function(candidatePassword) {
  if (!this.password) return false;
  const { matched } = await verifyPassword(candidatePassword, this.password);
  return matched;
};

// Verify password and indicate whether legacy hash should be upgraded to Argon2id
userSchema.methods.verifyPasswordWithUpgrade = async function(candidatePassword) {
  if (!this.password) return { matched: false, needsUpgrade: false };
  return verifyPassword(candidatePassword, this.password);
};

userSchema.methods.needsPasswordUpgrade = function() {
  return needsPasswordUpgrade(this.password);
};

module.exports = mongoose.model('User', userSchema);
