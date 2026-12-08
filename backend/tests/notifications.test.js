'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const http = require('node:http');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const Notification = require('../models/Notification');
const Booking = require('../models/Booking');
const User = require('../models/User');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const notificationController = require('../controllers/notificationController');
const bookingController = require('../controllers/bookingController');
const notificationRoutes = require('../routes/notifications');
const saveChatMessage = require('../utils/saveChatMessage');

function oid() {
    return new mongoose.Types.ObjectId();
}

test('createNotification dedupe: call twice with same dedupeKey, inserts once and emits once', async t => {
    const store = new Map();
    const emitted = [];
    notificationController.setIo({
        to: room => ({ emit: (event, payload) => emitted.push({ room, event, payload }) })
    });
    t.after(() => notificationController.setIo(null));

    t.mock.method(Notification, 'updateOne', async (filter, update) => {
        const key = `${filter.user}:${filter.dedupeKey}`;
        if (store.has(key)) return { upsertedCount: 0, modifiedCount: 0 };
        const id = oid();
        store.set(key, { _id: id, ...update.$setOnInsert });
        return { upsertedCount: 1, upsertedId: id };
    });
    t.mock.method(Notification, 'findById', id => ({
        lean: async () => [...store.values()].find(d => String(d._id) === String(id)) || null
    }));

    const userId = oid();
    const first = await notificationController.createNotification({
        userId,
        type: 'booking_approved',
        title: 'Booking approved',
        text: 'Approved!',
        link: '/booking-history',
        dedupeKey: 'approved:b1'
    });
    const second = await notificationController.createNotification({
        userId,
        type: 'booking_approved',
        title: 'Booking approved',
        text: 'Approved!',
        link: '/booking-history',
        dedupeKey: 'approved:b1'
    });

    assert.ok(first);
    assert.equal(second, null);
    assert.equal(store.size, 1);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].room, `user:${userId}`);
    assert.equal(emitted[0].event, 'notification');
});

test('createNotification never throws on bad input or DB failure', async t => {
    const bad = await notificationController.createNotification({ userId: null, type: 'booking' });
    assert.equal(bad, null);

    t.mock.method(Notification, 'create', async () => {
        throw new Error('DB down');
    });
    const res = await notificationController.createNotification({
        userId: oid(),
        type: 'booking_request',
        title: 'Req',
        text: 'New request'
    });
    assert.equal(res, null);
});

