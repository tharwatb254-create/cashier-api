// Usage: node create-admin.js USERNAME PASSWORD "Full Name"
// Creates (or resets the password of) an admin in shop 1.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const [username, password, name] = process.argv.slice(2);
if (!username || !password) {
  console.log('Usage: node create-admin.js USERNAME PASSWORD "Full Name"');
  process.exit(1);
}
if (password.length < 8) {
  console.log('Password must be at least 8 characters');
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (shop_id, name, username, password_hash, role)
       VALUES (1, $1, $2, $3, 'admin')
       ON CONFLICT (username)
       DO UPDATE SET password_hash = EXCLUDED.password_hash, name = EXCLUDED.name, role = 'admin'
       RETURNING id, username`,
      [name || username, username, hash]
    );
    console.log('Admin ready:', rows[0]);
  } catch (err) {
    console.error(err.message);
  } finally {
    await pool.end();
  }
})();
