# RentFlow

**Live Deployments**

- 🌐 **Frontend:** https://rentflow-two-murex.vercel.app/
- ⚙️ **Backend API:** https://rentflow-backend-k7lx.onrender.com

---

RentFlow is a full-stack peer-to-peer rental marketplace. Owners list items, renters book them for a date range and pay online (Razorpay or in-app wallet), both sides chat in real time, and items are returned with photo proof. Administrators get a dashboard for moderation, reports and platform analytics.

The project has separate experiences for renters, owners (listers) and administrators, backed by a REST API, MongoDB and Socket.IO.

✨ Features
🔐 Authentication & Accounts
Email/password signup and login with JWT sessions
Google Sign-In
Email OTP verification
Forgot-password flow with OTP (expiry and attempt limits)
Profile management and profile image upload (Cloudinary)
Role-based access (user and admin)
Rate-limited login, OTP and payment endpoints
🏠 Rental Marketplace
Browse available listings
Search by keyword; filter by category, city and price range
Item condition, per day / week / month pricing
Availability checking for selected dates
📋 Listing Management
Create, edit and delete listings (image/video upload)
City/location, description and amenities
Listing status: Active, Hidden, Deleted
View count tracking, "My listings" view and incoming booking requests
📅 Booking System
Price breakdown (rental subtotal + security deposit)
Owner approves or rejects requests; renter or admin can cancel
Pay by Razorpay (server-side signature verification) or wallet
Booking extensions (request, approve, pay)
Pickup details and pickup / return condition photos
Return flow confirmed by the owner, with disputes
Settled receipts (PDF) and receipt emails
Booking history for renters and owners
Statuses: Pending, Approved, Active, Returned, Completed, Cancelled, Rejected, Expired, Overdue, Disputed
👛 Wallet
Closed-loop wallet balance in integer paise, with funds locked in escrow for active rentals
Top-up via Razorpay with verification and pending-top-up checks
Wallet ledger and optional platform fee
💬 Real-Time Chat & Notifications
One conversation per booking between renter and owner (Socket.IO)
Read receipts, presence state, archive and report a conversation
In-app notifications (booking, message, review, confirmed, expiring)
👑 Premium
Premium Pass paid through Razorpay or wallet
Renewals extend the existing premium period
👨‍💼 Admin Dashboard
Manage users, listings and bookings (status changes, cancel, remove)
Review and resolve chat reports (live updates over sockets)
Moderate feedback
Platform analytics (Chart.js)
💬 Feedback & Support
Star-rating feedback with comments
Contact form and FAQ page
🎨 UI/UX
Responsive design with mobile navigation
Dark theme with light-theme support
Background videos, toast notifications and modal dialogs
🛠️ Tech Stack
Technology	Purpose
React 19 + Vite	Primary frontend (CE3)
React Router 7	Client-side routing
Chart.js / react-chartjs-2	Analytics charts
Node.js + Express 4	REST API (CE2)
MongoDB + Mongoose 8	Database and models
Socket.IO	Real-time chat and admin report updates
JWT, bcrypt	Authentication and password hashing
Google OAuth (google-auth-library, @react-oauth/google)	Google Sign-In
Razorpay	Payments and wallet top-ups
Multer	File uploads (listing, pickup and return photos)
Cloudinary	Listing and profile media storage
Nodemailer / Resend	OTP, approval and receipt emails
jsPDF	Receipt PDFs
express-rate-limit	Rate limiting
node:test	Backend tests
HTML / CSS / vanilla JS	Static prototype (CE1)
📁 Project Structure
RentFlow/
├── CE1/                          # Static HTML/CSS/JS prototype
│   ├── html/  css/  js/  assets/
│   └── server.js                 # Small Express server (port 5501)
│
├── CE2/                          # Backend API
│   ├── server.js                 # Express + Socket.IO entry point
│   ├── createAdmin.js            # Create/promote an admin user
│   ├── config/                   # db.js, cloudinary.js
│   ├── controllers/              # auth, listing, booking, payment, wallet,
│   │                             # chat, notification, contact
│   ├── middleware/               # auth, admin, optionalAuth, chatAuth, upload,
│   │                             # paymentLimiter, errorHandler, requestLogger
│   ├── models/                   # User, Listing, Booking, Wallet, WalletLedger,
│   │                             # TopupOrder, Conversation, Message, Notification,
│   │                             # Report, Feedback, ContactMessage, Otp
│   ├── routes/                   # auth, listings, bookings, payment, wallet, chat,
│   │                             # notifications, feedback, contact, admin
│   ├── sockets/chatSocket.js     # Real-time chat events
│   ├── utils/                    # emailService, sendMail, receiptEmail, receiptPdf,
│   │                             # money, validate, syncListings, saveChatMessage
│   ├── tests/                    # node:test suites
│   ├── uploads/                  # Uploaded files (git-ignored)
│   ├── RentFlow-Admin-Stage2.postman_collection.json
│   ├── RentFlow.postman_environment.json
│   └── .env.example
│
├── CE3/                          # Primary React + Vite frontend
│   ├── src/
│   │   ├── components/           # Navbar, Footer
│   │   ├── services/api.js       # API base URL and auth helpers
│   │   ├── styles/               # Page and theme CSS
│   │   ├── routes.jsx            # Route table
│   │   └── *.jsx                 # Page components
│   ├── public/
│   └── .env.example
│
└── README.md


