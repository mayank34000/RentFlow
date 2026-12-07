// Admin role-check middleware.
// Must be used AFTER the auth middleware — it relies on req.user being set.
//
// Usage in a route file:
//   const auth  = require('../middleware/auth');
//   const admin = require('../middleware/admin');
//
//   router.get('/some-admin-route', auth, admin, handler);
//
// The user ID comes from the verified JWT. The current role and account
// existence are checked in MongoDB so demoted or deleted admins lose access
// even when they still hold an unexpired token.

const mongoose = require('mongoose');
const User = require('../models/User');

async function admin(req, res, next) {
  // Safety check: if auth middleware didn't run or failed silently, reject here.
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  const userId = req.user._id || req.user.id;
  if (typeof userId !== 'string' || !mongoose.Types.ObjectId.isValid(userId)) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    const currentUser = await User.findById(userId).select('role').lean();

    if (!currentUser) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    if (currentUser.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Access denied. Admins only.' });
    }

    return next();
  } catch (err) {
    console.error('[Admin Middleware] Unable to verify current admin access.', err);
    return res.status(503).json({
      success: false,
      message: 'Unable to verify admin access. Please try again.',
    });
  }
}

module.exports = admin;
