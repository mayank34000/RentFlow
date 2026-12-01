'use strict';

const express = require('express');
const router = express.Router();
const bookingController = require('../controllers/bookingController');
const authenticateToken = require('../middleware/authMiddleware');
const { upload, profileUpload } = require('../middleware/upload');

// ── Public Routes ─────────────────────────────────────────────────────────────

// Important: Specific routes like /availability must be registered before
// generic /:id routes.
router.get('/availability', bookingController.checkAvailability);

// ── Protected Routes (Require JWT Authentication) ────────────────────────────

// Specific GET routes before generic /:id
router.get('/my', authenticateToken, bookingController.getMyBookings);
router.get('/lender', authenticateToken, bookingController.getLenderBookings);

// POST /api/bookings
router.post('/', authenticateToken, bookingController.createBooking);

// GET /api/bookings/:id
router.post('/:id/extensions', authenticateToken, bookingController.requestExtension);
router.patch('/:id/extensions/:extensionId', authenticateToken, bookingController.reviewExtension);
router.post('/:id/extensions/:extensionId/order', authenticateToken, bookingController.createExtensionOrder);
router.post('/:id/extensions/:extensionId/verify', authenticateToken, bookingController.verifyExtensionCapture, bookingController.payExtension);
router.post('/:id/extensions/:extensionId/pay', authenticateToken, bookingController.payExtension);
router.get('/:id/pickup', authenticateToken, bookingController.getPickup);
router.patch('/:id/pickup', authenticateToken, bookingController.updatePickup);
router.get('/:id/receipt', authenticateToken, bookingController.getSettledReceipt);
router.get('/:id', authenticateToken, bookingController.getBookingById);

// DELETE /api/bookings/:id (cancel alias)
router.delete('/:id', authenticateToken, bookingController.cancelBooking);

// PATCH /api/bookings/:id/cancel
router.patch('/:id/cancel', authenticateToken, bookingController.cancelBooking);

// PATCH /api/bookings/:id/approve
router.patch('/:id/approve', authenticateToken, bookingController.approveBooking);
router.post('/:id/approval-email/retry', authenticateToken, bookingController.retryApprovalEmail);

// PATCH /api/bookings/:id/reject
router.patch('/:id/reject', authenticateToken, bookingController.rejectBooking);

// PATCH /api/bookings/:id/confirm-return
router.patch('/:id/confirm-return', authenticateToken, bookingController.confirmReturn);

// POST /api/bookings/:id/dispute
router.post('/:id/dispute', authenticateToken, bookingController.disputeBooking);

// ── Booking Payment Routes (Pay After Seller Approval) ────────────────────────
// GET /api/bookings/:id/payment-quote
router.get('/:id/payment-quote', authenticateToken, bookingController.getPaymentQuote);

// POST /api/bookings/:id/pay-wallet
router.post('/:id/pay-wallet', authenticateToken, bookingController.payBookingWithWallet);

// POST /api/bookings/:id/pay-razorpay/order
router.post('/:id/pay-razorpay/order', authenticateToken, bookingController.createBookingPaymentOrder);

// POST /api/bookings/:id/pay-razorpay/verify
router.post('/:id/pay-razorpay/verify', authenticateToken, bookingController.verifyBookingPayment);

// PATCH /api/bookings/:id/pay (DISABLED per Decision 1A)
router.patch('/:id/pay', authenticateToken, bookingController.payBooking);

function conditionUpload(uploader, field) {
    const receive = uploader.single(field);
    return (req, res, next) => receive(req, res, err => {
        if (!err) return next();
        const message = err.message === 'INVALID_FILE_TYPE'
            ? 'Choose a JPEG, PNG or WebP photo.'
            : err.code === 'LIMIT_FILE_SIZE' ? 'Choose a photo up to 5 MB.' : 'Invalid photo upload.';
        return res.status(400).json({ success: false, message });
    });
}

router.patch('/:id/return', authenticateToken, conditionUpload(upload, 'returnPhoto'), bookingController.returnBooking);
router.patch('/:id/pickup-condition', authenticateToken, conditionUpload(profileUpload, 'pickupPhoto'), bookingController.recordPickupCondition);
router.get('/:id/condition', authenticateToken, bookingController.getCondition);

module.exports = router;