## 🖼️ Project Screenshots

The screenshots below show the main RentFlow user and administrator experiences.

### 🔐 Sign Up
<p align="center">
  <img src="CE3/public/assets/01-signup.png.png" alt="RentFlow sign-up page" width="900">
</p>

### 🔑 Login with Password
<p align="center">
  <img src="CE3/public/assets/02-login-password.png" alt="RentFlow login with password" width="900">
</p>

### ✉️ Login with Email OTP
<p align="center">
  <img src="CE3/public/assets/03-login-otp-collage.png" alt="RentFlow email OTP login" width="900">
</p>

### 🏠 Homepage
<p align="center">
  <img src="CE3/public/assets/05-homepage.png" alt="RentFlow homepage" width="900">
</p>

### 🔎 Explore Rentals
<p align="center">
  <img src="CE3/public/assets/06-explore-rentals.png" alt="Browse and filter rental listings" width="900">
</p>

### 📋 My Rentals
<p align="center">
  <img src="CE3/public/assets/07-my-rentals.png" alt="Renter bookings and rental status dashboard" width="900">
</p>

### 👑 RentFlow Premium
<p align="center">
  <img src="CE3/public/assets/08-premium.png" alt="RentFlow Premium membership page" width="900">
</p>

### ➕ Create a Listing
<p align="center">
  <img src="CE3/public/assets/09-create-listing.png" alt="Create a rental listing with live preview" width="900">
</p>

### 📞 Contact & FAQ
<p align="center">
  <img src="CE3/public/assets/10-contact-faq.png" alt="Contact support and frequently asked questions" width="900">
</p>

### 👤 User Profile
<p align="center">
  <img src="CE3/public/assets/11-user-profile.png" alt="RentFlow user profile" width="900">
</p>

### ⚙️ Account Settings
<p align="center">
  <img src="CE3/public/assets/12-settings.png" alt="RentFlow account settings and appearance preferences" width="900">
</p>

### 🗨️ Chat
<p align="center">
  <img src="CE3/public/assets/13-chat.png" alt="RentFlow chat " width="900">
</p>



🚀 Getting Started
Prerequisites
Node.js 18 or newer
A MongoDB database (a free MongoDB Atlas cluster works)
Optional, per feature: Razorpay test keys, Google OAuth client ID, Cloudinary account, SMTP/Resend credentials
1. Clone the repository
bash
git clone https://github.com/<your-username>/RentFlow.git
cd RentFlow
2. Start the backend (CE2)
bash
cd CE2
npm install
cp .env.example .env      # fill in your values
npm run dev               # nodemon (use "npm start" for plain node)

The API runs on http://localhost:5002 (set via PORT in .env). Verify with:

