'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const bookingController = require('../controllers/bookingController');
const bookingRoutes = require('../routes/bookings');

test('bookingCosts computes all fields from wallet ledger entries', () => {
    const booking = {
        status: 'Completed',
        fundsState: 'SETTLED',
        paymentStatus: 'PAID',
        pricePerDay: 69.53333333333333,
        totalDays: 1,
        subtotal: 69.53,
        securityDeposit: 209,
        platformFee: 1,
        rentalPaise: 7053,
        depositPaise: 20900,
        commissionPaise: 100
    };
    const amounts = {
        RENTAL_HOLD: 7053,
        DEPOSIT_HOLD: 20900,
        DEPOSIT_RELEASE: 20900,
        RENTAL_SETTLE: 7053
    };
    const costs = bookingController._bookingCosts(booking, amounts);
    assert.deepEqual(costs, {
        rentalChargePaise: 6953,
        feePaise: 100,
        depositCollectedPaise: 20900,
        amountPaidPaise: 27953,
        rentalRefundPaise: 0,
        depositReturnedPaise: 20900,
        depositDeductedPaise: 0,
        finalCostPaise: 7053,
        state: 'Final'
    });
});

test('bookingCosts falls back to snapshotted booking financials when ledger entries are missing', () => {
    const booking = {
        status: 'Completed',
        fundsState: 'SETTLED',
        paymentStatus: 'PAID',
        pricePerDay: 100,
        totalDays: 2,
        subtotal: 200,
        platformFee: 4,
        securityDeposit: 500,
        damagePaise: 0
    };
    const costs = bookingController._bookingCosts(booking, {});
    assert.deepEqual(costs, {
        rentalChargePaise: 20000,
        feePaise: 400,
        depositCollectedPaise: 50000,
        amountPaidPaise: 70400,
        rentalRefundPaise: 0,
        depositReturnedPaise: 50000,
        depositDeductedPaise: 0,
        finalCostPaise: 20400,
        state: 'Final'
    });
});

test('receiptPdf formatCost and costRows format INR with 2 decimal places', async () => {
    const { formatCost, costRows } = await import('../utils/receiptPdf.mjs');
    assert.equal(formatCost(20900), '₹209.00');
    assert.equal(formatCost(7053), '₹70.53');
    assert.equal(formatCost(null), 'Unavailable');

    const rows = costRows({
        rentalChargePaise: 6953,
        feePaise: 100,
        depositCollectedPaise: 20900,
        amountPaidPaise: 27953,
        depositReturnedPaise: 20900,
        finalCostPaise: 7053,
        state: 'Final'
    });
    assert.deepEqual(rows, [
        ['Rental charge', '₹69.53'],
        ['Platform fee', '₹1.00'],
        ['Deposit collected', '₹209.00'],
        ['Amount paid', '₹279.53'],
        ['Deposit returned to wallet (recorded)', '₹209.00'],
        ['Final rental cost', '₹70.53']
    ]);
});

test('GET /api/bookings/:id/condition route is mounted and requires auth (not 404)', async () => {
    const app = express();
    app.use('/api/bookings', bookingRoutes);
    app.use((req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/bookings/6b16b40a7ddd44e37c2fabb8/condition`);
        assert.equal(res.status, 401);
        const body = await res.json();
        assert.notEqual(body.message, 'Route not found');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
