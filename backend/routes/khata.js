const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const User = require('../models/User');
const Settlement = require('../models/Settlement');
const Payment = require('../models/Payment');
const CreditTransaction = require('../models/CreditTransaction');
const KhataAuditLog = require('../models/KhataAuditLog');
const Notification = require('../models/Notification');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { sendWhatsAppMessage } = require('../utils/whatsapp');
const { escapeRegex, parsePagination } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

// GET /api/khata/customers - List registered customers with Khata balance, status, and last payment date
router.get('/customers', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const {
      search = '',
      customerType = '',
      khataStatus = 'all',
      page = 1,
      limit = 20
    } = req.query;

    const query = { role: 'customer', deletedAt: { $exists: false } };
    if (customerType && ['public', 'hotel', 'pg_hostel'].includes(customerType)) {
      query.customerType = customerType;
    }
    if (khataStatus === 'locked') {
      query.khataLocked = true;
    } else if (khataStatus === 'unlocked') {
      query.khataLocked = { $ne: true };
    } else if (khataStatus === 'with_balance') {
      query.$or = [{ creditBalance: { $gt: 0 } }, { pendingAmount: { $gt: 0 } }];
    }

    if (search) {
      const safe = escapeRegex(search);
      const searchClause = [
        { name: { $regex: safe, $options: 'i' } },
        { mobile: { $regex: safe, $options: 'i' } },
        { email: { $regex: safe, $options: 'i' } }
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchClause }];
        delete query.$or;
      } else {
        query.$or = searchClause;
      }
    }

    const paging = parsePagination(page, limit, 100);
    const total = await User.countDocuments(query);

    const customers = await User.find(query)
      .select('name mobile email customerType isActive creditLimit creditBalance pendingAmount khataLocked khataLockReason khataLockedAt khataUnlockedAt whatsappConsent whatsappNumber createdAt')
      .populate('khataLockedBy', 'name role')
      .populate('khataUnlockedBy', 'name role')
      .sort('-creditBalance -pendingAmount -createdAt')
      .skip(paging.skip)
      .limit(paging.limit)
      .lean();

    const customerIds = customers.map((c) => c._id);

    const [settlementDates, paymentDates, creditTxDates, summaryAgg] = await Promise.all([
      customerIds.length
        ? Settlement.aggregate([
            { $match: { user: { $in: customerIds } } },
            { $group: { _id: '$user', lastDate: { $max: '$createdAt' } } }
          ])
        : [],
      customerIds.length
        ? Payment.aggregate([
            { $match: { user: { $in: customerIds }, paymentStatus: 'completed' } },
            { $group: { _id: '$user', lastDate: { $max: '$createdAt' } } }
          ])
        : [],
      customerIds.length
        ? CreditTransaction.aggregate([
            { $match: { user: { $in: customerIds }, type: 'credit' } },
            { $group: { _id: '$user', lastDate: { $max: '$createdAt' } } }
          ])
        : [],
      User.aggregate([
        { $match: { role: 'customer', deletedAt: { $exists: false } } },
        {
          $group: {
            _id: null,
            totalCustomers: { $sum: 1 },
            lockedCount: { $sum: { $cond: [{ $eq: ['$khataLocked', true] }, 1, 0] } },
            totalCreditBalance: { $sum: '$creditBalance' },
            totalPendingAmount: { $sum: '$pendingAmount' }
          }
        }
      ])
    ]);

    const lastDateMap = new Map();
    for (const list of [settlementDates, paymentDates, creditTxDates]) {
      for (const row of list) {
        const key = String(row._id);
        const existing = lastDateMap.get(key);
        if (!existing || new Date(row.lastDate) > new Date(existing)) {
          lastDateMap.set(key, row.lastDate);
        }
      }
    }

    const enriched = customers.map((c) => ({
      ...c,
      khataLocked: Boolean(c.khataLocked),
      totalOutstanding: Math.round(((c.creditBalance || 0) + (c.pendingAmount || 0)) * 100) / 100,
      lastPaymentDate: lastDateMap.get(String(c._id)) || null
    }));

    const summary = summaryAgg[0] || {
      totalCustomers: 0,
      lockedCount: 0,
      totalCreditBalance: 0,
      totalPendingAmount: 0
    };

    res.json({
      success: true,
      data: enriched,
      summary,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ khata customers error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/khata/transactions - Global Khata transaction & lock/unlock audit feed
router.get('/transactions', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { page = 1, limit = 20, userId } = req.query;
    const paging = parsePagination(page, limit, 100);

    const txQuery = {};
    const auditQuery = {};
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      txQuery.user = userId;
      auditQuery.customer = userId;
    }

    const [txTotal, transactions, auditLogs] = await Promise.all([
      CreditTransaction.countDocuments(txQuery),
      CreditTransaction.find(txQuery)
        .populate('user', 'name mobile customerType khataLocked')
        .populate('referenceOrder', 'orderNumber finalAmount')
        .populate('referenceSettlement', 'amount paymentMethod')
        .populate('loggedBy', 'name role')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean(),
      KhataAuditLog.find(auditQuery)
        .populate('customer', 'name mobile customerType')
        .populate('performedBy', 'name role')
        .sort('-createdAt')
        .limit(50)
        .lean()
    ]);

    res.json({
      success: true,
      data: {
        transactions,
        auditLogs
      },
      pagination: {
        total: txTotal,
        page: paging.page,
        pages: Math.max(1, Math.ceil(txTotal / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ khata transactions error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/khata/:id/history - Customer Khata ledger & lock/unlock audit history
router.get('/:id/history', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }
    const customer = await User.findById(req.params.id)
      .select('name mobile email customerType isActive creditBalance creditLimit pendingAmount khataLocked khataLockReason khataLockedAt khataUnlockedAt whatsappConsent whatsappNumber')
      .populate('khataLockedBy', 'name role')
      .populate('khataUnlockedBy', 'name role')
      .lean();

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const { page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);

    const [txTotal, transactions, lockHistory] = await Promise.all([
      CreditTransaction.countDocuments({ user: customer._id }),
      CreditTransaction.find({ user: customer._id })
        .populate('referenceOrder', 'orderNumber finalAmount')
        .populate('referenceSettlement', 'amount paymentMethod')
        .populate('loggedBy', 'name role')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean(),
      KhataAuditLog.find({ customer: customer._id })
        .populate('performedBy', 'name role')
        .sort('-createdAt')
        .lean()
    ]);

    res.json({
      success: true,
      data: {
        customer,
        transactions,
        lockHistory,
        pagination: {
          total: txTotal,
          page: paging.page,
          pages: Math.max(1, Math.ceil(txTotal / paging.limit))
        }
      }
    });
  } catch (error) {
    console.error('❌ khata history error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/khata/:id/lock - Lock customer Khata (admin only)
router.post('/:id/lock', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3 || reason.length > 500) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a clear lock reason (3 to 500 characters).'
      });
    }

    const customer = await User.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    if (customer.role !== 'customer') {
      return res.status(400).json({ success: false, message: 'Khata lock applies only to customer accounts' });
    }
    if (customer.khataLocked) {
      return res.status(400).json({ success: false, message: 'Customer Khata is already locked' });
    }

    customer.khataLocked = true;
    customer.khataLockReason = reason;
    customer.khataLockedAt = new Date();
    customer.khataLockedBy = req.user._id;
    await customer.save();

    // Send in-app notification to customer (account login and prepaid/COD orders remain active)
    await Notification.create({
      title: 'Khata (Credit) Facility Locked',
      message: `Your Ganesh Trades Khata credit facility has been locked. Reason: ${reason}. You can still view past invoices/balances and place prepaid or Cash on Delivery orders.`,
      type: 'khata',
      priority: 'high',
      recipient: customer._id,
      link: '/profile',
      metadata: { action: 'locked', reason }
    });

    const waResult = await sendWhatsAppMessage({
      mobile: customer.whatsappNumber || customer.mobile,
      hasConsent: Boolean(customer.whatsappConsent),
      text: `Ganesh Trades Notice: Your Khata (credit) account has been temporarily locked. Reason: ${reason}. Outstanding Khata balance: ₹${customer.creditBalance || 0}. You can continue ordering via UPI/Card or Cash on Delivery.`,
      templateName: process.env.WHATSAPP_TEMPLATE_KHATA_LOCKED,
      templateParams: [customer.name, reason, String(customer.creditBalance || 0)]
    });

    const khataLog = await KhataAuditLog.create({
      customer: customer._id,
      action: 'locked',
      reason,
      outstandingBalanceAtAction: customer.creditBalance || 0,
      creditLimitAtAction: customer.creditLimit || 0,
      performedBy: req.user._id,
      notificationStatus: {
        inAppSent: true,
        whatsappAttempted: waResult.attempted,
        whatsappSent: waResult.sent,
        whatsappStatus: waResult.status,
        whatsappError: waResult.error || ''
      }
    });

    await createAuditLog(
      req.user._id,
      'khata_lock',
      'khata_control',
      customer._id,
      { reason, creditBalance: customer.creditBalance, whatsappStatus: waResult.status },
      req
    );

    res.json({
      success: true,
      message: `Khata locked for ${customer.name}`,
      data: {
        customer: {
          _id: customer._id,
          name: customer.name,
          khataLocked: customer.khataLocked,
          khataLockReason: customer.khataLockReason,
          khataLockedAt: customer.khataLockedAt,
          creditBalance: customer.creditBalance,
          creditLimit: customer.creditLimit,
          isActive: customer.isActive
        },
        auditEntry: khataLog,
        whatsappNotification: waResult
      }
    });
  } catch (error) {
    console.error('❌ khata lock error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/khata/:id/unlock - Unlock customer Khata (admin only)
router.post('/:id/unlock', protect, authorize('admin'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3 || reason.length > 500) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a clear unlock reason (3 to 500 characters).'
      });
    }

    const customer = await User.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    if (customer.role !== 'customer') {
      return res.status(400).json({ success: false, message: 'Khata unlock applies only to customer accounts' });
    }
    if (!customer.khataLocked) {
      return res.status(400).json({ success: false, message: 'Customer Khata is already unlocked' });
    }

    customer.khataLocked = false;
    customer.khataLockReason = '';
    customer.khataUnlockedAt = new Date();
    customer.khataUnlockedBy = req.user._id;
    await customer.save();

    await Notification.create({
      title: 'Khata (Credit) Facility Unlocked',
      message: `Your Ganesh Trades Khata credit facility has been unlocked${reason ? ` (${reason})` : ''}. You may use your eligible credit limit again.`,
      type: 'khata',
      priority: 'normal',
      recipient: customer._id,
      link: '/cart',
      metadata: { action: 'unlocked', reason }
    });

    const waResult = await sendWhatsAppMessage({
      mobile: customer.whatsappNumber || customer.mobile,
      hasConsent: Boolean(customer.whatsappConsent),
      text: `Ganesh Trades Notice: Your Khata (credit) facility is now unlocked. Available credit limit: ₹${Math.max(0, (customer.creditLimit || 0) - (customer.creditBalance || 0))}.`,
      templateName: process.env.WHATSAPP_TEMPLATE_KHATA_UNLOCKED,
      templateParams: [customer.name, String(Math.max(0, (customer.creditLimit || 0) - (customer.creditBalance || 0)))]
    });

    const khataLog = await KhataAuditLog.create({
      customer: customer._id,
      action: 'unlocked',
      reason,
      outstandingBalanceAtAction: customer.creditBalance || 0,
      creditLimitAtAction: customer.creditLimit || 0,
      performedBy: req.user._id,
      notificationStatus: {
        inAppSent: true,
        whatsappAttempted: waResult.attempted,
        whatsappSent: waResult.sent,
        whatsappStatus: waResult.status,
        whatsappError: waResult.error || ''
      }
    });

    await createAuditLog(
      req.user._id,
      'khata_unlock',
      'khata_control',
      customer._id,
      { reason, creditBalance: customer.creditBalance, whatsappStatus: waResult.status },
      req
    );

    res.json({
      success: true,
      message: `Khata unlocked for ${customer.name}`,
      data: {
        customer: {
          _id: customer._id,
          name: customer.name,
          khataLocked: customer.khataLocked,
          khataLockReason: customer.khataLockReason,
          khataUnlockedAt: customer.khataUnlockedAt,
          creditBalance: customer.creditBalance,
          creditLimit: customer.creditLimit,
          isActive: customer.isActive
        },
        auditEntry: khataLog,
        whatsappNotification: waResult
      }
    });
  } catch (error) {
    console.error('❌ khata unlock error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
