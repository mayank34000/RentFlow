'use strict';

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHmac } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Wallet = require('../models/Wallet');
const Ledger = require('../models/WalletLedger');
const Order = require('../models/TopupOrder');
const Listing = require('../models/Listing');
const User = require('../models/User');

const captures = new Map();
const receipts = [];
let server, origin;
const day = 86400000;

before(async () => {
    // A unique database keeps fixtures separate even when several students run tests.
    await mongoose.connect(process.env.BOOKING_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', {
        dbName: 'rentflow_booking_test_' + randomUUID().replaceAll('-', ''), serverSelectionTimeoutMS: 5000
    });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.ok(hello.setName || hello.msg === 'isdbgrid', 'BOOKING_TEST_MONGO_URI must support transactions');
    await Promise.all([Booking, Wallet, Ledger, Order, Listing, User].map(model => model.init()));
    process.env.JWT_SECRET = randomUUID();
    process.env.RAZORPAY_KEY_SECRET = randomUUID();
    mock.method(require('../controllers/walletController'), 'getRazorpayClient', () => ({
        orders: { create: async ({ amount, currency }) => ({ id: randomUUID(), amount, currency }) },
        payments: { fetch: async id => captures.get(id) }
    }));
    mock.method(require('../utils/emailService'), 'sendReceiptEmail', async message => receipts.push(message));
    const app = express();
    app.use(express.json());
    app.use('/api/bookings', require('../routes/bookings'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
        if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    } finally {
        await mongoose.disconnect();
        mock.restoreAll();
    }
});

async function fixture(fields = {}) {
    const [renter, lender] = await User.create(['Renter', 'Lender'].map(name => ({
        name, email: randomUUID() + '@example.org', passwordHash: 'test-only'
    })));
    const listing = await Listing.create({ title: 'Camera', category: 'Equipment', owner: lender.id,
        city: 'Delhi', condition: 'good', price: 100, image: '/camera.png' });
    return Booking.create({ renter: renter.id, lender: lender.id, listing: listing.id, status: 'Active',
        paymentStatus: 'PAID', fundsState: 'HELD', startDate: new Date(Date.now() + day),
        endDate: new Date(Date.now() + 2 * day), pricePerDay: 100, totalDays: 1, subtotal: 100,
        platformFee: 2, securityDeposit: 30, total: 132, rentalPaise: 10200, depositPaise: 3000,
        commissionPaise: 200, ...fields });
}

async function request(booking, suffix, method, user, body, expected = 200) {
    const headers = { Authorization: 'Bearer ' + jwt.sign({ id: user }, process.env.JWT_SECRET) };
    if (body && !(body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
    }
    const response = await fetch(origin + '/api/bookings/' + booking.id + suffix, { method, headers, body });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
}

async function orderFor(booking, amount) {
    const orderId = randomUUID();
    const paymentId = randomUUID();
    await Order.create({ user: booking.renter, booking: booking.id, purpose: 'BOOKING', razorpayOrderId: orderId, amountPaise: amount });
    captures.set(paymentId, { amount, status: 'captured', currency: 'INR', order_id: orderId });
    return { razorpay_order_id: orderId, razorpay_payment_id: paymentId,
        razorpay_signature: createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(orderId + '|' + paymentId).digest('hex') };
}

test('concurrent verification credits one capture and creates one pair of holds', async () => {
    const booking = await fixture({ status: 'Approved', paymentStatus: 'AWAITING_PAYMENT', fundsState: 'NONE' });
    await Wallet.create({ user: booking.renter, balancePaise: 3200 });
    const payment = await orderFor(booking, 10000);
    const verify = () => request(booking, '/pay-razorpay/verify', 'POST', booking.renter, payment);
    await Promise.all([verify(), verify()]);
    assert.equal((await Booking.findById(booking.id)).paymentStatus, 'PAID');
    assert.equal((await Order.findOne({ booking: booking.id })).status, 'PAID');
    const wallet = await Wallet.findOne({ user: booking.renter });
    assert.deepEqual([wallet.balancePaise, wallet.lockedPaise], [0, 13200]);
    assert.deepEqual((await Ledger.find({ booking: booking.id }).distinct('type')).sort(), ['DEPOSIT_HOLD', 'RENTAL_HOLD', 'TOPUP']);
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 3);
});

test('a late capture credits the wallet once without reopening a cancelled booking', async () => {
    const booking = await fixture({ status: 'Cancelled', paymentStatus: 'UNPAID', fundsState: 'NONE' });
    const payment = await orderFor(booking, 10000);
    for (let i = 0; i < 2; i++) await request(booking, '/pay-razorpay/verify', 'POST', booking.renter, payment, 400);
    assert.equal((await Wallet.findOne({ user: booking.renter })).balancePaise, 10000);
    assert.equal((await Booking.findById(booking.id)).status, 'Cancelled');
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 1);
});

