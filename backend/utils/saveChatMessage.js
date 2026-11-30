'use strict';

const Conversation = require('../models/Conversation');
const Message = require('../models/Message');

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
    return message;
};
