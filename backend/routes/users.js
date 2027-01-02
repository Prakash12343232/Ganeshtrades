const express = require('express');
const router = express.Router();
const User = require('../models/User');
const CreditTransaction = require('../models/CreditTransaction');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { checkServiceability } = require('../utils/distance');
const { escapeRegex, sanitizeSort, pickFields, parsePagination, parseObjectId, parseEnum, sanitizeUserForResponse } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { invalidateCache } = require('../utils/cache');

const VALID_CUSTOMER_TYPES = ['public', 'hotel', 'pg_hostel'];
const VALID_ROLES = ['customer', 'admin', 'manager', 'staff'];
const SENSITIVE_USER_SELECT = '-loginAttempts -lockUntil -emailVerificationToken -emailVerificationExpires -passwordResetToken -passwordResetExpires';

// @route   GET /api/users
// @desc    Get all users (admin/manager)
// @access  Private/Admin
router.get('/', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { customerType, role, search, hasCredit, page = 1, limit = 20, sort = '-createdAt' } = req.query;
    const query = {};

    if (customerType) query.customerType = parseEnum(customerType, VALID_CUSTOMER_TYPES, 'customerType');
    if (role) query.role = parseEnum(role, VALID_ROLES, 'role');
    const andClauses = [];
    if (hasCredit === 'true') {
      andClauses.push({ $or: [{ creditBalance: { $gt: 0 } }, { creditLimit: { $gt: 0 } }] });
    }
    if (search) {
      const safeSearch = escapeRegex(search);
      andClauses.push({
        $or: [
          { name: { $regex: safeSearch, $options: 'i' } },
          { mobile: { $regex: safeSearch, $options: 'i' } },
          { email: { $regex: safeSearch, $options: 'i' } }
        ]
      });
    }
    if (andClauses.length === 1) { Object.assign(query, andClauses[0]); }
    else if (andClauses.length > 1) { query.$and = andClauses; }

    // BUG-07 fix: use parsePagination to cap limit (prevents limit=100000 full-scan)
    const paging = parsePagination(page, limit, 200);
    const safeSort = sanitizeSort(sort, '-createdAt', ['createdAt', 'name', 'mobile', 'totalSpent', 'pendingAmount', 'creditBalance']);
    const total = await User.countDocuments(query);
    const users = await User.find(query)
      .select(SENSITIVE_USER_SELECT)
      .sort(safeSort)
      .skip(paging.skip)
      .limit(paging.limit);

    res.json({
      success: true,
      data: users.map(sanitizeUserForResponse),
      pagination: {
        total,
        page: paging.page,
        pages: Math.ceil(total / paging.limit)
      }
    });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   GET /api/users/stats/summary
// @desc    Get user statistics
// @access  Private/Admin
router.get('/stats/summary', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const stats = await User.aggregate([
      { $match: { role: 'customer' } },
      {
        $group: {
          _id: '$customerType',
          count: { $sum: 1 },
          totalSpent: { $sum: '$totalSpent' },
          totalPending: { $sum: { $add: ['$pendingAmount', '$creditBalance'] } }
        }
      }
    ]);

    const totalCustomers = await User.countDocuments({ role: 'customer' });
    const activeCustomers = await User.countDocuments({ role: 'customer', isActive: true });

    res.json({
      success: true,
      data: { stats, totalCustomers, activeCustomers }
    });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   GET /api/users/:id/credit-history
// @desc    Get credit transaction history for a user
// @access  Private/Admin
router.get('/:id/credit-history', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const userId = parseObjectId(req.params.id, 'userId');
    const user = await User.findById(userId).select('name creditBalance creditLimit pendingAmount');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const { page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const total = await CreditTransaction.countDocuments({ user: userId });
    const transactions = await CreditTransaction.find({ user: userId })
      .populate('referenceOrder', 'orderNumber finalAmount')
      .populate('referenceSettlement', 'amount paymentMethod')
      .populate('loggedBy', 'name')
      .sort('-createdAt')
      .skip(paging.skip)
      .limit(paging.limit);

    res.json({
      success: true,
      data: {
        user: { _id: user._id, name: user.name, creditBalance: user.creditBalance, creditLimit: user.creditLimit, pendingAmount: user.pendingAmount },
        transactions,
        pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) }
      }
    });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   GET /api/users/:id
// @desc    Get user by ID
// @access  Private/Admin
router.get('/:id', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const userId = parseObjectId(req.params.id, 'userId');
    const user = await User.findById(userId).select(SENSITIVE_USER_SELECT);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, data: sanitizeUserForResponse(user) });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   PUT /api/users/:id
// @desc    Update user (recalculate distance if address coordinates changed)
// @access  Private/Admin
router.put('/:id', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const userId = parseObjectId(req.params.id, 'userId');
    const { role, isActive, creditLimit } = req.body;
    const targetUser = await User.findById(userId);
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (
      ['admin', 'manager'].includes(targetUser.role) &&
      req.user.role !== 'admin' &&
      targetUser._id.toString() !== req.user._id.toString()
    ) {
      return res.status(403).json({ success: false, message: 'Only administrators can modify administrator or other manager accounts' });
    }

    const updateData = pickFields(req.body, ['name', 'email', 'address', 'customerType']);
    if (updateData.customerType !== undefined) {
      updateData.customerType = parseEnum(updateData.customerType, VALID_CUSTOMER_TYPES, 'customerType');
    }

    // Only admin can change roles — managers cannot escalate privileges
    if (role !== undefined) {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ success: false, message: 'Only administrators can change user roles' });
      }
      if (!VALID_ROLES.includes(role)) {
        return res.status(400).json({ success: false, message: 'Invalid role' });
      }
      // Prevent self-demotion of the last admin
      if (targetUser._id.toString() === req.user._id.toString() && role !== 'admin') {
        return res.status(400).json({ success: false, message: 'Cannot change your own admin role' });
      }
      updateData.role = role;
    }

    // Only admin can modify credit limits
    if (creditLimit !== undefined) {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ success: false, message: 'Only administrators can modify credit limits' });
      }
      const limit = parseFloat(creditLimit);
      if (!Number.isFinite(limit) || limit < 0) {
        return res.status(400).json({ success: false, message: 'Invalid credit limit' });
      }
      updateData.creditLimit = limit;
    }

    if (isActive !== undefined) {
      if (targetUser._id.toString() === req.user._id.toString() && isActive === false) {
        return res.status(400).json({ success: false, message: 'Cannot deactivate your own account' });
      }
      updateData.isActive = Boolean(isActive);
    }

    // Recalculate distance if address with coordinates is provided
    if (updateData.address && updateData.address.lat != null && updateData.address.lng != null) {
      const serviceCheck = await checkServiceability(updateData.address.lat, updateData.address.lng);
      updateData.distanceFromShop = serviceCheck.distance;
    }

    const user = await User.findByIdAndUpdate(
      userId,
      updateData,
      { new: true, runValidators: true }
    ).select(SENSITIVE_USER_SELECT);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, 'user_update', 'user', user._id, { updatedFields: Object.keys(updateData) }, req);

    res.json({ success: true, message: 'User updated', data: sanitizeUserForResponse(user) });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   DELETE /api/users/:id
// @desc    Delete user (soft delete)
// @access  Private/Admin
router.delete('/:id', protect, authorize('admin'), async (req, res) => {
  try {
    const userId = parseObjectId(req.params.id, 'userId');
    const user = await User.findByIdAndUpdate(
      userId,
      { isActive: false },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await invalidateCache('dashboard');
    await createAuditLog(req.user._id, 'user_delete', 'user', user._id, { deactivated: true }, req);

    res.json({ success: true, message: 'User deactivated' });
  } catch (error) {
    console.error('❌ users error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
