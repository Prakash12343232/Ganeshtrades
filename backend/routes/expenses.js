const express = require('express');
const router = express.Router();
const Expense = require('../models/Expense');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { pickFields, parsePositiveNumber, parsePagination, parseObjectId, parseEnum, parseDateValue } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

const EXPENSE_FIELDS = ['category', 'amount', 'date', 'description', 'receiptUrl'];
const EXPENSE_CATEGORIES = ['electricity', 'salary', 'transport', 'maintenance', 'miscellaneous', 'supplies'];

router.use(protect, authorize('admin', 'manager'));

// POST /api/expenses
router.post('/', async (req, res) => {
  try {
    const expenseData = pickFields(req.body, EXPENSE_FIELDS);
    expenseData.amount = parsePositiveNumber(expenseData.amount, 'amount');
    if (expenseData.category !== undefined) {
      expenseData.category = parseEnum(expenseData.category, EXPENSE_CATEGORIES, 'category');
    }
    if (expenseData.date !== undefined) {
      expenseData.date = parseDateValue(expenseData.date, 'date');
    }
    const expense = await Expense.create({
      ...expenseData,
      loggedBy: req.user._id
    });
    
    await createAuditLog(req.user._id, 'expense_create', 'expense', expense._id, { amount: expense.amount, category: expense.category }, req);
    res.status(201).json({ success: true, data: expense });
  } catch (error) {
    console.error('❌ expenses error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/expenses
router.get('/', async (req, res) => {
  try {
    const { category, startDate, endDate, page = 1, limit = 50 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    
    if (category) query.category = parseEnum(category, EXPENSE_CATEGORIES, 'category');
    if (startDate || endDate) {
      query.date = {};
      if (startDate) query.date.$gte = parseDateValue(startDate, 'startDate');
      if (endDate) query.date.$lte = parseDateValue(endDate, 'endDate');
    }

    const total = await Expense.countDocuments(query);
    const expenses = await Expense.find(query)
      .populate('loggedBy', 'name')
      .sort('-date')
      .skip(paging.skip)
      .limit(paging.limit);
      
    res.json({ success: true, data: expenses, pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) } });
  } catch (error) {
    console.error('❌ expenses error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// PUT /api/expenses/:id
router.put('/:id', async (req, res) => {
  try {
    const expenseId = parseObjectId(req.params.id, 'expenseId');
    const existing = await Expense.findById(expenseId);
    if (!existing) return res.status(404).json({ success: false, message: 'Expense not found' });

    const expenseData = pickFields(req.body, EXPENSE_FIELDS);
    if (expenseData.amount !== undefined) {
      expenseData.amount = parsePositiveNumber(expenseData.amount, 'amount');
    }
    if (expenseData.category !== undefined) {
      expenseData.category = parseEnum(expenseData.category, EXPENSE_CATEGORIES, 'category');
    }
    if (expenseData.date !== undefined) {
      expenseData.date = parseDateValue(expenseData.date, 'date');
    }

    const expense = await Expense.findByIdAndUpdate(
      expenseId,
      expenseData,
      { new: true, runValidators: true }
    ).populate('loggedBy', 'name');

    await createAuditLog(req.user._id, 'expense_update', 'expense', expense._id, { amount: expense.amount, category: expense.category }, req);
    res.json({ success: true, message: 'Expense updated', data: expense });
  } catch (error) {
    console.error('❌ expenses error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// DELETE /api/expenses/:id
router.delete('/:id', authorize('admin', 'manager'), async (req, res) => {
  try {
    const expenseId = parseObjectId(req.params.id, 'expenseId');
    const expense = await Expense.findByIdAndDelete(expenseId);
    if (!expense) return res.status(404).json({ success: false, message: 'Expense not found' });
    
    await createAuditLog(req.user._id, 'expense_delete', 'expense', expenseId, { amount: expense.amount }, req);
    res.json({ success: true, message: 'Expense deleted' });
  } catch (error) {
    console.error('❌ expenses error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
