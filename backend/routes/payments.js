const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const router = express.Router();
const Payment = require('../models/Payment');
const Order = require('../models/Order');
const User = require('../models/User');
const Settlement = require('../models/Settlement');
const CreditTransaction = require('../models/CreditTransaction');
const WebhookEvent = require('../models/WebhookEvent');
const Settings = require('../models/Settings');
const { protect, authorize } = require('../middleware/auth');
const { checkoutLimiter } = require('../middleware/rateLimiters');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { createAuditLog } = require('../utils/auditLogger');
const { parsePositiveNumber, parsePagination, escapeRegex, parseObjectId, parseEnum } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { withTransaction } = require('../utils/transaction');
const { invalidateCache } = require('../utils/cache');
const { getAllowedOrigins, isOriginAllowed } = require('../utils/origin');
const logger = require('../utils/logger');
const {
  isCashfreeConfigured,
  getCashfreeMode,
  createCashfreeOrder,
  fetchCashfreeOrder,
  fetchCashfreePayments,
  verifyCashfreeWebhookSignature,
  mapCashfreePaymentMethod
} = require('../services/cashfreeService');
const {
  EPSILON,
  round2,
  getOrderPaidTotal,
  getOrderSettledTotal,
  allocateToOrders,
  recomputeOrderPaymentStatus,
  recomputeOrdersPaymentStatus
} = require('../services/ledgerService');

const sessionOptions = (session) => (session ? { session } : {});

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.exposed = true;
  return err;
}

