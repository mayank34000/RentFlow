'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const adminRoutes = require('../routes/admin');
const User = require('../models/User');
const Listing = require('../models/Listing');
const Booking = require('../models/Booking');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Report = require('../models/Report');

test('admin chat reports APIs enforce access, return safe report context, and resolve atomically', { timeout: 60000 }, async t => {
    const dbName = 'rentflow_admin_reports_test_' + randomUUID().replaceAll('-', '');
    const previousJwtSecret = process.env.JWT_SECRET;
    const jwtSecret = randomUUID();
    process.env.JWT_SECRET = jwtSecret;

    let connected = false;
    let server;
    t.after(async () => {
        try {
            if (server?.listening) {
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
        serverSelectionTimeoutMS: 5000,
    });
    connected = true;

    await Promise.all([
        User.init(),
        Listing.init(),
        Booking.init(),
        Conversation.init(),
        Message.init(),
        Report.init(),
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/admin', adminRoutes);
    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const secretMarker = randomUUID();
    const [adminUser, userOne, userTwo, outsider, demotedAdmin, deletedAdmin] = await User.create([
        { name: 'Reports Admin', email: `admin-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}`, role: 'admin', phone: `phone-${secretMarker}`, address: `address-${secretMarker}`, razorpayPaymentId: `payment-${secretMarker}` },
        { name: 'Report User One', email: `user-one-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}`, phone: `phone-${secretMarker}`, address: `address-${secretMarker}`, razorpayPaymentId: `payment-${secretMarker}` },
        { name: 'Report User Two', email: `user-two-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}`, phone: `phone-${secretMarker}`, address: `address-${secretMarker}`, razorpayPaymentId: `payment-${secretMarker}` },
        { name: 'Report Outsider', email: `outsider-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}` },
        { name: 'Admin To Demote', email: `demoted-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}`, role: 'admin' },
        { name: 'Admin To Delete', email: `deleted-admin-${randomUUID()}@example.test`, passwordHash: `hash-${secretMarker}`, role: 'admin' },
    ]);

    const tokenFor = user => jwt.sign({ userId: user.id, role: user.role }, jwtSecret);
    const adminToken = tokenFor(adminUser);
    const userToken = tokenFor(userOne);
    const demotedAdminToken = tokenFor(demotedAdmin);
    const deletedAdminToken = tokenFor(deletedAdmin);

    async function request(path, { token = adminToken, method = 'GET', body } = {}) {
        const headers = {};
        if (token) headers.Authorization = 'Bearer ' + token;
        const options = { method, headers };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }
        const response = await fetch(origin + path, options);
        return { status: response.status, body: await response.json() };
    }

    async function makeBooking(title) {
        const listing = await Listing.create({
            title,
            owner: userTwo.id,
            city: 'Delhi',
            category: 'Equipment',
            condition: 'good',
            price: 100,
            image: '/assets/report-test.png',
            description: `listing-${secretMarker}`,
        });
        const booking = await Booking.create({
            listing: listing.id,
            renter: userOne.id,
            lender: userTwo.id,
            startDate: new Date('2030-12-04T00:00:00.000Z'),
            endDate: new Date('2030-12-05T00:00:00.000Z'),
            pricePerDay: 100,
            totalDays: 1,
            subtotal: 100,
            securityDeposit: 0,
            total: 100,
            razorpayOrderId: `order-${secretMarker}`,
            razorpayPaymentId: `payment-${secretMarker}`,
            paymentReceiptSnapshot: { marker: `receipt-${secretMarker}` },
            paymentReceiptMessage: { marker: `receipt-message-${secretMarker}` },
        });
        return { listing, booking };
    }

    const { listing, booking } = await makeBooking('Admin report test listing');
    const conversation = await Conversation.create({
        participants: [userOne.id, userTwo.id],
        booking: booking.id,
    });
    const secondRental = await makeBooking('Second admin report listing');
    const secondConversation = await Conversation.create({
        participants: [userOne.id, userTwo.id],
        booking: secondRental.booking.id,
    });

    const messageDates = Array.from({ length: 55 }, (_, index) => new Date(Date.UTC(2031, 0, 1, 0, index)));
    await Message.insertMany(messageDates.map((createdAt, index) => ({
        conversation: conversation.id,
        sender: index % 2 ? userTwo.id : userOne.id,
        text: `Review message ${index}`,
        createdAt,
        updatedAt: createdAt,
        readAt: createdAt,
    })));

    async function makeReport({ reporter, conversationId, bookingId, status, reviewedBy, createdAt }) {
        const report = await Report.create({
            reporter,
            conversation: conversationId,
            booking: bookingId,
            reason: `Report reason ${createdAt.toISOString()}`,
            status,
            reviewedBy: reviewedBy || null,
            resolvedAt: status === 'resolved' ? createdAt : null,
        });
        await Report.collection.updateOne({ _id: report._id }, { $set: { createdAt } });
        return report;
    }

    const reports = {};
    reports.openOld = await makeReport({
        reporter: userOne.id, conversationId: conversation.id, bookingId: booking.id,
        status: 'open', createdAt: new Date('2031-02-01T00:00:00.000Z'),
    });
    reports.resolved = await makeReport({
        reporter: userTwo.id, conversationId: conversation.id, bookingId: booking.id,
        status: 'resolved', reviewedBy: adminUser.id, createdAt: new Date('2031-02-02T00:00:00.000Z'),
    });
    reports.openNew = await makeReport({
        reporter: userOne.id, conversationId: secondConversation.id, bookingId: secondRental.booking.id,
        status: 'open', createdAt: new Date('2031-02-03T00:00:00.000Z'),
    });
    reports.concurrent = await makeReport({
        reporter: userTwo.id, conversationId: secondConversation.id, bookingId: secondRental.booking.id,
        status: 'open', createdAt: new Date('2031-02-04T00:00:00.000Z'),
    });

    // These dangling references exercise deleted related-document handling.
    reports.missingLinks = await makeReport({
        reporter: new mongoose.Types.ObjectId(),
        conversationId: new mongoose.Types.ObjectId(),
        bookingId: new mongoose.Types.ObjectId(),
        status: 'resolved',
        reviewedBy: new mongoose.Types.ObjectId(),
        createdAt: new Date('2031-02-05T00:00:00.000Z'),
    });

    const deletedReporter = await User.create({
        name: 'Deleted participant', email: `deleted-${randomUUID()}@example.test`, passwordHash: 'deleted-hash',
    });
    const survivingParticipant = await User.create({
        name: 'Surviving participant', email: `survivor-${randomUUID()}@example.test`, passwordHash: 'survivor-hash',
    });
    const { listing: deletedListing, booking: deletedListingBooking } = await makeBooking('Listing to delete');
    const deletedParticipantConversation = await Conversation.create({
        participants: [deletedReporter.id, survivingParticipant.id],
        booking: deletedListingBooking.id,
    });
    await Message.create({
        conversation: deletedParticipantConversation.id,
        sender: deletedReporter.id,
        text: 'Message from the participant that will be deleted',
    });
    reports.deletedParticipant = await makeReport({
        reporter: deletedReporter.id,
        conversationId: deletedParticipantConversation.id,
        bookingId: deletedListingBooking.id,
        status: 'open',
        createdAt: new Date('2031-02-06T00:00:00.000Z'),
    });
    await User.deleteOne({ _id: deletedReporter.id });
    await Listing.deleteOne({ _id: deletedListing.id });

    // Authorization is checked on each endpoint before handler logic runs.
    const protectedCalls = [
        ['/api/admin/reports', 'GET'],
        ['/api/admin/reports/' + reports.openOld.id, 'GET'],
        ['/api/admin/reports/' + reports.openOld.id + '/resolve', 'PATCH'],
    ];
    for (const [path, method] of protectedCalls) {
        assert.equal((await request(path, { token: null, method })).status, 401, `missing token: ${method} ${path}`);
        assert.equal((await request(path, { token: 'not-a-valid-jwt', method })).status, 401, `invalid token: ${method} ${path}`);
        assert.equal((await request(path, { token: userToken, method })).status, 403, `non-admin: ${method} ${path}`);
    }

    const defaultList = await request('/api/admin/reports');
    assert.equal(defaultList.status, 200, JSON.stringify(defaultList.body));
    assert.equal(defaultList.body.success, true);
    assert.equal(defaultList.body.pagination.page, 1);
    assert.equal(defaultList.body.pagination.limit, 20);
    assert.equal(defaultList.body.pagination.total, await Report.countDocuments());
    assert.equal(defaultList.body.reports.length, await Report.countDocuments());
    const expectedNewestFirst = await Report.find().sort({ createdAt: -1 }).select('_id').lean();
    assert.deepEqual(defaultList.body.reports.map(report => report._id), expectedNewestFirst.map(report => String(report._id)));
    for (const report of defaultList.body.reports) {
        if (report.reporter) {
            assert.deepEqual(Object.keys(report.reporter).sort(), ['_id', 'email', 'name']);
        }
    }

    const openList = await request('/api/admin/reports?status=open');
    const resolvedList = await request('/api/admin/reports?status=resolved');
    const allCounts = await Report.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const expectedCounts = Object.fromEntries(allCounts.map(row => [row._id, row.count]));
    for (const [result, status] of [[openList, 'open'], [resolvedList, 'resolved']]) {
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.ok(result.body.reports.every(report => report.status === status));
        assert.equal(result.body.pagination.total, expectedCounts[status]);
        assert.deepEqual(result.body.counts, { open: expectedCounts.open, resolved: expectedCounts.resolved });
    }
    assert.equal((await request('/api/admin/reports?status=closed')).status, 400);

    const firstPage = await request('/api/admin/reports?page=1&limit=2');
    const secondPage = await request('/api/admin/reports?page=2&limit=2');
    assert.equal(firstPage.status, 200);
    assert.equal(secondPage.status, 200);
    assert.deepEqual(firstPage.body.reports.map(report => report._id), expectedNewestFirst.slice(0, 2).map(row => String(row._id)));
    assert.deepEqual(secondPage.body.reports.map(report => report._id), expectedNewestFirst.slice(2, 4).map(row => String(row._id)));
    assert.equal(firstPage.body.pagination.totalPages, Math.ceil(expectedNewestFirst.length / 2));

    for (const page of ['0', '-1', '1.5', 'not-a-number', '9007199254740992']) {
        assert.equal((await request('/api/admin/reports?page=' + encodeURIComponent(page))).status, 400, `page=${page}`);
    }
    for (const limit of ['0', '-1', '1.5', '101', 'not-a-number']) {
        assert.equal((await request('/api/admin/reports?limit=' + encodeURIComponent(limit))).status, 400, `limit=${limit}`);
    }
    const maxLimit = await request('/api/admin/reports?limit=100');
    assert.equal(maxLimit.status, 200);
    assert.equal(maxLimit.body.pagination.limit, 100);
    const unsafeOffset = await request('/api/admin/reports?page=9007199254740991&limit=100');
    assert.equal(unsafeOffset.status, 400);

    // A valid admin can access the list, detail, and resolution APIs.
    assert.equal(defaultList.status, 200);
    const detail = await request('/api/admin/reports/' + reports.resolved.id);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.success, true);
    assert.equal(detail.body.report._id, reports.resolved.id);
    assert.deepEqual(Object.keys(detail.body.report.reporter).sort(), ['_id', 'email', 'name']);
    assert.deepEqual(Object.keys(detail.body.report.reviewedBy).sort(), ['_id', 'email', 'name']);
    assert.deepEqual(detail.body.conversation.participants.map(person => Object.keys(person).sort()), [
        ['_id', 'email', 'name'], ['_id', 'email', 'name'],
    ]);
    assert.equal(detail.body.conversation.messages.length, 50);
    assert.deepEqual(detail.body.conversation.messages.map(message => message.text),
        Array.from({ length: 50 }, (_, index) => `Review message ${index + 5}`));
    assert.ok(detail.body.conversation.messages.every(message => message.sender && message.createdAt && !('readAt' in message)));
    assert.deepEqual(Object.keys(detail.body.booking).sort(), ['_id', 'endDate', 'listing', 'startDate', 'status']);
    assert.deepEqual(Object.keys(detail.body.booking.listing).sort(), ['_id', 'category', 'title']);
    assert.equal(detail.body.booking._id, booking.id);
    assert.equal(detail.body.booking.listing._id, listing.id);
    assert.equal(detail.body.booking.listing.title, listing.title);
    assert.equal(detail.body.booking.startDate, booking.startDate.toISOString());
    assert.equal(detail.body.booking.endDate, booking.endDate.toISOString());
    const detailJson = JSON.stringify(detail.body);
    for (const marker of [`hash-${secretMarker}`, `phone-${secretMarker}`, `address-${secretMarker}`, `payment-${secretMarker}`, `order-${secretMarker}`, `receipt-${secretMarker}`, `receipt-message-${secretMarker}`, `listing-${secretMarker}`]) {
        assert.equal(detailJson.includes(marker), false, `sensitive marker leaked: ${marker}`);
    }
    for (const report of defaultList.body.reports) {
        const serializedReporter = JSON.stringify(report.reporter);
        assert.equal(serializedReporter.includes('passwordHash'), false);
        assert.equal(serializedReporter.includes('phone'), false);
        assert.equal(serializedReporter.includes('address'), false);
    }

    const missingLinks = await request('/api/admin/reports/' + reports.missingLinks.id);
    assert.equal(missingLinks.status, 200, JSON.stringify(missingLinks.body));
    assert.equal(missingLinks.body.report.reporter, null);
    assert.equal(missingLinks.body.report.reviewedBy, null);
    assert.equal(missingLinks.body.conversation, null);
    assert.equal(missingLinks.body.booking, null);

    const deletedRelated = await request('/api/admin/reports/' + reports.deletedParticipant.id);
    assert.equal(deletedRelated.status, 200, JSON.stringify(deletedRelated.body));
    assert.equal(deletedRelated.body.report.reporter, null);
    assert.equal(deletedRelated.body.conversation.participants.length, 1);
    assert.equal(deletedRelated.body.conversation.participants[0].name, 'Surviving participant');
    assert.equal(deletedRelated.body.conversation.messages[0].sender, null);
    assert.equal(deletedRelated.body.booking._id, deletedListingBooking.id);
    assert.equal(deletedRelated.body.booking.listing, null);

    assert.equal((await request('/api/admin/reports/not-an-object-id')).status, 400);
    assert.equal((await request('/api/admin/reports/' + new mongoose.Types.ObjectId())).status, 404);

    const openBeforeResolve = await Report.findById(reports.openOld.id).lean();
    const suppliedResolvedAt = '2000-01-01T00:00:00.000Z';
    const beforeResolve = Date.now();
    const resolved = await request('/api/admin/reports/' + reports.openOld.id + '/resolve', {
        method: 'PATCH',
        body: {
            reviewedBy: outsider.id,
            resolvedAt: suppliedResolvedAt,
            status: 'open',
        },
    });
    const afterResolve = Date.now();
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.success, true);
    assert.equal(resolved.body.report.status, 'resolved');
    assert.equal(resolved.body.report.reviewedBy._id, adminUser.id);
    assert.ok(Date.parse(resolved.body.report.resolvedAt) >= beforeResolve);
    assert.ok(Date.parse(resolved.body.report.resolvedAt) <= afterResolve);
    assert.notEqual(resolved.body.report.resolvedAt, suppliedResolvedAt);
    const storedResolved = await Report.findById(reports.openOld.id).lean();
    assert.equal(String(storedResolved.reviewedBy), adminUser.id);
    assert.equal(storedResolved.status, 'resolved');
    assert.ok(storedResolved.resolvedAt instanceof Date);
    assert.notEqual(storedResolved.resolvedAt.toISOString(), suppliedResolvedAt);
    assert.equal(openBeforeResolve.status, 'open');

    const alreadyResolved = await request('/api/admin/reports/' + reports.resolved.id + '/resolve', { method: 'PATCH' });
    assert.equal(alreadyResolved.status, 409);
    assert.equal((await request('/api/admin/reports/' + new mongoose.Types.ObjectId() + '/resolve', { method: 'PATCH' })).status, 404);
    assert.equal((await request('/api/admin/reports/not-an-object-id/resolve', { method: 'PATCH' })).status, 400);

    const bookingBefore = await Booking.findById(booking.id).lean();
    const disputeFieldsBefore = { disputeReason: bookingBefore.disputeReason, disputedAt: bookingBefore.disputedAt, status: bookingBefore.status };
    const concurrentResults = await Promise.all([
        request('/api/admin/reports/' + reports.concurrent.id + '/resolve', { method: 'PATCH', body: { status: 'open' } }),
        request('/api/admin/reports/' + reports.concurrent.id + '/resolve', { method: 'PATCH', body: { status: 'open' } }),
    ]);
    assert.deepEqual(concurrentResults.map(result => result.status).sort(), [200, 409]);
    const concurrentStored = await Report.findById(reports.concurrent.id).lean();
    assert.equal(concurrentStored.status, 'resolved');
    assert.equal(String(concurrentStored.reviewedBy), adminUser.id);
    assert.ok(concurrentStored.resolvedAt instanceof Date);
    const bookingAfter = await Booking.findById(booking.id).lean();
    assert.deepEqual(
        { disputeReason: bookingAfter.disputeReason, disputedAt: bookingAfter.disputedAt, status: bookingAfter.status },
        disputeFieldsBefore
    );

    // Old admin tokens must stop working immediately after the account loses
    // admin access or is deleted. Check every report endpoint for both cases.
    const demotion = await request('/api/admin/users/' + demotedAdmin.id, {
        method: 'PATCH',
        body: { role: 'user' },
    });
    assert.equal(demotion.status, 200, JSON.stringify(demotion.body));
    assert.equal(demotion.body.user.role, 'user');

    for (const [path, method] of protectedCalls) {
        const denied = await request(path, { token: demotedAdminToken, method });
        assert.equal(denied.status, 403, `demoted admin: ${method} ${path}`);
        assert.equal(denied.body.message, 'Access denied. Admins only.');
    }
    assert.equal((await Report.findById(reports.openNew.id)).status, 'open');

    const deletion = await request('/api/admin/users/' + deletedAdmin.id, { method: 'DELETE' });
    assert.equal(deletion.status, 200, JSON.stringify(deletion.body));

    for (const [path, method] of protectedCalls) {
        const denied = await request(path, { token: deletedAdminToken, method });
        assert.equal(denied.status, 401, `deleted admin: ${method} ${path}`);
        assert.equal(denied.body.message, 'Authentication required.');
    }
    assert.equal((await Report.findById(reports.openNew.id)).status, 'open');
});
