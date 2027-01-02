const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const ProductRequest = require('../models/ProductRequest');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { protect, authorize } = require('../middleware/auth');
const { writeActionLimiter } = require('../middleware/rateLimiters');
const { createAuditLog } = require('../utils/auditLogger');
const { sendWhatsAppMessage } = require('../utils/whatsapp');
const { escapeRegex, parsePositiveInt, parsePagination, normalizeMobile } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

function formatEtaLabel(expectedAvailabilityDate, availabilityText) {
  const custom = String(availabilityText || '').trim();
  if (custom) return custom;
  if (expectedAvailabilityDate) {
    const dt = new Date(expectedAvailabilityDate);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    }
  }
  return 'soon';
}

// POST /api/product-requests - Customer submits a product request
router.post('/', protect, writeActionLimiter, async (req, res) => {
  try {
    const productName = String(req.body?.productName || '').trim();
    const brand = String(req.body?.brand || '').trim().slice(0, 100);
    const packSize = String(req.body?.packSize || '').trim().slice(0, 60);
    const unit = String(req.body?.unit || 'packet').trim().slice(0, 30) || 'packet';
    const notes = String(req.body?.notes || '').trim().slice(0, 500);
    const whatsappConsent = Boolean(req.body?.whatsappConsent);

    if (productName.length < 2 || productName.length > 200) {
      return res.status(400).json({ success: false, message: 'Product name must be between 2 and 200 characters.' });
    }

    let quantityRequested = 1;
    if (req.body?.quantityRequested !== undefined && req.body?.quantityRequested !== '') {
      quantityRequested = parsePositiveInt(req.body.quantityRequested, 'quantityRequested');
    }

    let expectedPrice;
    if (req.body?.expectedPrice !== undefined && req.body?.expectedPrice !== null && req.body?.expectedPrice !== '') {
      const parsedPrice = Number(req.body.expectedPrice);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 1000000) {
        return res.status(400).json({ success: false, message: 'Expected price must be a valid non-negative number.' });
      }
      expectedPrice = Math.round(parsedPrice * 100) / 100;
    }

    const normalizedKey = ProductRequest.normalizeKey({ productName, brand, packSize });
    if (!normalizedKey) {
      return res.status(400).json({ success: false, message: 'Please enter a valid product name.' });
    }

    // Prevent duplicate pending request from the same customer for the same product
    const existingOwnPending = await ProductRequest.findOne({
      user: req.user._id,
      normalizedKey,
      status: 'pending'
    });
    if (existingOwnPending) {
      return res.status(409).json({
        success: false,
        message: `You already have a pending request for "${existingOwnPending.productName}".`,
        data: existingOwnPending
      });
    }

    const requester = await User.findById(req.user._id).select('name mobile whatsappNumber whatsappConsent');
    let contactMobile = requester?.whatsappNumber || requester?.mobile || '';
    if (req.body?.contactMobile) {
      const norm = normalizeMobile(req.body.contactMobile);
      if (!norm) {
        return res.status(400).json({ success: false, message: 'Invalid mobile number format (10 digits required).' });
      }
      contactMobile = norm;
    }

    const created = await ProductRequest.create({
      user: req.user._id,
      productName,
      brand,
      packSize,
      quantityRequested,
      unit,
      expectedPrice,
      notes,
      normalizedKey,
      whatsappConsent,
      contactMobile
    });

    if (whatsappConsent && requester && !requester.whatsappConsent) {
      requester.whatsappConsent = true;
      if (contactMobile && !requester.whatsappNumber) requester.whatsappNumber = contactMobile;
      await requester.save();
    }

    const groupCount = await ProductRequest.countDocuments({ normalizedKey, status: 'pending' });

    await Notification.create({
      title: 'New Customer Product Request',
      message: `${requester?.name || 'A customer'} requested "${productName}"${packSize ? ` (${packSize})` : ''} — Qty ${quantityRequested}. (${groupCount} pending request${groupCount > 1 ? 's' : ''} for this item)`,
      type: 'product_request',
      priority: 'normal',
      recipientRole: 'admin',
      link: '/admin/product-requests',
      metadata: { requestId: created._id, normalizedKey, groupCount }
    });

    await createAuditLog(
      req.user._id,
      'product_request_create',
      'product_request',
      created._id,
      { productName, brand, packSize, quantityRequested, whatsappConsent },
      req
    );

    res.status(201).json({
      success: true,
      message: 'Product request submitted successfully. We will notify you once reviewed.',
      data: created,
      groupedPendingCount: groupCount
    });
  } catch (error) {
    console.error('❌ product-requests create error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/product-requests/my - Logged-in customer's product requests & status
router.get('/my', protect, async (req, res) => {
  try {
    const { page = 1, limit = 20, status } = req.query;
    const paging = parsePagination(page, limit, 50);
    const query = { user: req.user._id };
    if (status && ['pending', 'approved', 'rejected', 'fulfilled'].includes(status)) {
      query.status = status;
    }

    const [total, requests] = await Promise.all([
      ProductRequest.countDocuments(query),
      ProductRequest.find(query)
        .populate('reviewedBy', 'name')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: requests,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ product-requests/my error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/product-requests - Admin/Manager view with grouped demand summary + full history
router.get('/', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { status = 'all', search = '', page = 1, limit = 25 } = req.query;
    const paging = parsePagination(page, limit, 100);

    const query = {};
    if (status && status !== 'all' && ['pending', 'approved', 'rejected', 'fulfilled'].includes(status)) {
      query.status = status;
    }
    if (search) {
      const safe = escapeRegex(search);
      query.$or = [
        { productName: { $regex: safe, $options: 'i' } },
        { brand: { $regex: safe, $options: 'i' } },
        { packSize: { $regex: safe, $options: 'i' } }
      ];
    }

    const [total, requests, groupedSummary, statusCounts] = await Promise.all([
      ProductRequest.countDocuments(query),
      ProductRequest.find(query)
        .populate('user', 'name mobile email customerType')
        .populate('reviewedBy', 'name role')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean(),
      ProductRequest.aggregate([
        {
          $group: {
            _id: '$normalizedKey',
            sampleName: { $first: '$productName' },
            brand: { $first: '$brand' },
            packSize: { $first: '$packSize' },
            totalRequests: { $sum: 1 },
            pendingRequests: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
            approvedRequests: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
            totalQuantityRequested: { $sum: '$quantityRequested' },
            uniqueCustomers: { $addToSet: '$user' },
            latestRequestAt: { $max: '$createdAt' }
          }
        },
        {
          $project: {
            normalizedKey: '$_id',
            sampleName: 1,
            brand: 1,
            packSize: 1,
            totalRequests: 1,
            pendingRequests: 1,
            approvedRequests: 1,
            totalQuantityRequested: 1,
            uniqueCustomerCount: { $size: '$uniqueCustomers' },
            latestRequestAt: 1
          }
        },
        { $sort: { pendingRequests: -1, totalRequests: -1, latestRequestAt: -1 } },
        { $limit: 50 }
      ]),
      ProductRequest.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ])
    ]);

    const counts = { pending: 0, approved: 0, rejected: 0, fulfilled: 0 };
    for (const s of statusCounts) counts[s._id] = s.count;

    res.json({
      success: true,
      data: requests,
      groupedSummary,
      counts,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ product-requests list error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/product-requests/:id/approve - Admin approves request (+ optional grouped pending requests)
router.post('/:id/approve', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid request ID' });
    }
    const target = await ProductRequest.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Product request not found' });
    }
    if (target.status !== 'pending') {
      return res.status(400).json({ success: false, message: `Request is already ${target.status}` });
    }

    let expectedAvailabilityDate;
    if (req.body?.expectedAvailabilityDate) {
      const parsedDate = new Date(req.body.expectedAvailabilityDate);
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid expected availability date' });
      }
      expectedAvailabilityDate = parsedDate;
    }

    const availabilityText = String(req.body?.availabilityText || '').trim().slice(0, 120);
    if (!expectedAvailabilityDate && !availabilityText) {
      return res.status(400).json({
        success: false,
        message: 'Please provide an expected availability date or ETA (e.g. "2 days").'
      });
    }
    const adminNotes = String(req.body?.adminNotes || '').trim().slice(0, 500);
    const approveGroup = Boolean(req.body?.approveGroup);

    const targets = approveGroup
      ? await ProductRequest.find({ normalizedKey: target.normalizedKey, status: 'pending' })
      : [target];

    const customerIds = [...new Set(targets.map((d) => String(d.user)).filter(Boolean))];
    const customerUsers = customerIds.length
      ? await User.find({ _id: { $in: customerIds } }).select('name mobile whatsappNumber whatsappConsent').lean()
      : [];
    const userById = new Map(customerUsers.map((u) => [String(u._id), u]));

    const etaLabel = formatEtaLabel(expectedAvailabilityDate, availabilityText);
    const reviewedAt = new Date();
    const notificationsToCreate = [];
    const bulkOps = [];
    const notificationResults = [];

    for (const doc of targets) {
      doc.status = 'approved';
      doc.expectedAvailabilityDate = expectedAvailabilityDate || undefined;
      doc.availabilityText = availabilityText || '';
      doc.adminNotes = adminNotes || '';
      doc.reviewedBy = req.user._id;
      doc.reviewedAt = reviewedAt;

      const customerUser = userById.get(String(doc.user));

      notificationsToCreate.push({
        title: 'Product Request Approved',
        message: `Good news! Your request for "${doc.productName}"${doc.packSize ? ` (${doc.packSize})` : ''} has been approved. Expected availability: ${etaLabel}.`,
        type: 'product_request',
        priority: 'normal',
        recipient: doc.user,
        link: '/product-requests',
        metadata: { requestId: doc._id, status: 'approved', availabilityText: etaLabel }
      });

      const waResult = await sendWhatsAppMessage({
        mobile: doc.contactMobile || customerUser?.whatsappNumber || customerUser?.mobile,
        hasConsent: Boolean(doc.whatsappConsent),
        text: `Ganesh Trades Update: Your requested product "${doc.productName}"${doc.packSize ? ` (${doc.packSize})` : ''} has been APPROVED and will be available ${etaLabel}.`,
        templateName: process.env.WHATSAPP_TEMPLATE_PRODUCT_REQUEST_APPROVED,
        templateParams: [customerUser?.name || 'Customer', doc.productName, etaLabel]
      });

      const notificationLog = {
        inAppSent: true,
        whatsappAttempted: waResult.attempted,
        whatsappSent: waResult.sent,
        whatsappStatus: waResult.status,
        whatsappMessageId: waResult.messageId || '',
        whatsappError: waResult.error || '',
        attemptedAt: waResult.attemptedAt
      };
      doc.notificationLog = notificationLog;

      bulkOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              status: 'approved',
              expectedAvailabilityDate: expectedAvailabilityDate || null,
              availabilityText: availabilityText || '',
              adminNotes: adminNotes || '',
              reviewedBy: req.user._id,
              reviewedAt,
              notificationLog
            }
          }
        }
      });

      notificationResults.push({ requestId: doc._id, whatsapp: waResult });
    }

    if (notificationsToCreate.length > 0) {
      await Notification.insertMany(notificationsToCreate);
    }
    if (bulkOps.length > 0) {
      await ProductRequest.bulkWrite(bulkOps);
    }

    const updatedTarget = targets.find((d) => String(d._id) === String(target._id)) || target;

    await createAuditLog(
      req.user._id,
      'product_request_approve',
      'product_request',
      target._id,
      {
        productName: target.productName,
        approvedCount: targets.length,
        availabilityText: etaLabel,
        whatsappStatuses: notificationResults.map((r) => r.whatsapp.status)
      },
      req
    );

    res.json({
      success: true,
      message: `${targets.length} product request(s) approved`,
      data: updatedTarget,
      approvedCount: targets.length,
      notificationResults
    });
  } catch (error) {
    console.error('❌ product-requests approve error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/product-requests/:id/reject - Admin rejects request with optional reason
router.post('/:id/reject', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid request ID' });
    }
    const target = await ProductRequest.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Product request not found' });
    }
    if (target.status !== 'pending') {
      return res.status(400).json({ success: false, message: `Request is already ${target.status}` });
    }

    const rejectionReason = String(req.body?.rejectionReason || '').trim().slice(0, 500);
    const adminNotes = String(req.body?.adminNotes || '').trim().slice(0, 500);
    const rejectGroup = Boolean(req.body?.rejectGroup);

    const targets = rejectGroup
      ? await ProductRequest.find({ normalizedKey: target.normalizedKey, status: 'pending' })
      : [target];

    const customerIds = [...new Set(targets.map((d) => String(d.user)).filter(Boolean))];
    const customerUsers = customerIds.length
      ? await User.find({ _id: { $in: customerIds } }).select('name mobile whatsappNumber whatsappConsent').lean()
      : [];
    const userById = new Map(customerUsers.map((u) => [String(u._id), u]));

    const reviewedAt = new Date();
    const notificationsToCreate = [];
    const bulkOps = [];
    const notificationResults = [];

    for (const doc of targets) {
      doc.status = 'rejected';
      doc.rejectionReason = rejectionReason;
      doc.adminNotes = adminNotes;
      doc.reviewedBy = req.user._id;
      doc.reviewedAt = reviewedAt;

      const customerUser = userById.get(String(doc.user));

      notificationsToCreate.push({
        title: 'Product Request Update',
        message: `Your request for "${doc.productName}" could not be fulfilled right now.${rejectionReason ? ` Reason: ${rejectionReason}` : ''}`,
        type: 'product_request',
        priority: 'normal',
        recipient: doc.user,
        link: '/product-requests',
        metadata: { requestId: doc._id, status: 'rejected', rejectionReason }
      });

      const waResult = await sendWhatsAppMessage({
        mobile: doc.contactMobile || customerUser?.whatsappNumber || customerUser?.mobile,
        hasConsent: Boolean(doc.whatsappConsent),
        text: `Ganesh Trades Update: Your requested product "${doc.productName}" was not approved at this time.${rejectionReason ? ` Reason: ${rejectionReason}` : ''}`,
        templateName: process.env.WHATSAPP_TEMPLATE_PRODUCT_REQUEST_REJECTED,
        templateParams: [customerUser?.name || 'Customer', doc.productName, rejectionReason || 'Currently unavailable from supplier']
      });

      const notificationLog = {
        inAppSent: true,
        whatsappAttempted: waResult.attempted,
        whatsappSent: waResult.sent,
        whatsappStatus: waResult.status,
        whatsappMessageId: waResult.messageId || '',
        whatsappError: waResult.error || '',
        attemptedAt: waResult.attemptedAt
      };
      doc.notificationLog = notificationLog;

      bulkOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              status: 'rejected',
              rejectionReason,
              adminNotes,
              reviewedBy: req.user._id,
              reviewedAt,
              notificationLog
            }
          }
        }
      });

      notificationResults.push({ requestId: doc._id, whatsapp: waResult });
    }

    if (notificationsToCreate.length > 0) {
      await Notification.insertMany(notificationsToCreate);
    }
    if (bulkOps.length > 0) {
      await ProductRequest.bulkWrite(bulkOps);
    }

    const updatedTarget = targets.find((d) => String(d._id) === String(target._id)) || target;

    await createAuditLog(
      req.user._id,
      'product_request_reject',
      'product_request',
      target._id,
      {
        productName: target.productName,
        rejectedCount: targets.length,
        rejectionReason,
        whatsappStatuses: notificationResults.map((r) => r.whatsapp.status)
      },
      req
    );

    res.json({
      success: true,
      message: `${targets.length} product request(s) rejected`,
      data: updatedTarget,
      rejectedCount: targets.length,
      notificationResults
    });
  } catch (error) {
    console.error('❌ product-requests reject error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// PUT /api/product-requests/:id/fulfill - Admin marks an approved request as fulfilled/in-stock
router.put('/:id/fulfill', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid request ID' });
    }
    const target = await ProductRequest.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Product request not found' });
    }
    if (!['pending', 'approved'].includes(target.status)) {
      return res.status(400).json({ success: false, message: `Cannot fulfill a ${target.status} request` });
    }

    target.status = 'fulfilled';
    target.fulfilledAt = new Date();
    if (!target.reviewedBy) {
      target.reviewedBy = req.user._id;
      target.reviewedAt = new Date();
    }

    const customerUser = await User.findById(target.user).select('name mobile whatsappNumber whatsappConsent');

    await Notification.create({
      title: 'Requested Product Now Available!',
      message: `"${target.productName}"${target.packSize ? ` (${target.packSize})` : ''} is now stocked and available on Ganesh Trades!`,
      type: 'new_product',
      priority: 'normal',
      recipient: target.user,
      link: `/products?search=${encodeURIComponent(target.productName)}`,
      metadata: { requestId: target._id, status: 'fulfilled' }
    });

    const waResult = await sendWhatsAppMessage({
      mobile: target.contactMobile || customerUser?.whatsappNumber || customerUser?.mobile,
      hasConsent: Boolean(target.whatsappConsent),
      text: `Ganesh Trades: Good news! "${target.productName}"${target.packSize ? ` (${target.packSize})` : ''} is now in stock and available to order.`
    });

    target.notificationLog = {
      inAppSent: true,
      whatsappAttempted: waResult.attempted,
      whatsappSent: waResult.sent,
      whatsappStatus: waResult.status,
      whatsappMessageId: waResult.messageId || '',
      whatsappError: waResult.error || '',
      attemptedAt: waResult.attemptedAt
    };
    await target.save();

    await createAuditLog(
      req.user._id,
      'product_request_fulfill',
      'product_request',
      target._id,
      { productName: target.productName, whatsappStatus: waResult.status },
      req
    );

    res.json({
      success: true,
      message: 'Product request marked as fulfilled',
      data: target,
      whatsappNotification: waResult
    });
  } catch (error) {
    console.error('❌ product-requests fulfill error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
