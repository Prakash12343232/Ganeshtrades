const express = require('express');
const router = express.Router();
const Settings = require('../models/Settings');
const User = require('../models/User');
const { protect, authorize } = require('../middleware/auth');
const { checkServiceability, isValidCoordinates } = require('../utils/distance');
const { parsePositiveNumber, parseNonNegativeNumber } = require('../utils/security');
const { getOrSetCache, invalidateCache } = require('../utils/cache');
const { isCashfreeConfigured } = require('../services/cashfreeService');

const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;

function enrichSettingsResponse(doc) {
  const effectiveCashfreeEnabled = Boolean(doc?.isCashfreeEnabled || process.env.CASHFREE_ENABLED === 'true');
  return {
    ...doc,
    isCashfreeEnabled: effectiveCashfreeEnabled,
    cashfreeConfigured: isCashfreeConfigured(),
    upiId: doc?.upiId || process.env.MERCHANT_UPI_ID || '',
    upiMerchantName: doc?.upiMerchantName || process.env.MERCHANT_UPI_NAME || doc?.shopName || 'Ganesh Trades',
    upiQrImageUrl: doc?.upiQrImageUrl || ''
  };
}

// @desc    Get global settings
// @route   GET /api/settings
// @access  Public
router.get('/', async (req, res, next) => {
  try {
    const { value: settings } = await getOrSetCache('settings', 'global', 300, async () => {
      let doc = await Settings.findOne().lean();
      if (!doc) {
        const created = await Settings.create({});
        doc = created.toObject();
      }
      return enrichSettingsResponse(doc);
    });
    res.status(200).json({ success: true, data: settings });
  } catch (error) { next(error); }
});

// @desc    Update settings (Admin or Manager)
// @route   PUT /api/settings
// @access  Private/Admin/Manager
router.put('/', protect, authorize('admin', 'manager'), async (req, res, next) => {
  try {
    let settings = await Settings.findOne();
    if (!settings) {
      settings = new Settings();
    }
    
    if (req.body.shopLocation) {
      const lat = Number(req.body.shopLocation.lat);
      const lng = Number(req.body.shopLocation.lng);
      if (!isValidCoordinates(lat, lng)) {
        return res.status(400).json({ success: false, message: 'Invalid shop coordinates' });
      }
      settings.shopLocation = { lat, lng };
    }
    if (req.body.deliveryRadiusKm !== undefined) settings.deliveryRadiusKm = parsePositiveNumber(req.body.deliveryRadiusKm, 'deliveryRadiusKm', 100);
    if (req.body.shopName) settings.shopName = req.body.shopName;
    if (req.body.shopAddress) settings.shopAddress = req.body.shopAddress;
    if (req.body.shopPlusCode) settings.shopPlusCode = req.body.shopPlusCode;
    if (req.body.deliveryFeePerKm !== undefined) settings.deliveryFeePerKm = parseNonNegativeNumber(req.body.deliveryFeePerKm, 'deliveryFeePerKm', 1000);
    if (req.body.freeDeliveryWithinKm !== undefined) settings.freeDeliveryWithinKm = parseNonNegativeNumber(req.body.freeDeliveryWithinKm, 'freeDeliveryWithinKm', 100);
    if (req.body.isDeliveryRestrictionActive !== undefined) {
      settings.isDeliveryRestrictionActive = req.body.isDeliveryRestrictionActive === true || req.body.isDeliveryRestrictionActive === 'true';
    }
    if (req.body.isCashfreeEnabled !== undefined) {
      settings.isCashfreeEnabled = req.body.isCashfreeEnabled === true || req.body.isCashfreeEnabled === 'true';
    }
    if (req.body.upiId !== undefined) {
      const cleanUpi = String(req.body.upiId || '').trim();
      if (cleanUpi && !UPI_ID_REGEX.test(cleanUpi)) {
        return res.status(400).json({ success: false, message: 'Invalid UPI ID format (e.g. yourname@okicici)' });
      }
      settings.upiId = cleanUpi;
    }
    if (req.body.upiMerchantName !== undefined) {
      settings.upiMerchantName = String(req.body.upiMerchantName || '').trim().slice(0, 80) || 'Ganesh Trades';
    }
    if (req.body.upiQrImageUrl !== undefined) {
      const cleanUrl = String(req.body.upiQrImageUrl || '').trim();
      if (cleanUrl && !/^https?:\/\//i.test(cleanUrl) && !cleanUrl.startsWith('/uploads/')) {
        return res.status(400).json({ success: false, message: 'UPI QR image URL must be an https:// URL or /uploads/ path' });
      }
      settings.upiQrImageUrl = cleanUrl.slice(0, 500);
    }
    
    await settings.save();
    await invalidateCache('settings');
    res.status(200).json({
      success: true,
      data: enrichSettingsResponse(settings.toObject()),
      message: 'Settings updated successfully'
    });
  } catch (error) { next(error); }
});

