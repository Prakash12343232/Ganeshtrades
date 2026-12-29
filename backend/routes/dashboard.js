const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const User = require('../models/User');
const Product = require('../models/Product');
const Payment = require('../models/Payment');
const { protect, authorize } = require('../middleware/auth');
const { clientErrorMessage } = require('../utils/errors');
const { parsePagination } = require('../utils/security');
const { getOrSetCache } = require('../utils/cache');

// GET /api/dashboard/stats
router.get('/stats', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { value: data } = await getOrSetCache('dashboard', 'stats', 30, async () => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const [
        totalOrders,
        pendingOrders,
        deliveredOrders,
        cancelledOrders,
        totalCustomers,
        totalProducts,
        lowStockProducts,
        revenueAgg,
        outstandingAgg,
        recentOrders,
        todayOrders,
        todayRevenue,
        todayScheduled,
        upcomingScheduled,
        lateScheduled
      ] = await Promise.all([
        Order.countDocuments(),
        Order.countDocuments({ orderStatus: 'pending' }),
        Order.countDocuments({ orderStatus: 'delivered' }),
        Order.countDocuments({ orderStatus: 'cancelled' }),
        User.countDocuments({ role: 'customer' }),
        Product.countDocuments({ status: { $ne: 'inactive' } }),
        Product.countDocuments({
          status: { $ne: 'inactive' },
          $or: [
            { allowLooseSelling: true, $expr: { $lte: ['$stockGrams', '$minOrderQtyGrams'] } },
            { allowLooseSelling: { $ne: true }, $expr: { $lte: ['$stock', '$minStock'] } }
          ]
        }),
        Order.aggregate([
          { $match: { orderStatus: { $ne: 'cancelled' } } },
          { $group: { _id: null, total: { $sum: '$finalAmount' } } }
        ]),
        User.aggregate([
          {
            $match: {
              role: 'customer',
              $or: [{ pendingAmount: { $gt: 0 } }, { creditBalance: { $gt: 0 } }]
            }
          },
          { $group: { _id: null, total: { $sum: { $add: ['$pendingAmount', '$creditBalance'] } } } }
        ]),
        Order.find().populate('user', 'name mobile').sort('-createdAt').limit(10).lean(),
        Order.countDocuments({ createdAt: { $gte: today } }),
        Order.aggregate([
          { $match: { createdAt: { $gte: today }, orderStatus: { $ne: 'cancelled' } } },
          { $group: { _id: null, total: { $sum: '$finalAmount' } } }
        ]),
        Order.countDocuments({
          deliveryType: 'scheduled',
          'scheduledDelivery.date': { $gte: today, $lt: tomorrow },
          orderStatus: { $nin: ['delivered', 'cancelled'] }
        }),
        Order.countDocuments({
          deliveryType: 'scheduled',
          'scheduledDelivery.date': { $gte: tomorrow },
          orderStatus: { $nin: ['delivered', 'cancelled'] }
        }),
        Order.countDocuments({
          deliveryType: 'scheduled',
          'scheduledDelivery.date': { $lt: today },
          orderStatus: { $nin: ['delivered', 'cancelled'] }
        })
      ]);

      const totalRevenue = revenueAgg[0]?.total || 0;
      const totalOutstanding = outstandingAgg[0]?.total || 0;
      const totalPending = totalOutstanding;

      return {
        totalOrders, pendingOrders, deliveredOrders, cancelledOrders,
        totalRevenue, totalPending, totalOutstanding, totalCustomers, totalProducts, lowStockProducts,
        todayOrders, todayRevenue: todayRevenue[0]?.total || 0,
        todayScheduled, upcomingScheduled, lateScheduled,
        recentOrders
      };
    });

    res.json({ success: true, data });
  } catch (error) {
    console.error('❌ dashboard error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/dashboard/chart-data
router.get('/chart-data', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { value: data } = await getOrSetCache('dashboard', 'chart-data', 60, async () => {
      // PERF-01 fix: replaced 14 individual queries (7 days × 2) with a single aggregation
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
      sevenDaysAgo.setHours(0, 0, 0, 0);

      const [dailyAgg, customerTypes, topProducts] = await Promise.all([
        Order.aggregate([
          { $match: { createdAt: { $gte: sevenDaysAgo } } },
          {
            $group: {
              _id: {
                year: { $year: '$createdAt' },
                month: { $month: '$createdAt' },
                day: { $dayOfMonth: '$createdAt' }
              },
              orders: { $sum: 1 },
              revenue: {
                $sum: {
                  $cond: [{ $ne: ['$orderStatus', 'cancelled'] }, '$finalAmount', 0]
                }
              }
            }
          },
          { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1 } }
        ]),
        User.aggregate([
          { $match: { role: 'customer' } },
          { $group: { _id: '$customerType', count: { $sum: 1 } } }
        ]),
        Product.find({ status: 'active' }).sort('-totalSold').limit(5).select('name totalSold price').lean()
      ]);

      // Build a map for O(1) lookup, then fill all 7 days
      const aggMap = {};
      dailyAgg.forEach(d => {
        const key = `${d._id.year}-${String(d._id.month).padStart(2, '0')}-${String(d._id.day).padStart(2, '0')}`;
        aggMap[key] = d;
      });

      const last7Days = [];
      for (let i = 6; i >= 0; i--) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        date.setHours(0, 0, 0, 0);
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        const found = aggMap[key];
        last7Days.push({
          date: date.toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric' }),
          orders: found?.orders || 0,
          revenue: found?.revenue || 0
        });
      }

      return { last7Days, customerTypes, topProducts };
    });

    res.json({ success: true, data });
  } catch (error) {
    console.error('❌ dashboard error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/dashboard/auto-reorder
router.get('/auto-reorder', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {
      status: { $ne: 'inactive' },
      $or: [
        { allowLooseSelling: true, $expr: { $lte: ['$stockGrams', '$minOrderQtyGrams'] } },
        {
          allowLooseSelling: { $ne: true },
          $or: [
            { $expr: { $lte: ['$stock', '$minStock'] } },
            { totalSold: { $gt: 100 }, stock: { $lt: 50 } }
          ]
        }
      ]
    };

    const [total, suggestions] = await Promise.all([
      Product.countDocuments(query),
      Product.find(query)
        .select('name stock minStock price stockGrams minOrderQtyGrams pricePerKg allowLooseSelling totalSold totalSoldGrams expiryDate')
        .sort('stock')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: suggestions,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ dashboard error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