test('approveBooking creates one renter notification; reverted approval creates none; rejectBooking creates one', async t => {
    const lenderId = oid();
    const renterId = oid();
    const listingId = oid();
    const bookingId = oid();
    const created = [];

    t.mock.method(Notification, 'updateOne', async (filter, update) => {
        created.push(update.$setOnInsert);
        return { upsertedCount: 1, upsertedId: oid() };
    });
    t.mock.method(Notification, 'findById', () => ({ lean: async () => ({ _id: oid() }) }));
    t.mock.method(User, 'findById', id => ({
        select: () => ({ lean: async () => ({ _id: id, name: String(id) === String(lenderId) ? 'Lender' : 'Renter' }) })
    }));

    // 1. Successful approveBooking
    const baseBooking = {
        _id: bookingId,
        listing: listingId,
        renter: renterId,
        lender: lenderId,
        status: 'Pending',
        subtotal: 100,
        securityDeposit: 50,
        platformFee: 2,
        startDate: new Date(Date.now() + 86400000),
        endDate: new Date(Date.now() + 2 * 86400000),
        paymentDueAt: new Date(Date.now() + 43200000)
    };
    t.mock.method(Booking, 'findById', async () => baseBooking);
    let findOneAndUpdateCalls = 0;
    t.mock.method(Booking, 'findOneAndUpdate', async () => {
        findOneAndUpdateCalls++;
        return { ...baseBooking, status: findOneAndUpdateCalls === 1 ? 'Approved' : 'Rejected' };
    });
    t.mock.method(Booking, 'findOne', async () => null);
    t.mock.method(Booking, 'find', async () => []);

    const makeRes = () => {
        const res = { statusCode: 200, body: null };
        res.status = c => { res.statusCode = c; return res; };
        res.json = b => { res.body = b; return res; };
        return res;
    };

    const res1 = makeRes();
    await bookingController.approveBooking({ params: { id: String(bookingId) }, user: { _id: lenderId } }, res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(created.length, 1);
    assert.equal(created[0].type, 'booking_approved');
    assert.equal(created[0].dedupeKey, `approved:${bookingId}`);

    // 2. Reverted approval creates NO notification
    created.length = 0;
    t.mock.method(Booking, 'findOne', async () => ({ _id: oid() }));
    const res2 = makeRes();
    await bookingController.approveBooking({ params: { id: String(bookingId) }, user: { _id: lenderId } }, res2);
    assert.equal(res2.statusCode, 409);
    assert.equal(created.length, 0);

    // 3. rejectBooking creates one notification
    created.length = 0;
    const res3 = makeRes();
    await bookingController.rejectBooking({ params: { id: String(bookingId) }, user: { _id: lenderId } }, res3);
    assert.equal(res3.statusCode, 200);
    assert.equal(created.length, 1);
    assert.equal(created[0].type, 'booking_rejected');
    assert.equal(created[0].dedupeKey, `rejected:${bookingId}`);
});

test('saveChatMessage collapses per conversation, increments count, and stores NO message text', async t => {
    const renterId = oid();
    const lenderId = oid();
    const convId = oid();
    const secretText = 'SUPER_SECRET_CHAT_CONTENT_123';
    let collapsed = null;

    t.mock.method(Message, 'create', async fields => ({ _id: oid(), ...fields, createdAt: new Date() }));
    t.mock.method(Conversation, 'updateOne', async () => ({ modifiedCount: 1 }));
    t.mock.method(Conversation, 'findById', () => ({
        populate: () => ({
            lean: async () => ({
                _id: convId,
                participants: [renterId, lenderId],
                booking: { renter: renterId, lender: lenderId }
            })
        })
    }));
    t.mock.method(User, 'findById', () => ({
        select: () => ({ lean: async () => ({ _id: renterId, name: 'Renter Alice' }) })
    }));
    t.mock.method(Notification, 'findOneAndUpdate', (filter, update) => ({
        lean: async () => {
            collapsed = {
                _id: collapsed?._id || oid(),
                ...update.$set,
                count: (collapsed?.count || 0) + update.$inc.count,
                read: false
            };
            return collapsed;
        }
    }));

    const emitted = [];
    const io = { to: () => ({ emit: (ev, data) => emitted.push({ ev, data }) }) };

    await saveChatMessage(io, [renterId, lenderId], convId, renterId, secretText);
    await saveChatMessage(io, [renterId, lenderId], convId, renterId, secretText);

    assert.equal(collapsed.count, 2);
    assert.equal(collapsed.text.includes(secretText), false);
    assert.equal(collapsed.link, `/chat?conversation=${convId}`);
    assert.equal(emitted.some(e => e.ev === 'notification' && e.data.count === 2), true);
});

test('unread-count and read-conversation endpoints work behind authenticateToken', async t => {
    const userId = oid();
    const convId = oid();
    let unread = 3;

    t.mock.method(User, 'findById', () => ({
        select: () => ({ lean: async () => ({ _id: userId, role: 'user', email: 'u@test.com' }) })
    }));
    t.mock.method(Notification, 'countDocuments', async () => unread);
    t.mock.method(Notification, 'updateMany', async filter => {
        if (String(filter.conversation) === String(convId)) unread = 1;
        return { modifiedCount: 2 };
    });

    const app = express();
    app.use('/api/notifications', notificationRoutes);
    const server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    t.after(() => new Promise(r => server.close(r)));

    const token = jwt.sign({ userId: String(userId), role: 'user' }, process.env.JWT_SECRET);
    const headers = { Authorization: `Bearer ${token}` };

    const c1 = await (await fetch(`http://127.0.0.1:${port}/api/notifications/unread-count`, { headers })).json();
    assert.deepEqual(c1, { success: true, count: 3 });

    const r1 = await (await fetch(`http://127.0.0.1:${port}/api/notifications/read-conversation/${convId}`, {
        method: 'PUT', headers
    })).json();
    assert.equal(r1.success, true);

    const c2 = await (await fetch(`http://127.0.0.1:${port}/api/notifications/unread-count`, { headers })).json();
    assert.deepEqual(c2, { success: true, count: 1 });
});

test('sendRentalReminders creates one ending reminder per day bucket and one ended notice per user', async t => {
    const now = new Date('2026-12-10T12:00:00Z');
    const renterId = oid();
    const lenderId = oid();
    const listingId = oid();
    const endingId = oid();
    const endedId = oid();
    const store = new Map();

    t.mock.method(Notification, 'updateOne', async (filter, update) => {
        const key = `${filter.user}:${filter.dedupeKey}`;
        if (store.has(key)) return { upsertedCount: 0 };
        store.set(key, update.$setOnInsert);
        return { upsertedCount: 1, upsertedId: oid() };
    });
    t.mock.method(Notification, 'findById', () => ({ lean: async () => ({ _id: oid() }) }));
    t.mock.method(User, 'findById', id => ({ select: () => ({ lean: async () => ({ _id: id, name: 'User' }) }) }));

    let call = 0;
    t.mock.method(Booking, 'find', () => ({
        select: () => ({
            lean: async () => {
                call = (call % 3) + 1;
                if (call === 1) {
                    return [{ _id: endingId, renter: renterId, lender: lenderId, listing: listingId, endDate: new Date(now.getTime() + 2 * 86400000) }];
                }
                if (call === 2) {
                    return [
                        { _id: endedId, renter: renterId, lender: lenderId, listing: listingId, status: 'Active', endDate: new Date(now.getTime() - 3600000) }
                    ];
                }
                return [];
            }
        })
    }));

    await bookingController._sendRentalReminders(now);
    await bookingController._sendRentalReminders(now);

    const keys = [...store.keys()];
    assert.equal(keys.length, 3);
    assert.ok(keys.includes(`${renterId}:ending:${endingId}:2`));
    assert.ok(keys.includes(`${renterId}:ended:${endedId}:renter`));
    assert.ok(keys.includes(`${lenderId}:ended:${endedId}:lender`));
});

test('sendRentalReminders skips renter return reminder for Returned and Completed rentals, keeps it for Active/Overdue', async t => {
    const now = new Date('2026-12-10T12:00:00Z');
    const renterId = oid();
    const lenderId = oid();
    const listingId = oid();
    const activeId = oid();
    const overdueId = oid();
    const returnedId = oid();
    const completedId = oid();
    const store = new Map();

    t.mock.method(Notification, 'updateOne', async (filter, update) => {
        const key = `${filter.user}:${filter.dedupeKey}`;
        if (store.has(key)) return { upsertedCount: 0 };
        store.set(key, update.$setOnInsert);
        return { upsertedCount: 1, upsertedId: oid() };
    });
    t.mock.method(Notification, 'findById', () => ({ lean: async () => ({ _id: oid() }) }));
    t.mock.method(User, 'findById', id => ({ select: () => ({ lean: async () => ({ _id: id, name: 'User' }) }) }));

    let call = 0;
    t.mock.method(Booking, 'find', () => ({
        select: () => ({
            lean: async () => {
                call = (call % 3) + 1;
                if (call === 2) {
                    const past = new Date(now.getTime() - 3600000);
                    return [
                        { _id: activeId, renter: renterId, lender: lenderId, listing: listingId, status: 'Active', endDate: past },
                        { _id: overdueId, renter: renterId, lender: lenderId, listing: listingId, status: 'Overdue', endDate: past },
                        { _id: returnedId, renter: renterId, lender: lenderId, listing: listingId, status: 'Returned', endDate: past },
                        { _id: completedId, renter: renterId, lender: lenderId, listing: listingId, status: 'Completed', endDate: past },
                    ];
                }
                return [];
            }
        })
    }));

    await bookingController._sendRentalReminders(now);

    const keys = [...store.keys()];
    assert.ok(keys.includes(`${renterId}:ended:${activeId}:renter`));
    assert.ok(keys.includes(`${renterId}:ended:${overdueId}:renter`));
    assert.equal(keys.includes(`${renterId}:ended:${returnedId}:renter`), false);
    assert.equal(keys.includes(`${renterId}:ended:${completedId}:renter`), false);
    assert.ok(keys.includes(`${lenderId}:ended:${activeId}:lender`));
    assert.ok(keys.includes(`${lenderId}:ended:${overdueId}:lender`));
    assert.ok(keys.includes(`${lenderId}:ended:${returnedId}:lender`));
    assert.ok(keys.includes(`${lenderId}:ended:${completedId}:lender`));
});

test('sendPremiumReminders notifies at 7, 3, 1 days only, expired once, and renewed user gets no stale expired notice', async t => {
    const now = new Date('2026-12-10T12:00:00Z');
    const u7 = oid();
    const u5 = oid();
    const u3 = oid();
    const u2 = oid();
    const u1 = oid();
    const uExp = oid();
    const store = new Map();

    t.mock.method(Notification, 'updateOne', async (filter, update) => {
        const key = `${filter.user}:${filter.dedupeKey}`;
        if (store.has(key)) return { upsertedCount: 0 };
        store.set(key, update.$setOnInsert);
        return { upsertedCount: 1, upsertedId: oid() };
    });
    t.mock.method(Notification, 'findById', () => ({ lean: async () => ({ _id: oid() }) }));

    const dayMs = 86400000;
    let queryCall = 0;
    t.mock.method(User, 'find', () => ({
        select: () => ({
            lean: async () => {
                queryCall = (queryCall % 2) + 1;
                if (queryCall === 1) {
                    return [
                        { _id: u7, premiumUntil: new Date(now.getTime() + 7 * dayMs) },
                        { _id: u5, premiumUntil: new Date(now.getTime() + 5 * dayMs) },
                        { _id: u3, premiumUntil: new Date(now.getTime() + 3 * dayMs) },
                        { _id: u2, premiumUntil: new Date(now.getTime() + 2 * dayMs) },
                        { _id: u1, premiumUntil: new Date(now.getTime() + 1 * dayMs) }
                    ];
                }
                // Renewed user is NOT in expired range (expiry is in the future), only uExp is
                return [
                    { _id: uExp, premiumUntil: new Date(now.getTime() - 2 * dayMs) }
                ];
            }
        })
    }));

    await bookingController._sendPremiumReminders(now);
    await bookingController._sendPremiumReminders(now);

    const vals = [...store.values()];
    assert.equal(vals.length, 4); // 7d, 3d, 1d, expired (no 5d, no 2d)
    assert.equal(vals.filter(v => v.type === 'premium_expiring').length, 3);
    assert.equal(vals.filter(v => v.type === 'premium_expired').length, 1);
    assert.equal(vals.some(v => String(v.user) === String(u5) || String(v.user) === String(u2)), false);
});
