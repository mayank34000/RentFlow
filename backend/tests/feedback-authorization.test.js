'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const feedbackRoutes = require('../routes/feedback');
const User = require('../models/User');
const Feedback = require('../models/Feedback');
const errorHandler = require('../middleware/errorHandler');

test('feedback mutations allow owners and current admins, rejecting stale admin tokens', { timeout: 60000 }, async t => {
    const dbName = 'rentflow_feedback_auth_test_' + randomUUID().replaceAll('-', '');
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
    await Promise.all([User.init(), Feedback.init()]);

    const app = express();
    app.use(express.json());
    app.use('/api/feedback', feedbackRoutes);
    app.use(errorHandler);
    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const [owner, otherUser, adminUser, demotedAdmin, deletedAdmin] = await User.create([
        { name: 'Feedback Owner', email: `owner-${randomUUID()}@example.test`, passwordHash: 'owner-hash' },
        { name: 'Feedback Other', email: `other-${randomUUID()}@example.test`, passwordHash: 'other-hash' },
        { name: 'Feedback Admin', email: `admin-${randomUUID()}@example.test`, passwordHash: 'admin-hash', role: 'admin' },
        { name: 'Feedback Demoted Admin', email: `demoted-${randomUUID()}@example.test`, passwordHash: 'demoted-hash', role: 'admin' },
        { name: 'Feedback Deleted Admin', email: `deleted-${randomUUID()}@example.test`, passwordHash: 'deleted-hash', role: 'admin' },
    ]);

    const tokenFor = user => jwt.sign({ userId: user.id, role: user.role }, jwtSecret);
    const tokens = {
        owner: tokenFor(owner),
        admin: tokenFor(adminUser),
        demotedAdmin: tokenFor(demotedAdmin),
        deletedAdmin: tokenFor(deletedAdmin),
    };

    async function request(path, { token, method = 'GET', body } = {}) {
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

    const [ownerFeedback, adminUpdateFeedback, adminDeleteFeedback, deletedAdminOwnFeedback] = await Feedback.create([
        { user: owner.id, rating: 3, comment: 'Owner feedback' },
        { user: otherUser.id, rating: 2, comment: 'Admin can update this' },
        { user: otherUser.id, rating: 1, comment: 'Admin can delete this' },
        { user: deletedAdmin.id, rating: 4, comment: 'Deleted admin owner feedback' },
    ]);

    const ownerUpdate = await request('/api/feedback/' + ownerFeedback.id, {
        token: tokens.owner,
        method: 'PATCH',
        body: { rating: 5, comment: 'Updated by owner' },
    });
    assert.equal(ownerUpdate.status, 200, JSON.stringify(ownerUpdate.body));
    assert.equal(ownerUpdate.body.feedback.rating, 5);
    assert.equal(ownerUpdate.body.feedback.comment, 'Updated by owner');

    const ownerDelete = await request('/api/feedback/' + ownerFeedback.id, {
        token: tokens.owner,
        method: 'DELETE',
    });
    assert.equal(ownerDelete.status, 200, JSON.stringify(ownerDelete.body));
    assert.equal(await Feedback.exists({ _id: ownerFeedback.id }), null);

    assert.equal((await request('/api/feedback/' + adminUpdateFeedback.id, {
        token: tokens.owner,
        method: 'PATCH',
        body: { comment: 'forbidden owner update' },
    })).status, 403);
    assert.equal((await request('/api/feedback/' + adminUpdateFeedback.id, {
        token: tokens.owner,
        method: 'DELETE',
    })).status, 403);

    const adminUpdate = await request('/api/feedback/' + adminUpdateFeedback.id, {
        token: tokens.admin,
        method: 'PATCH',
        body: { rating: 4, comment: 'Updated by current admin' },
    });
    assert.equal(adminUpdate.status, 200, JSON.stringify(adminUpdate.body));
    assert.equal(adminUpdate.body.feedback.comment, 'Updated by current admin');

    const adminDelete = await request('/api/feedback/' + adminDeleteFeedback.id, {
        token: tokens.admin,
        method: 'DELETE',
    });
    assert.equal(adminDelete.status, 200, JSON.stringify(adminDelete.body));
    assert.equal(await Feedback.exists({ _id: adminDeleteFeedback.id }), null);

    await User.updateOne({ _id: demotedAdmin.id }, { $set: { role: 'user' } });
    for (const method of ['PATCH', 'DELETE']) {
        const denied = await request('/api/feedback/' + adminUpdateFeedback.id, {
            token: tokens.demotedAdmin,
            method,
            body: method === 'PATCH' ? { comment: 'stale admin token' } : undefined,
        });
        assert.equal(denied.status, 403, `demoted admin ${method}`);
    }
    assert.equal((await Feedback.findById(adminUpdateFeedback.id)).comment, 'Updated by current admin');

    await User.deleteOne({ _id: deletedAdmin.id });
    for (const method of ['PATCH', 'DELETE']) {
        const deniedOther = await request('/api/feedback/' + adminUpdateFeedback.id, {
            token: tokens.deletedAdmin,
            method,
            body: method === 'PATCH' ? { comment: 'deleted admin token' } : undefined,
        });
        assert.equal(deniedOther.status, 401, `deleted admin cross-user ${method}`);

        const deniedOwn = await request('/api/feedback/' + deletedAdminOwnFeedback.id, {
            token: tokens.deletedAdmin,
            method,
            body: method === 'PATCH' ? { comment: 'deleted owner token' } : undefined,
        });
        assert.equal(deniedOwn.status, 401, `deleted admin owner ${method}`);
    }
    assert.equal((await Feedback.findById(adminUpdateFeedback.id)).comment, 'Updated by current admin');
    assert.ok(await Feedback.exists({ _id: deletedAdminOwnFeedback.id }));
});
