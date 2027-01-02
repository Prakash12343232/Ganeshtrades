const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Review = require('../models/Review');
const Order = require('../models/Order');
const { protect, authorize } = require('../middleware/auth');
const { writeActionLimiter } = require('../middleware/rateLimiters');
const { parsePagination, parseObjectId, parseEnum } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

// Authenticate only when a Bearer token is supplied, so the same route can
// serve both public (approved-only) and staff (all statuses) consumers.
const optionalAuth = async (req, res, next) => {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    return protect(req, res, next);
  }
  next();
};

// @route   GET /api/reviews
// @desc    Get reviews (filter by product, user, status, rating)
// @access  Public (approved only) / Admin (all statuses)
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { product, user, status, rating, page = 1, limit = 20 } = req.query;
    const query = {};
    const isStaff = req.user && ['admin', 'manager'].includes(req.user.role);
    const parsedUserId = user ? parseObjectId(user, 'user') : null;
    const queryingSelf = Boolean(req.user && parsedUserId && req.user._id.toString() === parsedUserId);

    if (product) query.product = parseObjectId(product, 'product');
    if (parsedUserId) query.user = parsedUserId;
    if (rating !== undefined) {
      const parsedRating = Number.parseInt(rating, 10);
      if (!Number.isFinite(parsedRating) || parsedRating < 1 || parsedRating > 5) {
        return res.status(400).json({ success: false, message: 'Invalid rating' });
      }
      query.rating = parsedRating;
    }

    // Public users only see approved reviews. Staff may filter by moderation
    // status; a user may always view their own reviews (incl. pending/rejected).
    if (status) {
      const validStatus = parseEnum(status, ['pending', 'approved', 'rejected'], 'status');
      if (!isStaff && !queryingSelf) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to filter reviews by moderation status'
        });
      }
      query.status = validStatus;
    } else if (!isStaff && !queryingSelf) {
      // No staff token — public access, show only approved
      query.$or = [
        { status: 'approved' },
        { isApproved: true, status: { $exists: false } } // backward compat
      ];
    }

    const paging = parsePagination(page, limit);
    const total = await Review.countDocuments(query);
    const reviews = await Review.find(query)
      .populate('user', 'name')
      .populate('product', 'name image')
      .sort('-createdAt')
      .skip(paging.skip)
      .limit(paging.limit);

    res.json({
      success: true,
      data: reviews,
      pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) }
    });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   GET /api/reviews/product/:productId
