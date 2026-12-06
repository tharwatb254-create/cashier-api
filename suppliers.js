// Suppliers module: suppliers, supplier invoices (goods in), payments, returns to supplier, statement.
// All routes are admin-only because they handle the shop's money.
module.exports = function registerSuppliers(app, { pool, auth, adminOnly, fail }) {
  const METHODS = ['cash', 'bank_transfer', 'wallet', 'cheque'];
  const posInt = (v) => Number.isInteger(v) && v > 0;
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
  const num = (v) => Number(v); // SUM() comes back from PostgreSQL as text, so convert it

  async function findSupplier(db, id, shopId) {
    const { rows } = await db.query(
      `SELECT id, name, phone, address, notes FROM suppliers
       WHERE id = $1 AND shop_id = $2 AND is_active = true`,
      [id, shopId]
    );
    return rows[0];
  }

  // Runs "work" inside one transaction: everything is saved, or nothing is.
  async function inTransaction(res, work, errorMessage) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return res.status(201).json(result);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.code === '23505') return res.status(409).json({ error: 'Already exists' });
      console.error(err);
      return res.status(500).json({ error: errorMessage });
    } finally {
      client.release();
    }
  }

  function cleanItems(items) {
    if (!Array.isArray(items) || items.length === 0) throw fail(400, 'items are required');
    const seen = new Set();
    return items.map((it) => {
      if (!posInt(it.product_id) || !posInt(it.qty) || !Number.isInteger(it.unit_cost_piasters) || it.unit_cost_piasters < 0) {
        throw fail(400, 'each item needs product_id, qty above 0, and unit_cost_piasters (whole number)');
      }
      if (seen.has(it.product_id)) throw fail(400, 'the same product appears twice, merge the quantities');
      seen.add(it.product_id);
      return { product_id: it.product_id, qty: it.qty, unit_cost_piasters: it.unit_cost_piasters };
    });
  }

  async function addPayment(db, user, supplierId, p, forcedInvoiceId) {
    const invoiceId = forcedInvoiceId !== undefined ? forcedInvoiceId : (p.purchase_invoice_id ?? null);
    if (!posInt(p.amount_piasters)) throw fail(400, 'amount_piasters must be a whole number above 0');
    if (!METHODS.includes(p.method)) throw fail(400, `method must be one of: ${METHODS.join(', ')}`);
    if (p.paid_at !== undefined && !isDate(p.paid_at)) throw fail(400, 'paid_at must look like 2026-12-05');

    if (invoiceId !== null) {
      const { rows: [pi] } = await db.query(
        `SELECT pi.total_piasters,
                COALESCE((SELECT SUM(amount_piasters) FROM supplier_payments WHERE purchase_invoice_id = pi.id), 0) AS paid
         FROM purchase_invoices pi
         WHERE pi.id = $1 AND pi.supplier_id = $2 AND pi.shop_id = $3
         FOR UPDATE OF pi`,
        [invoiceId, supplierId, user.shop_id]
      );
      if (!pi) throw fail(404, 'Invoice not found for this supplier');
      if (p.amount_piasters > pi.total_piasters - num(pi.paid)) {
        throw fail(409, 'Amount is bigger than what is still unpaid on this invoice');
      }
    }

    const { rows: [row] } = await db.query(
      `INSERT INTO supplier_payments
         (shop_id, supplier_id, purchase_invoice_id, amount_piasters, method, reference, paid_at, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::date, CURRENT_DATE), $8, $9)
       RETURNING id, purchase_invoice_id, amount_piasters, method, reference, paid_at::text AS paid_at, note`,
      [user.shop_id, supplierId, invoiceId, p.amount_piasters, p.method, p.reference || null, p.paid_at || null, p.note || null, user.id]
    );
    return row;
  }

  // ---------- Suppliers ----------

  app.post('/suppliers', auth, adminOnly, async (req, res) => {
    const { name, phone, address, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });
    try {
      const { rows } = await pool.query(
        `INSERT INTO suppliers (shop_id, name, phone, address, notes)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, phone, address, notes`,
        [req.user.shop_id, name, phone || null, address || null, notes || null]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'A supplier with this name already exists' });
      console.error(err);
      res.status(500).json({ error: 'Could not add supplier' });
    }
  });

  app.put('/suppliers/:id', auth, adminOnly, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad supplier id' });
    const { name, phone, address, notes } = req.body;
    try {
      const { rows } = await pool.query(
        `UPDATE suppliers SET name = COALESCE($1, name), phone = COALESCE($2, phone),
                address = COALESCE($3, address), notes = COALESCE($4, notes)
         WHERE id = $5 AND shop_id = $6 AND is_active = true
         RETURNING id, name, phone, address, notes`,
        [name || null, phone || null, address || null, notes || null, id, req.user.shop_id]
      );
      if (!rows[0]) return res.status(404).json({ error: 'Supplier not found' });
      res.json(rows[0]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'A supplier with this name already exists' });
      console.error(err);
      res.status(500).json({ error: 'Could not update supplier' });
    }
  });

  // List of suppliers with how much the shop owes each one
  app.get('/suppliers', auth, adminOnly, async (req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT s.id, s.name, s.phone,
           COALESCE((SELECT SUM(total_piasters)        FROM purchase_invoices WHERE supplier_id = s.id), 0) AS purchases,
           COALESCE((SELECT SUM(amount_piasters)       FROM supplier_payments WHERE supplier_id = s.id), 0) AS payments,
           COALESCE((SELECT SUM(total_credit_piasters) FROM supplier_returns  WHERE supplier_id = s.id), 0) AS returns
         FROM suppliers s
         WHERE s.shop_id = $1 AND s.is_active = true
         ORDER BY s.name`,
        [req.user.shop_id]
      );
      res.json(rows.map((r) => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        balance_piasters: num(r.purchases) - num(r.payments) - num(r.returns), // positive = shop owes supplier
      })));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Could not load suppliers' });
    }
  });

  // ---------- Goods in (supplier invoice) ----------
  // Adds the quantities to the stock, updates the buying price, and can record a payment made right away.
  app.post('/suppliers/:id/purchases', auth, adminOnly, (req, res) => {
    const supplierId = Number(req.params.id);
    return inTransaction(res, async (db) => {
      if (!Number.isInteger(supplierId)) throw fail(400, 'bad supplier id');
      const { invoice_no, invoice_date, notes, payment } = req.body;
      const items = cleanItems(req.body.items);
      if (invoice_date !== undefined && !isDate(invoice_date)) throw fail(400, 'invoice_date must look like 2026-12-05');
      if (!(await findSupplier(db, supplierId, req.user.shop_id))) throw fail(404, 'Supplier not found');

      const ids = items.map((i) => i.product_id);
      const { rows: prods } = await db.query(
        `SELECT id, name FROM products WHERE id = ANY($1) AND shop_id = $2 AND is_active = true FOR UPDATE`,
        [ids, req.user.shop_id]
      );
      if (prods.length !== ids.length) throw fail(400, 'One or more products were not found');
      const names = new Map(prods.map((p) => [p.id, p.name]));

      const total = items.reduce((sum, i) => sum + i.qty * i.unit_cost_piasters, 0);
      const { rows: [inv] } = await db.query(
        `INSERT INTO purchase_invoices (shop_id, supplier_id, invoice_no, invoice_date, total_piasters, notes, created_by)
         VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, $6, $7)
         RETURNING id, invoice_no, invoice_date::text AS invoice_date, total_piasters`,
        [req.user.shop_id, supplierId, invoice_no || null, invoice_date || null, total, notes || null, req.user.id]
      );

      const lines = [];
      for (const i of items) {
        const lineTotal = i.qty * i.unit_cost_piasters;
        lines.push({ product_id: i.product_id, product_name: names.get(i.product_id), qty: i.qty,
                     unit_cost_piasters: i.unit_cost_piasters, line_total_piasters: lineTotal });
        await db.query(
          `INSERT INTO purchase_items (purchase_invoice_id, product_id, product_name, qty, unit_cost_piasters, line_total_piasters)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [inv.id, i.product_id, names.get(i.product_id), i.qty, i.unit_cost_piasters, lineTotal]
        );
        // the newest buying price becomes the product's cost
        await db.query('UPDATE products SET stock_qty = stock_qty + $1, cost_piasters = $2 WHERE id = $3',
          [i.qty, i.unit_cost_piasters, i.product_id]);
        await db.query(
          `INSERT INTO stock_movements (shop_id, product_id, change_qty, reason, created_by)
           VALUES ($1, $2, $3, 'purchase', $4)`,
          [req.user.shop_id, i.product_id, i.qty, req.user.id]
        );
      }

      let paid = null;
      if (payment) paid = await addPayment(db, req.user, supplierId, payment, inv.id);
      return { ...inv, items: lines, payment: paid };
    }, 'Could not save the supplier invoice');
  });

  // ---------- Payments to the supplier ----------
  app.post('/suppliers/:id/payments', auth, adminOnly, (req, res) => {
    const supplierId = Number(req.params.id);
    return inTransaction(res, async (db) => {
      if (!Number.isInteger(supplierId)) throw fail(400, 'bad supplier id');
      if (!(await findSupplier(db, supplierId, req.user.shop_id))) throw fail(404, 'Supplier not found');
      return addPayment(db, req.user, supplierId, req.body);
    }, 'Could not save the payment');
  });

  // ---------- Return goods to the supplier ----------
  // Takes the quantities out of the stock and gives the shop a credit with the supplier.
  app.post('/suppliers/:id/returns', auth, adminOnly, (req, res) => {
    const supplierId = Number(req.params.id);
    return inTransaction(res, async (db) => {
      if (!Number.isInteger(supplierId)) throw fail(400, 'bad supplier id');
      const { purchase_invoice_id, return_date, reason } = req.body;
      const items = cleanItems(req.body.items);
      if (return_date !== undefined && !isDate(return_date)) throw fail(400, 'return_date must look like 2026-12-05');
      if (!(await findSupplier(db, supplierId, req.user.shop_id))) throw fail(404, 'Supplier not found');

      if (purchase_invoice_id !== undefined && purchase_invoice_id !== null) {
        const { rows } = await db.query(
          'SELECT 1 FROM purchase_invoices WHERE id = $1 AND supplier_id = $2 AND shop_id = $3',
          [purchase_invoice_id, supplierId, req.user.shop_id]
        );
        if (!rows[0]) throw fail(404, 'Invoice not found for this supplier');
      }

      const ids = items.map((i) => i.product_id);
      const { rows: prods } = await db.query(
        `SELECT id, name, stock_qty FROM products WHERE id = ANY($1) AND shop_id = $2 AND is_active = true FOR UPDATE`,
        [ids, req.user.shop_id]
      );
      if (prods.length !== ids.length) throw fail(400, 'One or more products were not found');
      const byId = new Map(prods.map((p) => [p.id, p]));

      for (const i of items) {
        const p = byId.get(i.product_id);
        if (p.stock_qty < i.qty) throw fail(409, `Not enough stock to return ${p.name} (in stock: ${p.stock_qty})`);
      }

      const total = items.reduce((sum, i) => sum + i.qty * i.unit_cost_piasters, 0);
      const { rows: [ret] } = await db.query(
        `INSERT INTO supplier_returns (shop_id, supplier_id, purchase_invoice_id, return_date, total_credit_piasters, reason, created_by)
         VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, $6, $7)
         RETURNING id, purchase_invoice_id, return_date::text AS return_date, total_credit_piasters, reason`,
        [req.user.shop_id, supplierId, purchase_invoice_id || null, return_date || null, total, reason || null, req.user.id]
      );

      const lines = [];
      for (const i of items) {
        const p = byId.get(i.product_id);
        const lineTotal = i.qty * i.unit_cost_piasters;
        lines.push({ product_id: i.product_id, product_name: p.name, qty: i.qty,
                     unit_cost_piasters: i.unit_cost_piasters, line_total_piasters: lineTotal });
        await db.query(
          `INSERT INTO supplier_return_items (supplier_return_id, product_id, product_name, qty, unit_cost_piasters, line_total_piasters)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [ret.id, i.product_id, p.name, i.qty, i.unit_cost_piasters, lineTotal]
        );
        await db.query('UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2', [i.qty, i.product_id]);
        await db.query(
          `INSERT INTO stock_movements (shop_id, product_id, change_qty, reason, created_by)
           VALUES ($1, $2, $3, 'supplier_return', $4)`,
          [req.user.shop_id, i.product_id, -i.qty, req.user.id]
        );
      }
      return { ...ret, items: lines };
    }, 'Could not save the return');
  });

  // ---------- The supplier's page: everything in one place ----------
  app.get('/suppliers/:id/statement', auth, adminOnly, async (req, res) => {
    const supplierId = Number(req.params.id);
    if (!Number.isInteger(supplierId)) return res.status(400).json({ error: 'bad supplier id' });
    const shopId = req.user.shop_id;
    try {
      const supplier = await findSupplier(pool, supplierId, shopId);
      if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

      // 1) invoices with how much was paid on each
      const { rows: invRows } = await pool.query(
        `SELECT pi.id, pi.invoice_no, pi.invoice_date::text AS invoice_date, pi.total_piasters, pi.notes,
                COALESCE((SELECT SUM(amount_piasters) FROM supplier_payments sp WHERE sp.purchase_invoice_id = pi.id), 0) AS paid
         FROM purchase_invoices pi
         WHERE pi.supplier_id = $1 AND pi.shop_id = $2
         ORDER BY pi.invoice_date DESC, pi.id DESC`,
        [supplierId, shopId]
      );
      const invIds = invRows.map((r) => r.id);
      const { rows: itemRows } = invIds.length
        ? await pool.query(
            `SELECT purchase_invoice_id, product_name, qty, unit_cost_piasters, line_total_piasters
             FROM purchase_items WHERE purchase_invoice_id = ANY($1) ORDER BY id`, [invIds])
        : { rows: [] };
      const invoices = invRows.map((r) => {
        const paid = num(r.paid);
        const remaining = r.total_piasters - paid;
        return {
          id: r.id, invoice_no: r.invoice_no, invoice_date: r.invoice_date, notes: r.notes,
          total_piasters: r.total_piasters, paid_piasters: paid, remaining_piasters: remaining,
          status: paid === 0 ? 'unpaid' : remaining <= 0 ? 'paid' : 'partial',
          items: itemRows.filter((i) => i.purchase_invoice_id === r.id).map(({ purchase_invoice_id, ...rest }) => rest),
        };
      });

      // 2) payments
      const { rows: payments } = await pool.query(
        `SELECT id, purchase_invoice_id, amount_piasters, method, reference, paid_at::text AS paid_at, note
         FROM supplier_payments WHERE supplier_id = $1 AND shop_id = $2
         ORDER BY paid_at DESC, id DESC`,
        [supplierId, shopId]
      );

      // 3) returns with their items
      const { rows: retRows } = await pool.query(
        `SELECT id, purchase_invoice_id, return_date::text AS return_date, total_credit_piasters, reason
         FROM supplier_returns WHERE supplier_id = $1 AND shop_id = $2
         ORDER BY return_date DESC, id DESC`,
        [supplierId, shopId]
      );
      const retIds = retRows.map((r) => r.id);
      const { rows: retItems } = retIds.length
        ? await pool.query(
            `SELECT supplier_return_id, product_name, qty, unit_cost_piasters, line_total_piasters
             FROM supplier_return_items WHERE supplier_return_id = ANY($1) ORDER BY id`, [retIds])
        : { rows: [] };
      const returns = retRows.map((r) => ({
        ...r,
        items: retItems.filter((i) => i.supplier_return_id === r.id).map(({ supplier_return_id, ...rest }) => rest),
      }));

      // 4) one running account: every event in date order with the balance after it
      const { rows: events } = await pool.query(
        `SELECT 'purchase' AS type, id, invoice_date::text AS date, created_at, total_piasters AS amount,
                invoice_no AS ref, NULL::text AS method
         FROM purchase_invoices WHERE supplier_id = $1 AND shop_id = $2
         UNION ALL
         SELECT 'payment', id, paid_at::text, created_at, -amount_piasters, reference, method
         FROM supplier_payments WHERE supplier_id = $1 AND shop_id = $2
         UNION ALL
         SELECT 'return', id, return_date::text, created_at, -total_credit_piasters, reason, NULL
         FROM supplier_returns WHERE supplier_id = $1 AND shop_id = $2
         ORDER BY date, created_at, id`,
        [supplierId, shopId]
      );
      let balance = 0;
      const ledger = events.map((e) => {
        balance += e.amount;
        return { type: e.type, id: e.id, date: e.date, ref: e.ref, method: e.method,
                 amount_piasters: e.amount, balance_piasters: balance };
      });

      const sum = (type) => events.filter((e) => e.type === type).reduce((s, e) => s + Math.abs(e.amount), 0);
      res.json({
        supplier,
        summary: {
          total_purchases_piasters: sum('purchase'),
          total_payments_piasters: sum('payment'),
          total_returns_piasters: sum('return'),
          balance_piasters: balance, // positive = the shop owes the supplier
        },
        invoices,
        payments,
        returns,
        ledger,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Could not load the supplier statement' });
    }
  });
};