const express = require('express');
const router = express.Router();
const Delivery = require('../models/Delivery');
const Order = require('../models/Order');
const Notification = require('../models/Notification');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { parsePagination, parseObjectId, parseEnum } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { invalidateCache } = require('../utils/cache');

const DELIVERY_STATUSES = ['assigned', 'picked_up', 'on_the_way', 'delivered', 'failed'];

router.use(protect, authorize('admin', 'manager'));

// POST /api/deliveries - Assign delivery
router.post('/', async (req, res) => {
  try {
    const orderId = parseObjectId(req.body.orderId, 'orderId');
    const { deliveryPersonName, deliveryPersonMobile, notes } = req.body;
    if (!/^[6-9]\d{9}$/.test(String(deliveryPersonMobile))) {
      return res.status(400).json({ success: false, message: 'Invalid delivery person mobile number' });
    }
    
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (['delivered', 'cancelled'].includes(order.orderStatus)) {
      return res.status(400).json({ success: false, message: 'Cannot assign delivery for a completed or cancelled order' });
    }

    const existing = await Delivery.findOne({ order: orderId });
    // A terminal delivery (failed, or delivered on a still-open order) can be replaced
    // in place so a failed dispatch can be retried with a fresh rider.
    const canReassign = existing && ['failed', 'delivered'].includes(existing.status);
    if (existing && !canReassign) {
      return res.status(400).json({ success: false, message: 'Delivery already assigned for this order' });
    }

    let delivery;
    if (canReassign) {
      existing.deliveryPersonName = deliveryPersonName;
      existing.deliveryPersonMobile = deliveryPersonMobile;
      if (notes !== undefined) existing.notes = notes;
      existing.status = 'assigned';
      existing.location = undefined;
      existing.history.push({ status: 'assigned', note: 'Re-assigned to ' + deliveryPersonName });
      delivery = await existing.save();
    } else {
      delivery = await Delivery.create({
        order: orderId,
        deliveryPersonName,
        deliveryPersonMobile,
        notes,
        assignedBy: req.user._id,
        history: [{ status: 'assigned', note: 'Assigned to ' + deliveryPersonName }]
      });
    }

    order.orderStatus = 'processing';
    await order.save();

      // Notify customer of delivery assignment
      const scheduleInfo = order.deliveryType === 'scheduled' && order.scheduledDelivery?.date
        ? ` Scheduled: ${new Date(order.scheduledDelivery.date).toLocaleDateString('en-IN')} (${order.scheduledDelivery.timeSlot})`
        : '';
    await Notification.create({
      title: '📦 Delivery Assigned',
      message: `Your order #${order.orderNumber} has been ${canReassign ? 're-' : ''}assigned to ${deliveryPersonName}.${scheduleInfo}`,
      type: 'order', recipient: order.user
    });

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, canReassign ? 'delivery_reassign' : 'delivery_assign', 'delivery', delivery._id, { orderId }, req);
    res.status(201).json({ success: true, data: delivery });
  } catch (error) {
    console.error('❌ deliveries error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/deliveries - List deliveries (with schedule filters)
router.get('/', async (req, res) => {
  try {
    const { status, deliveryType, scheduledDate, timeSlot, page = 1, limit = 50 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (status) query.status = parseEnum(status, DELIVERY_STATUSES, 'status');
    const validDeliveryType = deliveryType ? parseEnum(deliveryType, ['instant', 'scheduled'], 'deliveryType') : null;
    const validTimeSlot = timeSlot ? parseEnum(timeSlot, Order.TIME_SLOTS, 'timeSlot') : null;
    let dayStart = null;
    let dayEnd = null;
    if (scheduledDate) {
      if (typeof scheduledDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) {
        return res.status(400).json({ success: false, message: 'Invalid scheduledDate format. Use YYYY-MM-DD.' });
      }
      const [year, month, day] = scheduledDate.split('-').map(Number);
      dayStart = new Date(year, month - 1, day);
      if (!Number.isFinite(dayStart.getTime()) || dayStart.getFullYear() !== year || dayStart.getMonth() !== month - 1 || dayStart.getDate() !== day) {
        return res.status(400).json({ success: false, message: 'Invalid scheduledDate' });
      }
      dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
    }

    // BUG-03 fix: when schedule sub-filters are present, fetch all matching docs
    // then paginate in-memory to keep accurate counts.
    // These fields live on the nested order document so can't be filtered at DB level
    // without an aggregation. This approach is safe given expected delivery volumes (<10k).
    const hasSubFilter = !!(validDeliveryType || dayStart || validTimeSlot);

    const total = await Delivery.countDocuments(query);

    let deliveriesQuery = Delivery.find(query)
      .populate({
        path: 'order',
        select: 'orderNumber finalAmount deliveryAddress user deliveryType scheduledDelivery distanceFromShop',
        populate: { path: 'user', select: 'name mobile' }
      })
      .sort('-createdAt');

    // If sub-filters requested, fetch all for accurate filtering then paginate
    if (hasSubFilter) {
      deliveriesQuery = deliveriesQuery; // no skip/limit yet
    } else {
      deliveriesQuery = deliveriesQuery.skip(paging.skip).limit(paging.limit);
    }

    let deliveries = await deliveriesQuery;

    // Post-filter by order delivery type / schedule if needed
    if (validDeliveryType) {
      deliveries = deliveries.filter(d => d.order?.deliveryType === validDeliveryType);
    }
    if (dayStart && dayEnd) {
      deliveries = deliveries.filter(d => {
        const dd = d.order?.scheduledDelivery?.date;
        return dd && new Date(dd) >= dayStart && new Date(dd) < dayEnd;
      });
    }
    if (validTimeSlot) {
      deliveries = deliveries.filter(d => d.order?.scheduledDelivery?.timeSlot === validTimeSlot);
    }

    const filteredTotal = hasSubFilter ? deliveries.length : total;

    // Paginate filtered results in-memory if sub-filters were applied
    if (hasSubFilter) {
      deliveries = deliveries.slice(paging.skip, paging.skip + paging.limit);
    }

    res.json({
      success: true,
      data: deliveries,
      pagination: {
        total: filteredTotal,
        page: paging.page,
        pages: Math.ceil(filteredTotal / paging.limit)
      }
    });
  } catch (error) {
    console.error('❌ deliveries error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/deliveries/today-priority — Priority list for today
router.get('/today-priority', async (req, res) => {
  try {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);

    // All active deliveries
    const activeDeliveries = await Delivery.find({
      status: { $nin: ['delivered', 'failed'] }
    }).populate({
      path: 'order',
      select: 'orderNumber finalAmount deliveryAddress user deliveryType scheduledDelivery distanceFromShop createdAt',
      populate: { path: 'user', select: 'name mobile address' }
    });

    // Separate by priority
    const lateScheduled = [];     // Scheduled date passed — highest priority
    const todayScheduled = [];    // Scheduled for today — high priority
    const instantPending = [];    // Instant orders — normal priority
    const futureScheduled = [];   // Scheduled for later — low priority

    activeDeliveries.forEach(d => {
      if (!d.order) return;
      if (d.order.deliveryType === 'scheduled' && d.order.scheduledDelivery?.date) {
        const schedDate = new Date(d.order.scheduledDelivery.date);
        if (schedDate < todayStart) {
          lateScheduled.push(d);
        } else if (schedDate >= todayStart && schedDate < tomorrowStart) {
          todayScheduled.push(d);
        } else {
          futureScheduled.push(d);
        }
      } else {
        instantPending.push(d);
      }
    });

    // Sort today's scheduled by time slot
    const slotOrder = Order.TIME_SLOTS;
    todayScheduled.sort((a, b) => {
      const ai = slotOrder.indexOf(a.order.scheduledDelivery?.timeSlot);
      const bi = slotOrder.indexOf(b.order.scheduledDelivery?.timeSlot);
      return ai - bi;
    });

    res.json({
      success: true,
      data: {
        late: lateScheduled,
        today: todayScheduled,
        instant: instantPending,
        future: futureScheduled,
        stats: {
          lateCount: lateScheduled.length,
          todayCount: todayScheduled.length,
          instantCount: instantPending.length,
          futureCount: futureScheduled.length
        }
      }
    });
  } catch (error) {
    console.error('❌ deliveries error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// PUT /api/deliveries/:id/status - Update delivery status
router.put('/:id/status', async (req, res) => {
  try {
    const deliveryId = parseObjectId(req.params.id, 'deliveryId');
    const { status, note, location } = req.body;
    if (!DELIVERY_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid delivery status' });
    }
    const delivery = await Delivery.findById(deliveryId);
    if (!delivery) return res.status(404).json({ success: false, message: 'Delivery not found' });

    delivery.status = status;
    if (location !== undefined) delivery.location = String(location).slice(0, 200);
    delivery.history.push({ status, note });
    await delivery.save();

    const order = await Order.findById(delivery.order);

    if (status === 'delivered') {
      if (order && order.orderStatus !== 'delivered') {
        order.orderStatus = 'delivered';
        order.deliveredAt = new Date();
        order.statusHistory.push({ status: 'delivered', note: 'Delivered by ' + delivery.deliveryPersonName });
        await order.save();
      }
    } else if (status === 'on_the_way') {
      if (order) {
        if (order.orderStatus !== 'out_for_delivery') {
          order.orderStatus = 'out_for_delivery';
          order.estimatedDeliveryTime = new Date(Date.now() + 30 * 60 * 1000); // 30 min ETA
          order.statusHistory.push({ status: 'out_for_delivery', note: 'Delivery person on the way' });
          await order.save();
        }
        // Dispatch notification for scheduled orders
        if (order.deliveryType === 'scheduled') {
          await Notification.create({
            title: '🚚 Scheduled Delivery Dispatched',
            message: `Your scheduled order #${order.orderNumber} is now out for delivery!`,
            type: 'order', recipient: order.user
          });
        }
      }
    }

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, 'delivery_update', 'delivery', delivery._id, { status }, req);
    res.json({ success: true, data: delivery });
  } catch (error) {
    console.error('❌ deliveries error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
