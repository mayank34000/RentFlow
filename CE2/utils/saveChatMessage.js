'use strict';

const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const User = require('../models/User');

// Both transports call this after checking that the sender is a participant.
module.exports = async function saveChatMessage(io, participants, conversationId, sender, text, messageId) {
    const fields = { conversation: conversationId, sender, text };
    if (messageId !== undefined) {
        if (typeof messageId !== 'string' || !/^[a-f0-9]{24}$/.test(messageId)) {
            throw Object.assign(new Error('Invalid message ID.'), { status: 400 });
        }
        fields._id = messageId;
    }

    let message;
    try {
        message = await Message.create(fields);
    } catch (err) {
        if (err.code !== 11000 || !messageId) throw err;
        message = await Message.findOne(fields);
        if (!message) {
            throw Object.assign(new Error('Message ID already in use.'), { status: 409 });
        }
    }

    // A retry of an older send must not replace a newer sidebar preview.
    await Conversation.updateOne({
        _id: conversationId,
        $or: [
            { lastMessageAt: null },
            { lastMessageAt: { $lt: message.createdAt } },
            { lastMessageAt: message.createdAt, lastMessage: { $lte: message._id } }
        ]
    }, { $set: { lastMessage: message._id, lastMessageAt: message.createdAt } });

    const inboxes = participants.map(id => `user:${id}`);
    io?.to(inboxes).emit('message', message);

    try {
        const [conv, senderDoc] = await Promise.all([
            Conversation.findById(conversationId).populate('booking', 'renter lender').lean(),
            User.findById(sender).select('name username').lean()
        ]);
        const list = (participants && participants.length ? participants : conv?.participants) || [];
        const recipient = list.find(id => String(id) !== String(sender));
        if (recipient) {
            const senderName = senderDoc?.name || senderDoc?.username || 'Someone';
            const isLender = Boolean(conv?.booking && String(conv.booking.lender) === String(sender));
            const type = isLender ? 'message_reply' : 'message_received';
            const title = isLender ? 'Reply received' : 'New message';
            const notifText = isLender
                ? `${senderName} has answered your query.`
                : `You have received a new message from ${senderName}.`;
            const now = new Date();
            const doc = await Notification.findOneAndUpdate(
                { user: recipient, type, conversation: conversationId, read: false },
                {
                    $set: {
                        title,
                        text: notifText,
                        link: `/chat?conversation=${conversationId}`,
                        createdAt: now
                    },
                    $inc: { count: 1 },
                    $setOnInsert: {
                        user: recipient,
                        type,
                        conversation: conversationId,
                        read: false
                    }
                },
                { upsert: true, new: true }
            ).lean();
            if (doc) {
                io?.to(`user:${String(recipient)}`).emit('notification', doc);
            }
        }
    } catch (notifErr) {
        console.error('[Notifications] saveChatMessage notify error:', notifErr);
    }

    return message;
};
