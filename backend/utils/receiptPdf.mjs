export function formatCost(paise) {
    return paise == null
        ? 'Unavailable'
        : '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function costRows(costs) {
    const rows = [
        ['Rental charge', formatCost(costs.rentalChargePaise)],
        ['Platform fee', formatCost(costs.feePaise)],
        ['Deposit collected', formatCost(costs.depositCollectedPaise)],
        ['Amount paid', formatCost(costs.amountPaidPaise)],
        ['Deposit returned to wallet (recorded)', formatCost(costs.depositReturnedPaise)]
    ];
    if (costs.rentalRefundPaise) rows.push(['Rental payment refunded', formatCost(costs.rentalRefundPaise)]);
    if (costs.depositDeductedPaise) rows.push(['Deposit deducted', formatCost(costs.depositDeductedPaise)]);
    rows.push(['Final rental cost', costs.finalCostPaise == null ? costs.state : formatCost(costs.finalCostPaise)]);
    return rows;
}

function formatDate(value) {
    return new Date(value).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'
    });
}

export function renderReceipt(doc, booking) {
    const now = new Date();
    const generatedOn = now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' })
                      + ', ' + now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

    const toRs = (val) => String(val).replace(/₹/g, 'Rs. ').trim();

    const W = 210; const lm = 18; const rm = W - 18;
    let y = 18;

    // Header bar
    doc.setFillColor(26, 26, 46);
    doc.rect(0, 0, W, 28, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(255, 255, 255);
    doc.text('Rent', lm, 17);

    doc.setTextColor(58, 91, 217);
    const rentW = doc.getTextWidth('Rent');
    doc.text('Flow', lm + rentW, 17);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(160, 170, 190);
    doc.text('Smart Dynamic Rental Platform', lm, 23);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(255, 255, 255);
    doc.text(booking.receiptKind === 'payment' ? 'Payment Receipt' : 'Rental Receipt', rm, 15, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(160, 170, 190);
    doc.text('Generated: ' + generatedOn + ' IST', rm, 22, { align: 'right' });

    y = 40;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    const title = doc.splitTextToSize(booking.itemTitle, rm - lm - 16);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const details = doc.splitTextToSize([
        `Lender: ${booking.lenderName}`,
        `${formatDate(booking.startDate)} to ${formatDate(booking.endDate)} (IST)`,
        `Booking ID: ${booking.id}`
    ], rm - lm - 16);
    const detailY = y + 11 + title.length * 5;
    const cardHeight = detailY - y + details.length * 4 + 3;
    doc.setFillColor(248, 250, 255);
    doc.roundedRect(lm, y, rm - lm, cardHeight, 3, 3, 'F');
    doc.setFillColor(58, 91, 217);
    doc.rect(lm, y, 3, cardHeight, 'F');
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(title, lm + 8, y + 9);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(details, lm + 8, detailY);
    y += cardHeight + 10;

    // Section title
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(107, 114, 128);
    doc.text('PRICE BREAKDOWN', lm, y);
    y += 5;
    doc.setDrawColor(229, 231, 235);
    doc.setLineWidth(0.3);
    doc.line(lm, y, rm, y);
    y += 6;

    const row = (label, value, bold, valueColor) => {
        doc.setFont('helvetica', bold ? 'bold' : 'normal');
        doc.setFontSize(10);
        doc.setTextColor(55, 65, 81);
        doc.text(label, lm, y);
        if (valueColor) doc.setTextColor(...valueColor);
        else doc.setTextColor(17, 24, 39);
        doc.setFont('helvetica', bold ? 'bold' : 'normal');
        doc.text(value, rm, y, { align: 'right' });
        y += 7;
        if (!bold) {
            doc.setDrawColor(243, 244, 246);
            doc.setLineWidth(0.2);
            doc.line(lm, y - 1, rm, y - 1);
        }
    };

    for (const [label, value] of costRows(booking.costs)) {
        row(label, toRs(value), label === 'Final rental cost');
    }
    y += 16;

    doc.setDrawColor(229, 231, 235);
    doc.setLineWidth(0.3);
    doc.line(lm, y, rm, y);
    y += 7;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(156, 163, 175);
    doc.text('Thank you for renting with RentFlow — Smart Dynamic Rental Platform', W / 2, y, { align: 'center' });
    y += 5;
    doc.setFontSize(7);
    doc.setTextColor(200, 205, 215);
    doc.text('Payments secured by Razorpay  •  © 2026 RentFlow. All rights reserved.', W / 2, y, { align: 'center' });

    const fileNameSlug = booking.itemTitle.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    return `rentflow_${booking.receiptKind === 'payment' ? 'payment_receipt' : 'receipt'}_${fileNameSlug}_${booking.id}.pdf`;
}
