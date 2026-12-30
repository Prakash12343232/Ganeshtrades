const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { checkoutLimiter } = require('../middleware/rateLimiters');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const {
  createOrder,
  getOrders,
  getUpcomingScheduledOrders,
  getTimeSlots,
  getOrderById,
  rescheduleOrder,
  updateOrderStatus,
  cancelOrder,
  submitUpiReference,
  getOrderInvoice
} = require('../controllers/orderController');

// ─── POST /api/orders — Create order (idempotent when Idempotency-Key header is sent) ───
router.post('/', protect, checkoutLimiter, idempotencyMiddleware('POST:/api/orders'), createOrder);

// ─── GET /api/orders — List orders (with scheduling filters) ───
router.get('/', protect, getOrders);

// ─── GET /api/orders/scheduled/upcoming — Upcoming scheduled deliveries ───
router.get('/scheduled/upcoming', protect, authorize('admin', 'manager'), getUpcomingScheduledOrders);

// ─── GET /api/orders/time-slots — Available time slots ───
router.get('/time-slots', getTimeSlots);

// ─── GET /api/orders/:id ───
router.get('/:id', protect, getOrderById);

// ─── PUT /api/orders/:id/reschedule — Reschedule delivery ───
router.put('/:id/reschedule', protect, rescheduleOrder);

// ─── PUT /api/orders/:id/status ───
router.put('/:id/status', protect, authorize('admin', 'manager'), updateOrderStatus);

// ─── PUT /api/orders/:id/cancel ───
router.put('/:id/cancel', protect, cancelOrder);

// ─── POST /api/orders/:id/upi-reference — Customer shares UPI UTR while status stays pending ───
router.post('/:id/upi-reference', protect, checkoutLimiter, submitUpiReference);

// ─── GET /api/orders/:id/invoice ───
router.get('/:id/invoice', protect, checkoutLimiter, getOrderInvoice);

module.exports = router;
