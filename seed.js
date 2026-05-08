// Run ONCE after migrate, with: npm run seed
// Creates the first admin user from ADMIN_EMAIL/ADMIN_PASSWORD env vars.
// After running, DELETE ADMIN_PASSWORD from your .env and Railway variables.

const bcrypt = require('bcryptjs');
const pool = require('./pool');
require('dotenv').config();

(async () => {
  try {
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    const name = process.env.ADMIN_NAME || 'Admin';

    if (!email || !password) {
      console.error('✗ ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env');
      process.exit(1);
    }
    if (password.length < 12) {
      console.error('✗ ADMIN_PASSWORD must be at least 12 characters');
      process.exit(1);
    }

    const hash = await bcrypt.hash(password, 12);

    await pool.query(
      `INSERT INTO admin_users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'super_admin')
       ON CONFLICT (email) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             name = EXCLUDED.name`,
      [email, hash, name]
    );

    console.log(`✓ Admin user ready: ${email}`);
    console.log('  IMPORTANT: now remove ADMIN_PASSWORD from your environment.');
    process.exit(0);
  } catch (err) {
    console.error('✗ Seed failed:', err.message);
    process.exit(1);
  }
})();
