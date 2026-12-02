'use strict';

const { jsPDF } = require('jspdf');

exports.buildReceipt = async (booking, link, kind = 'final') => {
    const { renderReceipt } = await import('./receiptPdf.mjs');
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const filename = renderReceipt(doc, {
        receiptKind: kind, id: String(booking._id), itemTitle: booking.listing?.title || 'Untitled Listing',
        lenderName: booking.lender?.name || 'Unknown Lender',
        startDate: booking.startDate, endDate: booking.endDate, costs: booking.costs
    });
    const costs = booking.costs;
    const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
    const money = paise => paise == null ? 'Unavailable' : currency.format(paise / 100);
    const dates = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'
    });
    const lines = [
        kind === 'payment' ? `Payment received for ${booking.listing?.title || 'your rental'}. Your payment receipt is attached.` :
            `Your rental of ${booking.listing?.title || 'Rental item'} is complete.`,
        `Booking ID: ${booking._id}`,
        `Rental dates: ${dates.format(booking.startDate)} to ${dates.format(booking.endDate)} (IST)`,
        '',
        `Rental charge: ${money(costs.rentalChargePaise)}`,
        `Platform fee: ${money(costs.feePaise)}`,
        `Deposit collected: ${money(costs.depositCollectedPaise)}`,
        `Amount paid: ${money(costs.amountPaidPaise)}`,
        `Recorded deposit refund: ${money(costs.depositReturnedPaise)}`
    ];
    if (costs.rentalRefundPaise) lines.push(`Rental payment refunded: ${money(costs.rentalRefundPaise)}`);
    if (costs.depositDeductedPaise) lines.push(`Deposit deducted: ${money(costs.depositDeductedPaise)}`);
    lines.push(`Final rental cost: ${costs.finalCostPaise == null ? costs.state : money(costs.finalCostPaise)}`,
        '', kind === 'payment' ? 'A final receipt will follow after settlement.' : `Download receipt (sign in as the renter): ${link}`);
    return {
        attachments: [{ filename, content: Buffer.from(doc.output('arraybuffer')).toString('base64') }],
        to: booking.renter.email, subject: kind === 'payment' ? 'Your RentFlow payment receipt' : 'Your final RentFlow rental receipt',
        text: lines.join('\n'), idempotencyKey: kind === 'payment' ? `booking-payment/${booking._id}` : `booking-receipt/${booking._id}`
    };
};