// @desc    Get approved reviews for a product with rating distribution
// @access  Public
router.get('/product/:productId', async (req, res) => {
  try {
    const productId = parseObjectId(req.params.productId, 'productId');
    const { page = 1, limit = 10 } = req.query;
    const paging = parsePagination(page, limit);

    const query = {
      product: new mongoose.Types.ObjectId(productId),
      $or: [
        { status: 'approved' },
        { isApproved: true, status: { $exists: false } }
      ]
    };

    const total = await Review.countDocuments(query);
    const reviews = await Review.find(query)
      .populate('user', 'name')
      .sort('-createdAt')
      .skip(paging.skip)
      .limit(paging.limit);

    // Rating distribution
    const distribution = await Review.aggregate([
      { $match: query },
      { $group: { _id: '$rating', count: { $sum: 1 } } },
      { $sort: { _id: -1 } }
    ]);

    const ratingDist = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    distribution.forEach(d => { ratingDist[d._id] = d.count; });

    res.json({
      success: true,
      data: reviews,
      ratingDistribution: ratingDist,
      pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) }
    });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   POST /api/reviews
// @desc    Create a review (must have purchased the product)
// @access  Private
router.post('/', protect, writeActionLimiter, async (req, res) => {
  try {
    const { product: rawProduct, rating, comment } = req.body;

    if (!rawProduct || !rating) {
      return res.status(400).json({ success: false, message: 'Product and rating are required' });
    }
    const product = parseObjectId(rawProduct, 'product');
    const parsedRating = Number.parseInt(rating, 10);
    if (!Number.isFinite(parsedRating) || parsedRating < 1 || parsedRating > 5) {
      return res.status(400).json({ success: false, message: 'Rating must be between 1 and 5' });
    }

    // Check if user has purchased this product
    const hasPurchased = await Order.findOne({
      user: req.user._id,
      'items.product': product,
      orderStatus: 'delivered'
    });

    if (!hasPurchased) {
      return res.status(400).json({
        success: false,
        message: 'You can only review products you have purchased and received'
      });
    }

    // Check if user already reviewed this product
    const existing = await Review.findOne({ user: req.user._id, product });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'You have already reviewed this product. Use the update endpoint instead.'
      });
    }

    const review = await Review.create({
      user: req.user._id,
      product,
      rating: parsedRating,
      comment: typeof comment === 'string' ? comment.slice(0, 500) : undefined,
      status: 'pending',
      isApproved: false
    });

    await review.populate('user', 'name');

    res.status(201).json({ success: true, message: 'Review submitted for approval', data: review });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'You have already reviewed this product' });
    }
    console.error('❌ reviews error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   PUT /api/reviews/:id
// @desc    Update own review
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const reviewId = parseObjectId(req.params.id, 'reviewId');
    const review = await Review.findById(reviewId);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });
    if (review.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to edit this review' });
    }

    if (req.body.rating !== undefined) {
      const parsedRating = Number.parseInt(req.body.rating, 10);
      if (!Number.isFinite(parsedRating) || parsedRating < 1 || parsedRating > 5) {
        return res.status(400).json({ success: false, message: 'Rating must be between 1 and 5' });
      }
      review.rating = parsedRating;
    }
    if (req.body.comment !== undefined) review.comment = String(req.body.comment).slice(0, 500);
    review.status = 'pending'; // Re-submit for moderation after edit
    review.isApproved = false;

    await review.save();
    await review.populate('user', 'name');

    res.json({ success: true, message: 'Review updated and re-submitted for approval', data: review });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   PUT /api/reviews/:id/moderate
// @desc    Admin approve/reject review + optional response
// @access  Private/Admin
router.put('/:id/moderate', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const reviewId = parseObjectId(req.params.id, 'reviewId');
    const { status, adminResponse } = req.body;
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status must be approved or rejected' });
    }

    const update = {
      status,
      isApproved: status === 'approved'
    };
    if (adminResponse !== undefined) update.adminResponse = String(adminResponse).slice(0, 500);

    const review = await Review.findByIdAndUpdate(reviewId, update, { new: true })
      .populate('user', 'name')
      .populate('product', 'name');

    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });

    res.json({ success: true, message: `Review ${status}`, data: review });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   PUT /api/reviews/:id/helpful
// @desc    Mark review as helpful (one vote per authenticated user)
// @access  Private
router.put('/:id/helpful', protect, writeActionLimiter, async (req, res) => {
  try {
    const reviewId = parseObjectId(req.params.id, 'reviewId');
    const review = await Review.findOneAndUpdate(
      { _id: reviewId, helpfulVoters: { $ne: req.user._id } },
      { $inc: { helpfulCount: 1 }, $addToSet: { helpfulVoters: req.user._id } },
      { new: true }
    );
    if (!review) {
      const exists = await Review.exists({ _id: reviewId });
      if (!exists) return res.status(404).json({ success: false, message: 'Review not found' });
      return res.status(409).json({ success: false, message: 'You have already marked this review as helpful' });
    }

    res.json({ success: true, message: 'Marked as helpful', data: review });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   DELETE /api/reviews/:id
// @desc    Delete review (admin or own)
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const reviewId = parseObjectId(req.params.id, 'reviewId');
    const review = await Review.findById(reviewId);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });

    const isAdmin = ['admin', 'manager'].includes(req.user.role);
    const isOwner = review.user.toString() === req.user._id.toString();

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    await Review.findByIdAndDelete(reviewId);
    res.json({ success: true, message: 'Review deleted' });
  } catch (error) {
    console.error('❌ reviews error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
