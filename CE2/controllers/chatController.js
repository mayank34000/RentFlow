'use strict';

const mongoose = require('mongoose');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Booking = require('../models/Booking');
const Listing = require('../models/Listing');
const Report = require('../models/Report');
const saveChatMessage = require('../utils/saveChatMessage');

exports.getOrCreateConversation = async (req, res) => {
    try {
        const { bookingId } = req.body;

        if (typeof bookingId !== 'string') {
            return res.status(400).json({ success: false, message: 'Invalid bookingId.' });
        }

        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, message: 'Invalid bookingId.' });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found.' });
        }

        if (booking.status === 'Cancelled' || booking.status === 'Rejected') {
            return res.status(400).json({ success: false, message: 'Cannot start a conversation for cancelled or rejected bookings.' });
        }

        const userId = String(req.user._id);
        const renterId = String(booking.renter);
        const lenderId = String(booking.lender);

        if (userId !== renterId && userId !== lenderId) {
            return res.status(403).json({ success: false, message: 'Unauthorized. Only the renter or lender can access this conversation.' });
        }

        if (renterId === lenderId) {
            return res.status(400).json({ success: false, message: 'Renter and lender cannot be the same user.' });
        }

        let conversation = await Conversation.findOne({ booking: bookingId })
            .populate('participants', 'username name avatar');

        if (conversation) {
            return res.status(200).json({ success: true, data: conversation });
        }

        try {
            conversation = await Conversation.create({
                booking: bookingId,
                participants: [booking.renter, booking.lender]
            });
            // Fetch again to populate
            conversation = await Conversation.findById(conversation._id)
                .populate('participants', 'username name avatar');
            return res.status(201).json({ success: true, data: conversation });
        } catch (createErr) {
            if (createErr.code === 11000) {
                // Duplicate key: Another request just created it.
                conversation = await Conversation.findOne({ booking: bookingId })
                    .populate('participants', 'username name avatar');
                return res.status(200).json({ success: true, data: conversation });
            }
            throw createErr;
        }

    } catch (err) {
        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({ success: false, message: 'Referenced model not available yet' });
        }
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.markConversationRead = async (req, res) => {
    try {
        const conversationId = req.params.id;

        if (
            typeof conversationId !== 'string' ||
            !mongoose.Types.ObjectId.isValid(conversationId)
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid conversation ID.'
            });
        }

        const conversation = await Conversation.findById(conversationId);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found.'
            });
        }

        const userId = String(req.user._id);

        if (
            !conversation.participants.some(
                (participant) => String(participant) === userId
            )
        ) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized. You are not a participant of this conversation.'
            });
        }

        await Message.updateMany(
            {
                conversation: conversationId,
                sender: { $ne: req.user._id },
                readAt: null
            },
            {
                $set: { readAt: new Date() }
            }
        );

        await require('./notificationController').markConversationNotificationsRead(req.user._id, conversationId);

        return res.status(200).json({
            success: true,
            message: 'Conversation marked as read.'
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};


exports.getMyConversations = async (req, res) => {
    try {
        const userId = req.user._id;

        const conversations = await Conversation.find({
            participants: userId
        })
            .sort({ lastMessageAt: -1 })
            .populate('booking')
            .populate(
                'participants',
                'name username avatar profileImage createdAt'
            )
            .populate('lastMessage');

        const conversationIds = conversations.map(c => c._id);

        const unreadCountsMap = {};

        if (conversationIds.length > 0) {
            const counts = await Message.aggregate([
                {
                    $match: {
                        conversation: {
                            $in: conversationIds
                        },
                        sender: {
                            $ne: new mongoose.Types.ObjectId(userId)
                        },
                        readAt: null
                    }
                },
                {
                    $group: {
                        _id: '$conversation',
                        count: { $sum: 1 }
                    }
                }
            ]);

            counts.forEach(c => {
                unreadCountsMap[String(c._id)] = c.count;
            });
        }

        // Fetch rental items from the existing Listing collection
        const listingIds = conversations
            .map(conv => conv.booking?.listing)
            .filter(Boolean);

        const listings = listingIds.length
            ? await Listing.find({
                _id: { $in: listingIds }
            })
                .select(
                    'title image price period category condition conditionLabel description city'
                )
                .lean()
            : [];

        const listingsMap = new Map(
            listings.map(listing => [
                String(listing._id),
                listing
            ])
        );

        const data = conversations.map(doc => {
            const conv = doc.toObject
                ? doc.toObject()
                : doc;

            // Find the other participant
            const other = conv.participants?.find(
                participant =>
                    participant &&
                    String(participant._id) !== String(userId)
            );

            const booking = conv.booking;

            // Determine the other participant's booking role
            if (other) {
                let role = 'user';

                if (
                    booking &&
                    String(booking.lender) === String(other._id)
                ) {
                    role = 'lender';
                } else if (
                    booking &&
                    String(booking.renter) === String(other._id)
                ) {
                    role = 'renter';
                }

                conv.otherUser = {
                    _id: other._id,
                    name: other.name || other.username || 'User',
                    avatar: other.profileImage || other.avatar || '',
                    createdAt: other.createdAt,
                    role
                };
            }

            // Attach existing rental item information
            const listing = booking
                ? listingsMap.get(String(booking.listing))
                : null;

            conv.listing = listing
                ? {
                    ...listing,
                    location: listing.city
                }
                : null;

            // Preserve existing dedicated Chat compatibility
            if (booking) {
                conv.rentalSummary = {
                    itemTitle:
                        booking.itemTitle ||
                        listing?.title ||
                        null,
                    startDate: booking.startDate || null,
                    endDate: booking.endDate || null
                };
            }

            // Preserve per-user archive functionality
            conv.archived = (conv.archivedBy || []).some(
                id => String(id) === String(userId)
            );

            delete conv.archivedBy;

            conv.unreadCount =
                unreadCountsMap[String(conv._id)] || 0;

            return conv;
        });

        return res.status(200).json({
            success: true,
            data
        });

    } catch (err) {
        console.error('Failed to fetch conversations:', err);

        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({
                success: false,
                message: 'Referenced model not available yet'
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

exports.getConversationMessages = async (req, res) => {
    try {
        const conversationId = req.params.id;

        if (typeof conversationId !== 'string' || !mongoose.Types.ObjectId.isValid(conversationId)) {
            return res.status(400).json({ success: false, message: 'Invalid conversation ID.' });
        }

        const conversation = await Conversation.findById(conversationId);
        if (!conversation) {
            return res.status(404).json({ success: false, message: 'Conversation not found.' });
        }

        if (!conversation.participants.some(p => String(p) === String(req.user._id))) {
            return res.status(403).json({ success: false, message: 'Unauthorized. You are not a participant of this conversation.' });
        }

        // Pagination setup
        let page = 1;
        let limit = 50;

        if (req.query.page !== undefined) {
            const parsedPage = Number(req.query.page);
            if (!Number.isInteger(parsedPage) || parsedPage < 1) {
                return res.status(400).json({ success: false, message: 'Invalid page parameter.' });
            }
            page = parsedPage;
        }

        if (req.query.limit !== undefined) {
            const parsedLimit = Number(req.query.limit);
            if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
                return res.status(400).json({ success: false, message: 'Invalid limit parameter. Must be an integer between 1 and 100.' });
            }
            limit = parsedLimit;
        }

        const skip = (page - 1) * limit;

        // Fetch limit + 1
        const messages = await Message.find({ conversation: conversationId })
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit + 1);

        let hasMore = false;
        if (messages.length > limit) {
            hasMore = true;
            messages.pop(); // remove the extra element
        }

        // Reverse to oldest -> newest
        messages.reverse();

        return res.status(200).json({
            success: true,
            data: messages,
            pagination: {
                page,
                limit,
                hasMore
            }
        });
    } catch (err) {
        if (err.name === 'MissingSchemaError') {
            return res.status(503).json({ success: false, message: 'Referenced model not available yet' });
        }
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.sendMessage = async (req, res) => {
    try {
        const conversationId = req.params.id;
        const { text } = req.body;

        if (
            typeof conversationId !== 'string' ||
            !mongoose.Types.ObjectId.isValid(conversationId)
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid conversation ID.'
            });
        }

        if (typeof text !== 'string' || !text.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Message text is required.'
            });
        }

        const conversation = await Conversation.findById(conversationId);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found.'
            });
        }

        const userId = String(req.user._id);

        if (
            !conversation.participants.some(
                (participant) => String(participant) === userId
            )
        ) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized. You are not a participant of this conversation.'
            });
        }

        const message = await saveChatMessage(
            req.app.get('io'), conversation.participants, conversationId,
            req.user._id, text.trim(), req.body.messageId
        );

        return res.status(201).json({
            success: true,
            message
        });
    } catch (err) {
        if (err.status === 400 || err.status === 409 || err.name === 'ValidationError') {
            return res.status(err.status || 400).json({ success: false, message: err.message });
        }
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

exports.toggleArchiveConversation = async (req, res) => {
    try {
        const conversationId = req.params.id;
        const { archived } = req.body;

        if (
            typeof conversationId !== 'string' ||
            !mongoose.Types.ObjectId.isValid(conversationId)
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid conversation ID.'
            });
        }

        if (typeof archived !== 'boolean') {
            return res.status(400).json({
                success: false,
                message: 'Archived must be true or false.'
            });
        }

        const conversation = await Conversation.findById(conversationId);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found.'
            });
        }

        const userId = String(req.user._id);

        if (
            !conversation.participants.some(
                (participant) => String(participant) === userId
            )
        ) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized. You are not a participant of this conversation.'
            });
        }

        const updatedConversation = await Conversation.findOneAndUpdate({
            _id: conversationId,
            participants: req.user._id
        },
        archived
        ? { $addToSet: { archivedBy: req.user._id } }
        : { $pull: { archivedBy: req.user._id } },
        { new: true }
    );
    if (!updatedConversation) {
    return res.status(404).json({
        success: false,
        message: 'Conversation not found.'
    });
}
const data = updatedConversation.toObject();

