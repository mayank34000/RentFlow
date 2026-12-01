'use strict';

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Wallet = require('../models/Wallet');
const WalletLedger = require('../models/WalletLedger');
const TopupOrder = require('../models/TopupOrder');
const { getOrCreateWallet, getRazorpayClient } = require('./walletController');
const { validatePaymentVerification } = require('razorpay/dist/utils/razorpay-utils');
const { sendBookingApprovalEmail, bookingLink, sendReceiptEmail } = require('../utils/emailService');
const { buildReceipt } = require('../utils/receiptEmail');

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Helper to safely retrieve the Listing model, which may not be registered yet.
 */
const getListingModel = () => {
    try {
        return mongoose.model('Listing');
    } catch (err) {
        return null;
    }
};

/**
 * Formats a Date object into human-readable string: e.g. "Oct 15, 2026 at 2:00 PM"
 */
function formatHumanDateTime(date) {
    if (!date) return '';
    const d = new Date(date);
    return d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });
}

/**
 * Returns the maximum endDate among conflicting bookings
 */
function getLatestConflictEndDate(overlappingBookings) {
    let latest = null;
    for (const b of overlappingBookings) {
        if (b.endDate) {
            const end = new Date(b.endDate);
            if (!latest || end > latest) {
                latest = end;
            }
        }
    }
    return latest;
}

/**
 * Shared availability helper to check if a listing has overlapping bookings.
 *
 * Logic: An existing booking overlaps if its start date is before the new end date
 * AND its end date is after the new start date.
 * Ignored statuses: Cancelled, Rejected, Expired.
 */
const checkBookingOverlap = async (listingId, newStartDate, newEndDate, session = null) => {
    const overlappingBookings = await Booking.find({
        listing: listingId,
        status: { $nin: ['Cancelled', 'Rejected', 'Expired'] },
        startDate: { $lt: newEndDate },
        endDate: { $gt: newStartDate }
    }).select('_id startDate endDate status').session(session);

    return overlappingBookings;
};

/**
 * Helper to safely check if a user is Pro
 */
const getIsPro = async (userId) => {
    try {
        const UserModel = mongoose.model('User');
        const user = await UserModel.findById(userId).select('isPro');
        return !!(user && user.isPro);
    } catch (_e) {
        return false;
    }
};

/**
 * Protects phone privacy based on viewer pro status and rental relationship
 */
const scrubBookingPhones = (bookingDoc, currentUserId, isViewerPro) => {
    const b = bookingDoc.toObject ? bookingDoc.toObject() : { ...bookingDoc };
    const isRenter = String(b.renter?._id || b.renter) === String(currentUserId);
    const isLender = String(b.lender?._id || b.lender) === String(currentUserId);

    if (!isViewerPro && !isRenter && !isLender) {
        if (b.renter && b.renter.phone) delete b.renter.phone;
        if (b.lender && b.lender.phone) delete b.lender.phone;
    }
    return b;
};

/**
 * Settles held booking escrow funds:
 * - Releases security deposit (depositPaise) back to renter's available balance (DEPOSIT_RELEASE).
 * - Credits rental earnings (rentalPaise - commissionPaise) to lender's available balance (RENTAL_EARNING).
 * - Clears locked escrow on renter.
 * - Transitions booking fundsState to 'SETTLED'.
 */
async function settleBookingFunds(bookingDoc) {
    if (!bookingDoc || bookingDoc.fundsState !== 'HELD') return bookingDoc;

    const renterId = bookingDoc.renter._id || bookingDoc.renter;
    const lenderId = bookingDoc.lender._id || bookingDoc.lender;

    const rentalPaise = bookingDoc.rentalPaise || 0;
    const depositPaise = bookingDoc.depositPaise || 0;
    const commissionPaise = bookingDoc.commissionPaise || 0;
    const lenderNetEarning = bookingDoc.subtotal ? Math.round(bookingDoc.subtotal * 100) : Math.max(0, rentalPaise - commissionPaise);

    const renterWallet = await getOrCreateWallet(renterId);
    const lenderWallet = await getOrCreateWallet(lenderId);

    // 1. Refund Security Deposit to Renter's available wallet balance
    if (depositPaise > 0) {
        const depositReleaseKey = `DEPOSIT_RELEASE:${bookingDoc._id}`;
        const freshRenter = await Wallet.findById(renterWallet._id);
        await WalletLedger.create({
            wallet: renterWallet._id,
            user: renterId,
            type: 'DEPOSIT_RELEASE',
            balanceDeltaPaise: depositPaise,
            lockedDeltaPaise: -depositPaise,
            balanceAfterPaise: freshRenter.balancePaise + depositPaise,
            lockedAfterPaise: Math.max(0, freshRenter.lockedPaise - depositPaise),
            booking: bookingDoc._id,
            idempotencyKey: depositReleaseKey,
            note: `Security deposit refund for booking ${bookingDoc._id}`
        });
        await Wallet.findByIdAndUpdate(renterWallet._id, {
            $inc: { balancePaise: depositPaise, lockedPaise: -depositPaise }
        }).orFail();
    }

    // 2. Clear remaining locked rental fee from Renter's escrow
    if (rentalPaise > 0) {
        const rentalSettleKey = `RENTAL_SETTLE:${bookingDoc._id}`;
        const freshRenter = await Wallet.findById(renterWallet._id);
        await WalletLedger.create({
            wallet: renterWallet._id,
            user: renterId,
            type: 'RENTAL_SETTLE',
            balanceDeltaPaise: 0,
            lockedDeltaPaise: -rentalPaise,
            balanceAfterPaise: freshRenter.balancePaise,
            lockedAfterPaise: Math.max(0, freshRenter.lockedPaise - rentalPaise),
            booking: bookingDoc._id,
            idempotencyKey: rentalSettleKey,
            note: `Rental escrow release for booking ${bookingDoc._id}`
        });
        await Wallet.findByIdAndUpdate(renterWallet._id, {
            $inc: { lockedPaise: -rentalPaise }
        }).orFail();
    }

    // 3. Credit rental earnings to Lender's wallet
    if (lenderNetEarning > 0) {
        const rentalEarningKey = `RENTAL_EARNING:${bookingDoc._id}`;
        const freshLender = await Wallet.findById(lenderWallet._id);
        await WalletLedger.create({
            wallet: lenderWallet._id,
            user: lenderId,
            type: 'RENTAL_EARNING',
            balanceDeltaPaise: lenderNetEarning,
            lockedDeltaPaise: 0,
            balanceAfterPaise: freshLender.balancePaise + lenderNetEarning,
            lockedAfterPaise: freshLender.lockedPaise,
            booking: bookingDoc._id,
            idempotencyKey: rentalEarningKey,
            note: `Rental earnings for booking ${bookingDoc._id}`
        });
        await Wallet.findByIdAndUpdate(lenderWallet._id, {
            $inc: { balancePaise: lenderNetEarning }
        }).orFail();
    }

    // 4. Record platform commission fee
    if (commissionPaise > 0) {
        const commissionKey = `COMMISSION_FEE:${bookingDoc._id}`;
        const freshLender = await Wallet.findById(lenderWallet._id);
        await WalletLedger.create({
            wallet: lenderWallet._id,
            user: lenderId,
            type: 'COMMISSION_FEE',
            balanceDeltaPaise: 0,
            lockedDeltaPaise: 0,
            balanceAfterPaise: freshLender.balancePaise,
            lockedAfterPaise: freshLender.lockedPaise,
            booking: bookingDoc._id,
            idempotencyKey: commissionKey,
            note: `Platform fee on booking ${bookingDoc._id}`
        });
    }

    // 5. Update booking fundsState to 'SETTLED'
    const updated = await Booking.findByIdAndUpdate(
        bookingDoc._id,
        { fundsState: 'SETTLED', receiptEmailRetryAt: new Date() },
        { new: true }
    );
    if (updated) {
        try {
            await deliverReceiptEmail(updated._id);
        } catch (err) {
            console.warn('[Mail] Final receipt remains pending:', err.message);
        }
    }
    return updated || bookingDoc;
}

// A crashed sender leaves a short lease. Retries deliver the saved message only.
async function deliverReceiptEmail(bookingId) {
    const now = new Date();
    const lease = new Date(now.getTime() + 60000);
    const booking = await Booking.findOneAndUpdate({
        _id: bookingId, status: 'Completed', fundsState: 'SETTLED', receiptEmailSentAt: null,
        receiptEmailRetryAt: { $type: 'date', $lte: now }
    }, { $set: { receiptEmailRetryAt: lease } }, { new: true })
        .select('+receiptEmailMessage +receiptEmailFirstAttemptAt')
        .populate('listing', 'title').populate('renter', 'email').populate('lender', 'name').lean();
    if (!booking) return;
    const claim = { _id: bookingId, receiptEmailRetryAt: lease };
    // Outside the provider deduplication window, an unconfirmed send needs review.
    if (booking.receiptEmailFirstAttemptAt && now - booking.receiptEmailFirstAttemptAt >= 23 * 3600000) {
        await Booking.updateOne(claim, { $set: { receiptEmailRetryAt: null } });
        console.warn('[Mail] Verify receipt delivery before resending booking', bookingId);
        return;
    }

    let message = booking.receiptEmailMessage;
    if (!message) {
        await addBookingCosts([booking]);
        message = await buildReceipt(booking, bookingLink('receipt', bookingId));
    }
    if (!booking.receiptEmailFirstAttemptAt) {
        const saved = await Booking.updateOne(claim, { $set: {
            receiptEmailMessage: message, receiptEmailFirstAttemptAt: now
        } });
        if (!saved.matchedCount) return;
    }
    try {
        await sendReceiptEmail(message);
    } catch (err) {
        if (err.definitelyNotSent && !booking.receiptEmailFirstAttemptAt) {
            await Booking.updateOne(claim, { $unset: { receiptEmailFirstAttemptAt: 1 } });
        }
        throw err;
    }
    await Booking.updateOne(claim, {
        $set: { receiptEmailSentAt: new Date(), receiptEmailRetryAt: null },
        $unset: { receiptEmailMessage: 1, receiptEmailFirstAttemptAt: 1 }
    });
}

