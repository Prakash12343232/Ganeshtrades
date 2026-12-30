const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');
const Notification = require('../models/Notification');
const Payment = require('../models/Payment');
const Settlement = require('../models/Settlement');
const CreditTransaction = require('../models/CreditTransaction');
const Delivery = require('../models/Delivery');
const { createAuditLog } = require('../utils/auditLogger');
const { generateInvoicePDF } = require('../utils/pdfGenerator');
const { checkServiceability } = require('../utils/distance');
const { sanitizeSort, parsePositiveInt, parsePagination, parseObjectId, parseEnum } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { withTransaction } = require('../utils/transaction');
const { invalidateCache } = require('../utils/cache');
const {
  roundCurrency,
  parseWeightToGrams,
  calculateLoosePrice,
  formatWeight
} = require('../utils/weight');
const {
  EPSILON,
  round2,
  getOrderPaidTotal,
  getOrderSettledTotal
} = require('../services/ledgerService');
const {
  sendNewOrderAlert,
  sendUpiReferenceAlert
} = require('../services/emailService');

const TIME_SLOTS = Order.TIME_SLOTS;

// ─── Validation helpers ───
function validateSchedule(deliveryType, scheduledDate, timeSlot) {
  if (deliveryType !== 'scheduled') return { valid: true };

  if (!scheduledDate || !timeSlot) {
    return { valid: false, message: 'Scheduled delivery requires both date and time slot.' };
  }

  if (!TIME_SLOTS.includes(timeSlot)) {
    return { valid: false, message: `Invalid time slot. Choose from: ${TIME_SLOTS.join(', ')}` };
  }

  const [sYear, sMonth, sDay] = scheduledDate.split('-');
  const schedStart = new Date(sYear, sMonth - 1, sDay);
  const now = new Date();

  // Must not be a past date
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (schedStart < todayStart) {
    return { valid: false, message: 'Cannot schedule delivery for a past date.' };
  }

  // If scheduling for today, validate the time slot hasn't passed
  if (schedStart.getTime() === todayStart.getTime()) {
    const slotStartHour = parseSlotStartHour(timeSlot);
    const currentHour = now.getHours();
    if (currentHour >= slotStartHour) {
      return { valid: false, message: `The time slot "${timeSlot}" has already passed for today. Please choose a later slot.` };
    }
  }

  // Max 30 days in advance
  const maxDate = new Date(todayStart);
  maxDate.setDate(maxDate.getDate() + 30);
  if (schedStart > maxDate) {
    return { valid: false, message: 'Cannot schedule delivery more than 30 days in advance.' };
  }

  return { valid: true };
}

function parseSlotStartHour(slot) {
  const match = slot.match(/^(\d+)\s*(AM|PM)/i);
  if (!match) return 0;
  let hour = parseInt(match[1]);
  const period = match[2].toUpperCase();
  if (period === 'PM' && hour !== 12) hour += 12;
  if (period === 'AM' && hour === 12) hour = 0;
  return hour;
}

function stockIncrementForOrderItem(item) {
  if (item.isLoose) {
    const grams = Number(item.quantityGrams || item.quantity || 0);
    return { stockGrams: grams, totalSoldGrams: -grams };
  }
  return { stock: item.quantity, totalSold: -item.quantity };
}

async function revertAppliedStockUpdate(applied) {
  const inc = applied.isLoose
    ? { stockGrams: applied.amount, totalSoldGrams: -applied.amount }
    : { stock: applied.amount, totalSold: -applied.amount };
  await Product.findByIdAndUpdate(applied.productId, { $inc: inc });
}

function resolveLooseRate(product, user) {
  const wholesaleEligible = user && user.customerType !== 'public' && product.wholesalePrice;
  const rate = wholesaleEligible
    ? product.wholesalePrice
    : (product.pricePerKg != null ? product.pricePerKg : product.price);
  return Number(rate);
}

