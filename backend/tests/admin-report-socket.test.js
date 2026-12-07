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
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');
const clientPath = require.resolve('socket.io-client', {
    paths: [__dirname, path.resolve(__dirname, '../../frontend/react')]
});
const { io: connect } = require(clientPath);
const authRoutes = require('../routes/auth');
const chatRoutes = require('../routes/chat');
const adminRoutes = require('../routes/admin');
const registerChatSocket = require('../sockets/chatSocket');
const User = require('../models/User');
const Listing = require('../models/Listing');
const Booking = require('../models/Booking');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Report = require('../models/Report');

test('admin report sockets authenticate, notify only subscribers, and revoke changed accounts', { timeout: 60000 }, async t => {
    const dbName = 'rf_admin_sock_' + randomUUID().replaceAll('-', '');
    const previousJwtSecret = process.env.JWT_SECRET;
    const jwtSecret = randomUUID();
    process.env.JWT_SECRET = jwtSecret;

    let connectedToMongo = false;
    let server;
    let io;
    const clients = [];

    t.after(async () => {
        for (const client of clients) client.disconnect();
        try {
            if (io) {
                await new Promise(resolve => io.close(resolve));
            } else if (server?.listening) {
                await new Promise((resolve, reject) => {
                    server.close(error => error ? reject(error) : resolve());
                });
            }
        } finally {
            try {
                if (connectedToMongo && mongoose.connection.readyState === 1) {
                    await mongoose.connection.db.dropDatabase();
                }
            } finally {
                if (mongoose.connection.readyState !== 0) {
                    await mongoose.disconnect();
                }
                if (previousJwtSecret === undefined) {
                    delete process.env.JWT_SECRET;
                } else {
                    process.env.JWT_SECRET = previousJwtSecret;
                }
            }
        }
    });

    await mongoose.connect(process.env.CHAT_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', {
        dbName,
        serverSelectionTimeoutMS: 5000
    });
    connectedToMongo = true;
    await Promise.all([
        User.init(),
        Listing.init(),
        Booking.init(),
        Conversation.init(),
        Message.init(),
        Report.init()
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/chat', chatRoutes);
    app.use('/api/admin', adminRoutes);
    server = createServer(app);
    io = new Server(server);
    app.set('io', io);
    registerChatSocket(io);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const password = 'SocketTestPassword!42';
    const passwordHash = await bcrypt.hash(password, 10);
    const userRecords = await User.create([
        { name: 'Socket Admin', email: `socket-admin-${randomUUID()}@example.test`, passwordHash, role: 'admin' },
        { name: 'Demoted Admin', email: `demoted-admin-${randomUUID()}@example.test`, passwordHash, role: 'admin' },
        { name: 'Deleted Admin', email: `deleted-admin-${randomUUID()}@example.test`, passwordHash, role: 'admin' },
        { name: 'Report Submitter', email: `reporter-${randomUUID()}@example.test`, passwordHash, role: 'user' },
        { name: 'Conversation Partner', email: `partner-${randomUUID()}@example.test`, passwordHash, role: 'user' },
        { name: 'Socket Outsider', email: `outsider-${randomUUID()}@example.test`, passwordHash, role: 'user' }
    ]);
    const [adminUser, demotionTarget, deletionTarget, reporter, partner, outsider] = userRecords;

    async function login(user) {
        const response = await fetch(origin + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: user.email, password })
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        const decoded = jwt.verify(body.token, jwtSecret);
        assert.equal(String(decoded.id), user.id);
        assert.equal(decoded.role, user.role);
        return body.token;
    }

    const adminToken = await login(adminUser);
    const reporterToken = await login(reporter);
    const outsiderToken = await login(outsider);
    const unavailableIoToken = jwt.sign({ userId: partner.id }, jwtSecret);
    const demotionToken = jwt.sign({ userId: demotionTarget.id, role: 'admin' }, jwtSecret);
    const deletionToken = jwt.sign({ _id: deletionTarget.id, role: 'admin' }, jwtSecret);
    // A validly signed but false role claim must not elevate a database user.
    const forgedAdminClaim = jwt.sign({ id: outsider.id, role: 'admin' }, jwtSecret);

    function makeSocket(token) {
        const client = connect(origin, {
            auth: token ? { token } : {},
            autoConnect: false,
            reconnection: false
        });
        clients.push(client);
        return client;
    }

    async function openSocket(token) {
        const client = makeSocket(token);
        const connected = once(client, 'connect', { signal: AbortSignal.timeout(5000) });
        client.connect();
        await connected;
        return client;
    }

    async function expectSocketAuthFailure(token) {
        const client = makeSocket(token);
        const rejected = once(client, 'connect_error', { signal: AbortSignal.timeout(5000) });
        client.connect();
        await rejected;
        client.disconnect();
    }

    await expectSocketAuthFailure(null);
    await expectSocketAuthFailure('not-a-valid-token');

    const adminSocket = await openSocket(adminToken); // Actual /api/auth/login token: { id, role }.
    const demotionSocket = await openSocket(demotionToken); // Legacy/alternate { userId } claim.
    const deletionSocket = await openSocket(deletionToken); // Alternate { _id } claim.
    const reporterSocket = await openSocket(reporterToken);
    const outsiderSocket = await openSocket(outsiderToken);
    const unjoinedAdminSocket = await openSocket(deletionToken);

    const adminSubscription = await adminSocket.timeout(5000).emitWithAck(
        'join_admin_reports',
        { role: 'user', userId: outsider.id }
    );
    const demotionSubscription = await demotionSocket.timeout(5000).emitWithAck(
        'join_admin_reports',
        { role: 'admin', userId: adminUser.id }
    );
    assert.deepEqual(adminSubscription, { success: true });
    assert.deepEqual(demotionSubscription, { success: true });

    const normalSubscription = await reporterSocket.timeout(5000).emitWithAck(
        'join_admin_reports',
        { role: 'admin', userId: adminUser.id }
    );
    const forgedRoleSubscription = await outsiderSocket.timeout(5000).emitWithAck(
        'join_admin_reports',
        { role: 'admin', userId: adminUser.id }
    );
    assert.equal(normalSubscription.success, false);
    assert.equal(forgedRoleSubscription.success, false);
    assert.equal(normalSubscription.message, 'Unauthorized.');
    assert.equal(forgedRoleSubscription.message, 'Unauthorized.');

    const reportRoomSockets = await io.in('admin:reports').fetchSockets();
    assert.deepEqual(
        new Set(reportRoomSockets.map(socket => socket.id)),
        new Set([adminSocket.id, demotionSocket.id])
    );

    const listing = await Listing.create({
        title: 'Admin socket report listing',
        owner: partner.id,
        city: 'Delhi',
        category: 'Equipment',
        condition: 'good',
        price: 100,
        image: '/assets/socket-report.png'
    });
    const booking = await Booking.create({
        listing: listing.id,
        renter: reporter.id,
        lender: partner.id,
        startDate: new Date('2030-12-04T00:00:00.000Z'),
        endDate: new Date('2030-12-05T00:00:00.000Z'),
        pricePerDay: 100,
        totalDays: 1,
        subtotal: 100,
        securityDeposit: 0,
        total: 100
    });
    const conversation = await Conversation.create({
        participants: [reporter.id, partner.id],
        booking: booking.id
    });

    // Verify the identity compatibility change leaves ordinary chat access intact.
    const joinReply = await reporterSocket.timeout(5000).emitWithAck(
        'join_conversation',
        { conversationId: conversation.id }
    );
    assert.equal(joinReply.success, true, joinReply.message);
    const chatReply = await reporterSocket.timeout(5000).emitWithAck(
        'send_message',
        { conversationId: conversation.id, text: 'Ordinary chat still works.' }
    );
    assert.equal(chatReply.success, true, chatReply.message);
    assert.equal(chatReply.message.text, 'Ordinary chat still works.');

    const notificationEmits = [];
    const originalIoTo = io.to.bind(io);
    io.to = (room, ...args) => {
        const operator = originalIoTo(room, ...args);
        if (room === 'admin:reports') {
            const originalEmit = operator.emit.bind(operator);
            operator.emit = (eventName, ...payload) => {
                if (eventName === 'chat_report_created') {
                    notificationEmits.push(payload[0]);
                }
                return originalEmit(eventName, ...payload);
            };
        }
        return operator;
    };

    function waitForEvent(client, eventName) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${eventName}`)), 5000);
            client.once(eventName, payload => {
                clearTimeout(timer);
                resolve(payload);
            });
        });
    }

    let adminEventCount = 0;
    let demotionEventCount = 0;
    let reporterEventCount = 0;
    let outsiderEventCount = 0;
    let unjoinedAdminEventCount = 0;
    adminSocket.on('chat_report_created', () => { adminEventCount += 1; });
    demotionSocket.on('chat_report_created', () => { demotionEventCount += 1; });
    reporterSocket.on('chat_report_created', () => { reporterEventCount += 1; });
    outsiderSocket.on('chat_report_created', () => { outsiderEventCount += 1; });
    unjoinedAdminSocket.on('chat_report_created', () => { unjoinedAdminEventCount += 1; });

    const adminNotification = waitForEvent(adminSocket, 'chat_report_created');
    const demotionNotification = waitForEvent(demotionSocket, 'chat_report_created');
    const reportResponse = await fetch(`${origin}/api/chat/conversations/${conversation.id}/report`, {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + reporterToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: 'A report reason that should not be broadcast.' })
    });
    const reportBody = await reportResponse.json();
    assert.equal(reportResponse.status, 201, JSON.stringify(reportBody));
    const [adminPayload, demotionPayload] = await Promise.all([adminNotification, demotionNotification]);
    const expectedPayload = {
        reportId: reportBody.report._id,
        status: 'open',
        createdAt: reportBody.report.createdAt
    };
    assert.deepEqual(adminPayload, expectedPayload);
    assert.deepEqual(demotionPayload, expectedPayload);
    assert.deepEqual(Object.keys(adminPayload).sort(), ['createdAt', 'reportId', 'status']);
    assert.equal(notificationEmits.length, 1);
    assert.equal(adminEventCount, 1);
    assert.equal(demotionEventCount, 1);
    assert.equal(reporterEventCount, 0);
    assert.equal(outsiderEventCount, 0);
    assert.equal(unjoinedAdminEventCount, 0);

    const duplicateResponse = await fetch(`${origin}/api/chat/conversations/${conversation.id}/report`, {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + reporterToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: 'Duplicate report.' })
    });
    assert.equal(duplicateResponse.status, 409);
    assert.equal(notificationEmits.length, 1);

    const invalidResponse = await fetch(`${origin}/api/chat/conversations/${conversation.id}/report`, {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + reporterToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: '   ' })
    });
    assert.equal(invalidResponse.status, 400);
    assert.equal(notificationEmits.length, 1);

    const unauthorizedResponse = await fetch(`${origin}/api/chat/conversations/${conversation.id}/report`, {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + outsiderToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: 'Nonparticipant report.' })
    });
    assert.equal(unauthorizedResponse.status, 403);
    assert.equal(notificationEmits.length, 1);

    app.set('io', null);
    const noIoResponse = await fetch(`${origin}/api/chat/conversations/${conversation.id}/report`, {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + unavailableIoToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: 'Persistence should work without Socket.IO.' })
    });
    assert.equal(noIoResponse.status, 201);
    assert.equal(notificationEmits.length, 1);
    app.set('io', io);

    // Failed role changes and deletions leave the relevant sockets connected.
    const badRoleUpdate = await fetch(`${origin}/api/admin/users/${demotionTarget.id}`, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'superadmin' })
    });
    assert.equal(badRoleUpdate.status, 400);
    assert.equal(demotionSocket.connected, true);

    const ordinaryUserRoleUpdate = await fetch(`${origin}/api/admin/users/${reporter.id}`, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'user' })
    });
    const ordinaryUserRoleBody = await ordinaryUserRoleUpdate.json();
    assert.equal(ordinaryUserRoleUpdate.status, 200, JSON.stringify(ordinaryUserRoleBody));
    assert.equal(ordinaryUserRoleBody.user.role, 'user');
    assert.equal(reporterSocket.connected, true);

    const failedDelete = await fetch(`${origin}/api/admin/users/${adminUser.id}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + adminToken }
    });
    assert.equal(failedDelete.status, 400);
    assert.equal(adminSocket.connected, true);

    const demotionDisconnected = once(demotionSocket, 'disconnect', { signal: AbortSignal.timeout(5000) });
    const demotionResponse = await fetch(`${origin}/api/admin/users/${demotionTarget.id}`, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'user' })
    });
    assert.equal(demotionResponse.status, 200, await demotionResponse.text());
    await demotionDisconnected;
    assert.equal(demotionSocket.connected, false);
    assert.equal(adminSocket.connected, true);
    assert.equal(reporterSocket.connected, true);

    // A reconnect with a still-valid, stale admin claim cannot rejoin the room.
    const reconnectedDemotion = await openSocket(demotionToken);
    const demotedSubscription = await reconnectedDemotion.timeout(5000).emitWithAck('join_admin_reports', {});
    assert.equal(demotedSubscription.success, false);
    assert.equal(demotedSubscription.message, 'Unauthorized.');

    const deletionDisconnected = once(deletionSocket, 'disconnect', { signal: AbortSignal.timeout(5000) });
    const deleteResponse = await fetch(`${origin}/api/admin/users/${deletionTarget.id}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + adminToken }
    });
    assert.equal(deleteResponse.status, 200, await deleteResponse.text());
    await deletionDisconnected;
    assert.equal(deletionSocket.connected, false);
    assert.equal(unjoinedAdminSocket.connected, false);
    assert.equal(adminSocket.connected, true);
    assert.equal(reporterSocket.connected, true);
});
