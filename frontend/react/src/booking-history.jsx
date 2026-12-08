import { formatCost, costRows, renderReceipt } from '../../../backend/utils/receiptPdf.mjs';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import '../../css/index.css';
import './styles/booking-history.css';
import { useTheme, useScrollHide } from './useNavbarBehavior';
import { apiRequest, getBookingPaymentQuote, payBookingWithWallet, createBookingPaymentOrder, verifyBookingPayment, API_URL } from './services/api';
import Navbar from './components/Navbar';

// ============================================================================
// UTILITIES
// ============================================================================

function formatDate(dateString) {
    if (!dateString) return '';
    const hasTime = dateString.includes('T') || dateString.includes(':');
    const date = new Date(dateString);
    if (hasTime) {
        const options = {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            hour12: true
        };
        return date.toLocaleString('en-IN', options);
    } else {
        const options = { month: 'short', day: 'numeric', year: 'numeric' };
        return date.toLocaleDateString('en-IN', options);
    }
}

function createRentalPdf(orientation) {
    const Pdf = window.jspdf?.jsPDF || window.jsPDF || window.jspdf;
    if (!Pdf) throw new Error('The PDF library could not load. Refresh the page and try again.');
    return new Pdf({ unit: 'mm', format: 'a4', orientation });
}

function saveBookingHistory(bookings) {
    const now = new Date();
    const closed = ['Completed', 'Cancelled', 'Rejected', 'Expired', 'Returned'];
    const past = bookings.filter(b => closed.includes(b.status) || new Date(b.endDate) <= now);
    if (!past.length) return false;

    const doc = createRentalPdf('landscape');
    const left = 14;
    const right = 283;
    const bottom = 194;
    const money = paise => formatCost(paise).replace('₹', 'Rs. ');
    const totals = { amountPaidPaise: 0, depositReturnedPaise: 0, finalCostPaise: 0 };
    let incomplete = 0;
    let y;

    function pageHeader() {
        doc.setFillColor(26, 26, 46);
        doc.rect(0, 0, 297, 24, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255);
        doc.setFontSize(16);
        doc.text('RentFlow', left, 15);
        doc.text('Booking history', right, 15, { align: 'right' });
        doc.setTextColor(55, 65, 81);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.text(`${past.length} past bookings   |   Generated ${formatDate(now.toISOString())}`, left, 33);
        doc.text(`Page ${doc.getNumberOfPages()}`, right, 33, { align: 'right' });
        doc.setFillColor(238, 241, 250);
        doc.rect(left - 2, 38, right - left + 4, 10, 'F');
        doc.setFont('helvetica', 'bold');
        doc.text('Item / booking ID', left, 44.5);
        doc.text('Rental dates', 95, 44.5);
        doc.text('Status', 147, 44.5);
        doc.text('Amount paid', 197, 44.5, { align: 'right' });
        doc.text('Deposit returned', 237, 44.5, { align: 'right' });
        doc.text('Final rental cost', right, 44.5, { align: 'right' });
        y = 55;
    }

    function fitRow(height) {
        if (y + height > bottom) {
            doc.addPage();
            pageHeader();
        }
    }

    pageHeader();
    for (const booking of past) {
        const { costs } = booking;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const title = doc.splitTextToSize(booking.itemTitle.replace(/\s+/g, ' ').trim(), 76);
        const dates = [booking.startDate, booking.endDate].map(date => formatDate(date) || 'Unavailable');
        const final = costs.finalCostPaise == null ? costs.state : money(costs.finalCostPaise);
        const finalLines = doc.splitTextToSize(final, 40);
        const height = 5 * Math.max(title.length + 1, dates.length, finalLines.length) + 6;
        fitRow(height);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(31, 41, 55);
        if (/[^\u0020-\u00ff]/u.test(booking.itemTitle)) {
            // The built-in PDF font lacks many scripts. Let the browser draw these item names.
            const canvas = document.createElement('canvas');
            canvas.width = 912;
            canvas.height = title.length * 60;
            const ctx = canvas.getContext('2d');
            ctx.font = '38px sans-serif';
            ctx.fillStyle = '#1f2937';
            title.forEach((line, index) => ctx.fillText(line, 0, 40 + index * 60, canvas.width));
            doc.addImage(canvas.toDataURL('image/png'), 'PNG', left, y - 3.3, 76, title.length * 5);
        } else {
            doc.text(title, left, y);
        }
        doc.setFontSize(8);
        doc.text(booking.id, left, y + 5 * title.length);
        doc.setFontSize(9);
        doc.text(dates, 95, y);
        doc.text(booking.status, 147, y);
        doc.text(money(costs.amountPaidPaise), 197, y, { align: 'right' });
        doc.text(money(costs.depositReturnedPaise), 237, y, { align: 'right' });
        doc.text(finalLines, right, y, { align: 'right' });
        if (Object.keys(totals).some(key => costs[key] == null)) incomplete++;
        for (const key of Object.keys(totals)) totals[key] += costs[key] ?? 0;
        y += height;
        doc.setDrawColor(221, 226, 235);
        doc.line(left, y - 5, right, y - 5);
    }

    fitRow(incomplete ? 15 : 7);
    doc.setFont('helvetica', 'bold');
    doc.text('Recorded totals', left, y);
    doc.text(money(totals.amountPaidPaise), 197, y, { align: 'right' });
    doc.text(money(totals.depositReturnedPaise), 237, y, { align: 'right' });
    doc.text(money(totals.finalCostPaise), right, y, { align: 'right' });
    if (incomplete) {
        doc.setFont('helvetica', 'normal');
        doc.text(`Unknown amounts are excluded from their column totals (${incomplete} affected booking${incomplete === 1 ? '' : 's'}).`, left, y + 7);
    }
    doc.save('rentflow_booking_history.pdf');
    return true;
}

function getCategoryFallback(category) {
    const cat = (category || '').toLowerCase();
    if (cat.includes('elect') || cat.includes('gadget') || cat.includes('device') || cat.includes('camera')) return '/assets/electronics-clean.jpg';
    if (cat.includes('vehic') || cat.includes('car') || cat.includes('bike')) return '/assets/vehicles-clean.jpg';
    if (cat.includes('fash') || cat.includes('cloth') || cat.includes('wear')) return '/assets/fashion-clean.jpg';
    if (cat.includes('prop') || cat.includes('real') || cat.includes('furn') || cat.includes('apart')) return '/assets/property-clean.jpg';
    if (cat.includes('sport') || cat.includes('fit') || cat.includes('out') || cat.includes('party')) return '/assets/sports-clean.jpg';
    if (cat.includes('tool') || cat.includes('equip')) return '/assets/tools-clean.jpg';
    return '/assets/browse-rentals-ai.jpg';
}

function resolveImageUrl(img, category) {
    const fallback = getCategoryFallback(category);
    if (!img || img === '/assets/profile.png') return fallback;
    if (img.startsWith('http://') || img.startsWith('https://')) return img;
    if (img.startsWith('/uploads')) return `${API_URL}${img}`;
    if (img.startsWith('uploads/')) return `${API_URL}/${img}`;
    return img;
}