// POST /api/payments - Record payment
router.post('/', protect, authorize('admin', 'manager'), idempotencyMiddleware('POST:/api/payments'), async (req, res) => {
  try {
    const userId = parseObjectId(req.body.userId, 'userId');
    const orderId = parseObjectId(req.body.orderId, 'orderId');
    const paymentMethod = parseEnum(req.body.paymentMethod, ['cash', 'upi', 'card', 'credit', 'bank_transfer'], 'paymentMethod');
    const notes = typeof req.body.notes === 'string' ? req.body.notes.slice(0, 500) : undefined;
    const amount = parsePositiveNumber(req.body.amount, 'amount');

    const payment = await withTransaction(async (session) => {
      const orderQuery = Order.findById(orderId);
      if (session) orderQuery.session(session);
      const order = await orderQuery;
      if (!order) throw httpError(404, 'Order not found');
      if (order.orderStatus === 'cancelled') {
        throw httpError(400, 'Order is cancelled and cannot receive payment');
      }
      if (order.user.toString() !== String(userId)) {
        throw httpError(400, 'Payment user does not match order owner');
      }

      const alreadyPaid = await getOrderPaidTotal(order._id, session);
      const alreadySettled = await getOrderSettledTotal(order._id, session);
      const outstanding = round2(Math.max(0, round2(order.finalAmount) - alreadyPaid - alreadySettled));
      if (outstanding <= EPSILON) throw httpError(400, 'Order is already fully paid');
      if (amount > outstanding + EPSILON) {
        throw httpError(400, `Payment exceeds outstanding amount of ₹${outstanding}`);
      }

      const userQuery = User.findById(userId);
      if (session) userQuery.session(session);
      const user = await userQuery;
      if (!user) throw httpError(404, 'User not found');

      const ledgerField = order.paymentMethod === 'credit' ? 'creditBalance' : 'pendingAmount';
      const currentBalance = round2(user[ledgerField]);
      if (amount > currentBalance + EPSILON) {
        throw httpError(
          409,
          `Ledger inconsistency: ${ledgerField} is ₹${currentBalance}, but the payment is ₹${amount}. Reconcile the account before recording this payment.`
        );
      }

      const [created] = await Payment.create([{
        user: userId,
        order: orderId,
        amount,
        paymentMethod,
        paymentStatus: 'completed',
        notes,
        receivedBy: req.user._id
      }], sessionOptions(session));

      const totalPaid = round2(alreadyPaid + alreadySettled + amount);
      order.paymentStatus = totalPaid >= round2(order.finalAmount) - EPSILON ? 'paid' : 'partial';
      await order.save(session ? { session } : undefined);

      user[ledgerField] = round2(currentBalance - amount);
      await user.save(session ? { session } : undefined);

      if (order.paymentMethod === 'credit') {
        await CreditTransaction.create([{
          user: userId,
          amount,
          type: 'credit',
          referenceOrder: order._id,
          description: `Payment for order #${order.orderNumber}`,
          loggedBy: req.user._id
        }], sessionOptions(session));
      }

      return created;
    });

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, 'payment_create', 'payment', payment._id, { amount, orderId }, req);
    res.status(201).json({ success: true, message: 'Payment recorded', data: payment });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/payments
router.get('/', protect, async (req, res) => {
  try {
    const { page = 1, limit = 20, userId } = req.query;
    const paging = parsePagination(page, limit);
    const query = {};
    if (!['admin', 'manager'].includes(req.user.role)) {
      if (userId) {
        const requestedUserId = parseObjectId(userId, 'userId');
        if (requestedUserId !== req.user._id.toString()) {
          return res.status(403).json({ success: false, message: 'Not authorized to view other users\' payments' });
        }
      }
      query.user = req.user._id;
    } else if (userId) {
      query.user = parseObjectId(userId, 'userId');
    }

    const total = await Payment.countDocuments(query);
    const payments = await Payment.find(query).populate('user', 'name mobile').populate('order', 'orderNumber totalAmount').sort('-createdAt').skip(paging.skip).limit(paging.limit);
    res.json({ success: true, data: payments, pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) } });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/payments/pending
router.get('/pending', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { page = 1, limit = 20, search = '' } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = { pendingAmount: { $gt: 0 } };
    if (search) {
      const safe = escapeRegex(search);
      query.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { mobile: { $regex: safe, $options: 'i' } }
      ];
    }

    const [total, users] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .select('name mobile customerType pendingAmount')
        .sort('-pendingAmount')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: users,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/payments/settlement - Khata Settlement
router.post('/settlement', protect, authorize('admin', 'manager'), idempotencyMiddleware('POST:/api/payments/settlement'), async (req, res) => {
  try {
    const userId = parseObjectId(req.body.userId, 'userId');
    const { paymentMethod, referenceNumber, notes } = req.body;
    const amount = parsePositiveNumber(req.body.amount, 'amount');

    const settlement = await withTransaction(async (session) => {
      const userQuery = User.findById(userId);
      if (session) userQuery.session(session);
      const user = await userQuery;
      if (!user) throw httpError(404, 'User not found');

      const creditBefore = round2(user.creditBalance);
      const pendingBefore = round2(user.pendingAmount);
      const totalOutstanding = round2(creditBefore + pendingBefore);
      if (totalOutstanding <= EPSILON) {
        throw httpError(400, 'Customer has no outstanding balance');
      }
      if (amount > totalOutstanding + EPSILON) {
        throw httpError(400, `Settlement of ₹${amount} exceeds outstanding balance of ₹${totalOutstanding}`);
      }

      // Attribute the settlement to the customer's open invoices, oldest first,
      // so aging and cancellation reversal can see which order was paid.
      const { allocations, unallocated } = await allocateToOrders(userId, amount, session);

      let creditPortion = 0;
      let pendingPortion = 0;
      for (const allocation of allocations) {
        if (allocation.paymentMethod === 'credit') {
          creditPortion = round2(creditPortion + allocation.amount);
        } else {
          pendingPortion = round2(pendingPortion + allocation.amount);
        }
      }

      if (creditPortion > creditBefore + EPSILON || pendingPortion > pendingBefore + EPSILON) {
        throw httpError(
          409,
          'Ledger inconsistency: order attribution exceeds the customer ledger. Reconcile the account before recording this settlement.'
        );
      }

      // Any amount not attributable to an open order still reduces the ledger
      // credit-first, matching the historical settlement behaviour.
      let remainder = round2(unallocated);
      const extraCredit = round2(Math.min(remainder, round2(creditBefore - creditPortion)));
      creditPortion = round2(creditPortion + extraCredit);
      remainder = round2(remainder - extraCredit);
      pendingPortion = round2(pendingPortion + remainder);

      if (creditPortion > creditBefore + EPSILON || pendingPortion > pendingBefore + EPSILON) {
        throw httpError(
          409,
          'Ledger inconsistency: settlement exceeds the customer ledger. Reconcile the account before recording this settlement.'
        );
      }

      const [created] = await Settlement.create([{
        user: userId,
        amount,
        paymentMethod,
        referenceNumber,
        notes,
        allocations: allocations.map(({ order, amount: allocated }) => ({ order, amount: allocated })),
        processedBy: req.user._id
      }], sessionOptions(session));

      user.creditBalance = round2(creditBefore - creditPortion);
      user.pendingAmount = round2(pendingBefore - pendingPortion);
      await user.save(session ? { session } : undefined);

      if (allocations.length > 0) {
        await recomputeOrdersPaymentStatus(allocations.map((a) => a.order), session);
      }

      await CreditTransaction.create([{
        user: userId,
        amount,
        type: 'credit', // Credit back to their account
        referenceSettlement: created._id,
        description: `Settlement via ${paymentMethod}`
      }], sessionOptions(session));

      return created;
    });

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, 'settlement_create', 'settlement', settlement._id, { amount }, req);
    res.status(201).json({ success: true, message: 'Settlement recorded', data: settlement });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// ─── Online Payment Gateway (Cashfree PG + Dev/Test Simulation Fallback) ────────
const CASHFREE_SESSION_REUSE_WINDOW_MS = 10 * 60 * 1000;

function resolveFrontendOrigin(req) {
  const reqOrigin = req.get('origin');
  if (reqOrigin && isOriginAllowed(reqOrigin)) {
    return reqOrigin.replace(/\/+$/, '');
  }
  const origins = getAllowedOrigins();
  if (origins.length > 0) {
    return String(origins[0]).replace(/\/+$/, '');
  }
  const fallback = String(process.env.FRONTEND_URL || 'https://ganeshtrades.vercel.app').split(',')[0].trim();
  return fallback.replace(/\/+$/, '');
}

function resolveWebhookNotifyUrl() {
  const explicit = String(process.env.CASHFREE_WEBHOOK_URL || '').trim();
  if (explicit) return explicit;
  const backendBase = String(process.env.BACKEND_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (backendBase && /^https:\/\//i.test(backendBase)) {
    return `${backendBase}/api/payments/cashfree/webhook`;
  }
  return undefined;
}

function extractCustomerPhone(user) {
  const digits = String(user?.mobile || user?.whatsappNumber || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

function buildGatewayOrderId(orderId) {
  return `gt_${String(orderId).slice(-8)}_${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Atomically marks a gateway payment as completed, updates the parent order
 * paymentStatus, adjusts customer pendingAmount/creditBalance, and logs
 * CreditTransaction / Notification idempotently across both /verify and webhooks.
 */
async function settleGatewayPayment({
  gatewayOrderId,
  userId,
  gatewayPaymentId,
  gatewaySignature,
  cfPaymentId,
  actualMethodFields,
  expectedAmount,
  expectedCurrency
}) {
  const result = await withTransaction(async (session) => {
    const queryFilter = userId ? { gatewayOrderId, user: userId } : { gatewayOrderId };
    const paymentQuery = Payment.findOne(queryFilter);
    if (session) paymentQuery.session(session);
    const payment = await paymentQuery;
    if (!payment) throw httpError(404, 'Payment not found');

    if (payment.paymentStatus === 'completed') {
      return { payment, order: null, alreadyVerified: true };
    }

    if (expectedCurrency && String(expectedCurrency).toUpperCase() !== 'INR') {
      throw httpError(400, `Unexpected payment currency: ${expectedCurrency}`);
    }
    if (expectedAmount != null && Math.abs(round2(expectedAmount) - round2(payment.amount)) > 0.01) {
      throw httpError(
        409,
        `Payment amount mismatch: expected ₹${round2(payment.amount)}, gateway reported ₹${round2(expectedAmount)}`
      );
    }

    const orderQuery = Order.findById(payment.order);
    if (session) orderQuery.session(session);
    const order = await orderQuery;

    if (order && order.orderStatus !== 'cancelled') {
      const userQuery = User.findById(payment.user);
      if (session) userQuery.session(session);
      const user = await userQuery;
      if (user) {
        const ledgerField = order.paymentMethod === 'credit' ? 'creditBalance' : 'pendingAmount';
        const currentBalance = round2(user[ledgerField]);
        if (payment.amount > currentBalance + EPSILON) {
          throw httpError(
            409,
            `Ledger inconsistency: ${ledgerField} is ₹${currentBalance}, but the verified payment is ₹${payment.amount}. Reconcile the account.`
          );
        }
      }
    }

    const methodPatch = actualMethodFields && typeof actualMethodFields === 'object' ? actualMethodFields : {};
    const updatedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, paymentStatus: { $ne: 'completed' } },
      {
        $set: {
          paymentStatus: 'completed',
          gatewayPaymentId,
          gatewaySignature: gatewaySignature || 'verified',
          ...(cfPaymentId ? { cfPaymentId } : {}),
          ...methodPatch
        }
      },
      { new: true, ...(session ? { session } : {}) }
    );

    if (!updatedPayment) {
      const freshQuery = Payment.findById(payment._id);
      if (session) freshQuery.session(session);
      const fresh = await freshQuery;
      return { payment: fresh || payment, order: null, alreadyVerified: true };
    }

    if (order) {
      await recomputeOrderPaymentStatus(order, session);

      // Update the customer's ledger. Gateway payments on credit (Khata) orders
      // reduce creditBalance (credit orders never book pendingAmount); every
      // other method reduces pendingAmount. If the order was already cancelled,
      // the still-owed balance was removed at cancellation time, so the verified
      // amount must not be subtracted a second time.
      if (order.orderStatus !== 'cancelled') {
        const userQuery = User.findById(payment.user);
        if (session) userQuery.session(session);
        const user = await userQuery;
        if (user) {
          const ledgerField = order.paymentMethod === 'credit' ? 'creditBalance' : 'pendingAmount';
          const currentBalance = round2(user[ledgerField]);
          if (updatedPayment.amount > currentBalance + EPSILON) {
            throw httpError(
              409,
              `Ledger inconsistency: ${ledgerField} is ₹${currentBalance}, but the verified payment is ₹${updatedPayment.amount}. Reconcile the account.`
            );
          }

          user[ledgerField] = round2(currentBalance - updatedPayment.amount);
          await user.save(session ? { session } : undefined);

          if (order.paymentMethod === 'credit') {
            await CreditTransaction.create([{
              user: payment.user,
              amount: updatedPayment.amount,
              type: 'credit',
              referenceOrder: order._id,
              description: `Online payment for order #${order.orderNumber}`
            }], sessionOptions(session));
          }
        }
      }
    }

    return { payment: updatedPayment, order, alreadyVerified: false };
  });

  if (!result.alreadyVerified) {
    const Notification = require('../models/Notification');
    await Notification.create({
      title: '💳 Payment Successful',
      message: `Your payment of ₹${result.payment.amount.toFixed(2)} for order #${result.order?.orderNumber || 'N/A'} has been confirmed.`,
      type: 'payment',
      recipient: result.payment.user,
      link: `/orders/${result.payment.order}`,
      priority: 'high'
    }).catch(() => {});

    await invalidateCache('dashboard').catch(() => {});
  }

  return result;
}

