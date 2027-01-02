const jwt = require('jsonwebtoken');
const User = require('../models/User');

// Protect routes - verify JWT
const protect = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({ success: false, message: 'Not authorized, no token' });
    }

    const jwtSecret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'test' ? 'testsecret' : undefined);
    if (!jwtSecret) {
      return res.status(500).json({ success: false, message: 'Authentication is not configured' });
    }

    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (!decoded?.id) {
      return res.status(401).json({ success: false, message: 'Not authorized, token invalid' });
    }

    if (decoded.type && decoded.type !== 'access') {
      return res.status(401).json({ success: false, message: 'Not authorized, token invalid' });
    }

    req.user = await User.findById(decoded.id).select('-password');

    if (!req.user) {
      return res.status(401).json({ success: false, message: 'User not found' });
    }

    if (!req.user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is deactivated' });
    }

    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Not authorized, token invalid' });
  }
};

// Role authorization
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized'
      });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Role '${req.user.role}' is not authorized to access this resource`
      });
    }
    next();
  };
};

// Optional auth - attaches req.user when a valid active access token is sent,
// otherwise continues anonymously so public catalog browsing never breaks.
const optionalAuth = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }
    if (!token) {
      req.user = null;
      return next();
    }

    const jwtSecret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'test' ? 'testsecret' : undefined);
    if (!jwtSecret) {
      req.user = null;
      return next();
    }

    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (!decoded?.id || (decoded.type && decoded.type !== 'access')) {
      req.user = null;
      return next();
    }

    const user = await User.findById(decoded.id).select('-password');
    req.user = user && user.isActive ? user : null;
  } catch {
    req.user = null;
  }
  return next();
};

module.exports = { protect, authorize, optionalAuth };
