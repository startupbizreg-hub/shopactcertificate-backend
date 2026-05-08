// Admin/staff routes. All except /login require a valid JWT.

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Throttle login attempts hard — credential stuffing protection.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
  standardHeaders: true,
});

// ─── POST /api/admin/login ──────────────────────────────────────
router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const { rows } = await pool.query(
      'SELECT * FROM admin_users WHERE email = $1 AND is_active = TRUE',
      [String(email).toLowerCase()]
    );
    const user = rows[0];

    // Constant-time-ish: always run bcrypt to avoid leaking whether the email exists.
    const dummy = '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvaliduK';
    const ok = await bcrypt.compare(password, user ? user.password_hash : dummy);

    if (!user || !ok) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    await pool.query('UPDATE admin_users SET last_login = NOW() WHERE id = $1', [user.id]);

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

    res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/admin/me ──────────────────────────────────────────
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// ─── GET /api/admin/stats ───────────────────────────────────────
router.get('/stats', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT
        COUNT(*)::int                                                                          AS total,
        COUNT(*) FILTER (WHERE status IN ('pending','review'))::int                            AS pending,
        COUNT(*) FILTER (WHERE status = 'completed')::int                                      AS completed,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int                  AS last_30d,
        COALESCE(SUM(total_amount) FILTER (
          WHERE payment_status = 'captured' AND status != 'rejected'
        ), 0)::int                                                                             AS revenue,
        COALESCE(SUM(total_amount) FILTER (
          WHERE payment_status = 'captured' AND created_at >= NOW() - INTERVAL '30 days'
        ), 0)::int                                                                             AS revenue_30d
      FROM applications
    `);
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/admin/applications ────────────────────────────────
router.get('/applications', requireAuth, async (req, res, next) => {
  try {
    const { status, search, limit = '50', offset = '0' } = req.query;
    const lim = Math.min(parseInt(limit) || 50, 200);
    const off = Math.max(parseInt(offset) || 0, 0);

    const where = [];
    const params = [];

    if (status && status !== 'all') {
      params.push(status);
      where.push(`status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const i = params.length;
      where.push(`(business_name ILIKE $${i} OR id ILIKE $${i} OR email ILIKE $${i} OR mobile ILIKE $${i})`);
    }

    const whereSQL = where.length ? `WHERE ${where.join(' AND ')}` : '';
    params.push(lim, off);

    const { rows } = await pool.query(
      `SELECT id, business_name, city, org_type, services, total_amount, status,
              payment_status, email, mobile, created_at, updated_at
         FROM applications
         ${whereSQL}
         ORDER BY created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const totalRow = await pool.query(
      `SELECT COUNT(*)::int AS c FROM applications ${whereSQL}`,
      params.slice(0, params.length - 2)
    );

    res.json({ applications: rows, total: totalRow.rows[0].c });
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/admin/applications/:id ────────────────────────────
router.get('/applications/:id', requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;

    const [appRes, notesRes, historyRes] = await Promise.all([
      pool.query('SELECT * FROM applications WHERE id = $1', [id]),
      pool.query(
        `SELECT n.*, u.name AS added_by_name
           FROM notes n
           LEFT JOIN admin_users u ON u.id = n.added_by
          WHERE n.application_id = $1
          ORDER BY n.created_at DESC`,
        [id]
      ),
      pool.query(
        `SELECT h.*, u.name AS changed_by_name
           FROM status_history h
           LEFT JOIN admin_users u ON u.id = h.changed_by
          WHERE h.application_id = $1
          ORDER BY h.changed_at DESC`,
        [id]
      ),
    ]);

    if (appRes.rowCount === 0) return res.status(404).json({ error: 'Not found' });

    res.json({
      application: appRes.rows[0],
      notes: notesRes.rows,
      history: historyRes.rows,
    });
  } catch (err) {
    next(err);
  }
});

// ─── PATCH /api/admin/applications/:id/status ───────────────────
router.patch('/applications/:id/status', requireAuth, async (req, res, next) => {
  const { id } = req.params;
  const { status } = req.body || {};
  const valid = ['pending', 'review', 'submitted', 'completed', 'rejected'];
  if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT status FROM applications WHERE id = $1 FOR UPDATE', [id]);
    if (cur.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }
    const oldStatus = cur.rows[0].status;
    if (oldStatus === status) {
      await client.query('ROLLBACK');
      return res.json({ status, unchanged: true });
    }
    await client.query('UPDATE applications SET status = $1 WHERE id = $2', [status, id]);
    await client.query(
      'INSERT INTO status_history (application_id, from_status, to_status, changed_by) VALUES ($1, $2, $3, $4)',
      [id, oldStatus, status, req.user.id]
    );
    await client.query('COMMIT');
    res.json({ status });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// ─── POST /api/admin/applications/:id/notes ─────────────────────
router.post('/applications/:id/notes', requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Note text is required' });
    if (text.length > 2000) return res.status(400).json({ error: 'Note too long (max 2000 chars)' });

    const exists = await pool.query('SELECT 1 FROM applications WHERE id = $1', [id]);
    if (exists.rowCount === 0) return res.status(404).json({ error: 'Application not found' });

    const { rows } = await pool.query(
      `INSERT INTO notes (application_id, text, added_by)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [id, text, req.user.id]
    );
    res.json({ note: rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
