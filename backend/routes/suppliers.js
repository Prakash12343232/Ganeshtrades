const express = require('express');
const router = express.Router();
const Supplier = require('../models/Supplier');
const PurchaseOrder = require('../models/PurchaseOrder');
const SupplierPayment = require('../models/SupplierPayment');
const Product = require('../models/Product');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { pickFields, parsePositiveInt, parsePositiveNumber, parsePagination, escapeRegex, parseObjectId, parseEnum } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { invalidateCache } = require('../utils/cache');

const SUPPLIER_FIELDS = ['name', 'contactPerson', 'mobile', 'email', 'gstNumber', 'address', 'status'];

// All supplier routes are for admin/manager only
router.use(protect, authorize('admin', 'manager'));

// POST /api/suppliers - Create supplier
router.post('/', async (req, res) => {
  try {
    const supplierData = pickFields(req.body, SUPPLIER_FIELDS);
    const supplier = await Supplier.create(supplierData);
    await createAuditLog(req.user._id, 'supplier_create', 'supplier', supplier._id, { name: supplier.name }, req);
    res.status(201).json({ success: true, data: supplier });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/suppliers - List suppliers (paginated)
router.get('/', async (req, res) => {
  try {
    const { page = 1, limit = 20, search = '' } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (search) {
      const safe = escapeRegex(search);
      query.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { contactPerson: { $regex: safe, $options: 'i' } },
        { mobile: { $regex: safe, $options: 'i' } },
        { gstNumber: { $regex: safe, $options: 'i' } }
      ];
    }

    const [total, suppliers] = await Promise.all([
      Supplier.countDocuments(query),
      Supplier.find(query).sort('-createdAt').skip(paging.skip).limit(paging.limit).lean()
    ]);

    res.json({
      success: true,
      data: suppliers,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/suppliers/po - Create Purchase Order
router.post('/po', async (req, res) => {
  try {
    const supplierId = parseObjectId(req.body.supplierId, 'supplierId');
    const { items, expectedDelivery, notes } = req.body;
    if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
      return res.status(400).json({ success: false, message: 'Purchase order requires 1 to 100 items' });
    }
    const supplier = await Supplier.findById(supplierId);
    if (!supplier || supplier.status !== 'active') {
      return res.status(404).json({ success: false, message: 'Active supplier not found' });
    }

    // Batch product lookup instead of per-item findById
    const uniqueProductIds = [...new Set(items.map(i => parseObjectId(i.product, 'product')))];
    const products = await Product.find({ _id: { $in: uniqueProductIds } }).select('_id name').lean();
    const productMap = new Map(products.map(p => [String(p._id), p]));

    let totalAmount = 0;
    const poItems = [];
    for (const item of items) {
      const quantity = parsePositiveInt(item.quantity, 'quantity');
      const unitPrice = parsePositiveNumber(item.unitPrice, 'unitPrice');
      const product = productMap.get(String(item.product));
      if (!product) return res.status(404).json({ success: false, message: 'Product not found' });
      const total = quantity * unitPrice;
      totalAmount += total;
      poItems.push({ product: product._id, name: product.name, quantity, unitPrice, total });
    }

    const po = await PurchaseOrder.create({
      supplier: supplierId,
      items: poItems,
      totalAmount,
      expectedDelivery,
      notes,
      createdBy: req.user._id
    });

    await createAuditLog(req.user._id, 'po_create', 'purchase_order', po._id, { poNumber: po.poNumber }, req);
    res.status(201).json({ success: true, data: po });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// PUT /api/suppliers/po/:id/receive - Mark PO as received (Updates Inventory)
router.put('/po/:id/receive', async (req, res) => {
  try {
    const poId = parseObjectId(req.params.id, 'poId');
    const po = await PurchaseOrder.findById(poId);
    if (!po) return res.status(404).json({ success: false, message: 'PO not found' });
    if (po.status === 'received') return res.status(400).json({ success: false, message: 'PO already received' });
    if (po.status === 'cancelled') return res.status(400).json({ success: false, message: 'Cancelled PO cannot be received' });

    // Batch stock increments into a single bulkWrite
    const qtyByProduct = new Map();
    for (const item of po.items) {
      const key = String(item.product);
      const prev = qtyByProduct.get(key) || { _id: item.product, qty: 0 };
      prev.qty += item.quantity;
      qtyByProduct.set(key, prev);
    }
    if (qtyByProduct.size > 0) {
      const bulkOps = Array.from(qtyByProduct.values()).map(({ _id, qty }) => ({
        updateOne: {
          filter: { _id },
          update: { $inc: { stock: qty } }
        }
      }));
      await Product.bulkWrite(bulkOps);
    }

    po.status = 'received';
    po.receivedAt = new Date();
    await po.save();
    
    // Update supplier balance
    await Supplier.findByIdAndUpdate(po.supplier, { $inc: { balance: po.totalAmount } });

    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'po_receive', 'purchase_order', po._id, { poNumber: po.poNumber }, req);
    res.json({ success: true, data: po });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// GET /api/suppliers/po - List POs (paginated)
router.get('/po', async (req, res) => {
  try {
    const { page = 1, limit = 20, status } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (status) {
      query.status = parseEnum(status, ['ordered', 'received', 'cancelled'], 'status');
    }

    const [total, pos] = await Promise.all([
      PurchaseOrder.countDocuments(query),
      PurchaseOrder.find(query)
        .populate('supplier', 'name')
        .sort('-createdAt')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: pos,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// POST /api/suppliers/payment - Record payment to supplier
router.post('/payment', async (req, res) => {
  try {
    const supplierId = parseObjectId(req.body.supplierId, 'supplierId');
    const purchaseOrderId = req.body.purchaseOrderId ? parseObjectId(req.body.purchaseOrderId, 'purchaseOrderId') : undefined;
    const { paymentMethod, referenceNumber, notes } = req.body;
    const amount = parsePositiveNumber(req.body.amount, 'amount');
    const supplier = await Supplier.findById(supplierId);
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found' });
    if (amount > supplier.balance) {
      return res.status(400).json({ success: false, message: 'Payment exceeds supplier balance' });
    }

    const payment = await SupplierPayment.create({
      supplier: supplierId,
      purchaseOrder: purchaseOrderId,
      amount,
      paymentMethod,
      referenceNumber,
      notes,
      processedBy: req.user._id
    });

    supplier.balance = Math.max(0, supplier.balance - amount);
    await supplier.save();

    await createAuditLog(req.user._id, 'supplier_payment', 'supplier_payment', payment._id, { amount }, req);
    res.status(201).json({ success: true, data: payment });
  } catch (error) {
    console.error('❌ suppliers error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
