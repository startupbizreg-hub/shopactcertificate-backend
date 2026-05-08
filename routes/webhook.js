// Razorpay webhook handler — server-to-server, the authoritative source of truth for payment status.
// Mounted in server.js with express.raw() because signature verification requires the
// EXACT raw body bytes (Express's JSON parser would mutate them).
//
// To configure:
//   1. Razorpay Dashboard → Settings → Webhooks → Add new webhook
//   2. URL: https://YOUR-BACKEND.example.com/api/razorpay-webhook
//   3. Active events: payment.captured, payment.failed
//   4. Copy the generated secret into RAZORPAY_WEBHOOK_SECRET

const crypto = require('crypto');
const pool = require('../db/pool');

async function razorpayWebhook(req, res) {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const bodyBuffer = req.body; // Buffer, because of express.raw()

    if (!signature || !bodyBuffer) {
      return res.status(400).send('Missing signature or body');
    }

    const expected = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(bodyBuffer)
      .digest('hex');

    const verified = expected === signature;
    let event;
    try {
      event = JSON.parse(bodyBuffer.toString('utf8'));
    } catch (e) {
      return res.status(400).send('Invalid JSON');
    }

    // Always log — verified or not. Helps debug Razorpay retries and tampered requests.
    await pool.query(
      `INSERT INTO webhook_log (event, payload, signature, verified)
       VALUES ($1, $2::jsonb, $3, $4)`,
      [event.event || 'unknown', JSON.stringify(event), signature, verified]
    ).catch((e) => console.error('Webhook log insert failed:', e.message));

    if (!verified) {
      return res.status(400).send('Invalid signature');
    }

    const payment = event?.payload?.payment?.entity;
    if (!payment) return res.status(200).send('OK'); // not a payment event we handle

    if (event.event === 'payment.captured') {
      await pool.query(
        `UPDATE applications
            SET razorpay_payment_id = $1,
                payment_status = 'captured'
          WHERE razorpay_order_id = $2`,
        [payment.id, payment.order_id]
      );
    } else if (event.event === 'payment.failed') {
      await pool.query(
        `UPDATE applications
            SET payment_status = 'failed'
          WHERE razorpay_order_id = $1`,
        [payment.order_id]
      );
    } else if (event.event === 'payment.authorized') {
      await pool.query(
        `UPDATE applications
            SET payment_status = 'authorized'
          WHERE razorpay_order_id = $1
            AND payment_status = 'created'`,
        [payment.order_id]
      );
    }

    // Respond 200 quickly; if you do anything slow, do it AFTER res.status(200).send('OK')
    return res.status(200).send('OK');
  } catch (err) {
    console.error('Webhook handler error:', err);
    // Return 500 so Razorpay retries — but ONLY for genuine errors, not validation failures.
    return res.status(500).send('Internal error');
  }
}

module.exports = razorpayWebhook;