// Reverse the inventory + financial effects of cancelling an order so the
// manual status path and the customer cancelOrder endpoint share semantics:
// restore stock, and undo the unpaid portion of the pending/credit balance
// booked at creation. Money already collected on the order (recorded/verified
// payments AND attributed settlements) reduced the customer's ledger when it
// happened, so only the still-owed remainder is reversed.
async function reverseOrderFinancials(order, session) {
  const alreadyPaid = await getOrderPaidTotal(order._id, session);
  const alreadySettled = await getOrderSettledTotal(order._id, session);
  const stillOwed = round2(Math.max(0, round2(order.finalAmount) - alreadyPaid - alreadySettled));

  // Validate the ledger BEFORE touching stock so an inconsistent account cannot
  // leave inventory restored while the cancellation fails.
  let user = null;
  let ledgerField = null;
  let currentBalance = 0;
  if (stillOwed > EPSILON) {
    const userQuery = User.findById(order.user);
    if (session) userQuery.session(session);
    user = await userQuery;
    if (!user) {
      const err = new Error('Customer not found for order');
      err.status = 404;
      err.exposed = true;
      throw err;
    }

    ledgerField = order.paymentMethod === 'credit' ? 'creditBalance' : 'pendingAmount';
    currentBalance = round2(user[ledgerField]);
    if (stillOwed > currentBalance + EPSILON) {
      const err = new Error(
        `Ledger inconsistency: cannot reverse ₹${stillOwed} for order #${order.orderNumber}; ${ledgerField} is ₹${currentBalance}. Reconcile the account before cancelling.`
      );
      err.status = 409;
      err.exposed = true;
      throw err;
    }
  }

  // Inventory is always restored, even when the order was already fully paid or
  // fully settled (there is no balance left to reverse, but the goods return).
  // Batch stock restoration into a single bulkWrite instead of per-item queries.
  const incByProduct = new Map();
  for (const item of order.items) {
    const prodId = String(item.product);
    const prev = incByProduct.get(prodId) || { _id: item.product, inc: {} };
    const delta = stockIncrementForOrderItem(item);
    for (const [k, v] of Object.entries(delta)) {
      prev.inc[k] = (prev.inc[k] || 0) + v;
    }
    incByProduct.set(prodId, prev);
  }
  if (incByProduct.size > 0) {
    const bulkOps = Array.from(incByProduct.values()).map(({ _id, inc }) => ({
      updateOne: {
        filter: { _id },
        update: { $inc: inc }
      }
    }));
    await Product.bulkWrite(bulkOps, session ? { session } : {});
  }

  if (stillOwed <= EPSILON) return;

  user[ledgerField] = round2(currentBalance - stillOwed);
  await user.save(session ? { session } : undefined);

  if (order.paymentMethod === 'credit') {
    await CreditTransaction.create([{
      user: order.user,
      amount: stillOwed,
      type: 'credit',
      referenceOrder: order._id,
      description: `Cancelled order #${order.orderNumber}`
    }], session ? { session } : {});
  }
}

// ─── Controller Functions ───