// @desc    Check serviceability for a location
// @route   POST /api/settings/check-serviceability
// @access  Public
router.post('/check-serviceability', async (req, res, next) => {
  try {
    const { lat, lng } = req.body;

    if (lat == null || lng == null) {
      return res.status(400).json({
        success: false,
        message: 'Please provide lat and lng coordinates.'
      });
    }

    const result = await checkServiceability(parseFloat(lat), parseFloat(lng));

    res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) { next(error); }
});

// @desc    Get delivery coverage stats (Admin)
// @route   GET /api/settings/coverage-stats
// @access  Private/Admin
router.get('/coverage-stats', protect, authorize('admin', 'manager'), async (req, res, next) => {
  try {
    let settings = await Settings.findOne();
    if (!settings) settings = await Settings.create({});

    // Get all customers with coordinates
    const customers = await User.find({
      role: 'customer',
      'address.lat': { $exists: true, $ne: null },
      'address.lng': { $exists: true, $ne: null }
    }).select('name mobile address distanceFromShop customerType isActive');

    const withinRadius = customers.filter(c => c.distanceFromShop <= settings.deliveryRadiusKm);
    const outsideRadius = customers.filter(c => c.distanceFromShop > settings.deliveryRadiusKm);

    // Distance distribution
    const distanceBuckets = [
      { label: '0-2 KM', min: 0, max: 2, count: 0 },
      { label: '2-5 KM', min: 2, max: 5, count: 0 },
      { label: '5-10 KM', min: 5, max: 10, count: 0 },
      { label: '10-15 KM', min: 10, max: 15, count: 0 },
      { label: '15+ KM', min: 15, max: Infinity, count: 0 }
    ];

    customers.forEach(c => {
      const dist = c.distanceFromShop || 0;
      const bucket = distanceBuckets.find(b => dist >= b.min && dist < b.max);
      if (bucket) bucket.count++;
    });

    // Build customer markers for map
    const customerMarkers = customers.map(c => ({
      id: c._id,
      name: c.name,
      mobile: c.mobile,
      lat: c.address.lat,
      lng: c.address.lng,
      distance: c.distanceFromShop,
      customerType: c.customerType,
      isActive: c.isActive,
      withinRadius: c.distanceFromShop <= settings.deliveryRadiusKm
    }));

    res.status(200).json({
      success: true,
      data: {
        settings: {
          shopLocation: settings.shopLocation,
          deliveryRadiusKm: settings.deliveryRadiusKm,
          shopName: settings.shopName,
          shopAddress: settings.shopAddress
        },
        stats: {
          totalCustomers: customers.length,
          withinRadius: withinRadius.length,
          outsideRadius: outsideRadius.length,
          avgDistance: customers.length > 0 
            ? Math.round((customers.reduce((sum, c) => sum + (c.distanceFromShop || 0), 0) / customers.length) * 10) / 10 
            : 0
        },
        distanceBuckets,
        customerMarkers
      }
    });
  } catch (error) { next(error); }
});

module.exports = router;