function RentalExtension({ item, borrowing, refresh }) {
    const [until, setUntil] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [checkout, setCheckout] = useState(null);
    const [pendingProof, setPendingProof] = useState(null);
    const latest = item.extensions.at(-1);
    const open = latest && ['Requested', 'Approved'].includes(latest.status);
    const active = item.status === 'Active' && item.paymentStatus === 'PAID' &&
        item.fundsState === 'HELD' && new Date(item.endDate) > Date.now();
    if (!latest && !(borrowing && active)) return null;

    const amount = latest ? latest.subtotalPaise + latest.feePaise : 0;
    const path = `/api/bookings/${item.id}/extensions/${latest?._id}`;
    async function choosePayment() {
        setBusy(true);
        setError('');
        try {
            const { data } = await apiRequest('/api/wallet?limit=1');
            setCheckout({ extensionId: latest._id, balance: data.data.wallet.balancePaise });
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    async function verify(proof) {
        setPendingProof({ extensionId: latest._id, proof });
        setBusy(true);
        setError('');
        try {
            await apiRequest(path + '/verify', { method: 'POST', body: proof });
            setPendingProof(null);
            setCheckout(null);
            await refresh();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    async function openGateway(useWallet) {
        setBusy(true);
        setError('');
        try {
            if (!window.Razorpay) throw new Error('Razorpay is unavailable. Refresh the page and try again.');
            const { data } = await apiRequest(path + '/order', { method: 'POST', body: { useWallet } });
            const order = data.data;
            const checkout = new window.Razorpay({ key: order.keyId, order_id: order.orderId, amount: order.amount,
                currency: order.currency, name: 'RentFlow', description: 'Rental extension: ' + item.itemTitle,
                handler: verify, modal: { ondismiss: () => setBusy(false) } });
            checkout.open();
        } catch (err) {
            setError(err.message);
            setBusy(false);
        }
    }

    async function submit(action) {
        setBusy(true);
        setError('');
        try {
            const path = `/api/bookings/${item.id}/extensions`;
            if (action === 'request') {
                await apiRequest(path, { method: 'POST', body: { until: new Date(until).toISOString() } });
            } else if (action === 'pay') {
                await apiRequest(`${path}/${latest._id}/pay`, { method: 'POST' });
            } else {
                await apiRequest(`${path}/${latest._id}`, { method: 'PATCH', body: { action } });
            }
            await refresh();
        } catch (err) {
            setError(err.message || 'Could not update the extension.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <details className="rental-extension">
            <summary>Rental extension{open ? ` · ${latest.status}` : ''}</summary>
            {latest && <div>
                <p>{formatDate(latest.from)} to {formatDate(latest.until)}</p>
                <p>Extra rent {formatCost(latest.subtotalPaise)} + fee {formatCost(latest.feePaise)}
                    {' = '}{formatCost(latest.subtotalPaise + latest.feePaise)}</p>
                <p>{latest.status} · Payment: {latest.paymentStatus}</p>
            </div>}
            {active && borrowing && !open && <form onSubmit={e => { e.preventDefault(); submit('request'); }}>
                <label>Requested end time <input type="datetime-local" required value={until}
                    onChange={e => setUntil(e.target.value)} /></label>
                <button className="btn-receipt" disabled={busy}>Request extension</button>
            </form>}
            {active && !borrowing && latest?.status === 'Requested' && <>
                <button type="button" className="btn-receipt" disabled={busy} onClick={() => submit('approve')}>Approve extension</button>
                <button type="button" className="btn-receipt" disabled={busy} onClick={() => submit('decline')}>Decline extension</button>
            </>}
            {active && borrowing && latest?.status === 'Approved' && (
                checkout?.extensionId !== latest._id
                    ? <button type="button" className="btn-primary" disabled={busy} onClick={choosePayment}>Pay {formatCost(amount)}</button>
                    : <div aria-label="Extension payment options">
                        <p>Available wallet balance: {formatCost(checkout.balance)}</p>
                        {pendingProof?.extensionId === latest._id
                            ? <button type="button" className="btn-primary" disabled={busy} onClick={() => verify(pendingProof.proof)}>Retry verification</button>
                            : <>
                                <button type="button" className="btn-receipt" disabled={busy || checkout.balance < amount}
                                    onClick={() => submit('pay')}>Pay {formatCost(amount)} from wallet</button>
                                {checkout.balance > 0 && amount - checkout.balance >= 100 &&
                                    <button type="button" className="btn-receipt" disabled={busy} onClick={() => openGateway(true)}>
                                        Use wallet + pay {formatCost(amount - checkout.balance)} via Razorpay
                                    </button>}
                                {amount >= 100 && <button type="button" className="btn-primary" disabled={busy} onClick={() => openGateway(false)}>
                                    Pay {formatCost(amount)} via Razorpay
                                </button>}
                            </>}
                    </div>
            )}
            {active && borrowing && open &&
                <button type="button" className="btn-receipt" disabled={busy} onClick={() => submit('withdraw')}>Withdraw request</button>}
            {error && <p role="alert">{error}</p>}
        </details>
    );
}

function ConditionComparison({ bookingId }) {
    const [open, setOpen] = useState(false);
    const [records, setRecords] = useState(null);
    const [error, setError] = useState('');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!open) return;
        let selected = true;
        setRecords(null);
        setError('');
        apiRequest(`/api/bookings/${bookingId}/condition`).then(({ data }) => {
            if (selected) setRecords(data.data || { pickup: null, returned: null });
        }).catch(err => {
            if (!selected) return;
            if (err.status === 404) {
                setRecords({ pickup: null, returned: null });
            } else {
                setError(err.message || 'Could not load condition records.');
            }
        });
        return () => { selected = false; };
    }, [open, bookingId, attempt]);
    return (
        <details onToggle={e => setOpen(e.currentTarget.open)}>
            <summary>Item condition</summary>
            {open && (error ? (
                <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                    <span>{error}</span>
                    <button type="button" className="btn-receipt" onClick={() => setAttempt(a => a + 1)}>Retry</button>
                </div>
            ) : !records ? <p>Loading records…</p> : !records.pickup && !records.returned ? (
                <p>No condition report yet.</p>
            ) : (
                <div className="condition-comparison">
                    {[['Pickup', records.pickup], ['Return', records.returned]].map(([title, record]) => (
                        <section key={title}>
                            <strong>{title}</strong>
                            {record ? <>
                                <p>{record.at && formatDate(record.at)}</p>
                                {record.photo ? <img src={record.photo} alt={title + ' condition'} /> : <p>Photo unavailable</p>}
                                <p>{record.note || 'No note recorded.'}</p>
                            </> : <p>No {title.toLowerCase()} record.</p>}
                        </section>
                    ))}
                </div>
            ))}
        </details>
    );
}

/**
 * Maps a backend booking object (with populated listing/lender) to
 * the shape the existing UI cards expect.
 */
function mapBookingToUI(booking) {
    const listing = booking.listing || {};
    const lender = booking.lender || {};
    const renter = booking.renter || {};
    // Older bookings may not include the cost breakdown. Keep the page usable
    // and show those amounts as unavailable instead of crashing during render.
    const costs = booking.costs || {
        rentalChargePaise: null,
        feePaise: null,
        depositCollectedPaise: null,
        amountPaidPaise: null,
        depositReturnedPaise: null,
        rentalRefundPaise: null,
        depositDeductedPaise: null,
        finalCostPaise: null,
        state: 'Cost details unavailable'
    };

    // Standard image resolution: handles both listing.image and listing.images array
    const rawImage = (Array.isArray(listing.images) && listing.images[0]) || listing.image;
    const itemImage = resolveImageUrl(rawImage, listing.category);

    // Listing title
    const itemTitle = listing.title || listing.name || 'Untitled Listing';

    // Lender & Renter names
    const lenderName = lender.name || lender.username || lender.userfname || 'Unknown Lender';
    const renterName = renter.name || renter.username || renter.userfname || 'Anonymous Renter';

    return {
        id: booking._id,
        listingId: listing._id || booking.listing,
        itemTitle,
        itemImage,
        category: listing.category || '',
        lenderName,
        renterName,
        startDate: booking.startDate,
        endDate: booking.endDate,
        duration: booking.totalDays,
        costs,
        quotePaise: booking.status === 'Pending' ? Math.round(booking.total * 100)
            : (booking.rentalPaise || Math.round((booking.subtotal || 0) * 100))
            + (booking.depositPaise || Math.round((booking.securityDeposit || 0) * 100)),
        status: booking.status,
        paymentStatus: booking.paymentStatus || 'UNPAID',
        paymentDueAt: booking.paymentDueAt || null,
        rentalPaise: booking.rentalPaise || 0,
        depositPaise: booking.depositPaise || 0,
        fundsState: booking.fundsState || 'NONE',
        createdAt: booking.createdAt,
        extensions: booking.extensions || [],
        pickupConditionAt: booking.pickupConditionAt,
        returnedAt: booking.returnedAt || null,
        disputeReason: booking.disputeReason || '',
        completedAt: booking.completedAt || null,
    };
}

// ============================================================================
// COMPONENT
// ============================================================================

function PendingSettlementNote({ costs }) {
    if (costs?.state !== 'Awaiting settlement' || costs.finalCostPaise != null) return null;
    const charges = costs.rentalChargePaise + costs.feePaise;
    return (
        <p className="receipt-settlement-note">
            Rental charge including platform fee: <strong>{formatCost(charges)}</strong>.{' '}
            {costs.depositCollectedPaise > 0
                ? 'The final cost will reflect any refunds or deposit deductions after settlement.'
                : 'The final cost will appear after settlement.'}
        </p>
    );
}

function historyGroup(booking) {
    if (booking.status === 'Approved' && booking.paymentStatus !== 'PAID') return 'Pending';
    if (['Pending', 'Approved', 'Active', 'Returned', 'Completed'].includes(booking.status)) return booking.status;
    return 'Other';
}

const historyTabs = {
    borrowing: { All: 'All rentals', Pending: 'Pending', Approved: 'Ready to start', Active: 'Active rentals',
        Returned: 'Awaiting inspection', Completed: 'Completed', Other: 'Other' },
    lending: { All: 'All lending requests', Pending: 'Pending requests & payments', Approved: 'Ready for handover',
        Active: 'On loan', Returned: 'Returns to inspect', Completed: 'Closed loans', Other: 'Other requests' }
};

export default function BookingHistory() {
    // ── Shared hooks ──────────────────────────────────────────────────────────
    useTheme();
    const scrollState = useScrollHide();

    // ── Auth state ────────────────────────────────────────────────────────────
    const [isLoggedIn,      setIsLoggedIn]      = useState(false);
    const [currentUser,     setCurrentUser]     = useState(null);
    const [showProfileMenu, setShowProfileMenu] = useState(false);

    // ── Booking state ─────────────────────────────────────────────────────────
    const [bookings, setBookings] = useState([]);
    const activeMode = useRef('borrowing');
    const latestRequest = useRef(0);
    const [viewMode, setViewMode] = useState('borrowing'); // 'borrowing' | 'lending'
    const [currentFilter, setCurrentFilter] = useState('All');
    const displayedOrders = currentFilter === 'All' ? bookings : bookings.filter(b => historyGroup(b) === currentFilter);

    // ── Action feedback state ─────────────────────────────────────────────────
    const [actionLoading, setActionLoading] = useState({});
    const [actionError, setActionError] = useState({});
    const [actionMessage, setActionMessage] = useState('');


    // ── API state ─────────────────────────────────────────────────────────────
    const [isLoading, setIsLoading] = useState(true);
    const [apiError, setApiError] = useState('');

    const stats = {
        total: bookings.length,
        pending: bookings.filter(b => historyGroup(b) === 'Pending').length,
        active: bookings.filter(b => b.status === 'Active').length,
        returned: bookings.filter(b => b.status === 'Returned').length,
        completed: bookings.filter(b => b.status === 'Completed').length,
        spent: bookings.reduce((sum, b) => sum + (b.costs?.finalCostPaise ?? 0), 0)
    };

    // ── Countdown state (map: bookingId → string) ─────────────────────────────
    const [countdowns, setCountdowns] = useState({});

    // ── Receipt modal state ───────────────────────────────────────────────────
    const [cardReceipt, setReceiptModal] = useState({ show: false, booking: null });
    const [exportingHistory, setExportingHistory] = useState(false);
    const [historyNotice, setHistoryNotice] = useState('');
    const [pdfGenerating, setPdfGenerating] = useState(false);

    // ── Return modal state ────────────────────────────────────────────────────
    const [returnModal, setReturnModal] = useState({ show: false, bookingId: null, file: null, note: '', loading: false, error: '' });

    // ── Payment modal state (Pay After Seller Approval) ───────────────────────
    const [paymentModal, setPaymentModal] = useState({
        booking: null,
        quote: null,
        loading: false,
        actionLoading: false,
        error: '',
        success: ''
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const paymentId = searchParams.get('pay')?.toLowerCase() ?? null;
    const receiptId = paymentId === null ? searchParams.get('receipt') : null;
    const [linkedReceipt, setLinkedReceipt] = useState(null);
    const [receiptAttempt, setReceiptAttempt] = useState(0);
    const receiptModal = receiptId === null ? cardReceipt : {
        show: true,
        ...(linkedReceipt?.id === receiptId ? linkedReceipt : { message: 'Loading receipt…' })
    };

    function closeReceipt() {
        setReceiptModal({ show: false, booking: null });
        if (receiptId !== null) {
            const next = new URLSearchParams(searchParams);
            next.delete('receipt');
            setSearchParams(next, { replace: true });
        }
    }

    useEffect(() => {
        if (receiptId === null || !isLoggedIn) return;
        let selected = true;
        setLinkedReceipt(null);
        async function loadReceipt() {
            try {
                if (!/^[a-f0-9]{24}$/i.test(receiptId)) throw new Error('Invalid receipt link.');
                const { data } = await apiRequest(`/api/bookings/${receiptId}/receipt`);
                if (selected) setLinkedReceipt({ id: receiptId, booking: mapBookingToUI(data.data) });
            } catch (err) {
                if (!selected) return;
                if (err.status === 401) {
                    navigate('/login', { replace: true, state: { receiptBookingId: receiptId } });
                } else {
                    setLinkedReceipt({ id: receiptId, error: true, message: err.message || 'Could not load the receipt.' });
                }
            }
        }
        loadReceipt();
        return () => { selected = false; };
    }, [receiptId, isLoggedIn, navigate, receiptAttempt]);
    const [openingChatId, setOpeningChatId] = useState(null);

    // ── Helpers ───────────────────────────────────────────────────────────────

    const loadData = useCallback(async (mode) => {
        if (mode !== activeMode.current) return;
        const request = ++latestRequest.current;
        setIsLoading(true);
        setApiError('');
        setActionMessage('');

        const endpoint = mode === 'lending' ? '/api/bookings/lender' : '/api/bookings/my';
        try {
            const { data: responseData } = await apiRequest(endpoint);
            const rawBookings = Array.isArray(responseData?.data)
                ? responseData.data
                : Array.isArray(responseData) ? responseData : [];

            if (request === latestRequest.current) setBookings(rawBookings.map(mapBookingToUI));
        } catch (err) {
            if (request !== latestRequest.current) return;
            if (err.name === 'TypeError' && err.message.includes('fetch')) {
                setApiError('Cannot reach the server. Please try again.');
            } else if (err.status === 401) {
                setApiError('Authentication required. Please log in to view your bookings.');
            } else if (err.status >= 500) {
                setApiError('Unable to load bookings. Please try again later.');
            } else {
                setApiError(err.message || 'Unable to load bookings.');
            }
            setBookings([]);
        } finally {
            if (request === latestRequest.current) setIsLoading(false);
        }
    }, []);

    // Existing hook 1: Initial auth check and data load
    useEffect(() => {
        const token = localStorage.getItem('token');
        const storedUser = localStorage.getItem('user');

        const loggedIn = !!token && !!storedUser;
        setIsLoggedIn(loggedIn);

        if (loggedIn) {
            try {
                const user = JSON.parse(storedUser);
                setCurrentUser(user);
            } catch {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                setIsLoggedIn(false);
                navigate('/login', { replace: true, state: { paymentBookingId: paymentId, receiptBookingId: receiptId } });
                return;
            }
            if (paymentId === null && receiptId === null) loadData(activeMode.current);
        } else {
            navigate('/login', { replace: true, state: { paymentBookingId: paymentId, receiptBookingId: receiptId } });
        }
    }, [loadData, navigate, paymentId, receiptId]);

    // ── Countdown timer ───────────────────────────────────────────────────────

    useEffect(() => {
        const tick = () => {
            const newCountdowns = {};

            bookings.forEach(item => {
                if (item.status === 'Active' && item.endDate) {
                    const end = new Date(item.endDate);
                    const diff = end - new Date();

                    if (diff <= 0) {
                        newCountdowns[item.id] = 'Rental Ended';
                    } else {
                        const d = Math.floor(diff / (1000 * 60 * 60 * 24));
                        const h = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
                        const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
                        const s = Math.floor((diff % (1000 * 60)) / 1000);
                        newCountdowns[item.id] = `Time Left: ${d}d ${h}h ${m}m ${s}s`;
                    }
                }

                if (item.status === 'Approved' && item.paymentStatus === 'AWAITING_PAYMENT' && item.paymentDueAt) {
                    const due = new Date(item.paymentDueAt);
                    const diff = due - new Date();

                    if (diff <= 0) {
                        newCountdowns[`due_${item.id}`] = 'Payment Expired';
                    } else {
                        const h = Math.floor(diff / (1000 * 60 * 60));
                        const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
                        const s = Math.floor((diff % (1000 * 60)) / 1000);
                        newCountdowns[`due_${item.id}`] = `Pay within: ${h}h ${m}m ${s}s`;
                    }
                }
            });

            setCountdowns(newCountdowns);
        };

        tick();
        const intervalId = setInterval(tick, 1000);
        return () => clearInterval(intervalId);
    }, [bookings]);

    // ── Mode Switch & Lifecycle Action Handlers (Stage 3) ───────────────────

    const handleModeChange = (mode) => {
        if (mode === viewMode) return;
        activeMode.current = mode;
        setBookings([]);
        setViewMode(mode);
        setCurrentFilter('All');
        loadData(mode);
    };

    const openBookingChat = async (bookingId) => {
        setOpeningChatId(bookingId);
        setActionError(prev => ({ ...prev, [bookingId]: '' }));
        try {
            const { data } = await apiRequest('/api/chat/conversations', {
                method: 'POST',
                body: { bookingId }
            });
            if (!data?.success || !data.data?._id) {
                throw new Error(data?.message || 'Could not open this conversation.');
            }
            navigate(`/chat?conversation=${encodeURIComponent(data.data._id)}`);
        } catch (err) {
            setActionError(prev => ({ ...prev, [bookingId]: err.message || 'Could not open this conversation.' }));
        } finally {
            setOpeningChatId(null);
        }
    };

    const handleCancelBooking = async (bookingId) => {
        if (!window.confirm('Are you sure you want to cancel this booking?')) return;
        setActionLoading(prev => ({ ...prev, [bookingId]: true }));
        setActionError(prev => ({ ...prev, [bookingId]: '' }));
        try {
            const { data } = await apiRequest(`/api/bookings/${bookingId}/cancel`, { method: 'PATCH' });
            if (data?.success) {
                setActionMessage('Booking cancelled successfully.');
                loadData(viewMode);
            } else {
                setActionError(prev => ({ ...prev, [bookingId]: data?.message || 'Failed to cancel.' }));
            }
        } catch (err) {
            setActionError(prev => ({ ...prev, [bookingId]: err.message || 'Error cancelling booking.' }));
        } finally {
            setActionLoading(prev => ({ ...prev, [bookingId]: false }));
        }
    };

    const handleApproveBooking = async (bookingId) => {
        setActionLoading(prev => ({ ...prev, [bookingId]: true }));
        setActionError(prev => ({ ...prev, [bookingId]: '' }));
        try {
            const { data } = await apiRequest(`/api/bookings/${bookingId}/approve`, { method: 'PATCH' });
            if (data?.success) {
                await loadData(viewMode);
                setActionMessage('Booking approved successfully.');
            } else {
                setActionError(prev => ({ ...prev, [bookingId]: data?.message || 'Failed to approve.' }));
            }
        } catch (err) {
            setActionError(prev => ({ ...prev, [bookingId]: err.message || 'Error approving booking.' }));
        } finally {
            setActionLoading(prev => ({ ...prev, [bookingId]: false }));
        }
    };

    const handleRejectBooking = async (bookingId) => {
        if (!window.confirm('Are you sure you want to reject this rental request?')) return;
        setActionLoading(prev => ({ ...prev, [bookingId]: true }));
        setActionError(prev => ({ ...prev, [bookingId]: '' }));
        try {
            const { data } = await apiRequest(`/api/bookings/${bookingId}/reject`, { method: 'PATCH' });
            if (data?.success) {
                setActionMessage('Booking rejected successfully.');
                loadData(viewMode);
            } else {
                setActionError(prev => ({ ...prev, [bookingId]: data?.message || 'Failed to reject.' }));
            }
        } catch (err) {
            setActionError(prev => ({ ...prev, [bookingId]: err.message || 'Error rejecting booking.' }));
        } finally {
            setActionLoading(prev => ({ ...prev, [bookingId]: false }));
        }
    };

    const handleConfirmReturn = async (bookingId) => {
        if (!window.confirm('Confirm that the item has been returned in good condition?')) return;
        setActionLoading(prev => ({ ...prev, [bookingId]: true }));
        setActionError(prev => ({ ...prev, [bookingId]: '' }));
        try {
            const { data } = await apiRequest(`/api/bookings/${bookingId}/confirm-return`, { method: 'PATCH' });
            if (data?.success) {
                setActionMessage('Return confirmed and booking completed successfully.');
                loadData(viewMode);
            } else {
                setActionError(prev => ({ ...prev, [bookingId]: data?.message || 'Failed to confirm return.' }));
            }
        } catch (err) {
            setActionError(prev => ({ ...prev, [bookingId]: err.message || 'Error confirming return.' }));
        } finally {
            setActionLoading(prev => ({ ...prev, [bookingId]: false }));
        }
    };


    // ── Payment Handlers (Pay After Seller Approval) ───────────────────────

    const closePaymentModal = useCallback(() => {
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            next.delete('pay');
            return next;
        }, { replace: true });
    }, [setSearchParams]);

    useEffect(() => {
        if (paymentId === null) {
            setPaymentModal(prev => prev.booking ? { ...prev, booking: null, quote: null, success: '' } : prev);
            return;
        }
        if (!isLoggedIn) return;
        let selected = true;
        setPaymentModal({ booking: { id: paymentId }, quote: null, loading: true, actionLoading: false, error: '', success: '' });

        async function loadQuote() {
            try {
                if (!/^[a-f0-9]{24}$/i.test(paymentId)) throw new Error('Invalid booking payment link.');
                const { data } = await getBookingPaymentQuote(paymentId);
                if (!selected) return;
                setPaymentModal(prev => ({
                    ...prev, booking: { id: data.bookingId, itemTitle: data.itemTitle }, quote: data, loading: false
                }));
            } catch (err) {
                if (!selected) return;
                if (err.status === 401) {
                    navigate('/login', { replace: true, state: { paymentBookingId: paymentId } });
                    return;
                }
                const message = err.status === 403 || err.status === 404
                    ? 'This payment link is unavailable for this account.' : err.message || 'Unable to load payment details.';
                setPaymentModal(prev => ({ ...prev, loading: false, error: message }));
            }
        }
        loadQuote();
        return () => { selected = false; };
    }, [isLoggedIn, paymentId, navigate]);

    useEffect(() => {
        if (!paymentModal.success || paymentModal.booking?.id !== paymentId) return;
        const timer = setTimeout(closePaymentModal, 1200);
        return () => clearTimeout(timer);
    }, [paymentModal.success, paymentModal.booking, paymentId, closePaymentModal]);

    const updatePayment = (id, changes) => {
        setPaymentModal(prev => prev.booking?.id === id ? { ...prev, ...changes } : prev);
    };

    const handlePayFromWallet = async (bookingId) => {
        updatePayment(bookingId, { actionLoading: true, error: '', success: '' });
        try {
            const res = await payBookingWithWallet(bookingId);
            if (res?.success) {
                updatePayment(bookingId, { actionLoading: false, success: 'Payment successful! Rental confirmed.' });
                setActionMessage('Payment confirmed from wallet! Your rental is locked in.');
            } else {
                updatePayment(bookingId, { actionLoading: false, error: res?.message || 'Payment failed.' });
            }
        } catch (err) {
            updatePayment(bookingId, { actionLoading: false, error: err.message || 'Error processing wallet payment.' });
        }
    };

    const handlePayWithRazorpay = async (bookingId, useWallet = false) => {
        if (typeof window.Razorpay === 'undefined') {
            updatePayment(bookingId, { error: 'Razorpay gateway is not loaded. Please refresh the page.' });
            return;
        }

        updatePayment(bookingId, { actionLoading: true, error: '', success: '' });
        try {
            const orderRes = await createBookingPaymentOrder(bookingId, { useWallet });
            const orderData = orderRes?.data || orderRes;

            if (!orderData?.orderId) {
                updatePayment(bookingId, { actionLoading: false, error: orderRes?.message || 'Failed to initialize payment gateway.' });
                return;
            }

            const options = {
                key: orderData.keyId,
                amount: orderData.amount,
                currency: orderData.currency || 'INR',
                name: 'RentFlow',
                description: `Rental Payment - ${paymentModal.booking?.itemTitle || 'Item'}`,
                image: '/assets/profile.png',
                order_id: orderData.orderId,
                handler: async function (response) {
                    try {
                        const verifyRes = await verifyBookingPayment(bookingId, response);
                        if (verifyRes?.success) {
                            updatePayment(bookingId, { actionLoading: false, success: 'Payment verified and rental confirmed!' });
                            setActionMessage('Payment successful via Razorpay! Your rental is confirmed.');
                        } else {
                            updatePayment(bookingId, { actionLoading: false, error: verifyRes?.message || 'Verification failed.' });
                        }
                    } catch (vErr) {
                        updatePayment(bookingId, { actionLoading: false, error: vErr.message || 'Verification failed.' });
                    }
                },
                prefill: {
                    name: currentUser?.name || '',
                    email: currentUser?.email || '',
                },
                theme: { color: '#f97316' },
                modal: {
                    ondismiss: function () {
                        updatePayment(bookingId, { actionLoading: false });
                    }
                }
            };

            const rzp = new window.Razorpay(options);
            rzp.on('payment.failed', function (resp) {
                updatePayment(bookingId, { actionLoading: false, error: resp.error?.description || 'Payment failed.' });
            });
            rzp.open();
        } catch (err) {
            updatePayment(bookingId, { actionLoading: false, error: err.message || 'Payment initiation failed.' });
        }
    };

    // ── Return Item ───────────────────────────────────────────────────────────

    const isPickup = returnModal.kind === 'pickup';
    const submitCondition = async (e) => {
        e.preventDefault();
        if (!returnModal.bookingId) return;

        setReturnModal(prev => ({ ...prev, loading: true, error: '' }));

        try {
            const formData = new FormData();
            if (returnModal.note) formData.append(isPickup ? 'pickupNote' : 'returnNote', returnModal.note);
            if (returnModal.file) formData.append(isPickup ? 'pickupPhoto' : 'returnPhoto', returnModal.file);

            const { data } = await apiRequest(`/api/bookings/${returnModal.bookingId}/${isPickup ? 'pickup-condition' : 'return'}`, {
                method: 'PATCH',
                body: formData
            });

            if (data?.success) {
                setReturnModal({ show: false, bookingId: null, file: null, note: '', loading: false, error: '' });
                await loadData(viewMode);
            } else {
                setReturnModal(prev => ({ ...prev, error: data?.message || 'Failed to return item.' }));
            }
        } catch (err) {
            setReturnModal(prev => ({ ...prev, error: err.message || 'An error occurred.' }));
        } finally {
            setReturnModal(prev => ({ ...prev, loading: false }));
        }
    };

    // ── PDF Invoice ───────────────────────────────────────────────────────────

    const downloadHistory = async () => {
        setExportingHistory(true);
        setHistoryNotice('');
        try {
            // This endpoint returns every booking for the signed-in renter, including closed requests.
            const { data } = await apiRequest('/api/bookings/my');
            if (!Array.isArray(data?.data)) throw new Error('Could not read your booking history.');
            if (!saveBookingHistory(data.data.map(mapBookingToUI))) {
                setHistoryNotice('No past bookings to download yet.');
            }
        } catch (err) {
            setHistoryNotice(err.message || 'Could not download your booking history. Please try again.');
        } finally {
            setExportingHistory(false);
        }
    };

    const downloadInvoice = () => {
        if (!receiptModal.booking) return;
        const booking = receiptModal.booking;
        setPdfGenerating(true);

        try {
            const doc = createRentalPdf('portrait');
            const filename = renderReceipt(doc, booking);
            doc.save(filename);

        } catch (err) {
            console.error('PDF generation error:', err);
            alert('Failed to generate PDF. Make sure the page is fully loaded.');
        } finally {
            setPdfGenerating(false);
        }
    };

    // ── Logout ────────────────────────────────────────────────────────────────

    const handleLogout = (e) => {
    e.preventDefault();

    localStorage.removeItem('token');
    localStorage.removeItem('user');

    setIsLoggedIn(false);
    setCurrentUser(null);

    navigate('/login');
};

    // ── Derived display values ────────────────────────────────────────────────

    const firstName = currentUser ? (currentUser.name || currentUser.username || currentUser.userfname || 'User').split(' ')[0] : 'User';
    const savedImage = currentUser ? (localStorage.getItem('profileImage') || '../assets/profile.png') : '../assets/profile.png';
    const premiumText = (currentUser && currentUser.isPro) ? 'Pro Member' : 'Premium';

    const quoteExpired = paymentModal.quote && Date.now() >= new Date(paymentModal.quote.paymentDueAt).getTime();
    const paymentDisabled = paymentModal.actionLoading || Boolean(paymentModal.success) || quoteExpired;

    const tabs = historyTabs[viewMode];

    // ── Render ────────────────────────────────────────────────────────────────

    return (
        <>
            <video className="bg-video" autoPlay muted loop playsInline>
                <source src="../../assets/video.mp4" type="video/mp4" />
            </video>
            <div className="overlay" />

            <div className="page-wrapper" onClick={() => setShowProfileMenu(false)}>

                {/* ── Navbar ── */}
                <Navbar />

                {/* ── Main Content ── */}
                <main className="main-content">
                    <div className="page-header">
                        <div>
                            <h1 className="page-title">{viewMode === 'borrowing' ? 'My Rentals' : 'My Lending'}</h1>
                            <p className="page-subtitle">Track and manage your rental requests and listed items.</p>
                        </div>
                        {isLoggedIn && viewMode === 'borrowing' && (
                            <button type="button" className="btn-primary" onClick={downloadHistory} disabled={exportingHistory}>
                                {exportingHistory ? 'Preparing PDF…' : 'Download booking history'}
                            </button>
                        )}
                    </div>

                    {viewMode === 'borrowing' && historyNotice && <p role="status">{historyNotice}</p>}

                    {/* Mode Toggle: Borrowing vs Lending */}
                    <div style={{ display: 'flex', gap: 12, marginBottom: 24 }}>
                        <button
                            type="button"
                            className={`mode-toggle-btn borrowing-btn ${viewMode === 'borrowing' ? 'active' : ''}`}
                            onClick={() => handleModeChange('borrowing')}
                        >
                            Borrowing (My Bookings)
                        </button>
                        <button
                            type="button"
                            className={`mode-toggle-btn lending-btn ${viewMode === 'lending' ? 'active' : ''}`}
                            onClick={() => handleModeChange('lending')}
                        >
                            Lending (My Listed Items)
                        </button>
                    </div>

                    {actionMessage && (
                        <div style={{ background: 'rgba(16, 185, 129, 0.15)', border: '1px solid #10b981', color: '#10b981', padding: '12px 16px', borderRadius: 8, marginBottom: 20 }}>
                            {actionMessage}
                        </div>
                    )}

                    {/* Stats */}
                    <div className="stats-grid">
                        {viewMode === 'borrowing' ? (
                            <>
                                <div className="stat-card">
                                    <div className="stat-title">Total Rentals</div>
                                    <div className="stat-value">{stats.total}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Active</div>
                                    <div className="stat-value" style={{ color: '#10b981' }}>{stats.active}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Completed</div>
                                    <div className="stat-value" style={{ color: '#60a5fa' }}>{stats.completed}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Awaiting Inspection</div>
                                    <div className="stat-value" style={{ color: '#a855f7' }}>{stats.returned}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Finalized rental costs</div>
                                    <div className="stat-value">{formatCost(stats.spent)}</div>
                                </div>
                            </>
                        ) : (
                            <>
                                <div className="stat-card">
                                    <div className="stat-title">Pending Requests &amp; Payments</div>
                                    <div className="stat-value" style={{ color: '#f59e0b' }}>{stats.pending}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">On Loan</div>
                                    <div className="stat-value" style={{ color: '#10b981' }}>{stats.active}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Closed Loans</div>
                                    <div className="stat-value" style={{ color: '#60a5fa' }}>{stats.completed}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Returns to Inspect</div>
                                    <div className="stat-value">{stats.returned}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-title">Total Lending Requests</div>
                                    <div className="stat-value">{stats.total}</div>
                                </div>
                            </>
                        )}
                    </div>

                    {/* Filter Tabs */}
                    <div className="filter-tabs">
                        {Object.entries(tabs).map(([f, label]) => (
                            <button
                                key={f}
                                className={`filter-tab${currentFilter === f ? ' active' : ''}`}
                                onClick={() => setCurrentFilter(f)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>

                    {/* Orders List */}
                    <div className="orders-list">
                        {isLoading ? (
                            <div className="empty-state">
                                <div className="empty-icon">
                                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                                        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                                        <line x1="12" y1="22.08" x2="12" y2="12" />
                                    </svg>
                                </div>
                                <h3 className="empty-title">Loading bookings...</h3>
                                <p className="empty-sub">Please wait while we fetch the records.</p>
                            </div>
                        ) : apiError ? (
                            <div className="empty-state">
                                <div className="empty-icon">
                                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2">
                                        <circle cx="12" cy="12" r="10" />
                                        <line x1="12" y1="8" x2="12" y2="12" />
                                        <line x1="12" y1="16" x2="12.01" y2="16" />
                                    </svg>
                                </div>
                                <h3 className="empty-title">Unable to load bookings</h3>
                                <p className="empty-sub">{apiError}</p>
                            </div>
                        ) : displayedOrders.length === 0 ? (
                            <div className="empty-state">
                                <div className="empty-icon">
                                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                                        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                                        <line x1="12" y1="22.08" x2="12" y2="12" />
                                    </svg>
                                </div>
                                <h3 className="empty-title">
                                    No {currentFilter === 'All' ? (viewMode === 'borrowing' ? 'rentals' : 'items') : currentFilter.toLowerCase()} found
                                </h3>
                                <p className="empty-sub">
                                    {viewMode === 'borrowing' ? "Looks like you haven't booked anything in this category." : "No rental requests for your listed items in this category."}
                                </p>
                                {viewMode === 'borrowing' && (
                                    <Link to="/booking" className="btn-primary">Explore Rentals</Link>
                                )}
                            </div>
                        ) : (
                            displayedOrders.map(item => {
                                const statusClass = `status-${item.status.toLowerCase()}`;
                                const dateStr = item.startDate
                                    ? `${formatDate(item.startDate)} - ${formatDate(item.endDate)}`
                                    : 'Dates TBD';

                                return (
                                    <div className="order-card" key={item.id}>
                                        <div className="order-info-wrapper">
                                            <img
                                                src={item.itemImage}
                                                alt={item.itemTitle}
                                                className="order-img"
                                                referrerPolicy="no-referrer"
                                                onError={(e) => {
                                                    const fb = getCategoryFallback(item.category);
                                                    if (e.target.src !== fb && !e.target.src.endsWith(fb)) {
                                                        e.target.src = fb;
                                                    }
                                                }}
                                            />
                                            <div className="order-details">
                                                <h4 className="order-title">{item.itemTitle}</h4>
                                                <div className="order-meta">
                                                    {viewMode === 'borrowing' ? (
                                                        <>Lender: <span>{item.lenderName}</span></>
                                                    ) : (
                                                        <>Renter: <span>{item.renterName}</span></>
                                                    )}
                                                </div>
                                                <div className="order-meta">Dates: <span>{dateStr} ({item.duration} {item.duration === 1 ? 'day' : 'days'})</span></div>
                                                {item.status === 'Approved' && item.paymentStatus === 'AWAITING_PAYMENT' && (
                                                    <div className="order-meta" style={{ color: '#f59e0b', fontWeight: 600 }}>
                                                        ⏳ Payment due: {countdowns['due_' + item.id] || 'Calculating...'}
                                                    </div>
                                                )}
                                                {item.status === 'Approved' && item.paymentStatus === 'PAID' && (
                                                    <div className="order-meta" style={{ color: '#10b981', fontWeight: 600 }}>
                                                        ✅ Paid · Ready for rental start
                                                    </div>
                                                )}
                                                {item.status === 'Active' && (
                                                    <div className="order-meta" style={{ color: '#2563eb', fontWeight: 600 }}>
                                                        ⏱️ {countdowns[item.id] || 'Calculating...'}
                                                    </div>
                                                )}
                                                {item.status === 'Returned' && (
                                                    <div className="order-meta" style={{ color: '#3b82f6', fontWeight: 600 }}>
                                                        📦 Item Returned · Awaiting lender inspection & deposit release
                                                    </div>
                                                )}
                                                {item.status === 'Overdue' && (
                                                    <div className="order-meta" style={{ color: '#ef4444', fontWeight: 600 }}>
                                                        ⚠️ Rental is Overdue
                                                    </div>
                                                )}
                                                {item.status === 'Disputed' && (
                                                    <div className="order-meta" style={{ color: '#f59e0b', fontWeight: 600 }}>
                                                        ⚠️ Disputed: {item.disputeReason || 'Damage reported'}
                                                    </div>
                                                )}
                                                <div className={`order-status-badge ${statusClass}`}>
                                                    {item.status === 'Approved'
                                                        ? (item.paymentStatus === 'PAID' ? 'Approved (Paid)' : 'Approved (Payment Due)')
                                                        : item.status === 'Returned' ? tabs.Returned : item.status}
                                                </div>
                                                {['Active', 'Overdue', 'Returned', 'Completed', 'Disputed'].includes(item.status) &&
                                                    <ConditionComparison bookingId={item.id} />}
                                                <RentalExtension item={item} borrowing={viewMode === 'borrowing'} refresh={() => loadData(viewMode)} />
                                                {actionError[item.id] && (
                                                    <div style={{ color: '#ef4444', fontSize: '0.8rem', marginTop: 4 }}>
                                                        {actionError[item.id]}
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <div className="order-actions" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                                            <div className="order-price">
                                                {item.costs.finalCostPaise == null
                                                    ? `Amount paid · ${formatCost(item.costs.amountPaidPaise)}`
                                                    : `Final rental cost · ${formatCost(item.costs.finalCostPaise)}`}
                                            </div>
                                            {item.costs.state === 'Awaiting payment' && (
                                                <div className="order-meta">Quoted total · {formatCost(item.quotePaise)}</div>
                                            )}
                                            {item.costs.finalCostPaise == null && <div className="order-meta">{item.costs.state}</div>}
                                            
                                            {!['Cancelled', 'Rejected'].includes(item.status) && (
                                                <button
                                                    type="button"
                                                    className="btn-receipt"
                                                    disabled={openingChatId !== null || actionLoading[item.id]}
                                                    onClick={() => openBookingChat(item.id)}
                                                >
                                                    {openingChatId === item.id ? 'Opening chat…' : viewMode === 'borrowing' ? 'Message lender' : 'Message renter'}
                                                </button>
                                            )}

                                            {/* Actions for Borrower */}
                                            {viewMode === 'borrowing' && (
                                                <>
                                                    {item.status === 'Active' && !item.pickupConditionAt && new Date(item.endDate) > Date.now() && (
                                                        <button type="button" className="btn-receipt" onClick={() => setReturnModal({
                                                            show: true, kind: 'pickup', bookingId: item.id, file: null, note: '', loading: false, error: ''
                                                        })}>Record pickup condition</button>
                                                    )}
                                                    {item.status === 'Approved' && item.paymentStatus === 'AWAITING_PAYMENT' && (
                                                        <button
                                                            className="btn-primary"
                                                            style={{
                                                                padding: '8px 16px',
                                                                fontSize: 13,
                                                                backgroundColor: '#f97316',
                                                                borderColor: '#f97316',
                                                                color: '#fff',
                                                                borderRadius: 6,
                                                                cursor: 'pointer',
                                                                fontWeight: 600,
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                gap: 6
                                                            }}
                                                            onClick={() => setSearchParams(prev => {
                                                                const next = new URLSearchParams(prev);
                                                                next.set('pay', item.id);
                                                                return next;
                                                            })}
                                                        >
                                                            💳 Pay Now · {formatCost(item.quotePaise)}
                                                        </button>
                                                    )}
                                                    {['Pending', 'Approved'].includes(item.status) && item.paymentStatus !== 'PAID' && (
                                                        <button
                                                            className="btn-danger"
                                                            style={{ padding: '6px 12px', fontSize: 13, backgroundColor: '#ef4444', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                                                            onClick={() => handleCancelBooking(item.id)}
                                                            disabled={actionLoading[item.id]}
                                                        >
                                                            {actionLoading[item.id] ? 'Cancelling...' : 'Cancel Booking'}
                                                        </button>
                                                    )}
                                                    {['Active', 'Overdue'].includes(item.status) && (
                                                        <button
                                                            className="btn-primary"
                                                            style={{ padding: '6px 12px', fontSize: 13, backgroundColor: '#a855f7', borderColor: '#a855f7' }}
                                                            onClick={() => setReturnModal({ show: true, bookingId: item.id, file: null, note: '', loading: false, error: '' })}
                                                        >
                                                            Return Item
                                                        </button>
                                                    )}
                                                </>
                                            )}

                                            {/* Actions for Lender */}
                                            {viewMode === 'lending' && (
                                                <>
                                                    {item.status === 'Pending' && (
                                                        <div style={{ display: 'flex', gap: 6 }}>
                                                            <button
                                                                className="btn-primary"
                                                                style={{ padding: '6px 12px', fontSize: 13, backgroundColor: '#10b981', borderColor: '#10b981', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
                                                                onClick={() => handleApproveBooking(item.id)}
                                                                disabled={actionLoading[item.id]}
                                                            >
                                                                {actionLoading[item.id] ? 'Approving...' : 'Approve'}
                                                            </button>
                                                            <button
                                                                className="btn-danger"
                                                                style={{ padding: '6px 12px', fontSize: 13, backgroundColor: '#ef4444', borderColor: '#ef4444', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
                                                                onClick={() => handleRejectBooking(item.id)}
                                                                disabled={actionLoading[item.id]}
                                                            >
                                                                {actionLoading[item.id] ? 'Rejecting...' : 'Reject'}
                                                            </button>
                                                        </div>
                                                    )}
                                                    {item.status === 'Approved' && (
                                                        <div style={{ fontSize: '0.85rem', color: item.paymentStatus === 'PAID' ? '#10b981' : '#f59e0b', fontWeight: 500, textAlign: 'right' }}>
                                                            {item.paymentStatus === 'PAID' ? '✅ Paid · Ready for handover' : '⏳ Awaiting renter payment'}
                                                        </div>
                                                    )}
                                                    {item.status === 'Returned' && (
                                                        <div style={{ display: 'flex', gap: 6 }}>
                                                            <button
                                                                className="btn-primary"
                                                                style={{ padding: '6px 12px', fontSize: 13, backgroundColor: '#10b981', borderColor: '#10b981', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
                                                                onClick={() => handleConfirmReturn(item.id)}
                                                                disabled={actionLoading[item.id]}
                                                            >
                                                                {actionLoading[item.id] ? 'Confirming...' : 'Confirm Return'}
                                                            </button>
                                                        </div>
                                                    )}
                                                </>
                                            )}

                                            {viewMode === 'borrowing' && item.status === 'Completed' &&
                                                (item.fundsState === 'SETTLED' || item.costs.finalCostPaise != null) ? (
                                                <Link className="btn-receipt" to={`/booking-history?receipt=${item.id}`}>Download receipt</Link>
                                            ) : (
                                                <button className="btn-receipt" onClick={() => setReceiptModal({ show: true, booking: item })}>
                                                    View Receipt
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </main>

                {/* ── Footer ── */}
                <footer className="site-footer">
                    <div className="footer-inner">
                        <div className="footer-brand">
                            <div className="logo">Rent<span>Flow</span></div>
                            <p>Smart dynamic rental platform.</p>
                        </div>
                        <div className="footer-links">
                            <div className="footer-col">
                                <p className="footer-col-title">Platform</p>
                                <Link to="/">Home</Link>
                                <Link to="/booking">Explore Rentals</Link>
                                <Link to="/create-listing">Post Listing</Link>
                                <Link to="/premium">Pricing</Link>
                            </div>
                            <div className="footer-col">
                                <p className="footer-col-title">User</p>
                                <Link to="/profile">Profile</Link>
                                <Link to="/booking-history">My Rentals</Link>
                            </div>
                            <div className="footer-col">
                                <p className="footer-col-title">Company</p>
                                <Link to="/about">About Us</Link>
                                <Link to="/contact">Contact &amp; FAQ</Link>
                            </div>
                        </div>
                    </div>
                    <div className="footer-bottom">
                        <p>©2026 RentFlow. All rights reserved.</p>
                        <p className="footer-tech">Built by Team RentFlow · Secured by Razorpay</p>
                    </div>
                </footer>
            </div>

            {/* ── Receipt Modal ── */}
            <div
                className={`modal-backdrop${receiptModal.show ? ' show' : ''}`}
                id="receipt-modal"
                onClick={e => { if (e.target.id === 'receipt-modal') closeReceipt(); }}
            >
                <div className="modal-card">
                    <button className="modal-close" onClick={closeReceipt}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                    </button>

                    {receiptModal.message && (
                        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span>{receiptModal.message}</span>
                            {receiptModal.error && (
                                <button type="button" className="btn-receipt" onClick={() => setReceiptAttempt(a => a + 1)}>Retry</button>
                            )}
                        </div>
                    )}
                    {receiptModal.booking && (
                        <div id="receipt-content">
                            <h3 className="modal-title">Rental Receipt</h3>

                            <div className="receipt-header">
                                <div className="receipt-item-name" id="receipt-item">
                                    {receiptModal.booking.itemTitle}
                                </div>
                                <div className="receipt-lender" id="receipt-lender">
                                    Lender: {receiptModal.booking.lenderName}
                                </div>
                                <div className="receipt-lender" id="receipt-dates" style={{ marginTop: 4 }}>
                                    {formatDate(receiptModal.booking.startDate)} to {formatDate(receiptModal.booking.endDate)}
                                </div>
                            </div>

                            <div className="receipt-breakdown">
                                {costRows(receiptModal.booking.costs)
                                    .filter(([label, value]) => label !== 'Final rental cost' || value !== 'Awaiting settlement')
                                    .map(([label, value]) => (
                                    <div key={label} className={label === 'Final rental cost' ? 'receipt-row total-row' : 'receipt-row'}>
                                        <span>{label}</span>
                                        <span>{value}</span>
                                    </div>
                                ))}
                                <PendingSettlementNote costs={receiptModal.booking.costs} />
                            </div>
                        </div>
                    )}

                    {receiptModal.booking && <button
                        className="btn-primary-full"
                        id="btn-download-receipt"
                        onClick={downloadInvoice}
                        disabled={pdfGenerating}
                    >
                        {pdfGenerating ? 'Generating PDF...' : 'Download receipt PDF'}
                    </button>}
                </div>
            </div>

            {/* ── Return Modal ── */}
            <div
                className={`modal-backdrop${returnModal.show ? ' show' : ''}`}
                id="return-modal"
                onClick={e => { if (e.target.id === 'return-modal') setReturnModal(m => ({ ...m, show: false })); }}
            >
                <div className="modal-card">
                    <button className="modal-close" onClick={() => setReturnModal(m => ({ ...m, show: false }))} disabled={returnModal.loading}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                    </button>

                    <h3 className="modal-title">{isPickup ? 'Record pickup condition' : 'Return Item'}</h3>
                    {returnModal.error && (
                        <div style={{ color: '#ef4444', marginBottom: 15, fontSize: '0.9rem' }}>{returnModal.error}</div>
                    )}
                    <form key={String(returnModal.show) + returnModal.bookingId + returnModal.kind} onSubmit={submitCondition}>
                        <div style={{ marginBottom: 15 }}>
                            <label style={{ display: 'block', marginBottom: 5, color: '#b0b8c6', fontSize: '0.9rem' }}>{isPickup ? 'Pickup photo (required)' : 'Return photo (required)'}</label>
                            <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                required
                                onChange={e => setReturnModal(prev => ({ ...prev, file: e.target.files[0] }))}
                                style={{ width: '100%', padding: '10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff' }}
                            />
                        </div>
                        <div style={{ marginBottom: 20 }}>
                            <label style={{ display: 'block', marginBottom: 5, color: '#b0b8c6', fontSize: '0.9rem' }}>{isPickup ? 'Pickup condition note (required)' : 'Return note (optional)'}</label>
                            <textarea
                                rows="3"
                                placeholder={isPickup ? 'Describe the condition at pickup' : 'Describe the condition at return'}
                                required={isPickup}
                                maxLength={500}
                                value={returnModal.note}
                                onChange={e => setReturnModal(prev => ({ ...prev, note: e.target.value }))}
                                style={{ width: '100%', padding: '10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff' }}
                            ></textarea>
                        </div>
                        <button
                            type="submit"
                            className="btn-primary-full"
                            disabled={returnModal.loading}
                        >
                            {returnModal.loading ? 'Saving…' : isPickup ? 'Save pickup record' : 'Confirm Return'}
                        </button>
                    </form>
                </div>
            </div>


            {/* ── Payment Modal (Pay After Approval) ── */}
            <div
                className={`modal-backdrop${paymentId !== null && paymentModal.booking?.id === paymentId ? ' show' : ''}`}
                id="payment-modal"
                onClick={e => { if (e.target.id === 'payment-modal' && !paymentModal.actionLoading) closePaymentModal(); }}
            >
                <div className="modal-card" style={{ maxWidth: 520 }}>
                    <button
                        className="modal-close"
                        onClick={closePaymentModal}
                        disabled={paymentModal.actionLoading}
                    >
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                    </button>

                    <h3 className="modal-title">Pay for Rental</h3>
                    {paymentModal.quote && (
                        <p style={{ color: '#94a3b8', fontSize: '0.9rem', marginBottom: 16 }}>
                            Lender approved your request for <strong style={{ color: '#fff' }}>{paymentModal.booking.itemTitle}</strong>. Complete payment to confirm and lock in your rental.
                        </p>
                    )}

                    {paymentModal.error && (
                        <div style={{ background: 'rgba(239, 68, 68, 0.15)', border: '1px solid #ef4444', color: '#fca5a5', padding: '10px 14px', borderRadius: 8, marginBottom: 16, fontSize: '0.88rem' }}>
                            ⚠️ {paymentModal.error}
                        </div>
                    )}

                    {paymentModal.success && (
                        <div style={{ background: 'rgba(16, 185, 129, 0.15)', border: '1px solid #10b981', color: '#6ee7b7', padding: '10px 14px', borderRadius: 8, marginBottom: 16, fontSize: '0.88rem' }}>
                            ✅ {paymentModal.success}
                        </div>
                    )}

                    {paymentModal.loading ? (
                        <div style={{ textAlign: 'center', padding: '30px 0', color: '#94a3b8' }}>
                            <div className="spinner" style={{ margin: '0 auto 12px' }}></div>
                            Calculating payment quote...
                        </div>
                    ) : paymentModal.quote ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            {/* Cost Breakdown */}
                            <div style={{ background: 'rgba(255, 255, 255, 0.04)', borderRadius: 10, padding: '14px 16px', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: '0.9rem', color: '#cbd5e1' }}>
                                    <span>Rental Fee ({paymentModal.quote.rentalDays} days):</span>
                                    <span style={{ fontWeight: 600 }}>₹{(paymentModal.quote.rentalPaise / 100).toLocaleString('en-IN')}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: '0.9rem', color: '#cbd5e1' }}>
                                    <span>Refundable Security Deposit:</span>
                                    <span style={{ fontWeight: 600 }}>₹{(paymentModal.quote.depositPaise / 100).toLocaleString('en-IN')}</span>
                                </div>
                                {paymentModal.quote.platformFeePaise > 0 && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: '0.9rem', color: '#cbd5e1' }}>
                                        <span>Platform Fee:</span>
                                        <span style={{ fontWeight: 600 }}>₹{(paymentModal.quote.platformFeePaise / 100).toLocaleString('en-IN')}</span>
                                    </div>
                                )}
                                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.1)', paddingTop: 10, marginTop: 4, display: 'flex', justifyContent: 'space-between', fontSize: '1.05rem', fontWeight: 700, color: '#f97316' }}>
                                    <span>Total Due:</span>
                                    <span>₹{(paymentModal.quote.totalAmountPaise / 100).toLocaleString('en-IN')}</span>
                                </div>
                            </div>

                            {/* Wallet Balance Card */}
                            <div style={{ background: 'rgba(59, 130, 246, 0.08)', borderRadius: 10, padding: '12px 16px', border: '1px solid rgba(59, 130, 246, 0.25)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div>
                                    <div style={{ fontSize: '0.78rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#93c5fd' }}>Available Wallet Balance</div>
                                    <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#fff', marginTop: 2 }}>
                                        ₹{(paymentModal.quote.walletBalancePaise / 100).toLocaleString('en-IN')}
                                    </div>
                                </div>
                                {paymentModal.quote.canPayWithWallet ? (
                                    <span style={{ fontSize: '0.8rem', color: '#10b981', fontWeight: 600, background: 'rgba(16, 185, 129, 0.15)', padding: '4px 8px', borderRadius: 6 }}>
                                        Sufficient Balance
                                    </span>
                                ) : (
                                    <span style={{ fontSize: '0.8rem', color: '#f59e0b', fontWeight: 600, background: 'rgba(245, 158, 11, 0.15)', padding: '4px 8px', borderRadius: 6 }}>
                                        Shortfall: ₹{(paymentModal.quote.shortfallPaise / 100).toLocaleString('en-IN')}
                                    </span>
                                )}
                            </div>

                            {/* Payment Deadline Countdown */}
                            {paymentModal.quote.paymentDueAt && (
                                <div style={{ fontSize: '0.85rem', color: '#f59e0b', textAlign: 'center', fontWeight: 500 }}>
                                    {quoteExpired ? 'Payment window expired' : 'Pay by'} · {formatDate(paymentModal.quote.paymentDueAt)}
                                </div>
                            )}

                            {/* Payment Action Buttons */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 6 }}>
                                {/* Option 1: Pay 100% from Wallet */}
                                <button
                                    type="button"
                                    className="btn-primary-full"
                                    style={{
                                        backgroundColor: paymentModal.quote.canPayWithWallet ? '#10b981' : '#334155',
                                        borderColor: paymentModal.quote.canPayWithWallet ? '#10b981' : '#334155',
                                        cursor: paymentModal.quote.canPayWithWallet ? 'pointer' : 'not-allowed',
                                        opacity: paymentModal.quote.canPayWithWallet ? 1 : 0.65
                                    }}
                                    disabled={!paymentModal.quote.canPayWithWallet || paymentDisabled}
                                    onClick={() => handlePayFromWallet(paymentModal.booking.id)}
                                >
                                    {paymentModal.actionLoading ? 'Processing...' : `Pay Full from Wallet (₹${(paymentModal.quote.totalAmountPaise / 100).toLocaleString('en-IN')})`}
                                </button>

                                {/* Option 2: Split Payment (Use wallet + pay remainder via Razorpay) */}
                                {paymentModal.quote.walletBalancePaise > 0 && !paymentModal.quote.canPayWithWallet && (
                                    <button
                                        type="button"
                                        className="btn-primary-full"
                                        style={{ backgroundColor: '#6366f1', borderColor: '#6366f1' }}
                                        disabled={paymentDisabled}
                                        onClick={() => handlePayWithRazorpay(paymentModal.booking.id, true)}
                                    >
                                        {paymentModal.actionLoading ? 'Connecting...' : `Split: Use Wallet (₹${(paymentModal.quote.walletBalancePaise / 100).toLocaleString('en-IN')}) + Pay Remainder (₹${(paymentModal.quote.shortfallPaise / 100).toLocaleString('en-IN')})`}
                                    </button>
                                )}

                                {/* Option 3: Pay Full via Razorpay */}
                                <button
                                    type="button"
                                    className="btn-primary-full"
                                    style={{ backgroundColor: '#f97316', borderColor: '#f97316' }}
                                    disabled={paymentDisabled}
                                    onClick={() => handlePayWithRazorpay(paymentModal.booking.id, false)}
                                >
                                    {paymentModal.actionLoading ? 'Connecting Gateway...' : `Pay Full via Razorpay (₹${(paymentModal.quote.totalAmountPaise / 100).toLocaleString('en-IN')})`}
                                </button>
                            </div>
                        </div>
                    ) : null}
                </div>
            </div>
        </>
    );
}
