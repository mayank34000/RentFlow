'use strict';

// HTTPS email transport for Node.js 18+ (no additional package required).
// Set RESEND_API_KEY and MAIL_FROM on the backend deployment.
// MAIL_FROM must be permitted by your Resend sender/domain configuration.
const transporter = {
    async sendMail(message) {
        const apiKey = (process.env.RESEND_API_KEY || '').trim();
        const from = (process.env.MAIL_FROM || '').trim();

        if (!apiKey || !from) {
            throw Object.assign(new Error('Email configuration missing: RESEND_API_KEY and MAIL_FROM are required.'), { definitelyNotSent: true });
        }

        let response;
        try {
            response = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                    ...(message.idempotencyKey && { 'Idempotency-Key': message.idempotencyKey }),
                },
                body: JSON.stringify({
                    from,
                    to: [message.to],
                    subject: message.subject,
                    text: message.text,
                    html: message.html,
                    attachments: message.attachments,
                }),
                signal: AbortSignal.timeout(10000),
            });
        } catch (error) {
            if (error.name === 'TimeoutError' || error.name === 'AbortError') {
                throw new Error('Email provider request timed out.');
            }
            throw new Error('Unable to connect to the email provider.');
        }

        if (!response.ok) {
            // Keep provider payloads, API keys and OTPs out of controller logs.
            throw new Error(`Email provider rejected the request (HTTP ${response.status}). Check sender verification and provider logs.`);
        }

        // Acceptance by the provider is not a guarantee of inbox delivery.
        return { accepted: true };
    },
};

const sendOtpEmail = async (email, otp) => {
    const formattedOtp = otp.toString().split('').join(' ');

    await transporter.sendMail({
        from: process.env.MAIL_FROM,
        to: email,
        subject: 'Your RentFlow Verification Code',

        text: `
RentFlow
Your trusted rental platform

Verify your sign-in

Hello,

We received a request to sign in to your RentFlow account.

Please use the verification code below to continue:

${formattedOtp}

Expires in 5 minutes

Enter this code on the RentFlow verification screen. For your security, never share this code with anyone, including RentFlow support.

If you didn't request this verification code, you can safely ignore this email. No changes will be made to your account.

Security Notice

RentFlow will never ask you to share your OTP, password, or other security credentials via email, phone, or chat.

RentFlow
Find. Rent. Live.

© 2026 RentFlow. All rights reserved.
This is an automated message. Please do not reply to this email.
        `.trim(),

        html: `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Your RentFlow Verification Code</title>
</head>

<body style="
    margin: 0;
    padding: 0;
    background-color: #f5f5f5;
    font-family: Arial, Helvetica, sans-serif;
    color: #222222;
">

    <div style="
        width: 100%;
        padding: 40px 15px;
        box-sizing: border-box;
    ">

        <div style="
            max-width: 600px;
            margin: 0 auto;
            background-color: #ffffff;
            border-radius: 12px;
            overflow: hidden;
            border: 1px solid #e5e5e5;
        ">

            <!-- Header -->
            <div style="
                padding: 28px 30px;
                text-align: center;
                background-color: #ff762f;
                color: #ffffff;
            ">
                <div style="
                    font-size: 28px;
                    font-weight: 700;
                    letter-spacing: 0.5px;
                ">
                    RentFlow
                </div>

                <div style="
                    margin-top: 6px;
                    font-size: 14px;
                    opacity: 0.95;
                ">
                    Your trusted rental platform
                </div>
            </div>

            <!-- Main Content -->
            <div style="padding: 40px 35px;">

                <h1 style="
                    margin: 0 0 20px;
                    text-align: center;
                    font-size: 24px;
                    color: #222222;
                ">
                    Verify your sign-in
                </h1>

                <p style="
                    margin: 0 0 18px;
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Hello,
                </p>

                <p style="
                    margin: 0 0 18px;
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    We received a request to sign in to your
                    <strong>RentFlow</strong> account.
                </p>

                <p style="
                    margin: 0 0 25px;
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Please use the verification code below to continue:
                </p>

                <!-- OTP -->
                <div style="
                    text-align: center;
                    margin: 30px 0;
                ">

                    <div style="
                        display: inline-block;
                        padding: 18px 28px;
                        background-color: #fff3ed;
                        border: 1px solid #ffd2bd;
                        border-radius: 10px;
                    ">
                        <div style="
                            font-size: 32px;
                            font-weight: 700;
                            letter-spacing: 8px;
                            color: #ff762f;
                            font-family: Arial, Helvetica, sans-serif;
                        ">
                            ${formattedOtp}
                        </div>
                    </div>

                    <div style="
                        margin-top: 14px;
                        font-size: 14px;
                        font-weight: 600;
                        color: #ff762f;
                    ">
                        Expires in 5 minutes
                    </div>

                </div>

                <p style="
                    margin: 25px 0 18px;
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Enter this code on the RentFlow verification screen.
                    For your security, <strong>never share this code with anyone</strong>,
                    including RentFlow support.
                </p>

                <p style="
                    margin: 0 0 30px;
                    font-size: 14px;
                    line-height: 1.7;
                    color: #666666;
                ">
                    If you didn't request this verification code, you can safely
                    ignore this email. No changes will be made to your account.
                </p>

                <!-- Security Notice -->
                <div style="
                    padding: 18px 20px;
                    background-color: #fafafa;
                    border-left: 4px solid #ff762f;
                    border-radius: 6px;
                ">

                    <div style="
                        font-size: 14px;
                        font-weight: 700;
                        color: #222222;
                        margin-bottom: 7px;
                    ">
                        Security Notice
                    </div>

                    <div style="
                        font-size: 13px;
                        line-height: 1.6;
                        color: #666666;
                    ">
                        RentFlow will never ask you to share your OTP,
                        password, or other security credentials via email,
                        phone, or chat.
                    </div>

                </div>

            </div>

            <!-- Footer -->
            <div style="
                padding: 25px 30px;
                text-align: center;
                background-color: #fafafa;
                border-top: 1px solid #eeeeee;
            ">

                <div style="
                    font-size: 16px;
                    font-weight: 700;
                    color: #ff762f;
                ">
                    RentFlow
                </div>

                <div style="
                    margin-top: 5px;
                    font-size: 13px;
                    font-style: italic;
                    color: #777777;
                ">
                    Find. Rent. Live.
                </div>

                <div style="
                    margin-top: 18px;
                    font-size: 12px;
                    line-height: 1.6;
                    color: #999999;
                ">
                    © 2026 RentFlow. All rights reserved.<br>
                    This is an automated message. Please do not reply to this email.
                </div>

            </div>

        </div>

    </div>

</body>
</html>
        `,
    });
};

