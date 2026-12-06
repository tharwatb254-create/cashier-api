// Admin tools: return rules of the shop + editing a product (price, warranty, returnable, ...)
module.exports = function registerSettings(app, { pool, auth, adminOnly }) {
  const posInt = (v) => Number.isInteger(v) && v > 0;
  const nonNegInt = (v) => Number.isInteger(v) && v >= 0;

  // Everyone logged in can read the rules (the cashier sees them), only the admin changes them
  app.get('/settings/returns', auth, async (req, res) => {
    try {
      const { rows: [s] } = await pool.query(
        'SELECT return_days, max_return_pieces FROM shops WHERE id = $1',
        [req.user.shop_id]
      );
      res.json(s);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Could not load the return rules' });
    }
  });

  // Send a number to set a rule, or null to remove the limit. Fields you do not send stay as they are.
  app.put('/settings/returns', auth, adminOnly, async (req, res) => {
    const sets = [];
    const vals = [];
    for (const key of ['return_days', 'max_return_pieces']) {
      if (req.body[key] === undefined) continue;
      if (req.body[key] !== null && !posInt(req.body[key])) {
        return res.status(400).json({ error: `${key} must be a whole number above 0, or null for no limit` });
      }
      vals.push(req.body[key]);
      sets.push(`${key} = $${vals.length}`);
    }
    if (sets.length === 0) return res.status(400).json({ error: 'send return_days and/or max_return_pieces' });
    vals.push(req.user.shop_id);
    try {
      const { rows: [s] } = await pool.query(
        `UPDATE shops SET ${sets.join(', ')} WHERE id = $${vals.length}
         RETURNING return_days, max_return_pieces`,
        vals
      );
      res.json(s);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Could not save the return rules' });
    }
  });

  // Edit a product. Send only the fields you want to change.
  app.patch('/products/:id', auth, adminOnly, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad product id' });

    // Only these columns can be changed (the names are fixed here, so this is safe)
    const allowed = {
      name: (v) => typeof v === 'string' && v.trim() !== '',
      barcode: (v) => v === null || (typeof v === 'string' && v.trim() !== ''),
      price_piasters: nonNegInt,
      cost_piasters: nonNegInt,
      low_stock_at: nonNegInt,
      warranty_days: nonNegInt,
      returnable: (v) => typeof v === 'boolean',
      is_active: (v) => typeof v === 'boolean',
    };
    const sets = [];
    const vals = [];
    for (const [key, isValid] of Object.entries(allowed)) {
      if (req.body[key] === undefined) continue;
      if (!isValid(req.body[key])) return res.status(400).json({ error: `bad value for ${key}` });
      vals.push(req.body[key]);
      sets.push(`${key} = $${vals.length}`);
    }
    if (sets.length === 0) return res.status(400).json({ error: 'nothing to update' });
    vals.push(id, req.user.shop_id);

    try {
      const { rows } = await pool.query(
        `UPDATE products SET ${sets.join(', ')}
         WHERE id = $${vals.length - 1} AND shop_id = $${vals.length}
         RETURNING id, name, barcode, price_piasters, cost_piasters, stock_qty,
                   low_stock_at, warranty_days, returnable, is_active`,
        vals
      );
      if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
      res.json(rows[0]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Another product already has this barcode' });
      console.error(err);
      res.status(500).json({ error: 'Could not update the product' });
    }
  });
};