/**
 * Performs lazy state machine evaluation on one or more bookings:
 * 1. Pending -> Expired if (now - createdAt >= 48h) OR (now >= startDate)
 * 2. Approved -> Active if (now >= startDate) AND paymentStatus === 'PAID'
 * 3. Active -> Completed when now >= endDate (settles funds & refunds security deposit!)
 * 4. Returned -> Completed if (now - returnedAt >= 72h) OR (now >= endDate)
 */
async function applyLifecycleTransitions(bookingDocs) {
    if (!bookingDocs || bookingDocs.length === 0) return;
    const now = new Date();
    const fortyEightHoursMs = 48 * 60 * 60 * 1000;
    const seventyTwoHoursMs = 72 * 60 * 60 * 1000;

    for (const doc of bookingDocs) {
        // 1. Pending auto-expires after 48h or at startDate
        if (doc.status === 'Pending') {
            const createdMs = doc.createdAt ? new Date(doc.createdAt).getTime() : 0;
            const isExpiredByTime = createdMs && (now.getTime() - createdMs >= fortyEightHoursMs);
            const isExpiredByStart = doc.startDate && (now >= new Date(doc.startDate));

            if (isExpiredByTime || isExpiredByStart) {
                const claimed = await Booking.findOneAndUpdate(
                    { _id: doc._id, status: 'Pending' },
                    { status: 'Expired' },
                    { new: true }
                );
                if (claimed) {
                    doc.status = 'Expired';
                }
            }
        }

        // 2. Approved auto-transitions:
        // - If unpaid and deadline (paymentDueAt or startDate) passed -> Expired (never Active!)
        // - If paid and now >= startDate -> Active
        else if (doc.status === 'Approved') {
            const isPastDue = doc.paymentDueAt && now >= new Date(doc.paymentDueAt);
            const isPastStart = doc.startDate && now >= new Date(doc.startDate);

            if (doc.paymentStatus !== 'PAID') {
                if (isPastDue || isPastStart) {
                    const claimed = await Booking.findOneAndUpdate(
                        { _id: doc._id, status: 'Approved', paymentStatus: { $ne: 'PAID' } },
                        { status: 'Expired' },
                        { new: true }
                    );
                    if (claimed) {
                        doc.status = 'Expired';
                    }
                }
            } else {
                if (isPastStart) {
                    const claimed = await Booking.findOneAndUpdate(
                        { _id: doc._id, status: 'Approved', paymentStatus: 'PAID' },
                        { status: 'Active' },
                        { new: true }
                    );
                    if (claimed) {
                        doc.status = 'Active';
                    }
                }
            }
        }

        // 3. Active auto-completes when now >= endDate and settles funds (refunds deposit to renter wallet!)
        else if (doc.status === 'Active') {
            if (doc.endDate && now >= new Date(doc.endDate)) {
                const claimed = await Booking.findOneAndUpdate(
                    { _id: doc._id, status: 'Active', endDate: { $lte: now } },
                    { status: 'Completed', completedAt: now },
                    { new: true }
                );
                if (claimed) {
                    doc.status = 'Completed';
                    doc.completedAt = claimed.completedAt;
                    await settleBookingFunds(claimed);
                }
            }
        }

        // 4. Returned auto-completes 72h after return (or when now >= endDate) if not disputed
        else if (doc.status === 'Returned') {
            const returnedMs = doc.returnedAt ? new Date(doc.returnedAt).getTime() : 0;
            const isInspectionPassed = returnedMs && (now.getTime() - returnedMs >= seventyTwoHoursMs);
            const isEnded = doc.endDate && (now >= new Date(doc.endDate));

            if (isInspectionPassed || isEnded) {
                const claimed = await Booking.findOneAndUpdate(
                    { _id: doc._id, status: 'Returned' },
                    { status: 'Completed', completedAt: new Date() },
                    { new: true }
                );
                if (claimed) {
                    doc.status = 'Completed';
                    doc.completedAt = claimed.completedAt;
                    await settleBookingFunds(claimed);
                }
            }
        }
    }
}

/**
 * Periodic hygiene check running every 15 minutes via standard setInterval (in-syllabus).
 */
async function runLifecycleHygiene() {
    try {
        if (mongoose.connection.readyState !== 1) return;
        const candidates = await Booking.find({
            status: { $in: ['Pending', 'Approved', 'Active', 'Returned'] }
        });
        await applyLifecycleTransitions(candidates);
    } catch (err) {
        console.error('[Lifecycle Hygiene] Sweep error:', err.message);
    }
    try {
        const due = await Booking.find({ receiptEmailRetryAt: { $type: 'date', $lte: new Date() } }).select('_id').lean();
        for (const booking of due) {
            try {
                await deliverReceiptEmail(booking._id);
            } catch (err) {
                console.warn('[Mail] Final receipt retry failed:', err.message);
            }
        }
    } catch (err) {
        console.error('[Mail] Could not load pending receipts:', err.message);
    }
}

// 15-minute background timer (in-syllabus standard Node.js setInterval)
const HYGIENE_INTERVAL_MS = 15 * 60 * 1000;
const hygieneTimer = setInterval(runLifecycleHygiene, HYGIENE_INTERVAL_MS);
if (hygieneTimer.unref) hygieneTimer.unref();

// ── Controllers ───────────────────────────────────────────────────────────────

/**
 * POST /api/bookings
 * Create a new booking.
 */
// Pure function to calculate legacy pricing rules
function chargedRentalDays(startDate, endDate) {
    const diffMs = endDate.getTime() - startDate.getTime();
    const totalHours = diffMs / (1000 * 60 * 60);

    if (!Number.isFinite(totalHours) || totalHours <= 0) {
        throw new Error('A valid positive booking duration is required.');
    }

    // Preserve the existing half-day/day charging thresholds.
    const fullDays = Math.floor(totalHours / 24);
    const remainingHours = totalHours % 24;
    let chargedDays;

    if (fullDays === 0) {
        chargedDays = remainingHours < 12 ? 0.5 : 1;
    } else if (remainingHours === 0) {
        chargedDays = fullDays;
    } else {
        chargedDays = fullDays + (remainingHours < 12 ? 0.5 : 1);
    }

    return chargedDays;
}

function calculatePricing(listing, startDate, endDate) {
    const chargedDays = chargedRentalDays(startDate, endDate);
    // Policy: prorate weekly prices over 7 days and monthly prices over
    // fixed 30-day periods. These are not started-week/calendar-month charges.
    const period = String(listing.period || 'day').trim().toLowerCase();
    const daysPerPeriod = { day: 1, week: 7, month: 30 };
    if (!Object.prototype.hasOwnProperty.call(daysPerPeriod, period)) {
        throw new Error(`Unsupported rental period: ${period}`);
    }

    const listedPrice = Number(listing.price);
    const deposit = Number(listing.securityDeposit ?? 0);
    if (!Number.isFinite(listedPrice) || listedPrice < 0 ||
        !Number.isFinite(deposit) || deposit < 0) {
        throw new Error('Listing price and deposit must be valid non-negative amounts.');
    }

    const periodDays = daysPerPeriod[period];
    const listedPricePaise = Math.round(listedPrice * 100);
    const depositPaise = Math.round(deposit * 100);

    // Round the final rental subtotal to paise, not the intermediate daily rate.
    const subtotalPaise = Math.round(chargedDays * listedPricePaise / periodDays);
    const subtotal = subtotalPaise / 100;

    // Preserve the existing 2% fee rounded to whole rupees.
    const platformFee = Math.round(subtotal * 0.02);
    const totalPaise = subtotalPaise + platformFee * 100 + depositPaise;

    return {
        totalDays: chargedDays,
        pricePerDay: listedPricePaise / (100 * periodDays),
        subtotal,
        platformFee,
        securityDeposit: depositPaise / 100,
        total: totalPaise / 100,
    };
}


