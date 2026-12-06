// Customer returns module: refund, exchange, warranty claim.
// The cashier scans the invoice QR (verify_code), picks the items, and sends them here.
// Allowed for admin AND cashier.
module.exports = function registerReturns(app, { pool, auth, fail }) {
  const TYPES = ['refund', 'exchange', 'warranty'];
  const posInt = (v) => Number.isInteger(v) && v > 0;

  app.post('/returns', auth, async (req, res) => {
    const { verify_code, type, reason, items } = req.body;

    if (typeof verify_code !== 'string' || !verify_code) {
      return res.status(400).json({ error: 'verify_code is required' });
    }
    if (!TYPES.includes(type)) {
      return res.status(400).json({ error: `type must be one of: ${TYPES.join(', ')}` });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items are required' });
    }
    const seen = new Set();
    for (const it of items) {
      if (!posInt(it.invoice_item_id) || !posInt(it.qty)) {
        return res.status(400).json({ error: 'each item needs invoice_item_id and qty above 0' });
      }
      if (seen.has(it.invoice_item_id)) {
        return res.status(400).json({ error: 'the same invoice item appears twice, merge the quantities' });
      }
      seen.add(it.invoice_item_id);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock the invoice so two cashiers cannot return the same item at the same moment
      const { rows: [inv] } = await client.query(
        `SELECT id, invoice_no, total_piasters, discount_piasters, created_at
         FROM invoices WHERE verify_code = $1 AND shop_id = $2 FOR UPDATE`,
        [verify_code, req.user.shop_id]
      );
      if (!inv) throw fail(404, 'Invoice not found');

      // Every line of the invoice, with how many were already refunded/exchanged
      // (warranty claims do not count: the customer still keeps the item)
      const { rows: lines } = await client.query(
        `SELECT ii.id, ii.product_id, ii.product_name, ii.qty, ii.unit_price_piasters, p.warranty_days, p.returnable,
                COALESCE(SUM(r.qty) FILTER (WHERE r.type <> 'warranty'), 0)::int AS returned_qty
         FROM invoice_items ii
         JOIN products p ON p.id = ii.product_id
         LEFT JOIN returns r ON r.invoice_item_id = ii.id
         WHERE ii.invoice_id = $1
         GROUP BY ii.id, p.warranty_days, p.returnable
         ORDER BY ii.id`,
        [inv.id]
      );
      const byId = new Map(lines.map((l) => [l.id, l]));

      // Lock the products we are going to change in the stock
      const productIds = items.map((it) => (byId.get(it.invoice_item_id) || {}).product_id).filter(Boolean);
      const { rows: prods } = await client.query(
        'SELECT id, name, stock_qty FROM products WHERE id = ANY($1) FOR UPDATE',
        [productIds]
      );
      const stock = new Map(prods.map((p) => [p.id, p]));

      // The invoice discount is shared between the items, so a refund returns the price actually paid
      const gross = inv.total_piasters + inv.discount_piasters;
      const ratio = gross > 0 ? inv.total_piasters / gross : 1;

      // Return rules set by the admin. They apply to cashiers; an admin can approve exceptions.
      const isCashier = req.user.role === 'cashier';
      const { rows: [rules] } = await client.query(
        'SELECT return_days, max_return_pieces FROM shops WHERE id = $1',
        [req.user.shop_id]
      );
      const needAdmin = (msg) => Object.assign(fail(403, msg), { needs_admin: true });
      if (isCashier && type !== 'warranty') {
        if (rules.return_days) {
          const deadline = new Date(inv.created_at);
          deadline.setDate(deadline.getDate() + rules.return_days);
          if (new Date() > deadline) {
            throw needAdmin(`The return period (${rules.return_days} days) has ended, the admin must approve`);
          }
        }
        const pieces = items.reduce((sum, it) => sum + it.qty, 0);
        if (rules.max_return_pieces && pieces > rules.max_return_pieces) {
          throw needAdmin(`A cashier can return up to ${rules.max_return_pieces} pieces at once, the admin must approve`);
        }
      }

      const results = [];
      let refundTotal = 0;
      let newlyReturned = 0;

      for (const it of items) {
        const line = byId.get(it.invoice_item_id);
        if (!line) throw fail(404, `Item ${it.invoice_item_id} is not on this invoice`);
        const remaining = line.qty - line.returned_qty;
        if (it.qty > remaining) {
          throw fail(409, `${line.product_name}: only ${remaining} left to return (sold ${line.qty}, already returned ${line.returned_qty})`);
        }

        let refund = 0;
        let restock = it.restock !== false; // damaged goods: send restock:false

        if (type === 'warranty') {
          if (!(line.warranty_days > 0)) throw fail(409, `${line.product_name} has no warranty`);
          const until = new Date(inv.created_at);
          until.setDate(until.getDate() + line.warranty_days);
          if (new Date() > until) throw fail(409, `Warranty of ${line.product_name} has expired`);
          const p = stock.get(line.product_id);
          if (p.stock_qty < it.qty) throw fail(409, `No replacement in stock for ${line.product_name} (in stock: ${p.stock_qty})`);
          restock = false; // the faulty unit does not go back to the shelf
        } else {
          if (isCashier && !line.returnable) {
            throw needAdmin(`${line.product_name} cannot be returned, the admin must approve`);
          }
          refund = Math.round(line.unit_price_piasters * it.qty * ratio);
          newlyReturned += it.qty;
        }
        refundTotal += refund;

        await client.query(
          `INSERT INTO returns (shop_id, invoice_id, invoice_item_id, qty, type, refund_piasters, restock, reason, handled_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [req.user.shop_id, inv.id, line.id, it.qty, type, refund, restock, reason || null, req.user.id]
        );

        if (type === 'warranty') {
          // a replacement unit leaves the stock
          await client.query('UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2', [it.qty, line.product_id]);
          await client.query(
            `INSERT INTO stock_movements (shop_id, product_id, change_qty, reason, invoice_id, created_by)
             VALUES ($1, $2, $3, 'adjustment', $4, $5)`,
            [req.user.shop_id, line.product_id, -it.qty, inv.id, req.user.id]
          );
        } else if (restock) {
          await client.query('UPDATE products SET stock_qty = stock_qty + $1 WHERE id = $2', [it.qty, line.product_id]);
          await client.query(
            `INSERT INTO stock_movements (shop_id, product_id, change_qty, reason, invoice_id, created_by)
             VALUES ($1, $2, $3, 'return', $4, $5)`,
            [req.user.shop_id, line.product_id, it.qty, inv.id, req.user.id]
          );
        }

        results.push({
          invoice_item_id: line.id,
          product_name: line.product_name,
          qty: it.qty,
          refund_piasters: refund,
          back_to_stock: type !== 'warranty' && restock,
        });
      }

      // Update the invoice status: paid / partially_returned / returned
      const totalSold = lines.reduce((s, l) => s + l.qty, 0);
      const totalReturned = lines.reduce((s, l) => s + l.returned_qty, 0) + newlyReturned;
      const status = totalReturned === 0 ? 'paid' : totalReturned >= totalSold ? 'returned' : 'partially_returned';
      await client.query('UPDATE invoices SET status = $1 WHERE id = $2', [status, inv.id]);

      await client.query('COMMIT');
      res.status(201).json({
        invoice_no: inv.invoice_no,
        type,
        refund_total_piasters: refundTotal,
        invoice_status: status,
        items: results,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.status) {
        return res.status(err.status).json({ error: err.message, ...(err.needs_admin ? { needs_admin: true } : {}) });
      }
      console.error(err);
      res.status(500).json({ error: 'Could not save the return' });
    } finally {
      client.release();
    }
  });
};