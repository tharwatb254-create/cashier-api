-- Cashier app: PostgreSQL schema (MVP)
-- All money values are INTEGER piasters (1 EGP = 100 piasters). Never use float for money.

CREATE TABLE shops (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  shop_id       INT NOT NULL REFERENCES shops(id),
  name          TEXT NOT NULL,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,              -- store a bcrypt hash, never the real password
  role          TEXT NOT NULL CHECK (role IN ('admin', 'cashier')),
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id              SERIAL PRIMARY KEY,
  shop_id         INT NOT NULL REFERENCES shops(id),
  name            TEXT NOT NULL,
  barcode         TEXT,
  price_piasters  INT NOT NULL CHECK (price_piasters >= 0),   -- selling price
  cost_piasters   INT NOT NULL DEFAULT 0,                     -- buying price (for profit)
  stock_qty       INT NOT NULL DEFAULT 0,
  low_stock_at    INT NOT NULL DEFAULT 5,                     -- warn when stock <= this
  warranty_days   INT NOT NULL DEFAULT 0,                     -- 0 = no warranty
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, barcode)
);

CREATE TABLE invoices (
  id                SERIAL PRIMARY KEY,
  shop_id           INT NOT NULL REFERENCES shops(id),
  cashier_id        INT NOT NULL REFERENCES users(id),
  invoice_no        INT NOT NULL,                              -- per-shop running number
  discount_piasters INT NOT NULL DEFAULT 0,
  total_piasters    INT NOT NULL,                              -- after discount
  payment_method    TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'wallet')),
  status            TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'partially_returned', 'returned')),
  verify_code       TEXT NOT NULL UNIQUE,                      -- random code inside the QR (made by the API)
  customer_phone    TEXT,                                      -- for sending the invoice on WhatsApp
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, invoice_no)
);

CREATE TABLE invoice_items (
  id                    SERIAL PRIMARY KEY,
  invoice_id            INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id            INT NOT NULL REFERENCES products(id),
  product_name          TEXT NOT NULL,                         -- copied, so old invoices keep the old name
  qty                   INT NOT NULL CHECK (qty > 0),
  unit_price_piasters   INT NOT NULL,                          -- copied, so old invoices keep the old price
  unit_cost_piasters    INT NOT NULL DEFAULT 0,
  line_total_piasters   INT NOT NULL
);

-- Refunds, exchanges and warranty claims. One row per item returned, so partial returns work.
-- The API must check: total returned qty for an item never exceeds the qty sold,
-- and a warranty claim is only accepted while invoice date + warranty_days has not passed.
CREATE TABLE returns (
  id                SERIAL PRIMARY KEY,
  shop_id           INT NOT NULL REFERENCES shops(id),
  invoice_id        INT NOT NULL REFERENCES invoices(id),
  invoice_item_id   INT NOT NULL REFERENCES invoice_items(id),
  qty               INT NOT NULL CHECK (qty > 0),
  type              TEXT NOT NULL CHECK (type IN ('refund', 'exchange', 'warranty')),
  refund_piasters   INT NOT NULL DEFAULT 0,                    -- money given back (0 for exchange/warranty)
  restock           BOOLEAN NOT NULL DEFAULT true,             -- false for a damaged item under warranty
  reason            TEXT,
  handled_by        INT NOT NULL REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every change in stock is logged here (sales now, supplier invoices / OCR later)
CREATE TABLE stock_movements (
  id          SERIAL PRIMARY KEY,
  shop_id     INT NOT NULL REFERENCES shops(id),
  product_id  INT NOT NULL REFERENCES products(id),
  change_qty  INT NOT NULL,                                    -- negative = out, positive = in
  reason      TEXT NOT NULL CHECK (reason IN ('sale', 'purchase', 'adjustment', 'return')),
  invoice_id  INT REFERENCES invoices(id),
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes: make reports and lookups fast
CREATE INDEX idx_invoices_shop_date   ON invoices (shop_id, created_at);
CREATE INDEX idx_items_invoice        ON invoice_items (invoice_id);
CREATE INDEX idx_items_product        ON invoice_items (product_id);
CREATE INDEX idx_products_shop_name   ON products (shop_id, name);
CREATE INDEX idx_movements_product    ON stock_movements (product_id, created_at);
CREATE INDEX idx_returns_item         ON returns (invoice_item_id);
CREATE INDEX idx_returns_invoice      ON returns (invoice_id);

-- Sample data to test with (the admin password hash is a placeholder, replace it from the API)
INSERT INTO shops (name) VALUES ('محل التجربة');
INSERT INTO users (shop_id, name, username, password_hash, role)
VALUES (1, 'المدير', 'admin', 'CHANGE_ME_BCRYPT_HASH', 'admin');
INSERT INTO products (shop_id, name, price_piasters, cost_piasters, stock_qty) VALUES
  (1, 'مياه معدنية', 500, 350, 100),
  (1, 'شيبسي', 1000, 700, 60);