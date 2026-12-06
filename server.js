require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Pool } = require('pg');

if (!process.env.JWT_SECRET) {
  console.error('Missing JWT_SECRET in .env');
  process.exit(1);
}

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// ---------- Helpers ----------

// Checks the token sent by the app: Authorization: Bearer <token>
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Login required' });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET); // { id, shop_id, role, name }
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Only admins can pass
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  next();
}

// ---------- Public routes ----------

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Database connection failed' });
  }
});

// Login: returns a token the app sends with every request
app.post('/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, shop_id, name, username, password_hash, role
       FROM users WHERE username = $1 AND is_active = true`,
      [username]
    );
    const user = rows[0];
    // Same message for "no such user" and "wrong password" (so nobody can guess usernames)
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return res.status(401).json({ error: 'Wrong username or password' });

    const token = jwt.sign(
      { id: user.id, shop_id: user.shop_id, role: user.role, name: user.name },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );
    res.json({ token, user: { id: user.id, name: user.name, role: user.role } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// ---------- Logged-in routes ----------

app.get('/me', auth, (req, res) => res.json(req.user));

// Any logged-in user (admin or cashier) can see products of THEIR shop
app.get('/products', auth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, barcode, price_piasters, stock_qty, warranty_days, returnable
       FROM products
       WHERE shop_id = $1 AND is_active = true
       ORDER BY name`,
      [req.user.shop_id]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not load products' });
  }
});

// ---------- Admin-only routes ----------

