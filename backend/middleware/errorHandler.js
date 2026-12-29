const { clientErrorMessage } = require('../utils/errors');
const logger = require('../utils/logger');

const errorHandler = (err, req, res, next) => {
  let error = { ...err };
  error.message = err.message;

  logger.error('API request error', {
    method: req?.method,
    path: req?.originalUrl ? String(req.originalUrl).split('?')[0] : undefined,
    error: err
  });

  // Multer errors or custom file validation errors
  if (err.code === 'LIMIT_FILE_SIZE' || (err.message && (err.message.includes('image') || err.message.includes('Only image files') || err.message.includes('File size')))) {
    return res.status(400).json({ success: false, message: err.message });
  }

  // Mongoose bad ObjectId
  if (err.name === 'CastError') {
    error.message = 'Resource not found';
    return res.status(404).json({ success: false, message: error.message });
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue)[0];
    error.message = `Duplicate value for ${field}. This ${field} already exists.`;
    return res.status(400).json({ success: false, message: error.message });
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map(val => val.message);
    error.message = messages.join(', ');
    return res.status(400).json({ success: false, message: error.message });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }

  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ success: false, message: 'Token expired' });
  }

  res.status(err.statusCode || 500).json({
    success: false,
    message: clientErrorMessage(err, 'Internal Server Error')
  });
};

module.exports = errorHandler;