data.archived = archived;
delete data.archivedBy;

return res.status(200).json({
    success: true,
    message: archived
        ? 'Conversation archived.'
        : 'Conversation restored.',
    data
});
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

exports.reportConversation = async (req, res) => {
    try {
        const conversationId = req.params.id;
        const reason = req.body?.reason;

        if (
            typeof conversationId !== 'string' ||
            !mongoose.Types.ObjectId.isValid(conversationId)
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid conversation ID.'
            });
        }

        if (typeof reason !== 'string' || !reason.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Report reason is required.'
            });
        }

        const trimmedReason = reason.trim();
        if (trimmedReason.length > 1000) {
            return res.status(400).json({
                success: false,
                message: 'Report reason cannot exceed 1000 characters.'
            });
        }

        const conversation = await Conversation.findById(conversationId);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: 'Conversation not found.'
            });
        }

        const userId = String(req.user._id || req.user.id);

        if (
            !conversation.participants.some(
                (participant) => String(participant) === userId
            )
        ) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized. You are not a participant of this conversation.'
            });
        }

        const report = await Report.create({
            reporter: userId,
            conversation: conversation._id,
            booking: conversation.booking || null,
            reason: trimmedReason,
            status: 'open'
        });

        const io = req.app.get('io');
        if (io && typeof io.to === 'function') {
            try {
                io.to('admin:reports').emit('chat_report_created', {
                    reportId: String(report._id),
                    status: report.status,
                    createdAt: report.createdAt.toISOString()
                });
            } catch (_) {
                // Report persistence must succeed even if socket delivery is unavailable.
            }
        }

        return res.status(201).json({
            success: true,
            message: 'Report submitted successfully.',
            report: {
                _id: report._id,
                reporter: report.reporter,
                conversation: report.conversation,
                booking: report.booking,
                reason: report.reason,
                status: report.status,
                createdAt: report.createdAt,
                reviewedBy: report.reviewedBy,
                resolvedAt: report.resolvedAt
            }
        });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(409).json({
                success: false,
                message: 'You have already reported this conversation.'
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};
