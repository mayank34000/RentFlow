import React from 'react';
import { Link } from 'react-router-dom';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import './styles/policy.css';

const POLICY_HIGHLIGHTS = [
    {
        title: 'No Data Selling',
        description: 'RentFlow never sells, rents, or trades your personal information to third-party advertisers.',
    },
    {
        title: 'Escrow & Razorpay Security',
        description: 'Payments are verified server-side via Razorpay, and deposits are safely tracked in wallet escrow.',
    },
    {
        title: 'Transparent Moderation',
        description: 'Condition photos and booking chat logs are used strictly for dispute resolution and platform safety.',
    },
];

export default function Policy() {
    return (
        <>
            <video className="policy-bg-video" autoPlay muted loop playsInline>
                <source src="/assets/video.mp4" type="video/mp4" />
            </video>
            <div className="policy-overlay" />

            <Navbar />

            <div className="policy-page-wrapper">
                <section className="policy-hero">
                    <p className="policy-eyebrow">LEGAL &amp; TRUST</p>
                    <h1 className="policy-hero-title">
                        Rent<span style={{ color: 'var(--primary-orange)' }}>Flow</span> Privacy Policy
                    </h1>
                    <p className="policy-hero-subtitle">
                        How we collect, use, store, and protect your data across peer-to-peer listings,
                        bookings, real-time chat, and wallet transactions.
                    </p>
                    <div className="policy-updated-badge">
                        <span className="policy-updated-dot" />
                        Effective Date: December 2026
                    </div>
                </section>

                <main className="policy-container">
                    <div className="policy-summary-grid">
                        {POLICY_HIGHLIGHTS.map((item) => (
                            <div key={item.title} className="policy-summary-card">
                                <h3>{item.title}</h3>
                                <p>{item.description}</p>
                            </div>
                        ))}
                    </div>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">1</span>
                            <h2>Information We Collect</h2>
                        </div>
                        <p>
                            We only collect data required to operate the RentFlow marketplace, secure your account,
                            and connect renters with item owners:
                        </p>
                        <ul className="policy-list">
                            <li>
                                <strong>Account &amp; Profile Details:</strong> Full name, email address, hashed password,
                                role (user or admin), Premium membership status, and optional profile photo.
                            </li>
                            <li>
                                <strong>Authentication &amp; Verification:</strong> JWT session tokens, hashed email OTP
                                codes (with expiry and attempt limits), and Google OAuth profile identifiers when you
                                choose Google Sign-In.
                            </li>
                            <li>
                                <strong>Listings &amp; Media:</strong> Item titles, descriptions, categories, condition,
                                pricing (per day, week, or month), city/location, amenities, and uploaded photos or videos.
                            </li>
                            <li>
                                <strong>Bookings &amp; Condition Proof:</strong> Rental dates, price and deposit breakdowns,
                                pickup details, booking extensions, and pickup/return condition photos.
                            </li>
                            <li>
                                <strong>Messages &amp; Support:</strong> Real-time booking chat messages, read receipts,
                                conversation reports, star-rating feedback, and Contact Us submissions.
                            </li>
                        </ul>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">2</span>
                            <h2>How We Use Your Information</h2>
                        </div>
                        <ul className="policy-list">
                            <li>Create and authenticate your RentFlow account, including OTP verification and password resets.</li>
                            <li>Display rental listings, filter by city/category/price, and check date availability.</li>
                            <li>Process booking approvals, extensions, returns, settled PDF receipts, and email notifications.</li>
                            <li>Enable real-time two-party chat between renter and owner for each booking.</li>
                            <li>Prevent fraud, enforce rate limits on sensitive endpoints, and resolve disputes or reports.</li>
                        </ul>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">3</span>
                            <h2>Payments, Wallet &amp; Escrow</h2>
                        </div>
                        <p>
                            Online payments, wallet top-ups, and RentFlow Premium purchases are processed through{' '}
                            <strong>Razorpay</strong> with server-side signature verification. RentFlow never stores
                            your credit/debit card numbers, UPI PINs, or bank login credentials.
                        </p>
                        <p>
                            Your in-app <strong>RentFlow Wallet</strong> records balances and ledger entries in integer
                            paise. Security deposits and active rental funds are held in escrow until the owner
                            confirms the item return or an administrator resolves any open dispute.
                        </p>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">4</span>
                            <h2>Third-Party Services</h2>
                        </div>
                        <p>
                            RentFlow integrates with trusted infrastructure providers solely to deliver core platform
                            features:
                        </p>
                        <ul className="policy-list">
                            <li><strong>Razorpay:</strong> Payment processing and signature verification.</li>
                            <li><strong>Cloudinary:</strong> Hosting and delivery of listing media and profile images.</li>
                            <li><strong>Google OAuth:</strong> Optional one-click account sign-in.</li>
                            <li><strong>Resend / SMTP Email:</strong> Delivery of OTPs, booking approvals, and PDF receipts.</li>
                        </ul>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">5</span>
                            <h2>Disputes, Safety &amp; Platform Transactions</h2>
                        </div>
                        <p>
                            To protect both renters and owners, administrators may review reported conversations,
                            booking timelines, and pickup/return condition photos when mediating a dispute or
                            moderating listings.
                        </p>
                        <p>
                            RentFlow protections—including wallet escrow, settled receipts, and dispute mediation—apply
                            exclusively to bookings completed through the RentFlow platform. We cannot verify or
                            guarantee transactions conducted offline.
                        </p>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">6</span>
                            <h2>Your Rights &amp; Data Retention</h2>
                        </div>
                        <p>
                            You can review and update your profile details and profile photo anytime from your{' '}
                            <Link to="/profile" style={{ color: 'var(--primary-orange)', textDecoration: 'none', fontWeight: 600 }}>
                                Profile
                            </Link>{' '}
                            page. Booking records, wallet ledger entries, and receipts are retained as needed for
                            accounting, dispute resolution, and legal compliance.
                        </p>
                        <p>
                            If you wish to request account deletion or ask questions about your stored data, please
                            reach out to our team through the Contact &amp; FAQ page.
                        </p>
                    </article>

                    <article className="policy-card">
                        <div className="policy-card-header">
                            <span className="policy-section-num">7</span>
                            <h2>Updates to This Policy</h2>
                        </div>
                        <p>
                            We may update this Privacy Policy as RentFlow evolves. Any changes will be posted on this
                            page with an updated effective date, and significant updates may also be sent to your
                            registered email address.
                        </p>
                    </article>

                    <div className="policy-cta-card">
                        <div>
                            <h3>Questions about your privacy?</h3>
                            <p>Reach out to the RentFlow team for any data, security, or policy inquiries.</p>
                        </div>
                        <Link to="/contact" className="policy-cta-btn">
                            Contact Support
                        </Link>
                    </div>
                </main>

                <Footer />
            </div>
        </>
    );
}
