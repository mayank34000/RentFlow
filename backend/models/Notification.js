const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },

        type: {
            type: String,
            enum: [
                'booking',
                'message',
                'review',
                'confirmed',
                'expiring',
                'booking_request',
                'booking_approved',
                'booking_rejected',
                'booking_cancelled',
                'payment_received',
                'payment_reminder',
                'booking_expired',
                'rental_ending',
                'rental_ended',
                'message_received',
                'message_reply',
                'extension_requested',
                'extension_approved',
                'extension_declined',
                'return_marked',
                'return_confirmed',
                'dispute',
                'premium_expiring',
                'premium_expired',
                'premium_renewed',
            ],
            required: true,
        },

        title: {
            type: String,
            required: true,
            trim: true,
        },

        text: {
            type: String,
            required: true,
            trim: true,
        },

        link: {
            type: String,
            default: '',
        },

        read: {
            type: Boolean,
            default: false,
        },

        booking: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Booking',
        },

        listing: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Listing',
        },

        conversation: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Conversation',
        },

        dedupeKey: {
            type: String,
        },

        count: {
            type: Number,
            default: 1,
        },
    },
    {
        timestamps: true,
    }
);

notificationSchema.index({ user: 1, read: 1, createdAt: -1 });
notificationSchema.index(
    { user: 1, dedupeKey: 1 },
    { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } }
);

module.exports = mongoose.model('Notification', notificationSchema);