bash
curl http://localhost:5002/api/health
3. Start the frontend (CE3)
bash
cd CE3
npm install
cp .env.example .env      # set VITE_GOOGLE_CLIENT_ID, VITE_RAZORPAY_KEY_ID
npm run dev

The app runs on http://localhost:5173. In development, leave VITE_API_URL blank: Vite proxies /api, /socket.io and /uploads to http://localhost:5002.

Other scripts: npm run build, npm run preview, npm run lint.

4. (Optional) Static prototype (CE1)
bash
cd CE1
npm install
npm start                 # http://localhost:5501
🔧 Environment Variables
Backend (CE2/.env)
Variable	Required	Description
MONGO_URI / MONGODB_URI	Yes	MongoDB connection string (either name works)
JWT_SECRET	Yes	JWT signing secret (server refuses to start in production without it)
PORT	No	API port (.env.example uses 5002)
NODE_ENV	No	development or production
CORS_ORIGIN	Production	Comma-separated allowed origins
FRONTEND_URL	No	Public frontend URL for payment links (defaults to first CORS_ORIGIN)
RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET	Payments	Razorpay credentials
VITE_GOOGLE_CLIENT_ID	Google login	Google OAuth client ID (the backend reads this name)
CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET	Media	Cloudinary credentials
MAX_VIDEO_SIZE_MB	No	Max listing video size (default 100)
RESEND_API_KEY, MAIL_FROM	Emails	Resend key and verified sender for OTP/approval emails
SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS	Emails	SMTP settings for the Nodemailer helper
PLATFORM_FEE_PERCENT, PLATFORM_WALLET_USER_ID	Wallet	Platform fee and the wallet user that receives it
RATE_LIMIT_WINDOW_MS, RATE_LIMIT_LOGIN_MAX, RATE_LIMIT_OTP_MAX, RATE_LIMIT_PAYMENT_MAX	No	Rate-limit overrides
Frontend (CE3/.env)
Variable	Description
VITE_API_URL	Leave blank in dev (Vite proxy) and for same-origin deploys. Set to the backend's HTTPS URL if hosted separately (e.g. Render)
VITE_GOOGLE_CLIENT_ID	Google OAuth client ID
VITE_RAZORPAY_KEY_ID	Razorpay public key ID

Never commit .env files. They are already git-ignored.

👥 Creating an Admin Account

There are no built-in demo accounts. Sign up normally, or use the helper script:

Open CE2/createAdmin.js.
Replace the email and password with your own (use a strong password).
Run:
bash
cd CE2
node createAdmin.js

Security: do not commit real admin credentials. Move them to environment variables or change them before pushing.

🧪 Tests

Backend tests use Node's built-in test runner:

bash
cd CE2
npm run test:chat
npm run test:bookings
npm run test:notifications
# or run any suite directly:
node --test tests/admin-reports.test.js

A Postman collection and environment for the admin APIs are in CE2/.

💾 Data Model

Mongoose models live in CE2/models/:

Model	Stores
User	Name, email, password hash, role, premium status, profile details
Listing	Title, category, condition, price/period, media, city, amenities, owner, status, views
Booking	Listing, renter, lender, dates, pricing, deposit, status, payment IDs, extensions, pickup/return condition, dispute fields
Wallet / WalletLedger	Balance and locked (escrow) amounts in paise; ledger entries
TopupOrder	Razorpay wallet top-up orders
Conversation / Message	Booking-linked two-party chat and its messages
Report	Reported conversations and admin resolution (open / resolved)
Notification	Per-user notifications with read state
Feedback	User rating and comment
ContactMessage	Contact form submissions
Otp	Hashed OTPs with expiry and attempt count
🔄 Booking Lifecycle
Pending ──approve──▶ Approved ──pay──▶ Active ──return──▶ Returned ──confirm──▶ Completed
   │                    │                │
   ├─ reject ▶ Rejected │                ├─ past end date ▶ Overdue
   ├─ cancel ▶ Cancelled│                └─ dispute ▶ Disputed
   └─ timeout ▶ Expired └─ cancel ▶ Cancelled

