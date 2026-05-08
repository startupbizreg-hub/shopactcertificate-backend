// Public-facing routes: lead capture, Razorpay order creation, client-side payment verification.
// No authentication required — these are called by the public website.

const express = require('express');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const rateLimit = require('express-rate-limit');
const pool = require('../db/pool');

const router = express.Router();

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// Stricter rate limit on lead submission to deter abuse
const leadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,                        // 10 submissions / 15 min / IP
  message: { error: 'Too many submissions. Please try again later.' },
  standardHeaders: true,
});

// ─── Server-side validation ────────────────────────────────────
function validateLead(d) {
  const errors = {};
  const required = ['appType', 'businessName', 'state', 'address', 'city', 'pincode',
    'orgType', 'commenceDate', 'ownership', 'nature',
    'employer', 'empAddress', 'empCity', 'empPincode',
    'residenceSince', 'dob', 'email', 'mobile'];
  required.forEach((k) => { if (!d[k] || String(d[k]).trim() === '') errors[k] = 'Required'; });
  if (d.pincode && !/^\d{6}$/.test(d.pincode)) errors.pincode = 'Must be 6 digits';
  if (d.empPincode && !/^\d{6}$/.test(d.empPincode)) errors.empPincode = 'Must be 6 digits';
  if (d.email && !/^\S+@\S+\.\S+$/.test(d.email)) errors.email = 'Invalid email';
  if (d.mobile && !/^[6-9]\d{9}$/.test(d.mobile)) errors.mobile = 'Must be 10-digit Indian mobile';
  return errors;
}

function generateAppId() {
  // SAL-NNNNNNN (last 7 digits of epoch ms) — good enough; UNIQUE constraint will catch dupes.
  return `SAL-${String(Date.now()).slice(-7)}`;
}

// ════════════════════════════════════════════════════════════════
// POST /api/leads
// Body: { applicationData: {...}, services: ["formg","gst",...], totalAmount: 999 }
// 1. Validates fields server-side
// 2. Creates Razorpay order
// 3. Saves application row with status='pending', payment_status='created'
// 4. Returns order details for the frontend Razorpay checkout
// ════════════════════════════════════════════════════════════════
router.post('/leads', leadLimiter, async (req, res, next) => {
  try {
    const { applicationData = {}, services = [], totalAmount } = req.body || {};

    // Validate
    const errors = validateLead(applicationData);
    if (Object.keys(errors).length > 0) {
      return res.status(400).json({ error: 'Validation failed', errors });
    }
    if (!Array.isArray(services) || services.length === 0) {
      return res.status(400).json({ error: 'At least one service must be selected' });
    }
    if (!Number.isInteger(totalAmount) || totalAmount < 100) {
      return res.status(400).json({ error: 'Invalid amount' });
    }

    const appId = generateAppId();

    // Create Razorpay order — amount in paise
    const order = await razorpay.orders.create({
      amount: totalAmount * 100,
      currency: 'INR',
      receipt: appId,
      notes: {
        businessName: applicationData.businessName,
        email: applicationData.email,
        mobile: applicationData.mobile,
      },
    });

    // Persist
    await pool.query(
      `INSERT INTO applications (
         id, app_type, business_name, state, address, city, pincode, org_type,
         commence_date, ownership, male_workers, female_workers, nature,
         employer_name, employer_address, employer_city, employer_pincode,
         residence_since, dob, email, mobile, alt_mobile,
         services, total_amount, razorpay_order_id, payment_status, status
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
         $23::jsonb, $24, $25, 'created', 'pending'
       )`,
      [
        appId,
        applicationData.appType,
        applicationData.businessName,
        applicationData.state,
        applicationData.address,
        applicationData.city,
        applicationData.pincode,
        applicationData.orgType,
        applicationData.commenceDate || null,
        applicationData.ownership,
        parseInt(applicationData.male) || 0,
        parseInt(applicationData.female) || 0,
        applicationData.nature,
        applicationData.employer,
        applicationData.empAddress,
        applicationData.empCity,
        applicationData.empPincode,
        applicationData.residenceSince || null,
        applicationData.dob || null,
        applicationData.email,
        applicationData.mobile,
        applicationData.altMobile || null,
        JSON.stringify(services),
        totalAmount,
        order.id,
      ]
    );

    return res.json({
      applicationId: appId,
      razorpayOrderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    next(err);
  }
});

// ════════════════════════════════════════════════════════════════
// POST /api/verify-payment
// Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// Verifies the signature returned by Razorpay's checkout JS.
// (The webhook is the authoritative source — this is for fast UI feedback.)
// ════════════════════════════════════════════════════════════════
router.post('/verify-payment', async (req, res, next) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing payment fields' });
    }

    const expected = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expected !== razorpay_signature) {
      return res.status(400).json({ verified: false, error: 'Invalid signature' });
    }

    const result = await pool.query(
      `UPDATE applications
         SET razorpay_payment_id = $1,
             payment_status = CASE WHEN payment_status = 'captured' THEN payment_status ELSE 'captured' END
       WHERE razorpay_order_id = $2
       RETURNING id, business_name, email, total_amount`,
      [razorpay_payment_id, razorpay_order_id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    // TODO: trigger confirmation email/WhatsApp here when wired up
    return res.json({ verified: true, application: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