const sendForgotPasswordOtpEmail = async (email, otp) => {
    const formattedOtp = otp.toString().split('').join(' ');

    await transporter.sendMail({
        from: process.env.MAIL_FROM,
        to: email,
        subject: 'Reset Your RentFlow Password',

        text: `
RentFlow
Your trusted rental platform

Reset your password

Hello,

We received a request to reset the password for your RentFlow account.

Please use the verification code below to continue:

${formattedOtp}

Expires in 5 minutes.

Enter this code on the RentFlow password reset screen. For your security, never share this code with anyone.

If you didn't request a password reset, you can safely ignore this email. Your password will not be changed.

Security Notice

RentFlow will never ask you to share your OTP, password, or other security credentials via email, phone, or chat.

RentFlow
Find. Rent. Live.

© 2026 RentFlow. All rights reserved.
This is an automated message. Please do not reply to this email.
        `.trim(),

        html: `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Reset Your RentFlow Password</title>
</head>

<body style="
    margin: 0;
    padding: 0;
    background-color: #f5f5f5;
    font-family: Arial, Helvetica, sans-serif;
    color: #222222;
">

    <div style="
        width: 100%;
        padding: 40px 15px;
        box-sizing: border-box;
    ">

        <div style="
            max-width: 600px;
            margin: 0 auto;
            background-color: #ffffff;
            border-radius: 12px;
            overflow: hidden;
            border: 1px solid #e5e5e5;
        ">

            <div style="
                padding: 28px 30px;
                text-align: center;
                background-color: #ff762f;
                color: #ffffff;
            ">
                <div style="
                    font-size: 28px;
                    font-weight: 700;
                ">
                    RentFlow
                </div>

                <div style="
                    margin-top: 6px;
                    font-size: 14px;
                ">
                    Your trusted rental platform
                </div>
            </div>

            <div style="padding: 40px 35px;">

                <h1 style="
                    margin: 0 0 20px;
                    text-align: center;
                    font-size: 24px;
                ">
                    Reset your password
                </h1>

                <p style="
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Hello,
                </p>

                <p style="
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    We received a request to reset the password for your
                    <strong>RentFlow</strong> account.
                </p>

                <p style="
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Please use the verification code below to continue:
                </p>

                <div style="
                    text-align: center;
                    margin: 30px 0;
                ">

                    <div style="
                        display: inline-block;
                        padding: 18px 28px;
                        background-color: #fff3ed;
                        border: 1px solid #ffd2bd;
                        border-radius: 10px;
                    ">
                        <div style="
                            font-size: 32px;
                            font-weight: 700;
                            letter-spacing: 8px;
                            color: #ff762f;
                        ">
                            ${formattedOtp}
                        </div>
                    </div>

                    <div style="
                        margin-top: 14px;
                        font-size: 14px;
                        font-weight: 600;
                        color: #ff762f;
                    ">
                        Expires in 5 minutes
                    </div>

                </div>

                <p style="
                    font-size: 15px;
                    line-height: 1.7;
                    color: #444444;
                ">
                    Enter this code on the RentFlow password reset screen.
                    For your security, <strong>never share this code with anyone</strong>.
                </p>

                <p style="
                    font-size: 14px;
                    line-height: 1.7;
                    color: #666666;
                ">
                    If you didn't request a password reset, you can safely
                    ignore this email. Your password will not be changed.
                </p>

                <div style="
                    margin-top: 30px;
                    padding: 18px 20px;
                    background-color: #fafafa;
                    border-left: 4px solid #ff762f;
                    border-radius: 6px;
                ">

                    <div style="
                        font-size: 14px;
                        font-weight: 700;
                        margin-bottom: 7px;
                    ">
                        Security Notice
                    </div>

                    <div style="
                        font-size: 13px;
                        line-height: 1.6;
                        color: #666666;
                    ">
                        RentFlow will never ask you to share your OTP,
                        password, or other security credentials via email,
                        phone, or chat.
                    </div>

                </div>

            </div>

            <div style="
                padding: 25px 30px;
                text-align: center;
                background-color: #fafafa;
                border-top: 1px solid #eeeeee;
            ">

                <div style="
                    font-size: 16px;
                    font-weight: 700;
                    color: #ff762f;
                ">
                    RentFlow
                </div>

                <div style="
                    margin-top: 5px;
                    font-size: 13px;
                    font-style: italic;
                    color: #777777;
                ">
                    Find. Rent. Live.
                </div>

                <div style="
                    margin-top: 18px;
                    font-size: 12px;
                    line-height: 1.6;
                    color: #999999;
                ">
                    © 2026 RentFlow. All rights reserved.<br>
                    This is an automated message. Please do not reply to this email.
                </div>

            </div>

        </div>

    </div>

</body>
</html>
        `,
    });
};

