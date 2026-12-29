const Product = require('../models/Product');
const Notification = require('../models/Notification');
const { createAuditLog } = require('../utils/auditLogger');
const { validateImageFile } = require('../middleware/imageSecurity');
const { uploadProductImage, deleteProductImage } = require('../services/storageService');
const {
  escapeRegex,
  sanitizeSort,
  pickFields,
  parsePositiveInt,
  parseNonNegativeInt,
  parseNonNegativeNumber,
  parseBoolean,
  parsePagination,
  isValidObjectId,
  parseObjectId,
  parseSafeString
} = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { MAX_STOCK_GRAMS } = require('../utils/weight');
const { getOrSetCache, invalidateCache, stableQueryKey } = require('../utils/cache');

const PRODUCT_FIELDS = [
  'name', 'description', 'category', 'price', 'wholesalePrice', 'unit',
  'stock', 'minStock', 'status', 'brand', 'sku', 'expiryDate', 'isFeatured',
  'allowLooseSelling', 'pricePerKg', 'minOrderQtyGrams', 'stockGrams'
];

function canViewWholesalePrice(user) {
  if (!user) return false;
  if (['admin', 'manager', 'staff'].includes(user.role)) return true;
  return Boolean(user.customerType && user.customerType !== 'public');
}

function serializeProduct(doc, user) {
  const obj = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  if (!canViewWholesalePrice(user)) {
    delete obj.wholesalePrice;
  }
  return obj;
}