// POST /api/payments/create-order - Customer initiates online payment
router.post('/create-order', protect, checkoutLimiter, idempotencyMiddleware('POST:/api/payments/create-order'), async (req, res) => {
  try {
    const orderId = parseObjectId(req.body.orderId, 'orderId');
    const paymentMode = parseEnum(req.body.paymentMode, ['upi', 'debit_card', 'credit_card', 'net_banking'], 'paymentMode');

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }
    if (order.orderStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Order is cancelled and cannot be paid' });
    }

    // Only the genuinely outstanding amount may be charged. Prior manual
    // payments and attributed settlements must not be charged again.
    const alreadyPaid = await getOrderPaidTotal(order._id);
    const alreadySettled = await getOrderSettledTotal(order._id);
    const outstanding = round2(Math.max(0, round2(order.finalAmount) - alreadyPaid - alreadySettled));
    if (outstanding <= EPSILON) {
      return res.status(400).json({ success: false, message: 'Order is already paid' });
    }

    const paymentMethod = paymentMode === 'upi' ? 'upi' : paymentMode === 'net_banking' ? 'bank_transfer' : 'card';
    const settingsDoc = await Settings.findOne().lean();
    const cashfreeSettingOn = Boolean(settingsDoc?.isCashfreeEnabled || process.env.CASHFREE_ENABLED === 'true');
    const cashfreeConfigured = isCashfreeConfigured();
    const simulatedAllowed = process.env.ALLOW_SIMULATED_PAYMENTS === 'true' || process.env.NODE_ENV === 'test';

    if (cashfreeConfigured && !cashfreeSettingOn) {
      return res.status(403).json({
        success: false,
        code: 'CASHFREE_DISABLED',
        message: 'Cashfree online payment gateway is currently disabled. Please pay via UPI QR / UPI ID or Cash on Delivery.'
      });
    }

    const cashfreeEnabled = cashfreeSettingOn && cashfreeConfigured;

    if (!cashfreeEnabled && !simulatedAllowed) {
      if (!cashfreeSettingOn) {
        return res.status(403).json({
          success: false,
          code: 'CASHFREE_DISABLED',
          message: 'Cashfree online payment gateway is currently disabled. Please pay via UPI QR / UPI ID or Cash on Delivery.'
        });
      }
      return res.status(503).json({
        success: false,
        message: 'Cashfree payment gateway is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY.'
      });
    }

    // Resume path: reuse the most recent pending gateway payment for this order so a
    // customer retrying after an aborted payment attempt does not create orphan records.
    let payment = await Payment.findOne({ user: req.user._id, order: orderId, paymentStatus: 'pending' }).sort('-createdAt');

    if (cashfreeEnabled) {
      const customerPhone = extractCustomerPhone(req.user);
      if (!customerPhone) {
        return res.status(400).json({
          success: false,
          message: 'A valid 10-digit mobile number on your profile is required for online payment.'
        });
      }

      const frontendOrigin = resolveFrontendOrigin(req);
      const returnUrl = `${frontendOrigin}/orders/${order._id}`;
      const notifyUrl = resolveWebhookNotifyUrl();
      const cashfreeMode = getCashfreeMode();

      let reuseExistingSession = false;
      if (
        payment &&
        payment.gateway === 'cashfree' &&
        payment.paymentSessionId &&
        payment.gatewayOrderId &&
        Math.abs(round2(payment.amount) - outstanding) <= EPSILON
      ) {
        const ageMs = Date.now() - new Date(payment.updatedAt || payment.createdAt).getTime();
        if (ageMs < CASHFREE_SESSION_REUSE_WINDOW_MS) {
          try {
            const cfOrder = await fetchCashfreeOrder(payment.gatewayOrderId);
            if (cfOrder?.order_status === 'PAID') {
              const paymentsList = await fetchCashfreePayments(payment.gatewayOrderId).catch(() => []);
              const successPmt = paymentsList.find((p) => p?.payment_status === 'SUCCESS') || paymentsList[0];
              await settleGatewayPayment({
                gatewayOrderId: payment.gatewayOrderId,
                userId: req.user._id,
                gatewayPaymentId: String(successPmt?.cf_payment_id || cfOrder.cf_order_id || payment.gatewayOrderId),
                gatewaySignature: 'cashfree_pgfetch_verified',
                cfPaymentId: successPmt?.cf_payment_id ? String(successPmt.cf_payment_id) : undefined,
                actualMethodFields: mapCashfreePaymentMethod(successPmt),
                expectedAmount: cfOrder.order_amount,
                expectedCurrency: cfOrder.order_currency
              });
              return res.status(400).json({
                success: false,
                code: 'ORDER_ALREADY_PAID',
                message: 'Payment was already completed for this order. Refreshing order status.'
              });
            }
            if (cfOrder?.order_status === 'ACTIVE' && Math.abs(round2(cfOrder.order_amount) - outstanding) <= 0.01) {
              reuseExistingSession = true;
            }
          } catch {
            // Fall through to creating a fresh Cashfree order
          }
        }
      }

      if (reuseExistingSession && payment) {
        payment.paymentMode = paymentMode;
        payment.paymentMethod = paymentMethod;
        await payment.save();
      } else {
        const gatewayOrderId = buildGatewayOrderId(order._id);
        const cfCreated = await createCashfreeOrder({
          gatewayOrderId,
          amount: outstanding,
          customer: {
            id: req.user._id,
            phone: customerPhone,
            name: req.user.name,
            email: req.user.email
          },
          returnUrl,
          notifyUrl,
          orderNote: `Ganesh Trades Order #${order.orderNumber}`
        });

        if (payment) {
          payment.gateway = 'cashfree';
          payment.gatewayOrderId = cfCreated.gatewayOrderId;
          payment.paymentSessionId = cfCreated.paymentSessionId;
          payment.paymentMode = paymentMode;
          payment.paymentMethod = paymentMethod;
          payment.amount = outstanding;
          await payment.save();
        } else {
          payment = await Payment.create({
            user: req.user._id,
            order: orderId,
            amount: outstanding,
            paymentMethod,
            paymentMode,
            paymentStatus: 'pending',
            gateway: 'cashfree',
            gatewayOrderId: cfCreated.gatewayOrderId,
            paymentSessionId: cfCreated.paymentSessionId
          });
        }
      }

      return res.json({
        success: true,
        data: {
          gateway: 'cashfree',
          cashfreeMode,
          gatewayOrderId: payment.gatewayOrderId,
          paymentSessionId: payment.paymentSessionId,
          paymentId: payment._id,
          amount: outstanding,
          currency: 'INR',
          orderNumber: order.orderNumber,
          returnUrl
        }
      });
    }

    // Simulated / Test fallback when Cashfree credentials are not configured
    if (payment) {
      payment.paymentMode = paymentMode;
      payment.paymentMethod = paymentMethod;
      payment.amount = outstanding;
      if (!payment.gateway) payment.gateway = 'simulated';
      await payment.save();
    } else {
      const gatewayOrderId = 'order_' + crypto.randomBytes(12).toString('hex');
      payment = await Payment.create({
        user: req.user._id,
        order: orderId,
        amount: outstanding,
        paymentMethod,
        paymentMode,
        paymentStatus: 'pending',
        gateway: 'simulated',
        gatewayOrderId
      });
    }

    res.json({
      success: true,
      data: {
        gateway: 'simulated',
        gatewayOrderId: payment.gatewayOrderId,
        paymentId: payment._id,
        amount: outstanding,
        currency: 'INR',
        orderNumber: order.orderNumber,
        prefill: {
          name: req.user.name,
          mobile: req.user.mobile,
          email: req.user.email || ''
        }
      }
    });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/payments/verify - Verify online payment (server-side PGFetchOrder for Cashfree)
router.post('/verify', protect, checkoutLimiter, idempotencyMiddleware('POST:/api/payments/verify'), async (req, res) => {
  try {
    const { gatewayOrderId, gatewayPaymentId, gatewaySignature } = req.body;

    if (typeof gatewayOrderId !== 'string' || !gatewayOrderId.trim()) {
      return res.status(400).json({ success: false, message: 'Missing gateway order ID' });
    }

    const cleanOrderId = gatewayOrderId.trim();
    const payment = await Payment.findOne({ gatewayOrderId: cleanOrderId, user: req.user._id });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    if (payment.paymentStatus === 'completed') {
      return res.json({ success: true, status: 'PAID', message: 'Payment already verified', data: payment });
    }

    const cashfreeEnabled = isCashfreeConfigured();
    const useCashfree = payment.gateway === 'cashfree' || (cashfreeEnabled && payment.gateway !== 'simulated');

    if (useCashfree) {
      if (!cashfreeEnabled) {
        return res.status(503).json({
          success: false,
          message: 'Cashfree payment gateway is not configured.'
        });
      }

      // Mandatory server-side verification via Cashfree PGFetchOrder (never trust frontend status alone)
      const cfOrder = await fetchCashfreeOrder(cleanOrderId);
      const cfStatus = String(cfOrder?.order_status || 'ACTIVE').toUpperCase();

      if (cfStatus !== 'PAID') {
        const message = cfStatus === 'ACTIVE'
          ? 'Payment is still pending confirmation. Please complete payment or wait a moment and retry.'
          : `Payment status is ${cfStatus}. Please initiate a new payment attempt.`;
        return res.status(400).json({
          success: false,
          status: cfStatus,
          message
        });
      }

      const paymentsList = await fetchCashfreePayments(cleanOrderId).catch(() => []);
      const successPmt = paymentsList.find((p) => p?.payment_status === 'SUCCESS') || paymentsList[0];
      const resolvedPaymentId = String(successPmt?.cf_payment_id || cfOrder.cf_order_id || cleanOrderId);

      const settled = await settleGatewayPayment({
        gatewayOrderId: cleanOrderId,
        userId: req.user._id,
        gatewayPaymentId: resolvedPaymentId,
        gatewaySignature: 'cashfree_pgfetch_verified',
        cfPaymentId: successPmt?.cf_payment_id ? String(successPmt.cf_payment_id) : undefined,
        actualMethodFields: mapCashfreePaymentMethod(successPmt),
        expectedAmount: cfOrder.order_amount,
        expectedCurrency: cfOrder.order_currency
      });

      return res.json({
        success: true,
        status: 'PAID',
        message: settled.alreadyVerified ? 'Payment already verified' : 'Payment verified successfully',
        data: settled.payment
      });
    }

    // Legacy / Dev-Test Simulation Path
    const simulatedAllowed = process.env.ALLOW_SIMULATED_PAYMENTS === 'true' || process.env.NODE_ENV === 'test';
    const razorpaySecret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_SECRET;

    if (typeof gatewayPaymentId !== 'string' || !gatewayPaymentId.trim()) {
      return res.status(400).json({ success: false, message: 'Missing payment verification data' });
    }

    if (razorpaySecret) {
      if (!gatewaySignature) {
        return res.status(400).json({ success: false, message: 'Payment signature is required' });
      }
      const expectedSig = crypto
        .createHmac('sha256', razorpaySecret)
        .update(`${cleanOrderId}|${gatewayPaymentId}`)
        .digest('hex');
      if (expectedSig !== gatewaySignature) {
        return res.status(400).json({ success: false, message: 'Invalid payment signature' });
      }
    } else if (!simulatedAllowed) {
      return res.status(503).json({
        success: false,
        message: 'Online payment verification is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY.'
      });
    }

    const settled = await settleGatewayPayment({
      gatewayOrderId: cleanOrderId,
      userId: req.user._id,
      gatewayPaymentId: gatewayPaymentId.trim(),
      gatewaySignature: gatewaySignature || 'simulated'
    });

    res.json({
      success: true,
      status: 'PAID',
      message: settled.alreadyVerified ? 'Payment already verified' : 'Payment verified successfully',
      data: settled.payment
    });
  } catch (error) {
    console.error('❌ payments error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

let lastWebhookDb = null;

async function ensureWebhookIndexes() {
  const db = mongoose.connection?.db;
  if (!db || lastWebhookDb === db) return;
  await WebhookEvent.collection.createIndex({ provider: 1, eventKey: 1 }, { unique: true });
  await WebhookEvent.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  lastWebhookDb = db;
}

/**
 * Cashfree Webhook Handler (mounted in server.js BEFORE express.json() using express.raw).
 * Verifies HMAC-SHA256 webhook signature on the exact raw body, deduplicates via x-idempotency-key,
 * bifurcates by payload.type + payment_status, and re-fetches order status from Cashfree before fulfilling.
 */
async function cashfreeWebhookHandler(req, res) {
  let webhookRecord = null;
  try {
    if (!isCashfreeConfigured()) {
      return res.status(503).json({ success: false, message: 'Cashfree webhook is not configured' });
    }

    const signature = req.get('x-webhook-signature');
    const timestamp = req.get('x-webhook-timestamp');
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body.toString('utf8')
      : typeof req.body === 'string'
        ? req.body
        : '';

    try {
      verifyCashfreeWebhookSignature(signature, rawBody, timestamp);
    } catch (sigErr) {
      logger.warn('Rejected Cashfree webhook with invalid signature', {
        hasSignature: Boolean(signature),
        hasTimestamp: Boolean(timestamp)
      });
      return res.status(400).json({ success: false, message: 'Invalid webhook signature' });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return res.status(400).json({ success: false, message: 'Invalid webhook JSON payload' });
    }

    const eventType = String(payload?.type || 'UNKNOWN');
    const data = payload?.data || {};
    const gatewayOrderId = data?.order?.order_id ? String(data.order.order_id) : '';
    const paymentStatus = data?.payment?.payment_status ? String(data.payment.payment_status).toUpperCase() : '';
    const cfPaymentId = data?.payment?.cf_payment_id ? String(data.payment.cf_payment_id) : '';

    const rawIdemKey = req.get('x-idempotency-key')
      || (cfPaymentId ? `${eventType}:${cfPaymentId}:${paymentStatus}` : '')
      || crypto.createHash('sha256').update(`${timestamp}:${rawBody}`).digest('hex');

    await ensureWebhookIndexes();

    try {
      webhookRecord = await WebhookEvent.create({
        provider: 'cashfree',
        eventKey: String(rawIdemKey),
        eventType,
        gatewayOrderId,
        status: 'processing'
      });
    } catch (dupErr) {
      if (dupErr && dupErr.code === 11000) {
        return res.status(200).json({ success: true, duplicate: true });
      }
      throw dupErr;
    }

    switch (eventType) {
      case 'PAYMENT_SUCCESS_WEBHOOK': {
        if (paymentStatus === 'SUCCESS' && gatewayOrderId) {
          // Mandatory backend re-verify via PGFetchOrder before fulfilling
          const cfOrder = await fetchCashfreeOrder(gatewayOrderId);
          if (String(cfOrder?.order_status || '').toUpperCase() === 'PAID') {
            await settleGatewayPayment({
              gatewayOrderId,
              gatewayPaymentId: cfPaymentId || String(cfOrder.cf_order_id || gatewayOrderId),
              gatewaySignature: 'cashfree_webhook_verified',
              cfPaymentId: cfPaymentId || undefined,
              actualMethodFields: mapCashfreePaymentMethod(data.payment),
              expectedAmount: cfOrder.order_amount,
              expectedCurrency: cfOrder.order_currency
            });
          } else {
            logger.warn('Cashfree webhook success event ignored because PGFetchOrder is not PAID', {
              gatewayOrderId,
              orderStatus: cfOrder?.order_status
            });
          }
        } else if (paymentStatus === 'PENDING') {
          logger.info('Cashfree payment pending late authorization', { gatewayOrderId });
        }
        break;
      }

      case 'PAYMENT_FAILED_WEBHOOK': {
        const errDetails = data?.error_details || {};
        logger.warn('Cashfree payment failed webhook', {
          gatewayOrderId,
          errorCode: errDetails.error_code,
          errorReason: errDetails.error_reason,
          errorSource: errDetails.error_source
        });
        if (gatewayOrderId) {
          const reason = [errDetails.error_reason, errDetails.error_code].filter(Boolean).join(' / ');
          await Payment.updateOne(
            { gatewayOrderId, paymentStatus: 'pending' },
            {
              $set: {
                paymentStatus: 'failed',
                ...(cfPaymentId ? { cfPaymentId } : {}),
                ...(reason ? { notes: `Cashfree failed: ${String(reason).slice(0, 250)}` } : {})
              }
            }
          );
        }
        break;
      }

      case 'PAYMENT_USER_DROPPED_WEBHOOK': {
        logger.info('Cashfree checkout dropped by user', { gatewayOrderId });
        break;
      }

      case 'REFUND_STATUS_WEBHOOK': {
        logger.info('Cashfree refund status webhook', {
          gatewayOrderId,
          refundStatus: data?.refund?.refund_status
        });
        break;
      }

      default: {
        logger.info('Unhandled Cashfree webhook event type', { eventType, gatewayOrderId });
      }
    }

    if (webhookRecord) {
      await WebhookEvent.updateOne({ _id: webhookRecord._id }, { $set: { status: 'processed' } }).catch(() => {});
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    if (webhookRecord) {
      await WebhookEvent.deleteOne({ _id: webhookRecord._id }).catch(() => {});
    }
    logger.error('Cashfree webhook processing error', { message: error?.message });
    return res.status(500).json({ success: false, message: 'Webhook processing error' });
  }
}

router.cashfreeWebhookHandler = cashfreeWebhookHandler;
module.exports = router;
