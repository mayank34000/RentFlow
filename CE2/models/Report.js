'use strict';

const mongoose = require('mongoose');

const reportSchema = new mongoose.Schema(
    {
        reporter: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        conversation: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Conversation',
            required: true
        },
        booking: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Booking',
            default: null
        },
        reason: {
            type: String,
            required: true,
            trim: true,
            minlength: [1, 'Report reason is required.'],
            maxlength: [1000, 'Report reason cannot exceed 1000 characters.']
        },
        status: {
            type: String,
            enum: ['open', 'resolved'],
            default: 'open'
        },
        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        resolvedAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

reportSchema.index({ reporter: 1, conversation: 1 }, { unique: true });
reportSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Report', reportSchema);
