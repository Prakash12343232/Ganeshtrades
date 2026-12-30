const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const Notification = require('../models/Notification');
const { createRateLimitStore } = require('../middleware/rateLimiters');
const { requireTurnstile } = require('../utils/turnstile');
const { sendContactEnquiryEmail } = require('../services/emailService');
const { clientErrorMessage } = require('../utils/errors');

const contactLimiter = process.env.NODE_ENV === 'test'
  ? (req, res, next) => next()
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 10,
      standardHeaders: true,
      legacyHeaders: false,
      store: createRateLimitStore('gt:rl:contact:'),
      validate: { xForwardedForHeader: false, trustProxy: false },
      message: { success: false, message: 'Too many enquiries sent. Please wait 15 minutes or message us on WhatsApp.' }
    });

// @route   POST /api/contact
// @desc    Public contact / wholesale enquiry form protected by Turnstile + rate limiter
// @access  Public
router.post('/', contactLimiter, requireTurnstile, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ success: false, message: 'Please enter your name (2-80 characters).' });
    }
    if (phone && !/^[0-9+\-\s()]{7,18}$/.test(phone)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }
    if (message.length < 10 || message.length > 2000) {
      return res.status(400).json({ success: false, message: 'Please enter a message (10-2000 characters).' });
    }

    await Notification.create({
      title: '📩 Website Enquiry',
      message: `Enquiry from ${name}${phone ? ` (${phone})` : ''}: ${message.slice(0, 180)}`,
      type: 'system',
      recipientRole: 'admin',
      link: '/admin/notifications',
      metadata: { name, phone, email }
    }).catch(() => {});

    await sendContactEnquiryEmail({ name, phone, email, message }).catch(() => {});

    return res.status(201).json({
      success: true,
      message: 'Thank you! Your enquiry has been sent to Ganesh Trades.'
    });
  } catch (error) {
    console.error('❌ /api/contact error:', error);
    return res.status(500).json({ success: false, message: clientErrorMessage(error, 'Failed to submit enquiry.') });
  }
});

module.exports = router;
