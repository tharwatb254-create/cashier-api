-- Migration 003: return rules set by the admin
-- Run ONCE in pgAdmin (Query Tool on the "cashier" database).
--
--   shops.return_days        = how many days after the sale a cashier may accept a return (empty = no limit)
--   shops.max_return_pieces  = max pieces in ONE return that a cashier may accept (empty = no limit)
--   products.returnable      = false means a cashier cannot return/exchange this product
-- Beyond these rules, only an admin can approve the return.

ALTER TABLE shops    ADD COLUMN IF NOT EXISTS return_days       INT CHECK (return_days > 0);
ALTER TABLE shops    ADD COLUMN IF NOT EXISTS max_return_pieces INT CHECK (max_return_pieces > 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS returnable        BOOLEAN NOT NULL DEFAULT true;