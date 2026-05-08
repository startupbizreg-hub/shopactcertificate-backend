// Run with: npm run migrate
// Applies db/schema.sql to the database pointed to by DATABASE_URL.
// Safe to re-run — uses CREATE TABLE IF NOT EXISTS throughout.

const fs = require('fs');
const path = require('path');
const pool = require('./pool');

(async () => {
  try {
    const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    await pool.query(sql);
    console.log('✓ Schema applied successfully');
    process.exit(0);
  } catch (err) {
    console.error('✗ Migration failed:', err.message);
    process.exit(1);
  }
})();