function bookingLink(param, id) {
    const configured = process.env.FRONTEND_URL || process.env.CORS_ORIGIN?.split(',')[0]
        || (process.env.NODE_ENV !== 'production' ? 'http://localhost:5173' : '');
    const origin = new URL(configured.trim());
    if (!['http:', 'https:'].includes(origin.protocol)) throw new Error('Invalid frontend URL.');
    const link = new URL('/booking-history', origin.origin);
    link.searchParams.set(param, id);
    return link;
}

async function sendBookingApprovalEmail(booking) {
    const link = bookingLink('pay', booking.id);

    const dates = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium'
    });
    const title = booking.listing?.title || 'Rental item';
    const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
        .format((booking.rentalPaise + booking.depositPaise) / 100);
    const summary = [
        `Your lender approved your booking for ${title}.`,
        `Rental: ${dates.format(booking.startDate)} to ${dates.format(booking.endDate)} (IST).`,
        `Amount due: ${amount}, including the refundable deposit.`,
        `Pay by ${dates.format(booking.paymentDueAt)} (IST).`
    ];
    // Escape item titles before inserting them in the HTML version.
    const paragraphs = summary.map(line => '<p>' + line.replace(/&/g, '&amp;')
        .replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join('');
    return transporter.sendMail({
        to: booking.renter.email,
        subject: 'Your RentFlow booking is approved',
        text: [...summary, `Review and pay: ${link.href}`].join('\n\n'),
        html: paragraphs + `<p><a href="${link.href}">Review and pay</a></p>`,
        idempotencyKey: `booking-approval/${booking.id}`
    });
}

module.exports = {
    sendBookingApprovalEmail,
    bookingLink,
    sendReceiptEmail: async message => {
        if (message.transport !== 'smtp') return transporter.sendMail(message);
        const { sendMail } = require('./sendMail');
        const result = await sendMail({
            ...message, from: process.env.SMTP_USER,
            attachments: message.attachments.map(file => ({ filename: file.filename,
                content: Buffer.from(file.content, 'base64'), contentType: 'application/pdf' }))
        });
        if (!result.sent) throw Object.assign(new Error('SMTP receipt delivery was not confirmed.'), {
            definitelyNotSent: result.reason === 'not_configured' || result.definitelyNotSent
        });
        return result;
    },
    sendOtpEmail,
    sendForgotPasswordOtpEmail,
};