exports.createOrder = async (req, res) => {
  try {
    const { items, paymentMethod, deliveryAddress, notes, deliveryType, scheduledDate, timeSlot } = req.body;
    if (!items || items.length === 0) return res.status(400).json({ success: false, message: 'No items' });
    if (items.length > 100) return res.status(400).json({ success: false, message: 'Too many items in one order' });
    const finalPaymentMethod = paymentMethod || 'cash';
    if (!['cash', 'upi', 'card', 'credit', 'bank_transfer'].includes(finalPaymentMethod)) {
      return res.status(400).json({ success: false, message: 'Invalid payment method' });
    }

    // Validate schedule
    const scheduleCheck = validateSchedule(deliveryType || 'instant', scheduledDate, timeSlot);
    if (!scheduleCheck.valid) {
      return res.status(400).json({ success: false, message: scheduleCheck.message });
    }

    // Validate Delivery Radius
    const addressToUse = deliveryAddress || req.user.address;
    if (!addressToUse || addressToUse.lat == null || addressToUse.lng == null) {
      return res.status(400).json({
        success: false,
        message: 'Please provide valid location coordinates for delivery. Enable location access in your profile.'
      });
    }

    const serviceCheck = await checkServiceability(addressToUse.lat, addressToUse.lng);
    if (!serviceCheck.serviceable) {
      return res.status(400).json({
        success: false,
        message: serviceCheck.message,
        serviceability: { serviceable: false, distance: serviceCheck.distance, radius: serviceCheck.radius, shopLocation: serviceCheck.shopLocation }
      });
    }

    let totalAmount = 0;
    const orderItems = [];
    const stockUpdates = [];

    const requestedProductIds = [...new Set(
      items
        .map((item) => item.product)
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map(String)
    )];
    const prefetchedProducts = requestedProductIds.length
      ? await Product.find({ _id: { $in: requestedProductIds } })
      : [];
    const productById = new Map(prefetchedProducts.map((p) => [String(p._id), p]));

    for (const item of items) {
      const product = productById.get(String(item.product));
      if (!product) return res.status(404).json({ success: false, message: 'Product not found' });
      if (product.status === 'inactive') return res.status(400).json({ success: false, message: `${product.name} is no longer available` });

      const wantsLoose = item.isLoose === true
        || item.quantityGrams !== undefined
        || item.unit !== undefined;

      if (product.allowLooseSelling) {
        let grams;
        try {
          if (item.quantityGrams !== undefined) {
            grams = parseWeightToGrams(item.quantityGrams, 'g', { fieldName: `quantity for ${product.name}` });
          } else if (item.quantity !== undefined && item.unit !== undefined) {
            grams = parseWeightToGrams(item.quantity, item.unit, { fieldName: `quantity for ${product.name}` });
          } else {
            const err = new Error(`Please order ${product.name} by weight (grams or kilograms)`);
            err.exposed = true;
            throw err;
          }
        } catch (err) {
          return res.status(400).json({ success: false, message: clientErrorMessage(err, 'Invalid weight') });
        }

        const minGrams = product.minOrderQtyGrams || 1;
        if (grams < minGrams) {
          return res.status(400).json({
            success: false,
            message: `Minimum order for ${product.name} is ${formatWeight(minGrams)}`
          });
        }

        if (!(product.stockGrams >= grams)) {
          return res.status(400).json({
            success: false,
            message: `Insufficient stock for ${product.name}. Available: ${formatWeight(product.stockGrams || 0)}`
          });
        }

        const rate = resolveLooseRate(product, req.user);
        if (!Number.isFinite(rate) || rate < 0) {
          return res.status(400).json({ success: false, message: `Loose pricing is not configured for ${product.name}` });
        }

        const roundedRate = roundCurrency(rate);
        const lineTotal = calculateLoosePrice(roundedRate, grams);
        orderItems.push({
          product: product._id,
          name: product.name,
          price: roundedRate,
          pricePerKg: roundedRate,
          quantity: grams,
          quantityGrams: grams,
          isLoose: true,
          total: lineTotal
        });
        totalAmount += lineTotal;
        stockUpdates.push({ product, isLoose: true, amount: grams });
        continue;
      }

      if (wantsLoose) {
        return res.status(400).json({ success: false, message: `${product.name} is not available for loose ordering` });
      }

      let quantity;
      try {
        quantity = parsePositiveInt(item.quantity);
      } catch (err) {
        return res.status(400).json({ success: false, message: clientErrorMessage(err, 'Invalid quantity') });
      }

      if (product.stock < quantity) return res.status(400).json({ success: false, message: `Insufficient stock for ${product.name}` });

      const price = (req.user.customerType !== 'public' && product.wholesalePrice) ? product.wholesalePrice : product.price;
      orderItems.push({ product: product._id, name: product.name, price, quantity, isLoose: false, total: price * quantity });
      totalAmount += price * quantity;
      stockUpdates.push({ product, isLoose: false, amount: quantity });
    }

    totalAmount = roundCurrency(totalAmount);

    // Credit limit & Khata lock check BEFORE any writes
    if (finalPaymentMethod === 'credit') {
      const user = await User.findById(req.user._id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'Customer account not found' });
      }
      if (user.khataLocked) {
        const reasonText = user.khataLockReason ? ` Reason: ${user.khataLockReason}` : '';
        return res.status(403).json({
          success: false,
          code: 'KHATA_LOCKED',
          message: `Your Khata (credit) facility is currently locked.${reasonText} Please use Online Payment or Cash on Delivery.`
        });
      }
      if (user.creditLimit <= 0) {
        return res.status(400).json({ success: false, message: 'Credit facility not enabled for your account. Contact admin.' });
      }
      if (user.creditBalance + totalAmount > user.creditLimit) {
        return res.status(400).json({ success: false, message: `Credit limit exceeded. Available: ₹${user.creditLimit - user.creditBalance}` });
      }
    }

    // Calculate estimated delivery time
    let estimatedDeliveryTime;
    if (deliveryType === 'scheduled' && scheduledDate && timeSlot) {
      const [sYear, sMonth, sDay] = scheduledDate.split('-');
      const slotMatch = timeSlot.match(/^(\d+)\s*(AM|PM)/i);
      let slotHour = slotMatch ? parseInt(slotMatch[1]) : 12;
      const slotPeriod = slotMatch ? slotMatch[2].toUpperCase() : 'PM';
      if (slotPeriod === 'PM' && slotHour !== 12) slotHour += 12;
      if (slotPeriod === 'AM' && slotHour === 12) slotHour = 0;
      estimatedDeliveryTime = new Date(sYear, sMonth - 1, sDay, slotHour, 0, 0);
    } else {
      // Instant: estimate 2 hours from now
      estimatedDeliveryTime = new Date(Date.now() + 2 * 60 * 60 * 1000);
    }

    // Build order data
    const orderData = {
      user: req.user._id, items: orderItems, totalAmount, discount: 0, deliveryCharge: 0, finalAmount: totalAmount,
      paymentMethod: finalPaymentMethod,
      deliveryAddress: { street: addressToUse.street, area: addressToUse.area, city: addressToUse.city, pincode: addressToUse.pincode, lat: addressToUse.lat, lng: addressToUse.lng },
      distanceFromShop: serviceCheck.distance,
      deliveryType: deliveryType || 'instant',
      estimatedDeliveryTime,
      notes,
      statusHistory: [{ status: 'pending', note: deliveryType === 'scheduled' ? `Order placed — Scheduled for ${new Date(scheduledDate).toLocaleDateString('en-IN')} (${timeSlot})` : 'Order placed' }]
    };

    // Add schedule info
    if (deliveryType === 'scheduled') {
      const [sYear, sMonth, sDay] = scheduledDate.split('-');
      const localScheduledDate = new Date(sYear, sMonth - 1, sDay);
      orderData.scheduledDelivery = {
        date: localScheduledDate,
        timeSlot,
        scheduledAt: new Date(),
        originalDate: localScheduledDate,
        originalTimeSlot: timeSlot
      };
      orderData.deliveryDate = localScheduledDate;
    }

    // Apply stock deductions atomically to prevent overselling during concurrent checkouts.
    const appliedStockUpdates = [];
    const lowStockNotifications = [];
    for (const update of stockUpdates) {
      const { product, isLoose, amount } = update;
      const filter = isLoose
        ? { _id: product._id, status: { $ne: 'inactive' }, stockGrams: { $gte: amount } }
        : { _id: product._id, status: { $ne: 'inactive' }, stock: { $gte: amount } };
      const increment = isLoose
        ? { stockGrams: -amount, totalSoldGrams: amount }
        : { stock: -amount, totalSold: amount };

      const updatedProduct = await Product.findOneAndUpdate(filter, { $inc: increment }, { new: true });
      if (!updatedProduct) {
        for (const applied of appliedStockUpdates) {
          await revertAppliedStockUpdate(applied);
        }
        return res.status(409).json({ success: false, message: `Insufficient stock for ${product.name}` });
      }
      appliedStockUpdates.push({ productId: product._id, isLoose, amount });

      if (isLoose) {
        if (updatedProduct.stockGrams <= (updatedProduct.minOrderQtyGrams || 0)) {
          lowStockNotifications.push({
            title: 'Low Stock',
            message: `${updatedProduct.name} low: ${formatWeight(updatedProduct.stockGrams)}`,
            type: 'stock',
            recipientRole: 'admin'
          });
        }
      } else if (updatedProduct.stock <= updatedProduct.minStock) {
        lowStockNotifications.push({ title: 'Low Stock', message: `${updatedProduct.name} low: ${updatedProduct.stock}`, type: 'stock', recipientRole: 'admin' });
      }
    }

    let order;
    try {
      order = await Order.create(orderData);
    } catch (error) {
      for (const applied of appliedStockUpdates) {
        await revertAppliedStockUpdate(applied);
      }
      throw error;
    }

    const scheduleLabel = deliveryType === 'scheduled' ? ` 📅 Scheduled: ${new Date(scheduledDate).toLocaleDateString('en-IN')} ${timeSlot}` : ' ⚡ Instant';
    const notificationsToCreate = [
      ...lowStockNotifications,
      { title: 'New Order', message: `Order #${order.orderNumber} from ${req.user.name} — ₹${totalAmount} (${serviceCheck.distance} KM)${scheduleLabel}`, type: 'order', recipientRole: 'admin', link: `/admin/orders`, metadata: { orderId: order._id } },
      { title: '✅ Order Received', message: `Your order #${order.orderNumber} has been received! Estimated delivery: ${estimatedDeliveryTime.toLocaleString('en-IN')}.`, type: 'order', recipient: req.user._id, link: `/orders/${order._id}`, metadata: { orderId: order._id } }
    ];

    if (deliveryType === 'scheduled') {
      notificationsToCreate.push({
        title: '📅 Delivery Scheduled',
        message: `Your order #${order.orderNumber} is scheduled for delivery on ${new Date(scheduledDate).toLocaleDateString('en-IN')} between ${timeSlot}.`,
        type: 'order', recipient: req.user._id
      });
    }

    // Credit handling (already validated above)
    if (finalPaymentMethod === 'credit') {
      await User.findByIdAndUpdate(req.user._id, { $inc: { creditBalance: totalAmount } });
      await CreditTransaction.create({ user: req.user._id, amount: totalAmount, type: 'debit', referenceOrder: order._id, description: `Order #${order.orderNumber}` });
    }

    await User.findByIdAndUpdate(req.user._id, { $inc: { totalOrders: 1, totalSpent: totalAmount, pendingAmount: finalPaymentMethod === 'credit' ? 0 : totalAmount } });

    await Notification.insertMany(notificationsToCreate);
    await invalidateCache('products', 'dashboard');

    await createAuditLog(req.user._id, 'order_create', 'order', order._id, { orderNumber: order.orderNumber, distance: serviceCheck.distance, deliveryType: deliveryType || 'instant' }, req);
    await sendNewOrderAlert({ order, customer: req.user }).catch(() => {});

    res.status(201).json({ success: true, message: deliveryType === 'scheduled' ? 'Order scheduled successfully' : 'Order placed', data: order });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getOrders = async (req, res) => {
  try {
    const { status, paymentStatus, deliveryType, scheduledDate, timeSlot, userId, page = 1, limit = 20, sort = '-createdAt' } = req.query;
    const paging = parsePagination(page, limit);
    const query = {};
    if (!['admin', 'manager'].includes(req.user.role)) {
      if (userId) {
        const requestedUserId = parseObjectId(userId, 'userId');
        if (requestedUserId !== req.user._id.toString()) {
          return res.status(403).json({ success: false, message: 'Not authorized to view other users\' orders' });
        }
      }
      query.user = req.user._id;
    } else if (userId) {
      query.user = parseObjectId(userId, 'userId');
    }
    if (status) query.orderStatus = parseEnum(status, ['pending', 'confirmed', 'processing', 'out_for_delivery', 'delivered', 'cancelled'], 'status');
    if (paymentStatus) query.paymentStatus = parseEnum(paymentStatus, ['pending', 'partial', 'paid', 'refunded'], 'paymentStatus');
    if (deliveryType) query.deliveryType = parseEnum(deliveryType, ['instant', 'scheduled'], 'deliveryType');
    if (timeSlot) query['scheduledDelivery.timeSlot'] = parseEnum(timeSlot, TIME_SLOTS, 'timeSlot');

    if (scheduledDate) {
      if (typeof scheduledDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) {
        return res.status(400).json({ success: false, message: 'Invalid scheduledDate format. Use YYYY-MM-DD.' });
      }
      const [year, month, day] = scheduledDate.split('-').map(Number);
      const dayStart = new Date(year, month - 1, day);
      if (!Number.isFinite(dayStart.getTime()) || dayStart.getFullYear() !== year || dayStart.getMonth() !== month - 1 || dayStart.getDate() !== day) {
        return res.status(400).json({ success: false, message: 'Invalid scheduledDate' });
      }
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
      query['scheduledDelivery.date'] = { $gte: dayStart, $lt: dayEnd };
    }

    const total = await Order.countDocuments(query);
    const safeSort = sanitizeSort(sort, '-createdAt', ['createdAt', 'totalAmount', 'orderStatus', 'finalAmount', 'deliveryDate']);
    const orders = await Order.find(query).populate('user', 'name mobile customerType').sort(safeSort).skip(paging.skip).limit(paging.limit);

    // Attach delivery assignment info so admin UIs can show/trigger assignment
    const deliveryByOrder = new Map();
    const orderIds = orders.map((o) => o._id);
    if (orderIds.length) {
      const deliveries = await Delivery.find({ order: { $in: orderIds } }).select('order deliveryPersonName deliveryPersonMobile status');
      deliveries.forEach((d) => deliveryByOrder.set(String(d.order), d));
    }

    // Attach payment progress so admin UIs can prefill/cap manual payments to
    // the order's true outstanding amount (finalAmount - completed payments).
    const paidByOrder = new Map();
    const settledByOrder = new Map();
    if (orderIds.length) {
      const paidAgg = await Payment.aggregate([
        { $match: { order: { $in: orderIds }, paymentStatus: 'completed' } },
        { $group: { _id: '$order', total: { $sum: '$amount' } } }
      ]);
      paidAgg.forEach((p) => paidByOrder.set(String(p._id), round2(p.total)));

      const settledAgg = await Settlement.aggregate([
        { $match: { status: 'completed', 'allocations.order': { $in: orderIds } } },
        { $unwind: '$allocations' },
        { $match: { 'allocations.order': { $in: orderIds } } },
        { $group: { _id: '$allocations.order', total: { $sum: '$allocations.amount' } } }
      ]);
      settledAgg.forEach((s) => settledByOrder.set(String(s._id), round2(s.total)));
    }
    const data = orders.map((o) => {
      const delivery = deliveryByOrder.get(String(o._id));
      const paidAmount = paidByOrder.get(String(o._id)) || 0;
      const settledAmount = settledByOrder.get(String(o._id)) || 0;
      return {
        ...o.toObject(),
        paidAmount,
        settledAmount,
        outstandingAmount: round2(Math.max(0, round2(o.finalAmount) - paidAmount - settledAmount)),
        deliveryAssigned: Boolean(delivery),
        deliveryPersonName: delivery?.deliveryPersonName || null,
        deliveryPersonMobile: delivery?.deliveryPersonMobile || null,
        deliveryStatus: delivery?.status || null
      };
    });

    res.json({ success: true, data, pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) } });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getUpcomingScheduledOrders = async (req, res) => {
  try {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const upcoming = await Order.find({
      deliveryType: 'scheduled',
      'scheduledDelivery.date': { $gte: todayStart },
      orderStatus: { $nin: ['delivered', 'cancelled'] }
    })
    .populate('user', 'name mobile address customerType')
    .sort('scheduledDelivery.date scheduledDelivery.timeSlot');

    // Split into today vs future
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);

    const todayDeliveries = upcoming.filter(o => {
      const d = new Date(o.scheduledDelivery.date);
      return d >= todayStart && d < tomorrowStart;
    });

    const futureDeliveries = upcoming.filter(o => {
      const d = new Date(o.scheduledDelivery.date);
      return d >= tomorrowStart;
    });

    // Late deliveries (scheduled date passed but not delivered)
    const late = await Order.find({
      deliveryType: 'scheduled',
      'scheduledDelivery.date': { $lt: todayStart },
      orderStatus: { $nin: ['delivered', 'cancelled'] }
    })
    .populate('user', 'name mobile address')
    .sort('-scheduledDelivery.date');

    res.json({
      success: true,
      data: {
        today: todayDeliveries,
        upcoming: futureDeliveries,
        late,
        stats: {
          todayCount: todayDeliveries.length,
          upcomingCount: futureDeliveries.length,
          lateCount: late.length,
          totalScheduled: upcoming.length + late.length
        }
      }
    });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getTimeSlots = async (req, res) => {
  res.json({ success: true, data: TIME_SLOTS });
};

exports.getOrderById = async (req, res) => {
  try {
    const orderId = parseObjectId(req.params.id, 'orderId');
    const order = await Order.findById(orderId)
      .populate('user', 'name mobile email address customerType')
      .populate('items.product', 'name image')
      .populate('scheduledDelivery.rescheduledBy', 'name');
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (!['admin', 'manager'].includes(req.user.role) && order.user._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    res.json({ success: true, data: order });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.rescheduleOrder = async (req, res) => {
  try {
    const { scheduledDate, timeSlot } = req.body;
    const orderId = parseObjectId(req.params.id, 'orderId');
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    // Only admin/manager or the order owner can reschedule
    if (!['admin', 'manager'].includes(req.user.role) && order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    // Can only reschedule if not yet processing/delivered/cancelled
    if (['processing', 'out_for_delivery', 'delivered', 'cancelled'].includes(order.orderStatus)) {
      return res.status(400).json({ success: false, message: `Cannot reschedule — order is already "${order.orderStatus.replace(/_/g, ' ')}".` });
    }

    const scheduleCheck = validateSchedule('scheduled', scheduledDate, timeSlot);
    if (!scheduleCheck.valid) {
      return res.status(400).json({ success: false, message: scheduleCheck.message });
    }

    const oldDate = order.scheduledDelivery?.date;
    const oldSlot = order.scheduledDelivery?.timeSlot;

    const [sYear, sMonth, sDay] = scheduledDate.split('-');
    const localScheduledDate = new Date(sYear, sMonth - 1, sDay);

    // Keep the ETA banner consistent with the new slot instead of showing a stale estimate
    const slotMatch = timeSlot.match(/^(\d+)\s*(AM|PM)/i);
    let slotHour = slotMatch ? parseInt(slotMatch[1]) : 12;
    const slotPeriod = slotMatch ? slotMatch[2].toUpperCase() : 'PM';
    if (slotPeriod === 'PM' && slotHour !== 12) slotHour += 12;
    if (slotPeriod === 'AM' && slotHour === 12) slotHour = 0;
    order.estimatedDeliveryTime = new Date(sYear, sMonth - 1, sDay, slotHour, 0, 0);

    order.deliveryType = 'scheduled';
    order.scheduledDelivery = {
      ...order.scheduledDelivery?.toObject?.() || {},
      date: localScheduledDate,
      timeSlot,
      rescheduledAt: new Date(),
      rescheduledBy: req.user._id,
      originalDate: order.scheduledDelivery?.originalDate || oldDate || localScheduledDate,
      originalTimeSlot: order.scheduledDelivery?.originalTimeSlot || oldSlot || timeSlot
    };
    order.deliveryDate = localScheduledDate;
    order.statusHistory.push({
      status: order.orderStatus,
      note: `Rescheduled from ${oldDate ? new Date(oldDate).toLocaleDateString('en-IN') : 'instant'} (${oldSlot || 'N/A'}) → ${localScheduledDate.toLocaleDateString('en-IN')} (${timeSlot})`
    });

    await order.save();

    const rescheduleNotifications = [{
      title: '🔄 Delivery Rescheduled',
      message: `Order #${order.orderNumber} rescheduled to ${new Date(scheduledDate).toLocaleDateString('en-IN')} (${timeSlot})`,
      type: 'order',
      recipient: order.user,
      metadata: { orderId: order._id }
    }];

    if (['admin', 'manager'].includes(req.user.role)) {
      rescheduleNotifications.push({
        title: '🔄 Delivery Rescheduled by Admin',
        message: `Order #${order.orderNumber} rescheduled to ${new Date(scheduledDate).toLocaleDateString('en-IN')} (${timeSlot})`,
        type: 'order', recipientRole: 'admin'
      });
    }

    await Notification.insertMany(rescheduleNotifications);
    await invalidateCache('dashboard');

    res.json({ success: true, message: 'Delivery rescheduled successfully', data: order });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.updateOrderStatus = async (req, res) => {
  try {
    const orderId = parseObjectId(req.params.id, 'orderId');
    const { orderStatus, note } = req.body;
    const allowedStatuses = ['pending', 'confirmed', 'processing', 'out_for_delivery', 'delivered', 'cancelled'];
    if (!allowedStatuses.includes(orderStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    // Terminal states are permanent: a delivered or cancelled order must never
    // be moved backward (e.g. delivered -> pending), which would re-run the
    // reversal logic and double-restore stock / balances.
    if (order.orderStatus === 'delivered' && orderStatus !== 'delivered') {
      return res.status(400).json({ success: false, message: 'Cannot change status of a delivered order' });
    }
    if (order.orderStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Order is already cancelled' });
    }

    await withTransaction(async (session) => {
      // Cancelling via the status path must reverse inventory + balances just
      // like cancelOrder, and is only legal before the order is terminal.
      if (orderStatus === 'cancelled') {
        order.cancelReason = note || 'Cancelled';
        await reverseOrderFinancials(order, session);
      }

      order.orderStatus = orderStatus;
      order.statusHistory.push({ status: orderStatus, note: note || '' });
      if (orderStatus === 'delivered') order.deliveredAt = new Date();

      // Update estimated delivery time based on status
      if (orderStatus === 'out_for_delivery') {
        order.estimatedDeliveryTime = new Date(Date.now() + 30 * 60 * 1000); // 30 min ETA
      } else if (orderStatus === 'confirmed') {
        order.estimatedDeliveryTime = new Date(Date.now() + 90 * 60 * 1000); // 1.5 hour ETA
      } else if (orderStatus === 'processing') {
        order.estimatedDeliveryTime = new Date(Date.now() + 60 * 60 * 1000); // 1 hour ETA
      }

      await order.save(session ? { session } : undefined);

      // Keep the delivery record in sync when the order reaches a terminal state
      // via the manual status path (unifies it with the delivery-assignment path).
      if (orderStatus === 'delivered' || orderStatus === 'cancelled') {
        const deliveryQuery = Delivery.findOne({ order: order._id });
        if (session) deliveryQuery.session(session);
        const delivery = await deliveryQuery;
        if (delivery && !['delivered', 'failed'].includes(delivery.status)) {
          delivery.status = orderStatus === 'delivered' ? 'delivered' : 'failed';
          delivery.history.push({
            status: delivery.status,
            note: orderStatus === 'delivered' ? 'Order marked as delivered' : 'Order cancelled'
          });
          await delivery.save(session ? { session } : undefined);
        }
      }
    });

    const statusLabels = { pending: 'Order Received', confirmed: 'Order Confirmed', processing: 'Preparing Your Order', out_for_delivery: 'Out for Delivery', delivered: 'Delivered Successfully', cancelled: 'Order Cancelled' };
    const statusNotifications = [];
    if (orderStatus === 'out_for_delivery') {
      statusNotifications.push({
        title: '🚚 Out for Delivery',
        message: `Your order #${order.orderNumber} is on its way! Expected in about 30 minutes.`,
        type: 'delivery', recipient: order.user, link: `/orders/${order._id}`, priority: 'high'
      });
    }
    statusNotifications.push({ title: '📦 Order Update', message: `Order #${order.orderNumber}: ${statusLabels[orderStatus] || orderStatus}`, type: 'order', recipient: order.user, link: `/orders/${order._id}` });

    await Notification.insertMany(statusNotifications);
    await invalidateCache('products', 'dashboard');

    res.json({ success: true, message: 'Status updated', data: order });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.cancelOrder = async (req, res) => {
  try {
    const orderId = parseObjectId(req.params.id, 'orderId');
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    const isPrivileged = ['admin', 'manager'].includes(req.user.role);
    if (!isPrivileged && order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    if (['delivered', 'cancelled'].includes(order.orderStatus)) return res.status(400).json({ success: false, message: 'Cannot cancel' });
    if (!isPrivileged && !['pending', 'confirmed'].includes(order.orderStatus)) {
      return res.status(400).json({ success: false, message: 'Order can no longer be cancelled by customer' });
    }

    await withTransaction(async (session) => {
      order.orderStatus = 'cancelled';
      order.cancelReason = req.body.reason || 'Cancelled';
      order.statusHistory.push({ status: 'cancelled', note: order.cancelReason });
      await reverseOrderFinancials(order, session);
      await order.save(session ? { session } : undefined);

      // A cancelled order must not keep an active delivery in the dispatch queues.
      const deliveryQuery = Delivery.findOne({ order: order._id });
      if (session) deliveryQuery.session(session);
      const delivery = await deliveryQuery;
      if (delivery && !['delivered', 'failed'].includes(delivery.status)) {
        delivery.status = 'failed';
        delivery.history.push({ status: 'failed', note: 'Order cancelled' });
        await delivery.save(session ? { session } : undefined);
      }
    });

    await invalidateCache('products', 'dashboard');
    res.json({ success: true, message: 'Order cancelled', data: order });
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.submitUpiReference = async (req, res) => {
  try {
    const orderId = parseObjectId(req.params.id, 'orderId');
    const rawRef = typeof req.body.upiReference === 'string' ? req.body.upiReference.trim() : '';
    if (!/^[a-zA-Z0-9._-]{6,35}$/.test(rawRef)) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid UPI Transaction / UTR Reference (6-35 letters/digits).'
      });
    }

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    if (!['admin', 'manager'].includes(req.user.role) && order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    if (order.orderStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot submit payment reference for a cancelled order' });
    }
    if (order.paymentStatus === 'paid') {
      return res.status(400).json({ success: false, message: 'Order payment is already confirmed' });
    }

    order.upiReference = rawRef;
    order.upiReferenceSubmittedAt = new Date();
    order.statusHistory.push({
      status: order.orderStatus,
      note: `Customer submitted UPI Ref/UTR: ${rawRef} (awaiting bank confirmation)`
    });
    await order.save();

    await Notification.create({
      title: '🔔 UPI Reference Submitted',
      message: `Order #${order.orderNumber} (₹${order.finalAmount}) — Customer shared UTR: ${rawRef}. Please check your bank and confirm payment.`,
      type: 'payment',
      recipientRole: 'admin',
      link: '/admin/orders',
      priority: 'high',
      metadata: { orderId: order._id, upiReference: rawRef }
    }).catch(() => {});

    await invalidateCache('dashboard');
    await sendUpiReferenceAlert({ order, customer: req.user, upiReference: rawRef }).catch(() => {});

    res.json({
      success: true,
      message: 'UPI reference saved. Your payment stays pending until the store confirms receipt in bank.',
      data: order
    });
  } catch (error) {
    console.error('❌ orderController submitUpiReference error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getOrderInvoice = async (req, res) => {
  try {
    const orderId = parseObjectId(req.params.id, 'orderId');
    const order = await Order.findById(orderId).populate('user', 'name mobile email address');
    if (!order) return res.status(404).json({ success: false, message: 'Not found' });
    if (!['admin', 'manager'].includes(req.user.role) && order.user._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to access this invoice' });
    }
    const pdfBuffer = await generateInvoicePDF(order, order.user);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename=invoice-${order.orderNumber}.pdf` });
    res.send(pdfBuffer);
  } catch (error) {
    console.error('❌ orderController error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
};