Cancellation is available to the renter or an admin before the rental starts. Disputes are raised by a booking participant and handled by admins.

📡 API Reference

All routes are prefixed with /api. 🔒 = requires Authorization: Bearer <token>, 👑 = admin only.

Auth — /api/auth
Method	Path	Description
POST	/signup, /login, /google	Register, log in, Google sign-in
POST	/send-otp, /verify-otp	OTP verification
GET / PUT	/me 🔒	Get or update current user
POST	/me/profile-image 🔒	Upload profile image
POST	/forgot-password/send-otp, /verify-otp, /reset	Password reset flow
Listings — /api/listings
Method	Path	Description
GET	/	List (search, category, city, minPrice, maxPrice)
GET	/my 🔒	My listings
GET	/:id	Listing details
POST	/ 🔒	Create listing (multipart)
PUT / DELETE	/:id 🔒	Update or delete
Bookings — /api/bookings
Method	Path	Description
GET	/availability	Check availability
POST	/ 🔒	Create booking
GET	/my, /lender 🔒	Bookings as renter / as owner
GET	/:id, /:id/receipt, /:id/condition 🔒	Details, settled receipt, condition photos
PATCH	/:id/approve, /:id/reject, /:id/cancel 🔒	Review or cancel
GET	/:id/payment-quote 🔒	Payment breakdown
POST	/:id/pay-wallet 🔒	Pay from wallet
POST	/:id/pay-razorpay/order, /:id/pay-razorpay/verify 🔒	Razorpay payment
GET / PATCH	/:id/pickup 🔒	Pickup details
PATCH	/:id/pickup-condition 🔒	Upload pickup photo
PATCH	/:id/return 🔒	Return with photo (multipart)
PATCH	/:id/confirm-return 🔒	Owner confirms return
POST	/:id/dispute 🔒	Raise a dispute
POST / PATCH	/:id/extensions, /:id/extensions/:extensionId 🔒	Request / review an extension
POST	/:id/extensions/:extensionId/order, /verify, /pay 🔒	Pay for an extension
Wallet — /api/wallet
Method	Path	Description
GET	/ 🔒	Wallet balance
POST	/topup/order, /topup/verify, /topup/check-pending 🔒	Top up via Razorpay
Payment (Premium) — /api/payment
Method	Path	Description
GET	/premium/quote 🔒	Premium price quote
POST	/pay-wallet 🔒	Pay premium from wallet
POST	/create-order, /verify 🔒	Pay premium via Razorpay
Chat — /api/chat 🔒
Method	Path	Description
GET / POST	/conversations	List or create a booking conversation
GET / POST / PUT	/conversations/:id/...	Messages, read, archive, report

Real-time events (Socket.IO): join_conversation, send_message, mark_read, join_admin_reports.

Notifications — /api/notifications 🔒

GET /, GET /unread-count, PUT /read-all, PUT /read-conversation/:id, PUT /:id

Feedback & Contact
Method	Path	Description
POST	/api/feedback 🔒	Submit feedback
GET / PATCH / DELETE	/api/feedback, /api/feedback/:id 👑	Moderate feedback
POST	/api/contact	Contact form
Admin — /api/admin 👑
Method	Path	Description
GET / PATCH / DELETE	/users, /users/:id	Manage users
GET / PATCH / DELETE	/listings, /listings/:id, /listings/:id/status	Manage listings
GET	/analytics/overview	Platform analytics
GET / PATCH	/bookings, /bookings/:id, /bookings/:id/cancel	View and cancel bookings
GET / PATCH	/reports, /reports/:id, /reports/:id/resolve	Review and resolve reports
Health

GET /api and GET /api/health

☁️ Deployment
Backend: any Node host (e.g. Render). Set the environment variables above, NODE_ENV=production, and CORS_ORIGIN to your frontend URL.
Frontend: build with npm run build in CE3 and deploy dist/ (e.g. Vercel). Set VITE_API_URL only if the backend is on a different host.
