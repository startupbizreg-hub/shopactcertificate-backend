// ════════════════════════════════════════════════════════════════
// shopactcertificate.com — main server entry
// Run: npm start  (production)  |  npm run dev  (auto-reload)
// ════════════════════════════════════════════════════════════════

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const leadsRoutes = require('./routes/leads');
const adminRoutes = require('./routes/admin');
const razorpayWebhook = require('./routes/webhook');

const app = express();

// Trust the first proxy (Cloudflare, Railway, Render etc.) so req.ip is correct.
app.set('trust proxy', 1);

// ─── Security headers ──────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false, // we don't serve HTML; frontend lives elsewhere
}));

// ─── CORS ──────────────────────────────────────────────────────
const allowedOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true);                  // curl, server-to-server
    if (allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('CORS: origin not allowed'));
  },
  credentials: true,
}));

// ─── Logging ───────────────────────────────────────────────────
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// ─── Health check (must be reachable without auth/CORS) ────────
app.get('/health', (req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// ════════════════════════════════════════════════════════════════
// CRITICAL: webhook needs RAW body for signature verification.
// Mount it BEFORE express.json() — otherwise the body is consumed
// and parsed before it reaches the webhook handler.
// ════════════════════════════════════════════════════════════════
app.post(
  '/api/razorpay-webhook',
  express.raw({ type: 'application/json', limit: '50kb' }),
  razorpayWebhook
);

// ─── Everything below this line gets JSON parsing ──────────────
app.use(express.json({ limit: '50kb' }));

// General API rate limit
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
}));

// ─── Routes ────────────────────────────────────────────────────
app.use('/api', leadsRoutes);            // /api/leads, /api/verify-payment
app.use('/api/admin', adminRoutes);

// ─── 404 ───────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ─── Error handler ─────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('Error:', err);
  if (err.message?.startsWith('CORS')) {
    return res.status(403).json({ error: 'CORS not allowed for this origin' });
  }
  res.status(err.status || 500).json({
    error: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
  });
});

const PORT = parseInt(process.env.PORT, 10) || 4000;
app.listen(PORT, () => {
  console.log(`✓ shopactcertificate.com backend listening on :${PORT}`);
  console.log(`  Env: ${process.env.NODE_ENV || 'development'}`);
  console.log(`  Allowed origins: ${allowedOrigins.join(', ') || '(none)'}`);
});