test('failed settlement rolls back, then manual retries release funds and send one receipt', async t => {
    const booking = await fixture({ status: 'Returned' });
    await Wallet.create({ user: booking.renter, lockedPaise: 13200 });
    const initialReceipts = receipts.length;
    const create = Ledger.create;
    const fault = t.mock.method(Ledger, 'create', function (rows, options) {
        if (rows[0].type === 'RENTAL_EARNING') throw new Error('test payout failure');
        return create.call(this, rows, options);
    });
    const confirm = expected => request(booking, '/confirm-return', 'PATCH', booking.lender, undefined, expected);
    await confirm(500);
    fault.mock.restore();
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 0);
    assert.equal((await Booking.findById(booking.id)).status, 'Returned');
    assert.equal((await Wallet.findOne({ user: booking.renter })).lockedPaise, 13200);
    assert.equal(receipts.length, initialReceipts);
    await Promise.all([confirm(200), confirm(200)]);
    const renter = await Wallet.findOne({ user: booking.renter });
    assert.deepEqual([renter.balancePaise, renter.lockedPaise], [3000, 0]);
    assert.equal((await Wallet.findOne({ user: booking.lender })).balancePaise, 10000);
    assert.equal((await Booking.findById(booking.id)).fundsState, 'SETTLED');
    assert.equal(receipts.length, initialReceipts + 1);
});

test('automatic completion settles an ended rental on read', async () => {
    const booking = await fixture({ startDate: new Date(Date.now() - 2 * day), endDate: new Date(Date.now() - day) });
    await Wallet.create({ user: booking.renter, lockedPaise: 13200 });
    const result = await request(booking, '', 'GET', booking.renter);
    assert.deepEqual([result.data.status, result.data.fundsState], ['Completed', 'SETTLED']);
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 4);
});

test('legacy held bookings recover only when no previous payout was attempted', async () => {
    const booking = await fixture({ status: 'Completed' });
    await Wallet.create({ user: booking.renter, lockedPaise: 13200 });
    await request(booking, '/confirm-return', 'PATCH', booking.lender);
    const partial = await fixture({ status: 'Completed' });
    const wallet = await Wallet.create({ user: partial.renter, lockedPaise: 13200 });
    await Ledger.create({ type: 'DEPOSIT_RELEASE', wallet: wallet.id, user: partial.renter, booking: partial.id,
        idempotencyKey: 'DEPOSIT_RELEASE:' + partial.id, balanceAfterPaise: 3000, lockedAfterPaise: 10200 });
    await request(partial, '/confirm-return', 'PATCH', partial.lender, undefined, 409);
    assert.equal((await Booking.findById(partial.id)).fundsState, 'HELD');
    assert.equal((await Wallet.findById(wallet.id)).balancePaise, 0);
});

test('an old pickup revision cannot confirm a counterproposal', async () => {
    const booking = await fixture();
    const propose = { action: 'propose', place: 'Gate A', time: new Date(Date.now() + day).toISOString(), revision: 0 };
    await request(booking, '/pickup', 'PATCH', booking.renter, propose);
    await request(booking, '/pickup', 'PATCH', booking.lender, { ...propose, place: 'Gate B', revision: 1 });
    await request(booking, '/pickup', 'PATCH', booking.renter, { action: 'confirm', revision: 1 }, 409);
    const { pickup } = await Booking.findById(booking.id);
    assert.equal(pickup.pending.place, 'Gate B');
    assert.equal(pickup.confirmed, null);
});

test('pickup condition retains the first note and photo', async () => {
    const booking = await fixture();
    const image = Buffer.from('89504e470d0a1a0a', 'hex');
    async function upload(note, bytes, status) {
        const form = new FormData();
        form.set('pickupNote', note);
        form.set('pickupPhoto', new Blob([bytes], { type: 'image/png' }), 'pickup.png');
        await request(booking, '/pickup-condition', 'PATCH', booking.renter, form, status);
    }
    await upload('Small scratch', image, 200);
    await upload('Replacement', Buffer.concat([image, Buffer.from('other')]), 409);
    const saved = await Booking.findById(booking.id).select('+pickupPhoto');
    assert.equal(saved.pickupConditionNote, 'Small scratch');
    assert.ok(saved.pickupPhoto.equals(image));
});

