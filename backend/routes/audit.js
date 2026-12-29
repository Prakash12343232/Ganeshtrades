const express = require('express');
const router = express.Router();
const AuditLog = require('../models/AuditLog');
const { protect, authorize } = require('../middleware/auth');
const { parsePagination, parseSafeString } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

// GET /api/audit
router.get('/', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const { action, entity, page = 1, limit = 50 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (action) query.action = parseSafeString(action, 'action', 60);
    if (entity) query.entity = parseSafeString(entity, 'entity', 60);

    const total = await AuditLog.countDocuments(query);
    const logs = await AuditLog.find(query).populate('user', 'name role').sort('-createdAt').skip(paging.skip).limit(paging.limit);
    res.json({ success: true, data: logs, pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) } });
  } catch (error) {
    console.error('❌ audit error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
