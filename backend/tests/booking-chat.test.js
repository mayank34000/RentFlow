'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const clientPath = require.resolve('socket.io-client', {
    paths: [__dirname, path.resolve(__dirname, '../../frontend/react')]
});
const { io: connect } = require(clientPath);
const chatRoutes = require('../routes/chat');
const registerChatSocket = require('../sockets/chatSocket');
const User = require('../models/User');
const Booking = require('../models/Booking');
const Listing = require('../models/Listing');

test('renter and lender share one thread per booking across HTTP, sockets and reconnects', { timeout: 30000 }, async t => {
    const dbName = 'rentflow_chat_test_' + randomUUID().replaceAll('-', '');
    await mongoose.connect(process.env.CHAT_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', {
        dbName, serverSelectionTimeoutMS: 5000
    });

    const app = express();
    const server = createServer(app);
    const io = new Server(server);
    const clients = [];
    t.after(async () => {
        for (const client of clients) client.close();
        await io.close();
        try {
            await mongoose.connection.db.dropDatabase();
        } finally {
            await mongoose.disconnect();
        }
    });

    process.env.JWT_SECRET = randomUUID();
    app.use(express.json());
    app.set('io', io);
    app.use('/api/chat', chatRoutes);
    registerChatSocket(io);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const [renter, lender] = await User.create(['Renter', 'Lender'].map(name => ({
        name, email: name.toLowerCase() + '@example.test', passwordHash: 'unused-in-token-test'
    })));
    const tokens = [renter, lender].map(user => jwt.sign({ userId: user.id }, process.env.JWT_SECRET));
    const [renterToken, lenderToken] = tokens;
    async function request(token, path, body) {
        const response = await fetch(origin + '/api/chat/conversations' + path, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body)
        });
        const result = await response.json();
        assert.ok(response.ok && result.success, JSON.stringify(result));
        return result;
    }

    async function openBooking(title) {
        const listing = await Listing.create({
            title, owner: lender.id, city: 'Delhi', category: 'Equipment', condition: 'good',
            price: 100, image: '/assets/profile.png'
        });
        const booking = await Booking.create({
            listing: listing.id, renter: renter.id, lender: lender.id,
            startDate: new Date('2030-12-04'), endDate: new Date('2030-12-05'),
            pricePerDay: 100, totalDays: 1, subtotal: 100, securityDeposit: 0, total: 100
        });
        const open = token => request(token, '', { bookingId: booking.id });
        const first = await open(renterToken);
        assert.equal((await open(lenderToken)).data._id, first.data._id);
        assert.equal((await open(renterToken)).data._id, first.data._id);
        return first.data._id;
    }

    const camera = await openBooking('Rental camera');
    const tripod = await openBooking('Rental tripod');
    assert.notEqual(camera, tripod);
    const inbox = await request(lenderToken, '');
    assert.equal(inbox.data.length, 2);
    assert.equal(inbox.data.find(row => row._id === tripod).rentalSummary.itemTitle, 'Rental tripod');

    async function openInbox(token) {
        const client = connect(origin, { auth: { token }, autoConnect: false, reconnection: false });
        clients.push(client);
        const connected = once(client, 'connect', { signal: AbortSignal.timeout(5000) });
        client.connect();
        await connected;
        return client;
    }
    const chat = await openInbox(renterToken);
    const profile = await openInbox(lenderToken);
    const join = async room => {
        const reply = await chat.timeout(5000).emitWithAck('join_conversation', { conversationId: room });
        assert.ok(reply.success, reply.message);
        assert.equal(reply.conversationId, room);
    };
    const liveSend = (room, text) => chat.timeout(5000).emitWithAck('send_message', { conversationId: room, text });

    async function expectDelivery(room, text, send) {
        const nextMessage = client => once(client, 'message', { signal: AbortSignal.timeout(5000) });
        const [[onChat], [onProfile], reply] = await Promise.all([nextMessage(chat), nextMessage(profile), send()]);
        assert.ok(reply.success, reply.message);
        for (const message of [onChat, onProfile]) {
            assert.equal(message._id, reply.message._id);
            assert.equal(message.conversation, room);
            assert.equal(message.text, text);
        }
        return reply.message._id;
    }

    await join(camera);
    const first = await expectDelivery(camera, 'Is the camera ready?', () => liveSend(camera, 'Is the camera ready?'));
    const replyId = new mongoose.Types.ObjectId().toString();
    const reply = { text: 'Yes, ready for pickup.', messageId: replyId };
    const fromProfile = () => request(lenderToken, '/' + camera + '/messages', reply);
    assert.equal(await expectDelivery(camera, reply.text, fromProfile), replyId);
    assert.equal((await fromProfile()).message._id, replyId);

    await join(tripod);
    await join(camera);
    await join(tripod);
    chat.disconnect();
    const connected = once(chat, 'connect', { signal: AbortSignal.timeout(5000) });
    chat.connect();
    await connected;
    assert.equal((await liveSend(tripod, 'Before joining')).success, false);
    await join(tripod);
    const last = await expectDelivery(tripod, 'Tripod pickup confirmed.', () => liveSend(tripod, 'Tripod pickup confirmed.'));

    for (const token of tokens) {
        const cameraHistory = await request(token, '/' + camera + '/messages');
        const tripodHistory = await request(token, '/' + tripod + '/messages');
        assert.deepEqual(cameraHistory.data.map(message => message._id), [first, replyId]);
        assert.deepEqual(tripodHistory.data.map(message => message._id), [last]);
    }
});