app.post('/products', auth, adminOnly, async (req, res) => {
  const { name, barcode, price_piasters, cost_piasters, stock_qty } = req.body;
  if (!name || !Number.isInteger(price_piasters) || price_piasters < 0) {
    return res.status(400).json({ error: 'name and a whole-number price_piasters are required' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO products (shop_id, name, barcode, price_piasters, cost_piasters, stock_qty)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, barcode, price_piasters, stock_qty`,
      [req.user.shop_id, name, barcode || null, price_piasters, cost_piasters || 0, stock_qty || 0]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not add product' });
  }
});

// Admin creates a cashier (or another admin) in his own shop
app.post('/users', auth, adminOnly, async (req, res) => {
  const { name, username, password, role } = req.body;
  if (!name || !username || !password || !['admin', 'cashier'].includes(role)) {
    return res.status(400).json({ error: 'name, username, password and role (admin or cashier) are required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (shop_id, name, username, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, username, role`,
      [req.user.shop_id, name, username, hash, role]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' });
    console.error(err);
    res.status(500).json({ error: 'Could not create user' });
  }
});

// ---------- Sales ----------

const fail = (status, error) => Object.assign(new Error(error), { status });

// Create an invoice (admin or cashier).
// The app only sends product ids + quantities. Prices and totals are calculated HERE from the database.
// Everything happens in one transaction: either the whole sale is saved, or nothing is.
app.post('/invoices', auth, async (req, res) => {
  const { items, discount_piasters = 0, payment_method = 'cash', customer_phone } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'items are required' });
  }
  if (!['cash', 'card', 'wallet'].includes(payment_method)) {
    return res.status(400).json({ error: 'payment_method must be cash, card or wallet' });
  }
  if (!Number.isInteger(discount_piasters) || discount_piasters < 0) {
    return res.status(400).json({ error: 'discount_piasters must be a whole number >= 0' });
  }

  // Merge the same product if it appears twice
  const wanted = new Map();
  for (const it of items) {
    if (!Number.isInteger(it.product_id) || !Number.isInteger(it.qty) || it.qty <= 0) {
      return res.status(400).json({ error: 'each item needs a whole product_id and a qty above 0' });
    }
    wanted.set(it.product_id, (wanted.get(it.product_id) || 0) + it.qty);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // One sale at a time per shop, so invoice numbers never repeat
    await client.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [req.user.shop_id]);

    const ids = [...wanted.keys()];
    const { rows: products } = await client.query(
      `SELECT id, name, price_piasters, cost_piasters, stock_qty
       FROM products
       WHERE id = ANY($1) AND shop_id = $2 AND is_active = true
       FOR UPDATE`,
      [ids, req.user.shop_id]
    );
    if (products.length !== ids.length) throw fail(400, 'One or more products were not found');

    let subtotal = 0;
    const lines = [];
    for (const p of products) {
      const qty = wanted.get(p.id);
      if (p.stock_qty < qty) throw fail(409, `Not enough stock for ${p.name} (available: ${p.stock_qty})`);
      const lineTotal = p.price_piasters * qty;
      subtotal += lineTotal;
      lines.push({
        product_id: p.id,
        product_name: p.name,
        qty,
        unit_price_piasters: p.price_piasters,
        unit_cost_piasters: p.cost_piasters,
        line_total_piasters: lineTotal,
      });
    }
    if (discount_piasters > subtotal) throw fail(400, 'Discount is bigger than the invoice total');
    const total = subtotal - discount_piasters;

    const { rows: [next] } = await client.query(
      'SELECT COALESCE(MAX(invoice_no), 0) + 1 AS n FROM invoices WHERE shop_id = $1',
      [req.user.shop_id]
    );
    const verifyCode = crypto.randomBytes(9).toString('base64url'); // random, impossible to guess

    const { rows: [inv] } = await client.query(
      `INSERT INTO invoices (shop_id, cashier_id, invoice_no, discount_piasters, total_piasters,
                             payment_method, verify_code, customer_phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, invoice_no, discount_piasters, total_piasters, payment_method, status, verify_code, created_at`,
      [req.user.shop_id, req.user.id, next.n, discount_piasters, total, payment_method, verifyCode, customer_phone || null]
    );

    for (const l of lines) {
      await client.query(
        `INSERT INTO invoice_items (invoice_id, product_id, product_name, qty,
                                    unit_price_piasters, unit_cost_piasters, line_total_piasters)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [inv.id, l.product_id, l.product_name, l.qty, l.unit_price_piasters, l.unit_cost_piasters, l.line_total_piasters]
      );
      await client.query('UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2', [l.qty, l.product_id]);
      await client.query(
        `INSERT INTO stock_movements (shop_id, product_id, change_qty, reason, invoice_id, created_by)
         VALUES ($1, $2, $3, 'sale', $4, $5)`,
        [req.user.shop_id, l.product_id, -l.qty, inv.id, req.user.id]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ ...inv, items: lines });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Could not save the invoice' });
  } finally {
    client.release();
  }
});

// The cashier scans the QR (or types the code) to check an invoice.
// Only works for logged-in users, and only for invoices of their own shop.
app.get('/invoices/verify/:code', auth, async (req, res) => {
  try {
    const { rows: [inv] } = await pool.query(
      `SELECT i.id, i.invoice_no, i.total_piasters, i.discount_piasters, i.payment_method,
              i.status, i.created_at, u.name AS cashier_name
       FROM invoices i JOIN users u ON u.id = i.cashier_id
       WHERE i.verify_code = $1 AND i.shop_id = $2`,
      [req.params.code, req.user.shop_id]
    );
    if (!inv) return res.status(404).json({ valid: false, error: 'Invoice not found' });

    const { rows: items } = await pool.query(
      `SELECT ii.id, ii.product_name, ii.qty, ii.unit_price_piasters,
              COALESCE(SUM(r.qty) FILTER (WHERE r.type <> 'warranty'), 0)::int AS returned_qty,
              p.returnable,
              CASE WHEN p.warranty_days > 0
                   THEN i.created_at + make_interval(days => p.warranty_days) END AS warranty_until
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN products p ON p.id = ii.product_id
       LEFT JOIN returns r ON r.invoice_item_id = ii.id
       WHERE ii.invoice_id = $1
       GROUP BY ii.id, p.warranty_days, p.returnable, i.created_at
       ORDER BY ii.id`,
      [inv.id]
    );

    // The shop's return rules, so the app can show them before the cashier tries
    const { rows: [rules] } = await pool.query(
      'SELECT return_days, max_return_pieces FROM shops WHERE id = $1',
      [req.user.shop_id]
    );
    let returnDeadline = null;
    if (rules.return_days) {
      returnDeadline = new Date(inv.created_at);
      returnDeadline.setDate(returnDeadline.getDate() + rules.return_days);
    }

    const now = new Date();
    res.json({
      valid: true,
      invoice: inv,
      return_policy: {
        return_days: rules.return_days,
        max_return_pieces: rules.max_return_pieces,
        return_deadline: returnDeadline,
        within_return_period: returnDeadline ? now <= returnDeadline : true,
      },
      items: items.map((it) => ({
        ...it,
        remaining_qty: it.qty - it.returned_qty,
        warranty_active: it.warranty_until ? new Date(it.warranty_until) > now : false,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not verify the invoice' });
  }
});

// Suppliers module (suppliers.js)
require('./suppliers')(app, { pool, auth, adminOnly, fail });
// Customer returns module (returns.js)
require('./returns')(app, { pool, auth, fail });
// Admin settings (settings.js)
require('./settings')(app, { pool, auth, adminOnly });

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`API running on http://localhost:${port}`));