exports.getProducts = async (req, res) => {
  try {
    const { category, search, minPrice, maxPrice, minRating, availability, status, sort = '-createdAt', page = 1, limit = 20 } = req.query;
    const query = {};

    let safeCategory;
    if (category !== undefined && category !== '') {
      safeCategory = parseSafeString(category, 'category', 60);
      query.category = safeCategory;
    }

    // Explicit status filter for admin catalog views. The public default only
    // surfaces non-inactive products; 'all' lets admins see/edit/reactivate
    // archived products.
    if (status === 'all') {
      // no status filter — include every status
    } else if (typeof status === 'string' && ['active', 'inactive', 'out_of_stock'].includes(status)) {
      query.status = status;
    } else {
      query.status = { $ne: 'inactive' };
    }

    // Availability filter. Loose products use gram inventory; fixed products
    // use the legacy unit stock. Conditions are collected under $and so they
    // can coexist with the search $or.
    const andConditions = [];
    if (availability === 'in_stock') {
      andConditions.push({
        $or: [
          { allowLooseSelling: true, stockGrams: { $gt: 0 } },
          { allowLooseSelling: { $ne: true }, stock: { $gt: 0 } }
        ]
      });
    }

    // Rating filter
    if (minRating) {
      const rating = parseFloat(minRating);
      if (!isNaN(rating) && rating >= 1 && rating <= 5) {
        query.avgRating = { $gte: rating };
      }
    }

    if (search) {
      const safeSearch = escapeRegex(search);
      andConditions.push({
        $or: [
          { name: { $regex: safeSearch, $options: 'i' } },
          { description: { $regex: safeSearch, $options: 'i' } },
          { brand: { $regex: safeSearch, $options: 'i' } }
        ]
      });
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    if (minPrice || maxPrice) {
      query.price = {};
      if (minPrice) query.price.$gte = parseNonNegativeNumber(minPrice, 'minPrice');
      if (maxPrice) query.price.$lte = parseNonNegativeNumber(maxPrice, 'maxPrice');
    }

    // Higher cap than other collections: the admin tooling (bulk image manager,
    // supplier PO item picker) intentionally requests full catalogs (limit up to 500).
    const paging = parsePagination(page, limit, 1000);
    const safeSort = sanitizeSort(sort, '-createdAt', ['createdAt', 'name', 'price', 'stock', 'totalSold', 'avgRating']);
    const cacheKey = `list:${stableQueryKey({
      category: safeCategory, search, minPrice, maxPrice, minRating, availability, status,
      sort: safeSort, page: paging.page, limit: paging.limit
    })}`;

    const { value: cachedResult } = await getOrSetCache('products', cacheKey, 60, async () => {
      const [total, products] = await Promise.all([
        Product.countDocuments(query),
        Product.find(query)
          .sort(safeSort)
          .skip(paging.skip)
          .limit(paging.limit)
          .lean()
      ]);
      return { total, products };
    });

    const { total, products } = cachedResult;

    res.json({
      success: true,
      data: products.map(p => serializeProduct(p, req.user)),
      pagination: {
        total,
        page: paging.page,
        pages: Math.ceil(total / paging.limit)
      }
    });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || (error.exposed ? 400 : 500)).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getFeaturedProducts = async (req, res) => {
  try {
    const { value: products } = await getOrSetCache('products', 'featured', 120, async () => {
      return Product.find({ isFeatured: true, status: 'active' })
        .sort('-createdAt')
        .limit(12)
        .lean();
    });
    res.json({ success: true, data: products.map(p => serializeProduct(p, req.user)) });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getCategories = async (req, res) => {
  try {
    const { value: categories } = await getOrSetCache('products', 'categories', 300, async () => {
      return Product.aggregate([
        { $match: { status: 'active' } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]);
    });
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getLowStockProducts = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {
      status: { $ne: 'inactive' },
      $or: [
        { allowLooseSelling: true, $expr: { $lte: ['$stockGrams', '$minOrderQtyGrams'] } },
        { allowLooseSelling: { $ne: true }, $expr: { $lte: ['$stock', '$minStock'] } }
      ]
    };

    const [total, products] = await Promise.all([
      Product.countDocuments(query),
      Product.find(query)
        .sort('stock')
        .skip(paging.skip)
        .limit(paging.limit)
        .lean()
    ]);

    res.json({
      success: true,
      data: products,
      pagination: {
        total,
        page: paging.page,
        pages: Math.max(1, Math.ceil(total / paging.limit))
      }
    });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.bulkImageUpload = async (req, res) => {
  try {
    const files = req.files || [];
    let productIds = [];

    if (req.body.productIds) {
      try {
        productIds = typeof req.body.productIds === 'string' ? JSON.parse(req.body.productIds) : req.body.productIds;
      } catch (e) {
        return res.status(400).json({ success: false, message: 'Invalid productIds JSON format' });
      }
    }

    if (files.length === 0 || !Array.isArray(productIds) || productIds.length !== files.length) {
      return res.status(400).json({
        success: false,
        message: 'Number of uploaded images must match the number of target product IDs'
      });
    }

    const updatedProducts = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const productId = parseObjectId(String(productIds[i] || ''), 'productId');

      validateImageFile(file);
      const meta = await uploadProductImage(file.buffer, file.originalname);
      meta.isPrimary = true;

      const product = await Product.findById(productId);
      if (product) {
        product.image = meta.url;
        product.images = [meta.url, ...(product.images || []).filter(u => u !== meta.url)];
        product.imageMetadata = [meta, ...(product.imageMetadata || []).filter(m => m.url !== meta.url)];
        await product.save();
        updatedProducts.push(product);
      }
    }

    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'bulk_image_upload', 'product', null, { count: updatedProducts.length }, req);

    res.json({
      success: true,
      message: `Successfully uploaded photographs for ${updatedProducts.length} product(s)`,
      data: updatedProducts
    });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.getProductById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(500).json({
        success: false,
        message: clientErrorMessage(new Error('Invalid product ID'))
      });
    }
    const productId = req.params.id.trim();
    const { value: product } = await getOrSetCache('products', `id:${productId}`, 120, async () => {
      return Product.findOne({ _id: productId, status: { $ne: 'inactive' } }).lean();
    });
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    res.json({ success: true, data: serializeProduct(product, req.user) });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || (error.exposed ? 400 : 500)).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.createProduct = async (req, res) => {
  try {
    const productData = pickFields(req.body, PRODUCT_FIELDS);
    if (productData.price !== undefined) productData.price = parseNonNegativeNumber(productData.price, 'price');
    if (productData.wholesalePrice !== undefined) productData.wholesalePrice = parseNonNegativeNumber(productData.wholesalePrice, 'wholesalePrice');
    if (productData.stock !== undefined) productData.stock = parseNonNegativeInt(productData.stock, 'stock');
    if (productData.minStock !== undefined) productData.minStock = parseNonNegativeInt(productData.minStock, 'minStock');
    if (productData.allowLooseSelling !== undefined) productData.allowLooseSelling = parseBoolean(productData.allowLooseSelling, 'allowLooseSelling');
    if (productData.pricePerKg !== undefined) productData.pricePerKg = parseNonNegativeNumber(productData.pricePerKg, 'pricePerKg');
    if (productData.minOrderQtyGrams !== undefined) productData.minOrderQtyGrams = parsePositiveInt(productData.minOrderQtyGrams, 'minOrderQtyGrams');
    if (productData.stockGrams !== undefined) productData.stockGrams = parseNonNegativeInt(productData.stockGrams, 'stockGrams', MAX_STOCK_GRAMS);

    if (productData.allowLooseSelling === true && productData.pricePerKg === undefined && productData.price !== undefined) {
      productData.pricePerKg = productData.price;
    }

    const files = req.files || (req.file ? [req.file] : []);
    const uploadedMetas = [];

    if (files.length > 0) {
      for (const file of files) {
        validateImageFile(file);
        const meta = await uploadProductImage(file.buffer, file.originalname);
        uploadedMetas.push(meta);
      }
      uploadedMetas[0].isPrimary = true;
      productData.image = uploadedMetas[0].url;
      productData.images = uploadedMetas.map(m => m.url);
      productData.imageMetadata = uploadedMetas;
    }

    const product = await Product.create(productData);

    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'product_create', 'product', product._id, { name: product.name }, req);

    // Send new product notification to all customers
    await Notification.create({
      title: '🆕 New Product',
      message: `${product.name} is now available! Check it out.`,
      type: 'new_product',
      recipientRole: 'customer',
      link: `/products/${product._id}`,
      metadata: { productId: product._id }
    });

    res.status(201).json({ success: true, message: 'Product created', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.updateProduct = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const updateData = pickFields(req.body, PRODUCT_FIELDS);
    if (updateData.price !== undefined) updateData.price = parseNonNegativeNumber(updateData.price, 'price');
    if (updateData.wholesalePrice !== undefined) updateData.wholesalePrice = parseNonNegativeNumber(updateData.wholesalePrice, 'wholesalePrice');
    if (updateData.stock !== undefined) updateData.stock = parseNonNegativeInt(updateData.stock, 'stock');
    if (updateData.minStock !== undefined) updateData.minStock = parseNonNegativeInt(updateData.minStock, 'minStock');
    if (updateData.allowLooseSelling !== undefined) updateData.allowLooseSelling = parseBoolean(updateData.allowLooseSelling, 'allowLooseSelling');
    if (updateData.pricePerKg !== undefined) updateData.pricePerKg = parseNonNegativeNumber(updateData.pricePerKg, 'pricePerKg');
    if (updateData.minOrderQtyGrams !== undefined) updateData.minOrderQtyGrams = parsePositiveInt(updateData.minOrderQtyGrams, 'minOrderQtyGrams');
    if (updateData.stockGrams !== undefined) updateData.stockGrams = parseNonNegativeInt(updateData.stockGrams, 'stockGrams', MAX_STOCK_GRAMS);

    const existingProduct = await Product.findById(productId);
    if (!existingProduct) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (updateData.allowLooseSelling === true && updateData.pricePerKg === undefined) {
      updateData.pricePerKg = updateData.price !== undefined
        ? updateData.price
        : (existingProduct.pricePerKg != null ? existingProduct.pricePerKg : existingProduct.price);
    }

    const files = req.files || (req.file ? [req.file] : []);

    if (files.length > 0) {
      const newMetas = [];
      for (const file of files) {
        validateImageFile(file);
        const meta = await uploadProductImage(file.buffer, file.originalname);
        newMetas.push(meta);
      }

      // If replacing all images or product currently has no images
      const replaceAll = req.body.replaceImages === 'true' || req.body.replaceImages === true;
      
      if (replaceAll || !existingProduct.images || existingProduct.images.length === 0) {
        newMetas[0].isPrimary = true;
        updateData.image = newMetas[0].url;
        updateData.images = newMetas.map(m => m.url);
        updateData.imageMetadata = newMetas;
      } else {
        // Append to existing
        const combinedMetas = [...(existingProduct.imageMetadata || []), ...newMetas];
        const combinedUrls = [...(existingProduct.images || []), ...newMetas.map(m => m.url)];
        updateData.imageMetadata = combinedMetas;
        updateData.images = combinedUrls;
        if (!existingProduct.image) {
          updateData.image = newMetas[0].url;
        }
      }
    }

    const product = await Product.findByIdAndUpdate(
      productId,
      updateData,
      { new: true, runValidators: true }
    );

    // findByIdAndUpdate skips the pre-save hook; persist once so the status
    // reflects the updated unit or gram stock (and preserve inactive status).
    await product.save();

    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'product_update', 'product', product._id, updateData, req);

    res.json({ success: true, message: 'Product updated', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.uploadProductImages = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const files = req.files || (req.file ? [req.file] : []);
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one image file' });
    }

    const newMetas = [];
    for (const file of files) {
      validateImageFile(file);
      const meta = await uploadProductImage(file.buffer, file.originalname);
      newMetas.push(meta);
    }

    const existingMetas = product.imageMetadata || [];
    const existingImages = product.images || [];

    const isReplace = req.body.replace === 'true' || req.body.replace === true;

    let updatedMetas = [];
    let updatedImages = [];

    if (isReplace) {
      // Clean old images
      for (const oldMeta of existingMetas) {
        await deleteProductImage(oldMeta);
      }
      newMetas[0].isPrimary = true;
      updatedMetas = newMetas;
      updatedImages = newMetas.map(m => m.url);
      product.image = newMetas[0].url;
    } else {
      updatedMetas = [...existingMetas, ...newMetas];
      updatedImages = [...existingImages, ...newMetas.map(m => m.url)];
      if (!product.image || product.image.includes('default-product')) {
        product.image = newMetas[0].url;
        newMetas[0].isPrimary = true;
      }
    }

    product.imageMetadata = updatedMetas;
    product.images = updatedImages;

    await product.save();
    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'product_image_upload', 'product', product._id, { count: newMetas.length }, req);

    res.json({ success: true, message: 'Product images uploaded successfully', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.setPrimaryImage = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const { imageUrl } = req.body;
    if (!imageUrl || typeof imageUrl !== 'string') {
      return res.status(400).json({ success: false, message: 'imageUrl is required' });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    product.image = imageUrl;
    if (product.imageMetadata && product.imageMetadata.length > 0) {
      product.imageMetadata.forEach(m => {
        m.isPrimary = (m.url === imageUrl);
      });
    }

    await product.save();
    await invalidateCache('products', 'dashboard');
    res.json({ success: true, message: 'Primary image updated', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.deleteProductImage = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const { imageUrl } = req.body;
    if (!imageUrl || typeof imageUrl !== 'string') {
      return res.status(400).json({ success: false, message: 'imageUrl is required' });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    // Find metadata object to delete from storage provider
    const metaToDelete = (product.imageMetadata || []).find(m => m.url === imageUrl);
    if (metaToDelete) {
      await deleteProductImage(metaToDelete);
    }

    product.images = (product.images || []).filter(img => img !== imageUrl);
    product.imageMetadata = (product.imageMetadata || []).filter(m => m.url !== imageUrl);

    if (product.image === imageUrl) {
      product.image = product.images.length > 0 ? product.images[0] : '';
    }

    await product.save();
    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'product_image_delete', 'product', product._id, { imageUrl }, req);

    res.json({ success: true, message: 'Product image deleted', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.updateStock = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const { stock, stockGrams, unit, action = 'set' } = req.body; // action: 'set', 'add', 'subtract'
    if (!['set', 'add', 'subtract'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid stock action' });
    }

    const isGramUpdate = stockGrams !== undefined || unit === 'g';
    const rawAmount = stockGrams !== undefined ? stockGrams : stock;
    const fieldName = isGramUpdate ? 'stockGrams' : 'stock';
    const max = isGramUpdate ? MAX_STOCK_GRAMS : 10000;
    const amount = parseNonNegativeInt(rawAmount, fieldName, max);

    if (action !== 'set' && amount < 1) {
      const err = new Error(`Invalid ${fieldName}: must be at least 1`);
      err.exposed = true;
      throw err;
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (isGramUpdate) {
      if (action === 'add') {
        product.stockGrams += amount;
      } else if (action === 'subtract') {
        product.stockGrams = Math.max(0, product.stockGrams - amount);
      } else {
        product.stockGrams = amount;
      }
    } else if (action === 'add') {
      product.stock += amount;
    } else if (action === 'subtract') {
      product.stock = Math.max(0, product.stock - amount);
    } else {
      product.stock = amount;
    }

    await product.save();
    await invalidateCache('products', 'dashboard');

    await createAuditLog(req.user._id, 'stock_update', 'product', product._id,
      { stock: product.stock, stockGrams: product.stockGrams, action, unit: isGramUpdate ? 'g' : product.unit }, req);

    res.json({ success: true, message: 'Stock updated', data: product });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
};

exports.deleteProduct = async (req, res) => {
  try {
    const productId = parseObjectId(req.params.id, 'productId');
    const product = await Product.findByIdAndUpdate(
      productId,
      { status: 'inactive' },
      { new: true }
    );

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    await invalidateCache('products', 'dashboard');
    await createAuditLog(req.user._id, 'product_delete', 'product', product._id, {}, req);

    res.json({ success: true, message: 'Product removed' });
  } catch (error) {
    console.error('❌ productController error:', error);
    res.status(error.status || (error.exposed ? 400 : 500)).json({ success: false, message: clientErrorMessage(error) });
  }
};
