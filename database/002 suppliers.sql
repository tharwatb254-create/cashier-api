-- Migration 002: suppliers, supplier invoices, payments and returns to suppliers
-- Run this ONCE in pgAdmin (Query Tool on the "cashier" database), after schema.sql.
-- Money is always INTEGER piasters (1 EGP = 100 piasters).
--
-- How the supplier balance works (the same rule everywhere):
--   balance = total of supplier invoices - total of payments - total of returns to supplier
--   positive balance = the shop OWES the supplier, negative = the supplier owes the shop

CREATE TABLE suppliers (
  id         SERIAL PRIMARY KEY,
  shop_id    INT NOT NULL REFERENCES shops(id),
  name       TEXT NOT NULL,
  phone      TEXT,
  address    TEXT,
  notes      TEXT,
  is_active  BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);

-- The invoice the supplier gives to the shop when goods arrive
CREATE TABLE purchase_invoices (
  id             SERIAL PRIMARY KEY,
  shop_id        INT NOT NULL REFERENCES shops(id),
  supplier_id    INT NOT NULL REFERENCES suppliers(id),
  invoice_no     TEXT,                                          -- the supplier's own invoice number
  invoice_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  total_piasters INT NOT NULL CHECK (total_piasters >= 0),
  notes          TEXT,
  image_url      TEXT,                                          -- photo of the paper invoice (used later by OCR)
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE purchase_items (
  id                  SERIAL PRIMARY KEY,
  purchase_invoice_id INT NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  product_id          INT NOT NULL REFERENCES products(id),
  product_name        TEXT NOT NULL,
  qty                 INT NOT NULL CHECK (qty > 0),
  unit_cost_piasters  INT NOT NULL CHECK (unit_cost_piasters >= 0),
  line_total_piasters INT NOT NULL
);

-- Money the shop pays to the supplier (can be linked to one invoice, or be a general payment on account)
CREATE TABLE supplier_payments (
  id                  SERIAL PRIMARY KEY,
  shop_id             INT NOT NULL REFERENCES shops(id),
  supplier_id         INT NOT NULL REFERENCES suppliers(id),
  purchase_invoice_id INT REFERENCES purchase_invoices(id),
  amount_piasters     INT NOT NULL CHECK (amount_piasters > 0),
  method              TEXT NOT NULL CHECK (method IN ('cash', 'bank_transfer', 'wallet', 'cheque')),
  reference           TEXT,                                     -- transfer number / cheque number
  paid_at             DATE NOT NULL DEFAULT CURRENT_DATE,
  note                TEXT,
  created_by          INT REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Goods the shop sends back to the supplier. The credit reduces what the shop owes.
CREATE TABLE supplier_returns (
  id                    SERIAL PRIMARY KEY,
  shop_id               INT NOT NULL REFERENCES shops(id),
  supplier_id           INT NOT NULL REFERENCES suppliers(id),
  purchase_invoice_id   INT REFERENCES purchase_invoices(id),
  return_date           DATE NOT NULL DEFAULT CURRENT_DATE,
  total_credit_piasters INT NOT NULL CHECK (total_credit_piasters >= 0),
  reason                TEXT,
  created_by            INT REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE supplier_return_items (
  id                  SERIAL PRIMARY KEY,
  supplier_return_id  INT NOT NULL REFERENCES supplier_returns(id) ON DELETE CASCADE,
  product_id          INT NOT NULL REFERENCES products(id),
  product_name        TEXT NOT NULL,
  qty                 INT NOT NULL CHECK (qty > 0),
  unit_cost_piasters  INT NOT NULL CHECK (unit_cost_piasters >= 0),
  line_total_piasters INT NOT NULL
);

-- Allow the new reason in the stock log
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
  CHECK (reason IN ('sale', 'purchase', 'adjustment', 'return', 'supplier_return'));

CREATE INDEX idx_suppliers_shop       ON suppliers (shop_id);
CREATE INDEX idx_purchases_supplier   ON purchase_invoices (supplier_id, invoice_date);
CREATE INDEX idx_purchase_items_inv   ON purchase_items (purchase_invoice_id);
CREATE INDEX idx_payments_supplier    ON supplier_payments (supplier_id, paid_at);
CREATE INDEX idx_payments_invoice     ON supplier_payments (purchase_invoice_id);
CREATE INDEX idx_sreturns_supplier    ON supplier_returns (supplier_id, return_date);
CREATE INDEX idx_sreturn_items_return ON supplier_return_items (supplier_return_id);