const mongoose = require('mongoose');
const Notification = require('../models/Notification');

let _io = null;

exports.setIo = (io) => {
    _io = io;
};

exports.getIo = () => _io;

/*
 * GET /api/notifications
 * Get notifications for the logged-in user (?limit=20, max 50, ?unreadOnly=true)
 */
exports.getMyNotifications = async (req, res) => {
    try {
        const parsedLimit = parseInt(req.query.limit, 10);
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 20;
        const filter = { user: req.user._id };
        if (req.query.unreadOnly === 'true') {
            filter.read = false;
        }

        const notifications = await Notification.find(filter)
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();

        return res.status(200).json({
            success: true,
            data: notifications,
        });
    } catch (err) {
        console.error('[Notifications] Get error:', err);

        return res.status(500).json({
            success: false,
            message: 'Unable to load notifications.',
        });
    }
};

/*
 * GET /api/notifications/unread-count
 * Get unread notification count for the logged-in user
 */
exports.getUnreadCount = async (req, res) => {
    try {
        const count = await Notification.countDocuments({
            user: req.user._id,
            read: false,
        });

        return res.status(200).json({
            success: true,
            count,
        });
    } catch (err) {
        console.error('[Notifications] Unread count error:', err);

        return res.status(500).json({
            success: false,
            message: 'Unable to load unread count.',
        });
    }
};


/*
 * PUT /api/notifications/read-all
 * Mark all notifications as read
 */
exports.markAllRead = async (req, res) => {
    try {
        await Notification.updateMany(
            {
                user: req.user._id,
                read: false,
            },
            {
                $set: {
                    read: true,
                },
            }
        );

        return res.status(200).json({
            success: true,
            message: 'All notifications marked as read.',
        });
    } catch (err) {
        console.error('[Notifications] Mark all read error:', err);

        return res.status(500).json({
            success: false,
            message: 'Unable to mark notifications as read.',
        });
    }
};


/*
 * PUT /api/notifications/:id/read
 * Mark one notification as read
 */
exports.markRead = async (req, res) => {
    try {
        const notificationId = req.params.id;

        if (
            !mongoose.Types.ObjectId.isValid(notificationId)
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid notification ID.',
            });
        }

        const notification = await Notification.findOne({
            _id: notificationId,
            user: req.user._id,
        });

        if (!notification) {
            return res.status(404).json({
                success: false,
                message: 'Notification not found.',
            });
        }

        notification.read = true;
        await notification.save();

        return res.status(200).json({
            success: true,
            message: 'Notification marked as read.',
        });
    } catch (err) {
        console.error('[Notifications] Mark read error:', err);

        return res.status(500).json({
            success: false,
            message: 'Unable to mark notification as read.',
        });
    }
};


/*
 * Helper to mark all unread notifications for a conversation as read.
 * Safe to call from REST or socket handlers; never throws.
 */
exports.markConversationNotificationsRead = async (userId, conversationId) => {
    try {
        if (!userId || !conversationId) return;
        await Notification.updateMany(
            { user: userId, conversation: conversationId, read: false },
            { $set: { read: true } }
        );
    } catch (err) {
        console.error('[Notifications] Mark conversation read error:', err);
    }
};

/*
 * PUT /api/notifications/read-conversation/:conversationId
 * Mark all notifications for a conversation as read
 */
exports.markConversationRead = async (req, res) => {
    try {
        const { conversationId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(conversationId)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid conversation ID.',
            });
        }

        await exports.markConversationNotificationsRead(req.user._id, conversationId);

        return res.status(200).json({
            success: true,
            message: 'Conversation notifications marked as read.',
        });
    } catch (err) {
        console.error('[Notifications] Mark conversation read endpoint error:', err);

        return res.status(500).json({
            success: false,
            message: 'Unable to mark conversation notifications as read.',
        });
    }
};

/*
 * Helper used by other backend controllers
 * to create a notification. Idempotent when dedupeKey is provided.
 * Never throws to callers.
 */
exports.createNotification = async ({
    userId,
    type,
    title,
    text,
    link = '',
    booking,
    listing,
    conversation,
    dedupeKey,
} = {}) => {
    try {
        if (!userId || !type || !title || !text) {
            console.error('[Notifications] Create skipped: missing required fields.', { userId, type, title });
            return null;
        }

        const docFields = {
            user: userId,
            type,
            title,
            text,
            link,
            read: false,
            count: 1,
        };
        if (booking) docFields.booking = booking;
        if (listing) docFields.listing = listing;
        if (conversation) docFields.conversation = conversation;
        if (typeof dedupeKey === 'string' && dedupeKey.length > 0) {
            docFields.dedupeKey = dedupeKey;
        }

        if (docFields.dedupeKey) {
            const result = await Notification.updateOne(
                { user: userId, dedupeKey: docFields.dedupeKey },
                { $setOnInsert: docFields },
                { upsert: true }
            );

            if (!result.upsertedCount) {
                return null;
            }

            const inserted = await Notification.findById(result.upsertedId).lean();
            if (inserted && _io) {
                _io.to(`user:${String(userId)}`).emit('notification', inserted);
            }
            return inserted;
        }

        const created = await Notification.create(docFields);
        const plain = created.toObject();
        if (_io) {
            _io.to(`user:${String(userId)}`).emit('notification', plain);
        }
        return plain;
    } catch (err) {
        console.error('[Notifications] Create error:', err);
        return null;
    }
};