exports.createBooking = async (req, res) => {
    try {
        const { listingId, startDate, endDate } = req.body;

        // Validation: listingId
        if (!listingId || !mongoose.Types.ObjectId.isValid(listingId)) {
            return res.status(400).json({
                success: false,
                message: 'A valid listingId is required.'
            });
        }

        // Fetch Listing model safely
        const Listing = getListingModel();
        if (!Listing) {
            return res.status(503).json({
                success: false,
                message: 'Listing model not available yet'
            });
        }

        // Validation: Listing existence & status
        let listing = await Listing.findById(listingId);
        if (!listing) {
            // Check if listingId corresponds to a catalog product hex ID or title
            const catalogPath = path.resolve(__dirname, '../data/products.json');
            if (fs.existsSync(catalogPath)) {
                try {
                    const raw = fs.readFileSync(catalogPath, 'utf8');
                    const catalogData = JSON.parse(raw);
                    const match = catalogData.find((item, idx) => {
                        const num = parseInt(String(item.id).replace(/\D/g, ''), 10) || (idx + 1);
                        const hex = '00000000000000000000' + num.toString(16).padStart(4, '0');
                        return hex === String(listingId) || String(item.id) === String(listingId);
                    });
                    if (match) {
                        const safeTitle = (match.title || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        listing = await Listing.findOne({
                            status: 'Active',
                            title: { $regex: new RegExp(`^${safeTitle}$`, 'i') }
                        });
                    }
                } catch (_e) {}
            }
        }
        if (!listing) {
            return res.status(404).json({
                success: false,
                message: 'Listing not found.'
            });
        }
        if (listing.status !== 'Active') {
            return res.status(400).json({
                success: false,
                message: 'This listing is not currently active and cannot be booked.'
            });
        }

        // Validation: Dates
        if (!startDate || !endDate) {
            return res.status(400).json({
                success: false,
                message: 'Both startDate and endDate are required.'
            });
        }

        const parsedStart = new Date(startDate);
        const parsedEnd = new Date(endDate);

        if (isNaN(parsedStart.valueOf()) || isNaN(parsedEnd.valueOf())) {
            return res.status(400).json({
                success: false,
                message: 'Invalid dates provided.'
            });
        }

        const now = new Date();
        const minStartDate = new Date(now.getTime() + 60 * 60 * 1000); // 1 hour from now

        if (parsedStart < minStartDate) {
            return res.status(400).json({
                success: false,
                message: 'Start date must be at least 1 hour from the current time.'
            });
        }

        if (parsedEnd <= parsedStart) {
            return res.status(400).json({
                success: false,
                message: 'End date must be after start date.'
            });
        }

        // Validation: Duration (1 hour to 90 days)
        const durationMs = parsedEnd.getTime() - parsedStart.getTime();
        const oneHourMs = 60 * 60 * 1000;
        const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

        if (durationMs < oneHourMs || durationMs > ninetyDaysMs) {
            return res.status(400).json({
                success: false,
                message: 'Booking duration must be between 1 hour and 90 days.'
            });
        }

        // Validation: Self-booking check
        if (String(req.user._id) === String(listing.owner)) {
            return res.status(400).json({
                success: false,
                message: 'You cannot book your own listing.'
            });
        }

        // Validation: Availability (Overlap check)
        const overlappingBookings = await checkBookingOverlap(listing._id, parsedStart, parsedEnd);
        if (overlappingBookings.length > 0) {
            const availableFrom = getLatestConflictEndDate(overlappingBookings);
            const formattedDate = formatHumanDateTime(availableFrom);
            return res.status(409).json({
                success: false,
                error: 'LISTING_UNAVAILABLE',
                available: false,
                availableFrom: availableFrom ? availableFrom.toISOString() : null,
                message: availableFrom
                    ? `This item is currently booked. It will be available to rent starting from: ${formattedDate}.`
                    : 'The listing is unavailable for the selected dates due to a conflicting booking.'
            });
        }

        // Server-side Financial Calculations using legacy rules
        const pricing = calculatePricing(listing, parsedStart, parsedEnd);

        // Build Booking instance
        const newBooking = new Booking({
            listing: listing._id,
            renter: req.user._id,
            lender: listing.owner,
            startDate: parsedStart,
            endDate: parsedEnd,
            pricePerDay: pricing.pricePerDay,
            totalDays: pricing.totalDays,
            subtotal: pricing.subtotal,
            securityDeposit: pricing.securityDeposit,
            platformFee: pricing.platformFee,
            total: pricing.total
            // status will use Mongoose default ('Pending')
        });

        const savedBooking = await newBooking.save();
        // A payment can extend another booking between our initial check and insert.
        await Listing.updateOne({ _id: listing._id }, { $inc: { calendarRevision: 1 } });
        const concurrent = await Booking.exists({
            _id: { $ne: savedBooking._id }, listing: listing._id, status: 'Active',
            startDate: { $lt: parsedEnd }, endDate: { $gt: parsedStart }
        });
        if (concurrent) {
            await Booking.updateOne({ _id: savedBooking._id, status: 'Pending' }, { status: 'Rejected' });
            return res.status(409).json({ success: false, message: 'Those dates are no longer available.' });
        }

        res.status(201).json({
            success: true,
            data: savedBooking
        });

    } catch (err) {
        res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

/**
 * GET /api/bookings/availability
 * Public endpoint to check if a listing is available for given dates.
 */
exports.checkAvailability = async (req, res) => {
    try {
        const { listingId, startDate, endDate } = req.query;

        // Input validation
        if (!listingId || !mongoose.Types.ObjectId.isValid(listingId)) {
            return res.status(400).json({
                success: false,
                message: 'A valid listingId is required.'
            });
        }

        if (!startDate || !endDate) {
            return res.status(400).json({
                success: false,
                message: 'Both startDate and endDate are required.'
            });
        }

        const parsedStart = new Date(startDate);
        const parsedEnd = new Date(endDate);

        if (isNaN(parsedStart.valueOf()) || isNaN(parsedEnd.valueOf())) {
            return res.status(400).json({
                success: false,
                message: 'Invalid dates provided.'
            });
        }

        if (parsedEnd <= parsedStart) {
            return res.status(400).json({
                success: false,
                message: 'End date must be after start date.'
            });
        }

        // Fetch Listing model safely
        const Listing = getListingModel();
        if (!Listing) {
            return res.status(503).json({
                success: false,
                message: 'Listing model not available yet'
            });
        }

        // Verify listing exists
        const listing = await Listing.findById(listingId);
        if (!listing) {
            return res.status(404).json({
                success: false,
                message: 'Listing not found.'
            });
        }

        // Run overlap logic
        const overlappingBookings = await checkBookingOverlap(listingId, parsedStart, parsedEnd);

        if (overlappingBookings.length > 0) {
            const availableFrom = getLatestConflictEndDate(overlappingBookings);
            const formattedDate = formatHumanDateTime(availableFrom);
            return res.status(200).json({
                success: true,
                data: {
                    available: false,
                    availableFrom: availableFrom ? availableFrom.toISOString() : null,
                    message: availableFrom
                        ? `This item is currently booked. It will be available to rent starting from: ${formattedDate}.`
                        : 'The listing is unavailable for the selected dates due to a conflicting booking.',
                    conflictingDates: overlappingBookings.map(b => ({
                        startDate: b.startDate,
                        endDate: b.endDate
                    }))
                }
            });
        }

        // No conflicts
        res.status(200).json({
            success: true,
            data: {
                available: true,
                conflictingDates: []
            }
        });

    } catch (err) {
        res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// ── Read / CRUD Operations ────────────────────────────────────────────────────

// A wallet top-up funds the wallet. Only the renter's booking entries count here.
const costEntryTypes = ['RENTAL_HOLD', 'DEPOSIT_HOLD', 'RENTAL_RELEASE', 'DEPOSIT_RELEASE',
    'RENTAL_SETTLE', 'DEPOSIT_DEDUCTION'];

function bookingCosts(booking, amounts) {
    const cancelled = ['Cancelled', 'Expired', 'Rejected'].includes(booking.status);
    const paymentExpected = booking.paidAt || booking.razorpayPaymentId || booking.paymentStatus === 'PAID'
        || ['HELD', 'SETTLED'].includes(booking.fundsState)
        || ['Active', 'Returned', 'Disputed', 'Overdue', 'Completed'].includes(booking.status)
        || Object.keys(amounts).length > 0;

    // Older payments can lack a wallet history. A quote alone cannot establish what was paid.
    const missingRental = paymentExpected && amounts.RENTAL_HOLD == null;
    const missingDeposit = paymentExpected && amounts.DEPOSIT_HOLD == null
        && (booking.depositPaise > 0 || booking.securityDeposit > 0 || amounts.DEPOSIT_RELEASE > 0 || amounts.DEPOSIT_DEDUCTION > 0);
    const rental = missingRental ? null : amounts.RENTAL_HOLD || 0;
    const deposit = missingDeposit ? null : amounts.DEPOSIT_HOLD || 0;
    const paid = rental == null || deposit == null ? null : rental + deposit;
    const fee = rental == null ? null : Math.min(booking.commissionPaise || 0, rental);
    const rentalRefund = amounts.RENTAL_RELEASE || 0;
    const depositRefund = amounts.DEPOSIT_RELEASE || 0;
    const deducted = amounts.DEPOSIT_DEDUCTION || 0;
    const settled = amounts.RENTAL_SETTLE || 0;
    let finalCost = null;
    let state = 'Awaiting payment';
    if (paid == null) {
        state = 'Payment records incomplete';
    } else if (cancelled || booking.status === 'Completed') {
        if (rental === settled + rentalRefund && deposit === depositRefund + deducted) {
            finalCost = paid - rentalRefund - depositRefund;
            state = 'Final';
        } else {
            state = 'Refund or settlement unresolved';
        }
    } else if (paymentExpected) {
        state = 'Awaiting settlement';
    }

    return {
        rentalChargePaise: rental == null ? null : rental - fee, feePaise: fee,
        depositCollectedPaise: deposit, amountPaidPaise: paid, rentalRefundPaise: rentalRefund,
        depositReturnedPaise: depositRefund, depositDeductedPaise: deducted, finalCostPaise: finalCost, state
    };
}

async function addBookingCosts(bookings) {
    const byBooking = new Map();
    const entries = await WalletLedger.find({
        booking: { $in: bookings.map(b => b._id) }, type: { $in: costEntryTypes }
    }).select('booking user type balanceDeltaPaise lockedDeltaPaise').lean();
    for (const booking of bookings) {
        byBooking.set(String(booking._id), { renter: String(booking.renter?._id || booking.renter), amounts: {} });
    }
    for (const entry of entries) {
        const { renter, amounts } = byBooking.get(String(entry.booking));
        if (String(entry.user) !== renter) continue;
        let value = entry.balanceDeltaPaise;
        if (entry.type.endsWith('_HOLD')) value = -entry.balanceDeltaPaise;
        if (entry.type === 'DEPOSIT_DEDUCTION' || entry.type === 'RENTAL_SETTLE') value = -entry.lockedDeltaPaise;
        amounts[entry.type] = (amounts[entry.type] || 0) + value;
    }
    for (const booking of bookings) {
        booking.costs = bookingCosts(booking, byBooking.get(String(booking._id)).amounts);
    }
}

// Receipt links can be reopened without running the booking lifecycle or moving funds.
exports.getSettledReceipt = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: 'Invalid receipt link.' });
    }
    try {
        const booking = await Booking.findOne({ _id: req.params.id, renter: req.user._id })
            .populate('listing', 'title').populate('lender', 'name').lean();
        if (!booking) return res.status(404).json({ message: 'This receipt is unavailable for this account.' });
        if (booking.status !== 'Completed' || booking.fundsState !== 'SETTLED') {
            return res.status(409).json({ message: 'A final receipt is available after the rental is completed and settled.' });
        }
        await addBookingCosts([booking]);
        const { _id, listing, lender, startDate, endDate, costs } = booking;
        return res.json({ success: true, data: { _id, listing, lender, startDate, endDate, costs } });
    } catch {
        return res.status(500).json({ message: 'Could not load the receipt. Please try again.' });
    }
};

/**
 * GET /api/bookings/my
 * Get bookings for the authenticated renter
 */
exports.getMyBookings = async (req, res) => {
    try {
        const isPro = await getIsPro(req.user._id);
        const bookingsDocs = await Booking.find({ renter: req.user._id })
            .sort({ createdAt: -1 })
            .populate('listing')
            .populate('renter', 'name email avatar profileImage phone role')
            .populate('lender', 'name email avatar profileImage phone role');

        // Apply lazy lifecycle state machine transitions (Pending->Expired, Approved->Active, Active->Overdue, Returned->Completed)
        await applyLifecycleTransitions(bookingsDocs);

        const bookings = bookingsDocs.map(doc => scrubBookingPhones(doc, req.user._id, isPro));
        await addBookingCosts(bookings);

        return res.status(200).json({
            success: true,
            data: bookings
        });
    } catch (err) {
        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({ success: false, message: 'Referenced model not available yet' });
        }
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * GET /api/bookings/lender
 * Get bookings for the authenticated lender
 */
exports.getLenderBookings = async (req, res) => {
    try {
        const isPro = await getIsPro(req.user._id);
        const bookingsDocs = await Booking.find({ lender: req.user._id })
            .sort({ createdAt: -1 })
            .populate('listing')
            .populate('renter', 'name email avatar profileImage phone role')
            .populate('lender', 'name email avatar profileImage phone role');

        // Apply lazy lifecycle state machine transitions
        await applyLifecycleTransitions(bookingsDocs);

        const bookings = bookingsDocs.map(doc => scrubBookingPhones(doc, req.user._id, isPro));
        await addBookingCosts(bookings);

        return res.status(200).json({
            success: true,
            data: bookings
        });
    } catch (err) {
        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({ success: false, message: 'Referenced model not available yet' });
        }
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * GET /api/bookings/:id
 * Get single booking by ID
 */
exports.getBookingById = async (req, res) => {
    try {
        const bookingId = req.params.id;

        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const bookingDoc = await Booking.findById(bookingId)
            .populate('listing')
            .populate('renter', 'name email avatar profileImage phone role')
            .populate('lender', 'name email avatar profileImage phone role');

        if (!bookingDoc) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        // Authorization: only renter or lender can view
        if (String(bookingDoc.renter._id || bookingDoc.renter) !== String(req.user._id) &&
            String(bookingDoc.lender._id || bookingDoc.lender) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Not authorized to view this booking.' });
        }

        // Apply lazy lifecycle state machine transitions
        await applyLifecycleTransitions([bookingDoc]);
        
        const isPro = await getIsPro(req.user._id);
        const booking = scrubBookingPhones(bookingDoc, req.user._id, isPro);
        await addBookingCosts([booking]);

        return res.status(200).json({
            success: true,
            data: booking
        });
    } catch (err) {
        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({ success: false, message: 'Referenced model not available yet' });
        }
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

function activeExtensionBooking(id, role, user) {
    return { _id: id, [role]: user, status: 'Active', paymentStatus: 'PAID',
        fundsState: 'HELD', endDate: { $gt: new Date() } };
}

function extensionError(res, status, message) {
    return res.status(status).json({ success: false, message });
}

exports.requestExtension = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return extensionError(res, 400, 'Invalid booking ID.');
    const until = typeof req.body?.until === 'string' ? new Date(req.body.until) : null;
    if (!until || !Number.isFinite(until.getTime())) {
        return extensionError(res, 400, 'Choose a valid end date.');
    }
    try {
        const filter = activeExtensionBooking(req.params.id, 'renter', req.user._id);
        const booking = await Booking.findOne(filter);
        if (!booking) return extensionError(res, 409, 'Only the renter can extend an active paid booking.');
        if (until - booking.endDate < 3600000 || until - booking.startDate > 90 * 86400000) {
            return extensionError(res, 400, 'Add at least one hour and keep the rental within 90 days.');
        }
        if ((await checkBookingOverlap(booking.listing, booking.endDate, until)).length) {
            return extensionError(res, 409, 'The listing is unavailable during the extra dates.');
        }
        const extraDays = chargedRentalDays(booking.endDate, until);
        const subtotalPaise = Math.round(extraDays * booking.pricePerDay * 100);
        const feePaise = Math.round(subtotalPaise / 100 * 0.02) * 100;
        if (!Number.isSafeInteger(subtotalPaise + feePaise) || subtotalPaise < 0 || !Number.isFinite(booking.pricePerDay)) {
            return extensionError(res, 409, 'The saved rental rate is unavailable for an extension quote.');
        }
        const extension = { _id: new mongoose.Types.ObjectId(), from: booking.endDate, until, extraDays,
            subtotalPaise, feePaise, status: 'Requested', paymentStatus: 'Unpaid' };
        const result = await Booking.updateOne({ ...filter, endDate: booking.endDate,
            'extensions.status': { $nin: ['Requested', 'Approved'] } }, { $push: { extensions: extension } });
        if (!result.modifiedCount) return extensionError(res, 409, 'An extension is already open or the rental has changed.');
        return res.status(201).json({ success: true, data: extension });
    } catch {
        return extensionError(res, 500, 'Could not request the extension.');
    }
};

exports.reviewExtension = async (req, res) => {
    const { id, extensionId } = req.params;
    const action = req.body?.action;
    if (![id, extensionId].every(v => mongoose.isValidObjectId(v)) || !['approve', 'decline', 'withdraw'].includes(action)) {
        return extensionError(res, 400, 'Invalid extension decision.');
    }
    try {
        const filter = activeExtensionBooking(id, action === 'withdraw' ? 'renter' : 'lender', req.user._id);
        const booking = await Booking.findOne(filter);
        const ext = booking?.extensions.id(extensionId);
        if (!ext || !(ext.status === 'Requested' || (action === 'withdraw' && ext.status === 'Approved'))) return extensionError(res, 409, 'No request is available for review.');
        if (action === 'approve' && (await checkBookingOverlap(booking.listing, ext.from, ext.until)).length) {
            return extensionError(res, 409, 'The extra dates are no longer available.');
        }
        const status = { approve: 'Approved', decline: 'Declined', withdraw: 'Withdrawn' }[action];
        const updated = await Booking.updateOne({ ...filter, endDate: ext.from,
            extensions: { $elemMatch: { _id: ext._id, status: ext.status } }
        }, { $set: { 'extensions.$.status': status } });
        if (!updated.modifiedCount) return extensionError(res, 409, 'The request has changed.');
        return res.json({ success: true, data: { ...ext.toObject(), status } });
    } catch {
        return extensionError(res, 500, 'Could not review the extension.');
    }
};

exports.payExtension = async (req, res) => {
    const { id, extensionId } = req.params;
    if (![id, extensionId].every(v => mongoose.isValidObjectId(v))) return extensionError(res, 400, 'Invalid extension.');
    try {
        // Commit the hold, ledger entry and accepted dates together. A retry sees Paid.
        const outcome = await mongoose.connection.transaction(async session => {
            const booking = await Booking.findOne({ _id: id, renter: req.user._id }).session(session);
            const ext = booking?.extensions.id(extensionId);
            if (!ext) return { error: 'Extension unavailable for this account.' };
            if (ext.status === 'Paid') return { data: ext };
            if (ext.status !== 'Approved' || booking.status !== 'Active' || booking.fundsState !== 'HELD'
                || booking.paymentStatus !== 'PAID' || booking.endDate <= new Date() || +booking.endDate !== +ext.from) {
                return { error: 'The extension is no longer payable.' };
            }
            const calendar = await getListingModel().updateOne({ _id: booking.listing }, { $inc: { calendarRevision: 1 } }, { session });
            if (!calendar.matchedCount || (await checkBookingOverlap(booking.listing, ext.from, ext.until, session)).length) {
                return { error: 'The extra dates are no longer available.' };
            }
            const amount = ext.subtotalPaise + ext.feePaise;
            if (amount > 0) {
                const wallet = await Wallet.findOneAndUpdate({ user: req.user._id, balancePaise: { $gte: amount } },
                    { $inc: { balancePaise: -amount, lockedPaise: amount } }, { new: true, session });
                if (!wallet) {
                    ext.paymentStatus = 'Insufficient funds';
                    await booking.save({ session });
                    return { error: 'Insufficient wallet balance. Add funds and retry.' };
                }
                await WalletLedger.create([{ wallet: wallet._id, user: req.user._id, booking: id,
                    type: 'RENTAL_HOLD', idempotencyKey: `EXTENSION_HOLD:${extensionId}`,
                    balanceDeltaPaise: -amount, lockedDeltaPaise: amount, balanceAfterPaise: wallet.balancePaise,
                    lockedAfterPaise: wallet.lockedPaise, note: 'Additional rental time' }], { session });
            }
            booking.endDate = ext.until;
            booking.totalDays += ext.extraDays;
            booking.subtotal = (Math.round(booking.subtotal * 100) + ext.subtotalPaise) / 100;
            booking.platformFee += ext.feePaise / 100;
            booking.total = (Math.round(booking.total * 100) + amount) / 100;
            booking.rentalPaise += amount;
            booking.commissionPaise += ext.feePaise;
            ext.status = 'Paid';
            ext.paymentStatus = 'Paid';
            ext.paidAt = new Date();
            await booking.save({ session });
            return { data: ext };
        });
        if (outcome.error) return extensionError(res, 409, outcome.error);
        return res.json({ success: true, data: outcome.data });
    } catch (err) {
        if (err.code === 20) return extensionError(res, 503, 'Extension payments require a transaction-capable MongoDB deployment.');
        return extensionError(res, 500, 'Could not confirm payment. Refresh the booking before retrying.');
    }
};

// Both reads and writes are scoped to the two people on this booking.
async function findPickupBooking(req, res) {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        return null;
    }
    const user = req.user._id;
    const booking = await Booking.findOne({ _id: req.params.id, $or: [{ renter: user }, { lender: user }] })
        .select('pickup status endDate paymentStatus paymentDueAt startDate');
    if (!booking) res.status(404).json({ success: false, message: 'Booking unavailable for this account.' });
    return booking;
}

exports.getPickup = async (req, res) => {
    try {
        const booking = await findPickupBooking(req, res);
        if (booking) return res.json({ success: true, data: booking.pickup });
    } catch {
        return res.status(500).json({ success: false, message: 'Could not load pickup arrangements.' });
    }
};

// PATCH accepts { action, revision } and, for "propose", { place, time }.
// A counterproposal is another "propose" against the last revision the user saw.
exports.updatePickup = async (req, res) => {
    try {
        const booking = await findPickupBooking(req, res);
        if (!booking) return;
        const { revision, action, place, time } = req.body || {};
        if (!Number.isSafeInteger(revision) || revision < 0 || !['propose', 'confirm', 'decline'].includes(action)) {
            return res.status(400).json({ success: false, message: 'Supply a pickup action and the current revision.' });
        }
        const now = new Date();
        const expiredApproval = booking.status === 'Approved' && booking.paymentStatus !== 'PAID'
            && (booking.startDate <= now || (booking.paymentDueAt && booking.paymentDueAt <= now));
        if (!['Approved', 'Active'].includes(booking.status) || booking.endDate <= now || expiredApproval) {
            return res.status(409).json({ success: false, message: 'Pickup planning is closed for this booking.' });
        }
        const pickup = booking.pickup;
        const conflict = () => res.status(409).json({ success: false, message: 'Pickup arrangements changed. Refresh and try again.' });
        if (revision !== pickup.revision) return conflict();

        const changes = {};
        if (action === 'propose') {
            if (typeof place !== 'string' || !place.trim() || place.trim().length > 200) {
                return res.status(400).json({ success: false, message: 'Enter a pickup place of 1 to 200 characters.' });
            }
            const when = typeof time === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(time) ? new Date(time) : null;
            if (!when || !Number.isFinite(when.getTime()) || when <= now || when >= booking.endDate) {
                return res.status(400).json({ success: false, message: 'Choose a future pickup time with a timezone before the rental ends.' });
            }
            changes['pickup.pending'] = { place: place.trim(), time: when, proposedBy: req.user._id };
        } else {
            const pending = pickup.pending;
            if (!pending) return conflict();
            if (String(pending.proposedBy) === String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the other participant can respond to this proposal.' });
            }
            if (action === 'confirm') {
                if (pending.time <= now) return res.status(409).json({ success: false, message: 'That pickup time has passed.' });
                changes['pickup.confirmed'] = { ...pending.toObject(), confirmedBy: req.user._id };
            }
            changes['pickup.pending'] = null;
        }

        // Compare and update together, including bookings created before pickup fields existed.
        const updated = await Booking.findOneAndUpdate({
            _id: booking._id, status: booking.status, endDate: booking.endDate,
            'pickup.revision': revision === 0 ? { $in: [0, null] } : revision
        }, { $set: changes, $inc: { 'pickup.revision': 1 } }, { new: true, runValidators: true }).select('pickup');
        if (!updated) return conflict();
        return res.json({ success: true, data: updated.pickup });
    } catch {
        return res.status(500).json({ success: false, message: 'Could not update pickup arrangements.' });
    }
};

// ── Status Operations ─────────────────────────────────────────────────────────

/**
 * DELETE /api/bookings/:id and PATCH /api/bookings/:id/cancel
 * Cancel a booking. Allowed from Pending or Approved (before startDate). Only booker can cancel.
 */
exports.cancelBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const now = new Date();
        // Conditional atomic update: booker only, Pending OR (Approved before startDate)
        const updated = await Booking.findOneAndUpdate(
            {
                _id: bookingId,
                renter: req.user._id,
                $or: [
                    { status: 'Pending' },
                    { status: 'Approved', startDate: { $gt: now } }
                ]
            },
            { status: 'Cancelled' },
            { new: true }
        );

        if (!updated) {
            const existing = await Booking.findById(bookingId);
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Booking not found.' });
            }
            if (String(existing.renter) !== String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the booker can cancel this booking.' });
            }
            if (!['Pending', 'Approved'].includes(existing.status)) {
                return res.status(409).json({ success: false, message: 'Booking cannot be cancelled in its current status.' });
            }
            if (existing.status === 'Approved' && now >= new Date(existing.startDate)) {
                return res.status(409).json({ success: false, message: 'Approved booking cannot be cancelled after the rental start time.' });
            }
            return res.status(409).json({ success: false, message: 'Booking state has already changed.' });
        }

        // TODO: Stage 6 - Wallet ledger integration (Refund RENTAL_RELEASE + DEPOSIT_RELEASE to tenant wallet if fundsState === 'HELD')

        return res.status(200).json({
            success: true,
            message: 'Booking cancelled successfully',
            data: updated
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

// Claim a due email so concurrent retries do not send it twice. A stopped
// process releases its claim after a minute; the provider key stays the same.
async function deliverApprovalEmail(bookingId, lenderId) {
    const now = new Date();
    const retryAt = new Date(now.getTime() + 60000);
    const booking = await Booking.findOneAndUpdate({
        _id: bookingId, lender: lenderId, status: 'Approved', paymentStatus: 'AWAITING_PAYMENT',
        paymentDueAt: { $gt: now }, startDate: { $gt: now }, approvalEmailSentAt: null,
        approvalEmailRetryAt: { $type: 'date', $lte: now }
    }, { $set: { approvalEmailRetryAt: retryAt } }, { new: true })
        .populate('renter', 'email').populate('listing', 'title');
    if (!booking) return 'unavailable';

    const claim = { _id: bookingId, approvalEmailRetryAt: retryAt };
    try {
        await sendBookingApprovalEmail(booking);
    } catch (err) {
        console.warn('[Mail] Booking approval email was not confirmed:', err.message);
        await Booking.updateOne(claim, { $set: { approvalEmailRetryAt: new Date() } });
        return 'failed';
    }
    await Booking.updateOne(claim, { $set: { approvalEmailSentAt: new Date(), approvalEmailRetryAt: null } });
    return 'sent';
}

exports.retryApprovalEmail = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
    }
    try {
        const result = await deliverApprovalEmail(req.params.id, req.user._id);
        if (result === 'unavailable') {
            return res.status(409).json({ success: false, message: 'No approval email is available to retry for this account.' });
        }
        if (result === 'failed') {
            return res.status(503).json({ success: false, message: 'The approval email could not be sent. You can retry later.' });
        }
        return res.json({ success: true, message: 'Approval email sent.' });
    } catch {
        return res.status(503).json({ success: false, message: 'Email delivery could not be confirmed. Refresh and try again.' });
    }
};

/**
 * PATCH /api/bookings/:id/approve
 * Approve a booking. Allowed from Pending. Only listing owner can approve.
 */
exports.approveBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const platformFeePercent = parseFloat(process.env.PLATFORM_FEE_PERCENT) || 0;
        if (platformFeePercent > 0 && !process.env.PLATFORM_WALLET_USER_ID) {
            return res.status(503).json({
                success: false,
                message: 'Platform wallet is not configured for commission collection.'
            });
        }

        const existing = await Booking.findById(bookingId);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }
        if (String(existing.lender) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Only the listing owner can approve this booking.' });
        }
        if (existing.status !== 'Pending') {
            return res.status(409).json({ success: false, message: 'Only Pending bookings can be approved.' });
        }

        const now = new Date();
        const subtotalPaise = Math.round((existing.subtotal || 0) * 100);
        const feeRupees = existing.platformFee !== undefined ? existing.platformFee : Math.round((existing.subtotal || 0) * 0.02);
        const commissionPaise = Math.round(feeRupees * 100);
        const rentalPaise = subtotalPaise + commissionPaise;
        const depositPaise = Math.round((existing.securityDeposit || 0) * 100);

        // Payment due window: 24h from now or startDate, whichever is sooner
        const twentyFourHours = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const paymentDueAt = existing.startDate < twentyFourHours ? existing.startDate : twentyFourHours;

        // Section D: Atomic conditional update to claim Approved status
        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, lender: req.user._id, status: 'Pending' },
            {
                status: 'Approved',
                paymentStatus: 'AWAITING_PAYMENT',
                paymentDueAt,
                rentalPaise,
                depositPaise,
                commissionPaise
            },
            { new: true }
        );

        if (!updated) {
            return res.status(409).json({ success: false, message: 'Booking state has already changed.' });
        }

        // Section D: Safer post-claim overlap verification
        // Check if another Approved or Active booking overlaps on the same listing
        const conflictingApprovedOrActive = await Booking.findOne({
            listing: updated.listing,
            _id: { $ne: updated._id },
            status: { $in: ['Approved', 'Active'] },
            startDate: { $lt: updated.endDate },
            endDate: { $gt: updated.startDate }
        });

        if (conflictingApprovedOrActive) {
            // Revert back to Pending immediately to resolve race condition
            await Booking.findOneAndUpdate(
                { _id: updated._id, status: 'Approved' },
                {
                    status: 'Pending',
                    paymentStatus: 'UNPAID',
                    paymentDueAt: null
                }
            );
            return res.status(409).json({
                success: false,
                message: 'Cannot approve: this listing already has an approved or active booking for conflicting dates.'
            });
        }

        // Only a booking that passed the conflict check may send a payment link.
        updated.approvalEmailRetryAt = new Date();
        await Booking.updateOne({ _id: updated._id }, { $set: { approvalEmailRetryAt: updated.approvalEmailRetryAt } });

        // Auto-reject any overlapping Pending requests on the same listing
        const overlappingPending = await Booking.find({
            listing: updated.listing,
            _id: { $ne: updated._id },
            status: 'Pending',
            startDate: { $lt: updated.endDate },
            endDate: { $gt: updated.startDate }
        });

        for (const pendingBooking of overlappingPending) {
            const rejected = await Booking.findOneAndUpdate(
                { _id: pendingBooking._id, status: 'Pending' },
                { status: 'Rejected' },
                { new: true }
            );
            // (Stage 6: if rejected and fundsState === 'HELD', release held funds)
        }

        let approvalEmail;
        let approvedBooking = updated;
        try {
            approvalEmail = await deliverApprovalEmail(updated._id, req.user._id);
            approvedBooking = await Booking.findById(updated._id) || updated;
        } catch {
            approvalEmail = 'unconfirmed';
        }
        return res.status(200).json({
            success: true,
            message: 'Booking approved successfully',
            approvalEmail,
            data: approvedBooking
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * PATCH /api/bookings/:id/reject
 * Reject a booking. Allowed from Pending. Only listing owner can reject.
 */
exports.rejectBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, lender: req.user._id, status: 'Pending' },
            { status: 'Rejected' },
            { new: true }
        );

        if (!updated) {
            const existing = await Booking.findById(bookingId);
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Booking not found.' });
            }
            if (String(existing.lender) !== String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the listing owner can reject this booking.' });
            }
            return res.status(409).json({ success: false, message: 'Only Pending bookings can be rejected.' });
        }

        // TODO: Stage 6 - Wallet ledger integration (Refund RENTAL_RELEASE + DEPOSIT_RELEASE if fundsState === 'HELD')

        return res.status(200).json({
            success: true,
            message: 'Booking rejected successfully',
            data: updated
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * PATCH /api/bookings/:id/pay
 * LOCKED / DISABLED (Per Decision 1A - All bookings paid exclusively via wallet)
 */
exports.payBooking = async (req, res) => {
    return res.status(403).json({
        success: false,
        code: 'ROUTE_DISABLED',
        message: 'Direct booking payment route is disabled. Booking payments will be handled exclusively via wallet balance.'
    });
};

exports.recordPickupCondition = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid booking ID.' });
    const note = req.body?.pickupNote;
    if (!req.file || typeof note !== 'string' || !note.trim() || note.trim().length > 500) {
        return res.status(400).json({ message: 'Add a pickup photo and a condition note of up to 500 characters.' });
    }
    const bytes = req.file.buffer;
    const signatures = {
        'image/jpeg': bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
        'image/png': bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
        'image/webp': bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    };
    if (!signatures[req.file.mimetype]) return res.status(400).json({ message: 'The file does not match its image format.' });
    try {
        const now = new Date();
        const record = await Booking.findOneAndUpdate({
            _id: req.params.id, renter: req.user._id, status: 'Active', endDate: { $gt: now }, pickupConditionAt: null
        }, { $set: {
            pickupConditionAt: now, pickupConditionNote: note.trim(), pickupPhoto: bytes, pickupPhotoType: req.file.mimetype
        } }, { new: true }).select('pickupConditionAt');
        if (!record) return res.status(409).json({ message: 'Pickup condition cannot be recorded for this booking.' });
        return res.json({ success: true, data: record });
    } catch {
        return res.status(500).json({ message: 'Could not save the pickup condition.' });
    }
};

// Earlier local return uploads store a Multer temp path. Only read this uploader's files.
async function returnConditionPhoto(photo) {
    if (!photo) return null;
    if (photo.startsWith('https://')) return photo;
    const name = path.basename(photo);
    if (!/^return-\d+-[0-9a-f]{16}\.(jpg|png|webp)$/.test(name) ||
        path.resolve(photo) !== path.resolve(require('os').tmpdir(), name)) return null;
    try {
        const bytes = await fs.promises.readFile(photo);
        const ext = path.extname(name).slice(1);
        return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${bytes.toString('base64')}`;
    } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
    }
}

exports.getCondition = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid booking ID.' });
    try {
        const booking = await Booking.findOne({
            _id: req.params.id, $or: [{ renter: req.user._id }, { lender: req.user._id }]
        }).select('pickupConditionAt pickupConditionNote pickupPhotoType +pickupPhoto returnedAt returnNote returnPhoto');
        if (!booking) return res.status(404).json({ message: 'Condition records unavailable for this account.' });
        const pickup = booking.pickupConditionAt ? {
            at: booking.pickupConditionAt, note: booking.pickupConditionNote,
            photo: booking.pickupPhoto && `data:${booking.pickupPhotoType};base64,${booking.pickupPhoto.toString('base64')}`
        } : null;
        const returned = booking.returnedAt || booking.returnNote || booking.returnPhoto ? {
            at: booking.returnedAt, note: booking.returnNote, photo: await returnConditionPhoto(booking.returnPhoto)
        } : null;
        return res.json({ success: true, data: { pickup, returned } });
    } catch {
        return res.status(500).json({ message: 'Could not load condition records.' });
    }
};

/**
 * PATCH /api/bookings/:id/return
 * Return a booking. Allowed from Active or Overdue. Only booker can mark returned.
 */
exports.returnBooking = async (req, res) => {
    const fs = require('fs');

    const cleanupUpload = () => {
        if (req.file && req.file.path) {
            try {
                fs.unlinkSync(req.file.path);
            } catch (cleanupErr) {
                // Ignore errors during cleanup
            }
        }
    };

    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            cleanupUpload();
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const updateData = {
            status: 'Returned',
            returnedAt: new Date()
        };
        if (req.body.returnNote && typeof req.body.returnNote === 'string') {
            updateData.returnNote = req.body.returnNote.substring(0, 500);
        }
        if (req.file) {
            if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY) {
                try {
                    const cloudinary = require('../config/cloudinary');
                    const uploadResult = await cloudinary.uploader.upload(req.file.path, {
                        folder: 'rentflow/returns',
                        resource_type: 'image'
                    });
                    updateData.returnPhoto = uploadResult.secure_url;
                    cleanupUpload();
                } catch (cloudErr) {
                    console.error('[Booking] Cloudinary upload for return photo failed:', cloudErr.message);
                    cleanupUpload();
                    return res.status(502).json({
                        success: false,
                        message: 'Failed to upload return verification photo to storage. Please try again.'
                    });
                }
            } else if (process.env.NODE_ENV === 'production') {
                cleanupUpload();
                return res.status(500).json({
                    success: false,
                    message: 'Cloud storage is not configured on the server.'
                });
            } else {
                updateData.returnPhoto = req.file.path;
            }
        }

        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, renter: req.user._id, status: { $in: ['Active', 'Overdue'] } },
            updateData,
            { new: true }
        );

        if (!updated) {
            cleanupUpload();
            const existing = await Booking.findById(bookingId);
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Booking not found.' });
            }
            if (String(existing.renter) !== String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the booker can mark this booking as returned.' });
            }
            return res.status(409).json({ success: false, message: 'Only Active or Overdue bookings can be marked as returned.' });
        }

        return res.status(200).json({
            success: true,
            message: 'Booking marked as returned successfully. Pending inspection.',
            data: updated
        });
    } catch (err) {
        cleanupUpload();
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * PATCH /api/bookings/:id/confirm-return
 * Confirm return and complete booking. Allowed from Returned. Only listing owner can confirm.
 */
exports.confirmReturn = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, lender: req.user._id, status: { $in: ['Returned', 'Active'] } },
            { status: 'Completed', completedAt: new Date() },
            { new: true }
        );

        if (!updated) {
            const existing = await Booking.findById(bookingId);
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Booking not found.' });
            }
            if (String(existing.lender) !== String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the listing owner can confirm return.' });
            }
            return res.status(409).json({ success: false, message: 'Only Active or Returned bookings can be confirmed.' });
        }

        // Release security deposit to tenant, credit rental earnings to lender minus commission
        const settled = await settleBookingFunds(updated);

        return res.status(200).json({
            success: true,
            message: 'Return confirmed and booking completed successfully.',
            data: settled
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * POST /api/bookings/:id/dispute
 * Flag item damage / raise dispute. Allowed from Returned or Overdue. Only listing owner can dispute.
 */
exports.disputeBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const { reason } = req.body;
        if (!reason || typeof reason !== 'string' || !reason.trim()) {
            return res.status(400).json({ success: false, message: 'A dispute reason is required.' });
        }

        // Section D & G: Allowed from Returned OR Overdue
        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, lender: req.user._id, status: { $in: ['Returned', 'Overdue'] } },
            {
                status: 'Disputed',
                disputeReason: reason.trim().substring(0, 1000),
                disputedAt: new Date()
            },
            { new: true }
        );

        if (!updated) {
            const existing = await Booking.findById(bookingId);
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Booking not found.' });
            }
            if (String(existing.lender) !== String(req.user._id)) {
                return res.status(403).json({ success: false, message: 'Only the listing owner can dispute this booking.' });
            }
            return res.status(409).json({ success: false, message: 'Only Returned or Overdue bookings can be disputed.' });
        }

        // Escrow funds stay frozen pending admin resolution.

        return res.status(200).json({
            success: true,
            message: 'Dispute recorded. Escrow funds will remain held pending admin resolution.',
            data: updated
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

/**
 * GET /api/bookings/:id/payment-quote
 * Booker gets payment quote for approved booking: rental, deposit, total, wallet balance, shortfall.
 */
exports.getPaymentQuote = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const booking = await Booking.findById(bookingId).populate('listing');
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        // Booker only
        if (String(booking.renter) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Only the booker can view the payment quote.' });
        }

        res.set('Cache-Control', 'no-store');
        const deadline = booking.paymentDueAt && booking.paymentDueAt < booking.startDate
            ? booking.paymentDueAt : booking.startDate;
        if (booking.status === 'Expired' ||
            (booking.status === 'Approved' && booking.paymentStatus !== 'PAID' && deadline <= new Date())) {
            return res.status(400).json({ success: false, status: 'Expired', message: 'This payment window has expired.' });
        }
        if (booking.status !== 'Approved') {
            return res.status(400).json({
                success: false, status: booking.status, paymentStatus: booking.paymentStatus,
                message: `Booking status: ${booking.status}.${booking.paymentStatus === 'PAID' ? ' This booking has already been paid.' : ' No payment is available.'}`
            });
        }
        if (booking.paymentStatus === 'PAID') {
            return res.status(400).json({
                success: false, paymentStatus: 'PAID', message: 'This booking has already been paid.'
            });
        }

        // The payment handlers use the approved rental amount (including the fee).
        const rentalWithFeePaise = booking.rentalPaise || Math.round((booking.subtotal || 0) * 100);
        const platformFeePaise = Math.min(booking.commissionPaise || 0, rentalWithFeePaise);
        const subtotalPaise = rentalWithFeePaise - platformFeePaise;
        const depositPaise = booking.depositPaise || Math.round((booking.securityDeposit || 0) * 100);
        const totalPaise = rentalWithFeePaise + depositPaise;

        const wallet = await Wallet.findOne({ user: req.user._id }).select('balancePaise').lean();
        const walletBalancePaise = wallet?.balancePaise || 0;
        const shortfallPaise = Math.max(0, totalPaise - walletBalancePaise);
        const canPayWithWallet = walletBalancePaise >= totalPaise;

        return res.status(200).json({
            success: true,
            data: {
                bookingId: booking._id,
                itemTitle: booking.listing?.title || 'Rental Item',
                rentalPaise: subtotalPaise,
                platformFeePaise,
                depositPaise,
                totalPaise,
                totalAmountPaise: totalPaise,
                rentalDays: booking.totalDays,
                totalRupees: (totalPaise / 100).toFixed(2),
                walletBalancePaise,
                shortfallPaise,
                canPayWithWallet,
                paymentDueAt: deadline,
                paymentStatus: booking.paymentStatus,
                startDate: booking.startDate,
                endDate: booking.endDate
            }
        });
    } catch (err) {
        console.error('[Booking] getPaymentQuote error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to fetch payment quote.' });
    }
};

/**
 * POST /api/bookings/:id/pay-wallet
 * Pay full rental fee + security deposit using available wallet balance.
 */
exports.payBookingWithWallet = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        if (String(booking.renter) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Only the booker can pay for this booking.' });
        }

        await applyLifecycleTransitions([booking]);

        if (booking.status !== 'Approved') {
            return res.status(400).json({
                success: false,
                message: `Booking is in ${booking.status} status and cannot be paid.`
            });
        }

        if (booking.paymentStatus === 'PAID') {
            return res.status(200).json({
                success: true,
                message: 'Booking has already been paid.',
                data: booking
            });
        }

        const now = new Date();
        if (booking.paymentDueAt && now >= new Date(booking.paymentDueAt)) {
            await Booking.findByIdAndUpdate(booking._id, { status: 'Expired' });
            return res.status(400).json({
                success: false,
                message: 'The payment window for this booking has expired.'
            });
        }

        const rentalPaise = booking.rentalPaise || Math.round((booking.subtotal || 0) * 100);
        const depositPaise = booking.depositPaise || Math.round((booking.securityDeposit || 0) * 100);
        const totalPaise = rentalPaise + depositPaise;

        const wallet = await getOrCreateWallet(req.user._id);
        if (wallet.balancePaise < totalPaise) {
            return res.status(400).json({
                success: false,
                message: 'Insufficient wallet balance to cover the full booking amount.',
                walletBalancePaise: wallet.balancePaise,
                totalPaise
            });
        }

        // Section D: Insert-first idempotency for ledger rows
        const rentalKey = `RENTAL_HOLD:${booking._id}`;
        const depositKey = `DEPOSIT_HOLD:${booking._id}`;

        let rentalLedger;
        try {
            rentalLedger = await WalletLedger.create({
                wallet: wallet._id,
                user: req.user._id,
                type: 'RENTAL_HOLD',
                balanceDeltaPaise: -rentalPaise,
                lockedDeltaPaise: rentalPaise,
                balanceAfterPaise: wallet.balancePaise - rentalPaise,
                lockedAfterPaise: wallet.lockedPaise + rentalPaise,
                booking: booking._id,
                idempotencyKey: rentalKey,
                note: `Rental hold for booking ${booking._id}`
            });
        } catch (err) {
            if (err.code === 11000) {
                return res.status(200).json({ success: true, message: 'Payment already processed.' });
            }
            throw err;
        }

        let depositLedger;
        if (depositPaise > 0) {
            try {
                depositLedger = await WalletLedger.create({
                    wallet: wallet._id,
                    user: req.user._id,
                    type: 'DEPOSIT_HOLD',
                    balanceDeltaPaise: -depositPaise,
                    lockedDeltaPaise: depositPaise,
                    balanceAfterPaise: wallet.balancePaise - totalPaise,
                    lockedAfterPaise: wallet.lockedPaise + totalPaise,
                    booking: booking._id,
                    idempotencyKey: depositKey,
                    note: `Security deposit hold for booking ${booking._id}`
                });
            } catch (err) {
                if (err.code === 11000) {
                    // Already processed
                } else {
                    await WalletLedger.findByIdAndDelete(rentalLedger._id);
                    throw err;
                }
            }
        }

        // Conditional balance deduction on wallet
        const updatedWallet = await Wallet.findOneAndUpdate(
            { _id: wallet._id, balancePaise: { $gte: totalPaise } },
            { $inc: { balancePaise: -totalPaise, lockedPaise: totalPaise } },
            { new: true }
        );

        if (!updatedWallet) {
            if (rentalLedger) await WalletLedger.findByIdAndDelete(rentalLedger._id);
            if (depositLedger) await WalletLedger.findByIdAndDelete(depositLedger._id);
            return res.status(400).json({
                success: false,
                message: 'Insufficient wallet balance.'
            });
        }

        const nowPaid = new Date();
        const durationDays = booking.totalDays || 1;
        const activeStartDate = new Date(nowPaid);
        const calculatedEndDate = new Date(activeStartDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
        const activeEndDate = (booking.endDate && new Date(booking.endDate) > nowPaid)
            ? new Date(booking.endDate)
            : calculatedEndDate;

        // Update booking state to Active, PAID, and HELD so rental countdown timer starts immediately
        const updatedBooking = await Booking.findByIdAndUpdate(
            booking._id,
            {
                status: 'Active',
                paymentStatus: 'PAID',
                fundsState: 'HELD',
                startDate: activeStartDate,
                endDate: activeEndDate,
                paidAt: nowPaid
            },
            { new: true }
        );

        return res.status(200).json({
            success: true,
            message: 'Payment completed successfully from wallet! Your rental is confirmed.',
            data: updatedBooking
        });
    } catch (err) {
        console.error('[Booking] payBookingWithWallet error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to process wallet payment for booking.' });
    }
};

/**
 * POST /api/bookings/:id/pay-razorpay/order
 * Create Razorpay order for booking shortfall (or full amount).
 */
exports.createBookingPaymentOrder = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        if (String(booking.renter) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Only the booker can pay for this booking.' });
        }

        await applyLifecycleTransitions([booking]);

        if (booking.status !== 'Approved') {
            return res.status(400).json({
                success: false,
                message: `Booking is in ${booking.status} status and cannot be paid.`
            });
        }

        if (booking.paymentStatus === 'PAID') {
            return res.status(400).json({
                success: false,
                message: 'This booking has already been paid.'
            });
        }

        const now = new Date();
        if (booking.paymentDueAt && now >= new Date(booking.paymentDueAt)) {
            await Booking.findByIdAndUpdate(booking._id, { status: 'Expired' });
            return res.status(400).json({
                success: false,
                message: 'The payment window for this booking has expired.'
            });
        }

        const rentalPaise = booking.rentalPaise || Math.round((booking.subtotal || 0) * 100);
        const depositPaise = booking.depositPaise || Math.round((booking.securityDeposit || 0) * 100);
        const totalPaise = rentalPaise + depositPaise;

        const useWallet = !!req.body.useWallet;
        const wallet = await getOrCreateWallet(req.user._id);

        let shortfallPaise = totalPaise;
        if (useWallet) {
            shortfallPaise = Math.max(0, totalPaise - wallet.balancePaise);
            if (shortfallPaise === 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Your wallet balance covers the full amount. Please use Pay from Wallet.'
                });
            }
        }

        const orderAmountPaise = Math.max(shortfallPaise, 100);

        const projectedTotal = wallet.balancePaise + wallet.lockedPaise + orderAmountPaise;
        if (projectedTotal > 10000000) {
            return res.status(400).json({
                success: false,
                message: 'Payment would exceed maximum wallet limit of ₹1,00,000.'
            });
        }

        const razorpay = getRazorpayClient();
        const receipt = `bk_${Date.now()}`.substring(0, 40);

        const order = await razorpay.orders.create({
            amount: orderAmountPaise,
            currency: 'INR',
            receipt
        });

        await TopupOrder.create({
            user: req.user._id,
            razorpayOrderId: order.id,
            amountPaise: orderAmountPaise,
            currency: 'INR',
            purpose: 'BOOKING',
            booking: booking._id,
            status: 'CREATED'
        });

        return res.status(200).json({
            success: true,
            data: {
                orderId: order.id,
                amount: order.amount,
                currency: order.currency,
                keyId: process.env.RAZORPAY_KEY_ID,
                shortfallPaise,
                useWallet,
                bookingId: booking._id
            }
        });
    } catch (err) {
        if (err.statusCode === 503) {
            return res.status(503).json({ success: false, message: err.message });
        }
        console.error('[Booking] createBookingPaymentOrder error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to create payment order.' });
    }
};

/**
 * POST /api/bookings/:id/pay-razorpay/verify
 * Verifies Razorpay payment, credits shortfall to wallet, and locks funds for booking in one step.
 */
exports.verifyBookingPayment = async (req, res) => {
    try {
        const bookingId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
        }

        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            return res.status(400).json({ success: false, message: 'Missing payment verification details.' });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        if (String(booking.renter) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'Only the booker can verify payment for this booking.' });
        }

        if (booking.paymentStatus === 'PAID') {
            return res.status(200).json({
                success: true,
                message: 'Payment already verified.',
                data: booking
            });
        }

        const topupOrder = await TopupOrder.findOne({
            razorpayOrderId: razorpay_order_id,
            user: req.user._id,
            purpose: 'BOOKING',
            booking: booking._id
        });

        if (!topupOrder) {
            return res.status(404).json({
                success: false,
                message: 'Payment order not found for this booking.'
            });
        }

        const razorpay = getRazorpayClient();

        const isValidSignature = validatePaymentVerification(
            { order_id: razorpay_order_id, payment_id: razorpay_payment_id },
            razorpay_signature,
            process.env.RAZORPAY_KEY_SECRET
        );

        if (!isValidSignature) {
            return res.status(400).json({ success: false, message: 'Invalid payment signature.' });
        }

        const paymentDetails = await razorpay.payments.fetch(razorpay_payment_id);
        if (!paymentDetails || paymentDetails.status !== 'captured' || paymentDetails.currency !== 'INR') {
            return res.status(400).json({
                success: false,
                message: 'Payment was not captured successfully by the gateway.'
            });
        }

        const rentalPaise = booking.rentalPaise || Math.round((booking.subtotal || 0) * 100);
        const depositPaise = booking.depositPaise || Math.round((booking.securityDeposit || 0) * 100);
        const totalPaise = rentalPaise + depositPaise;

        const wallet = await getOrCreateWallet(req.user._id);
        const shortfallPaise = topupOrder.amountPaise;

        // 1. Credit shortfall to wallet via TOPUP ledger
        const topupKey = `TOPUP:${razorpay_order_id}`;
        try {
            await WalletLedger.create({
                wallet: wallet._id,
                user: req.user._id,
                type: 'TOPUP',
                balanceDeltaPaise: shortfallPaise,
                lockedDeltaPaise: 0,
                balanceAfterPaise: wallet.balancePaise + shortfallPaise,
                lockedAfterPaise: wallet.lockedPaise,
                booking: booking._id,
                idempotencyKey: topupKey,
                razorpayPaymentId: razorpay_payment_id,
                note: `Topup for booking payment ${booking._id}`
            });
            await Wallet.findByIdAndUpdate(wallet._id, { $inc: { balancePaise: shortfallPaise } });
        } catch (err) {
            if (err.code !== 11000) throw err;
        }

        const freshWallet = await Wallet.findById(wallet._id);

        // 2. Lock rental and deposit into escrow
        const rentalKey = `RENTAL_HOLD:${booking._id}`;
        const depositKey = `DEPOSIT_HOLD:${booking._id}`;

        try {
            await WalletLedger.create({
                wallet: wallet._id,
                user: req.user._id,
                type: 'RENTAL_HOLD',
                balanceDeltaPaise: -rentalPaise,
                lockedDeltaPaise: rentalPaise,
                balanceAfterPaise: freshWallet.balancePaise - rentalPaise,
                lockedAfterPaise: freshWallet.lockedPaise + rentalPaise,
                booking: booking._id,
                idempotencyKey: rentalKey,
                note: `Rental hold for booking ${booking._id}`
            });
        } catch (err) {
            if (err.code !== 11000) throw err;
        }

        if (depositPaise > 0) {
            try {
                await WalletLedger.create({
                    wallet: wallet._id,
                    user: req.user._id,
                    type: 'DEPOSIT_HOLD',
                    balanceDeltaPaise: -depositPaise,
                    lockedDeltaPaise: depositPaise,
                    balanceAfterPaise: freshWallet.balancePaise - totalPaise,
                    lockedAfterPaise: freshWallet.lockedPaise + totalPaise,
                    booking: booking._id,
                    idempotencyKey: depositKey,
                    note: `Security deposit hold for booking ${booking._id}`
                });
            } catch (err) {
                if (err.code !== 11000) throw err;
            }
        }

        await Wallet.findByIdAndUpdate(wallet._id, {
            $inc: { balancePaise: -totalPaise, lockedPaise: totalPaise }
        });

        topupOrder.status = 'PAID';
        topupOrder.razorpayPaymentId = razorpay_payment_id;
        await topupOrder.save();

        const nowPaid = new Date();
        const durationDays = booking.totalDays || 1;
        const activeStartDate = new Date(nowPaid);
        const calculatedEndDate = new Date(activeStartDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
        const activeEndDate = (booking.endDate && new Date(booking.endDate) > nowPaid)
            ? new Date(booking.endDate)
            : calculatedEndDate;

        // Update booking state to Active, PAID, and HELD so rental countdown timer starts immediately
        const updatedBooking = await Booking.findByIdAndUpdate(
            booking._id,
            {
                status: 'Active',
                paymentStatus: 'PAID',
                fundsState: 'HELD',
                startDate: activeStartDate,
                endDate: activeEndDate,
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                paidAt: nowPaid
            },
            { new: true }
        );

        return res.status(200).json({
            success: true,
            message: 'Payment verified and rental confirmed!',
            data: updatedBooking
        });
    } catch (err) {
        if (err.statusCode === 503) {
            return res.status(503).json({ success: false, message: err.message });
        }
        console.error('[Booking] verifyBookingPayment error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to verify booking payment.' });
    }
};