test('two extension payments hold the fee once and extend the end date once', async () => {
    const from = new Date(Date.now() + day);
    const until = new Date(+from + day);
    const booking = await fixture({ endDate: from, extensions: [{ from, until, extraDays: 1,
        subtotalPaise: 10000, feePaise: 200, status: 'Approved', paymentStatus: 'Unpaid' }] });
    await Wallet.create({ user: booking.renter, balancePaise: 10200, lockedPaise: 13200 });
    const pay = () => request(booking, '/extensions/' + booking.extensions[0].id + '/pay', 'POST', booking.renter);
    await Promise.all([pay(), pay()]);
    const updated = await Booking.findById(booking.id);
    const wallet = await Wallet.findOne({ user: booking.renter });
    assert.deepEqual([wallet.balancePaise, wallet.lockedPaise, updated.totalDays], [0, 23400, 2]);
    assert.equal(+updated.endDate, +until);
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 1);
});

test('wallet-only payment can be retried after insufficient funds', async () => {
    const booking = await fixture({ status: 'Approved', paymentStatus: 'AWAITING_PAYMENT', fundsState: 'NONE' });
    const pay = expected => request(booking, '/pay-wallet', 'POST', booking.renter, undefined, expected);
    await pay(400);
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 0);
    await Wallet.updateOne({ user: booking.renter }, { $set: { balancePaise: 13200 } });
    await Promise.all([pay(200), pay(200)]);
    const wallet = await Wallet.findOne({ user: booking.renter });
    assert.deepEqual([wallet.balancePaise, wallet.lockedPaise], [0, 13200]);
    assert.equal(await Ledger.countDocuments({ booking: booking.id }), 2);
    const messages = () => receipts.filter(message => message.idempotencyKey.endsWith('/' + booking.id));
    assert.equal(messages().length, 1);
    assert.equal(messages()[0].subject, 'Your RentFlow payment receipt');
    assert.match(messages()[0].text, /Awaiting settlement/);
    assert.equal(Buffer.from(messages()[0].attachments[0].content, 'base64').subarray(0, 4).toString(), '%PDF');
    const paid = await Booking.findById(booking.id);
    assert.equal(+paid.startDate, +booking.startDate);
    assert.equal(paid.status, 'Approved');
    await request(booking, '/cancel', 'PATCH', booking.renter, undefined, 409);
    await Booking.updateOne({ _id: booking.id }, { startDate: new Date(Date.now() - 1000) });
    await request(booking, '', 'GET', booking.renter);
    await request(booking, '/confirm-return', 'PATCH', booking.lender);
    assert.deepEqual(messages().map(message => message.subject), ['Your RentFlow payment receipt', 'Your final RentFlow rental receipt']);
    assert.notEqual(messages()[0].idempotencyKey, messages()[1].idempotencyKey);
});

test('extension checkout verifies full and split captures and preserves late payments', async () => {
    for (const mode of ['full', 'split', 'withdrawn']) {
        const from = new Date(Date.now() + day);
        const until = new Date(+from + day);
        const booking = await fixture({ endDate: from, extensions: [{ from, until, extraDays: 1,
            subtotalPaise: 5000, feePaise: 100, status: 'Approved', paymentStatus: 'Unpaid' }] });
        const path = '/extensions/' + booking.extensions[0].id;
        await Wallet.create({ user: booking.renter, balancePaise: 2000, lockedPaise: 13200 });
        const options = { useWallet: mode === 'split' };
        await request(booking, path + '/order', 'POST', booking.lender, options, 409);
        const { data: order } = await request(booking, path + '/order', 'POST', booking.renter, options);
        assert.equal(order.amount, mode === 'split' ? 3100 : 5100);
        const paymentId = randomUUID();
        const proof = { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId,
            razorpay_signature: createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(order.orderId + '|' + paymentId).digest('hex') };
        const capture = { order_id: order.orderId, currency: 'INR', amount: order.amount, status: 'captured' };
        captures.set(paymentId, { ...capture, amount: 1 });
        const verify = expected => request(booking, path + '/verify', 'POST', booking.renter, proof, expected);
        await verify(400);
        assert.equal(await Ledger.countDocuments({ booking: booking.id }), 0);
        captures.set(paymentId, capture);
        if (mode === 'withdrawn') await request(booking, path, 'PATCH', booking.renter, { action: 'withdraw' });
        const expected = mode === 'withdrawn' ? 409 : 200;
        await Promise.all([verify(expected), verify(expected)]);
        const wallet = await Wallet.findOne({ user: booking.renter });
        const updated = await Booking.findById(booking.id);
        assert.equal(await Ledger.countDocuments({ booking: booking.id, type: 'TOPUP' }), 1);
        assert.equal(await Ledger.countDocuments({ booking: booking.id, type: 'RENTAL_HOLD' }), mode === 'withdrawn' ? 0 : 1);
        assert.equal(wallet.balancePaise, mode === 'withdrawn' ? 7100 : mode === 'split' ? 0 : 2000);
        assert.equal(wallet.lockedPaise, mode === 'withdrawn' ? 13200 : 18300);
        assert.equal(+updated.endDate, mode === 'withdrawn' ? +from : +until);
    }
});
