const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema({
  shopName: {
    type: String,
    default: 'Ganesh Trades'
  },
  shopAddress: {
    type: String,
    default: 'HW4C+XJ Pune, Maharashtra, India'
  },
  shopPlusCode: {
    type: String,
    default: 'HW4C+XJ'
  },
  shopLocation: {
    lat: { type: Number, required: true, default: 18.557473097373734 },  // HW4C+XJ Pune, Maharashtra
    lng: { type: Number, required: true, default: 73.92156518195121 }   // HW4C+XJ Pune, Maharashtra
  },
  deliveryRadiusKm: {
    type: Number,
    required: true,
    default: 15,
    min: 1,
    max: 100
  },
  deliveryFeePerKm: {
    type: Number,
    default: 0
  },
  freeDeliveryWithinKm: {
    type: Number,
    default: 5
  },
  isDeliveryRestrictionActive: {
    type: Boolean,
    default: true
  },
  isCashfreeEnabled: {
    type: Boolean,
    default: false
  },
  upiId: {
    type: String,
    trim: true,
    default: ''
  },
  upiMerchantName: {
    type: String,
    trim: true,
    default: 'Ganesh Trades'
  },
  upiQrImageUrl: {
    type: String,
    trim: true,
    default: ''
  }
}, { timestamps: true });

module.exports = mongoose.model('Settings', settingsSchema);
