'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const chatRoutes = require('../routes/chat');
const registerChatSocket = require('../sockets/chatSocket');
const User = require('../models/User');
const Booking = require('../models/Booking');
const Listing = require('../models/Listing');
const Conversation = require('../models/Conversation');
const Report = require('../models/Report');

test('chat reports persist and enforce reporter, participant, and input rules', { timeout: 30000 }, async t => {
    const dbName = 'rentflow_chat_reports_test_' + randomUUID().replaceAll('-', '');
    const previousJwtSecret = process.env.JWT_SECRET;
    const jwtSecret = randomUUID();
    process.env.JWT_SECRET = jwtSecret;

    let connected = false;
    let server;
    let io;

    t.after(async () => {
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
                if (connected && mongoose.connection.readyState === 1) {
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
    connected = true;

    // Build the unique reporter/conversation index in this isolated test database
    // so duplicate behavior is verified by MongoDB rather than a mocked model.
    await Promise.all([
        User.init(),
        Listing.init(),
        Booking.init(),
        Conversation.init(),
        Report.init()
    ]);

    const app = express();
    server = createServer(app);
    io = new Server(server);
    app.set('io', io);
    app.use(express.json());
    app.use('/api/chat', chatRoutes);
    registerChatSocket(io);

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const [reporter, otherParticipant, outsider] = await User.create(
        ['Reporter', 'Other Participant', 'Outsider'].map((name, index) => ({
            name,
            email: `report-test-${index}-${randomUUID()}@example.test`,
            passwordHash: 'unused-in-token-test'
        }))
    );
    const tokens = new Map([
        [reporter.id, jwt.sign({ userId: reporter.id }, jwtSecret)],
        [otherParticipant.id, jwt.sign({ userId: otherParticipant.id }, jwtSecret)],
        [outsider.id, jwt.sign({ userId: outsider.id }, jwtSecret)]
    ]);

    const listing = await Listing.create({
        title: 'Report test rental',
        owner: otherParticipant.id,
        city: 'Delhi',
        category: 'Equipment',
        condition: 'good',
        price: 100,
        image: '/assets/profile.png'
    });
    const booking = await Booking.create({
        listing: listing.id,
        renter: reporter.id,
        lender: otherParticipant.id,
        startDate: new Date('2030-12-04'),
        endDate: new Date('2030-12-05'),
        pricePerDay: 100,
        totalDays: 1,
        subtotal: 100,
        securityDeposit: 0,
        total: 100
    });
    const conversation = await Conversation.create({
        participants: [reporter.id, otherParticipant.id],
        booking: booking.id
    });

    async function submitReport(token, conversationId, body) {
        const headers = {};
        const options = { method: 'POST', headers };
        if (token) headers.Authorization = 'Bearer ' + token;
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }

        const response = await fetch(
            `${origin}/api/chat/conversations/${conversationId}/report`,
            options
        );
        return { status: response.status, body: await response.json() };
    }

    // Authenticated participant submission persists the trusted identities and
    // conversation booking reference in MongoDB.
    const firstResponse = await submitReport(
        tokens.get(reporter.id),
        conversation.id,
        { reason: '  Repeated abusive messages  ' }
    );
    assert.equal(firstResponse.status, 201, JSON.stringify(firstResponse.body));
    assert.equal(firstResponse.body.success, true);
    assert.equal(firstResponse.body.report.reporter, reporter.id);
    assert.equal(firstResponse.body.report.conversation, conversation.id);
    assert.equal(firstResponse.body.report.booking, booking.id);
    assert.equal(firstResponse.body.report.reason, 'Repeated abusive messages');
    assert.equal(firstResponse.body.report.status, 'open');

    const persistedReport = await Report.findById(firstResponse.body.report._id);
    assert.ok(persistedReport, 'expected report to exist in MongoDB');
    assert.equal(String(persistedReport.reporter), reporter.id);
    assert.equal(String(persistedReport.conversation), conversation.id);
    assert.equal(String(persistedReport.booking), booking.id);
    assert.equal(persistedReport.reason, 'Repeated abusive messages');
    assert.equal(persistedReport.status, 'open');
    assert.ok(persistedReport.createdAt instanceof Date);

    // The second request reaches the real unique MongoDB index.
    const duplicateResponse = await submitReport(
        tokens.get(reporter.id),
        conversation.id,
        { reason: 'A second report from the same participant' }
    );
    assert.equal(duplicateResponse.status, 409, JSON.stringify(duplicateResponse.body));
    assert.match(duplicateResponse.body.message, /already reported/i);
    assert.equal(await Report.countDocuments({ conversation: conversation.id }), 1);

    // A different participant may submit an independent report on that conversation.
    const otherResponse = await submitReport(
        tokens.get(otherParticipant.id),
        conversation.id,
        { reason: 'Independent report from the other participant' }
    );
    assert.equal(otherResponse.status, 201, JSON.stringify(otherResponse.body));
    assert.equal(otherResponse.body.report.reporter, otherParticipant.id);
    assert.equal(await Report.countDocuments({ conversation: conversation.id }), 2);

    // A user outside the conversation cannot report it.
    const outsiderResponse = await submitReport(
        tokens.get(outsider.id),
        conversation.id,
        { reason: 'I am not part of this chat' }
    );
    assert.equal(outsiderResponse.status, 403);

    // Conversation identifier validation and missing-conversation handling.
    const invalidIdResponse = await submitReport(
        tokens.get(reporter.id),
        'not-an-object-id',
        { reason: 'Invalid conversation test' }
    );
    assert.equal(invalidIdResponse.status, 400);

    const missingConversationResponse = await submitReport(
        tokens.get(reporter.id),
        new mongoose.Types.ObjectId().toString(),
        { reason: 'Missing conversation test' }
    );
    assert.equal(missingConversationResponse.status, 404);

    // Missing, blank, whitespace-only, and oversized reasons are rejected.
    const missingReasonResponse = await submitReport(tokens.get(reporter.id), conversation.id);
    assert.equal(missingReasonResponse.status, 400);

    const blankReasonResponse = await submitReport(
        tokens.get(reporter.id),
        conversation.id,
        { reason: '' }
    );
    assert.equal(blankReasonResponse.status, 400);

    const whitespaceReasonResponse = await submitReport(
        tokens.get(reporter.id),
        conversation.id,
        { reason: '   \t  ' }
    );
    assert.equal(whitespaceReasonResponse.status, 400);

    const longReasonResponse = await submitReport(
        tokens.get(reporter.id),
        conversation.id,
        { reason: 'x'.repeat(1001) }
    );
    assert.equal(longReasonResponse.status, 400);

    // Chat authentication middleware rejects requests without a bearer token.
    const unauthenticatedResponse = await submitReport(null, conversation.id, {
        reason: 'Unauthenticated submission test'
    });
    assert.equal(unauthenticatedResponse.status, 401);

    // Rejected requests must not create additional reports.
    assert.equal(await Report.countDocuments({ conversation: conversation.id }), 2);
});
