CREATE TABLE admin_accounts (
    id uuid PRIMARY KEY,
    login_normalized text NOT NULL UNIQUE,
    display_name text NOT NULL,
    password_hash text,
    can_manage_admins boolean NOT NULL DEFAULT false,
    invited_by uuid REFERENCES admin_accounts(id),
    invitation_hash bytea,
    invitation_expires_at timestamptz,
    disabled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((invitation_hash IS NULL) = (invitation_expires_at IS NULL)),
    CHECK (password_hash IS NULL OR invitation_hash IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX admin_bootstrap_idx ON admin_accounts (can_manage_admins) WHERE can_manage_admins;
--> statement-breakpoint
CREATE TABLE admin_sessions (
    token_hash bytea PRIMARY KEY,
    admin_id uuid NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX admin_sessions_admin_idx ON admin_sessions (admin_id);
--> statement-breakpoint
CREATE TABLE events (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    description text NOT NULL,
    photo_url text,
    location text NOT NULL,
    organizer text NOT NULL,
    rules text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
    budget_psh integer NOT NULL CHECK (budget_psh >= 0),
    status text NOT NULL CHECK (status IN ('draft', 'published', 'closed', 'archived')),
    created_by uuid NOT NULL REFERENCES admin_accounts(id),
    updated_by uuid NOT NULL REFERENCES admin_accounts(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX events_status_starts_idx ON events (status, starts_at);
--> statement-breakpoint
CREATE TABLE event_roles (
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    position smallint NOT NULL,
    name text NOT NULL,
    rate_psh integer NOT NULL CHECK (rate_psh >= 0),
    seats integer NOT NULL CHECK (seats > 0),
    PRIMARY KEY (event_id, position)
);
--> statement-breakpoint
CREATE TABLE products (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    description text NOT NULL,
    photo_url text,
    category text NOT NULL CHECK (category IN ('canteen', 'shops', 'services')),
    price_psh integer NOT NULL CHECK (price_psh > 0),
    stock integer NOT NULL CHECK (stock >= 0),
    pickup_location text NOT NULL,
    pickup_details text NOT NULL,
    status text NOT NULL CHECK (status IN ('draft', 'active', 'archived')),
    created_by uuid NOT NULL REFERENCES admin_accounts(id),
    updated_by uuid NOT NULL REFERENCES admin_accounts(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX products_status_category_idx ON products (status, category);
--> statement-breakpoint
CREATE TABLE cart_items (
    wallet_address text NOT NULL REFERENCES wallets(address),
    product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    PRIMARY KEY (wallet_address, product_id)
);
--> statement-breakpoint
CREATE TABLE shop_orders (
    id uuid PRIMARY KEY,
    wallet_address text NOT NULL REFERENCES wallets(address),
    status text NOT NULL CHECK (status IN ('quoted', 'paying', 'paid', 'failed')),
    total_psh bigint NOT NULL CHECK (total_psh > 0),
    payment_tx_hash text UNIQUE,
    pending_transaction text,
    created_at timestamptz NOT NULL DEFAULT now(),
    paid_at timestamptz,
    CHECK ((status = 'paying') = (pending_transaction IS NOT NULL)),
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
    CHECK ((status = 'quoted') = (payment_tx_hash IS NULL))
);
--> statement-breakpoint
CREATE INDEX shop_orders_wallet_idx ON shop_orders (wallet_address, created_at DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX shop_one_pending_payment_idx ON shop_orders (wallet_address) WHERE status = 'paying';
--> statement-breakpoint
CREATE TABLE shop_order_items (
    order_id uuid NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
    product_id uuid NOT NULL REFERENCES products(id),
    title text NOT NULL,
    quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    unit_price_psh integer NOT NULL CHECK (unit_price_psh > 0),
    pickup_location text NOT NULL,
    pickup_details text NOT NULL,
    PRIMARY KEY (order_id, product_id)
);
--> statement-breakpoint
ALTER TABLE cases ADD COLUMN manual_review_admin_id uuid REFERENCES admin_accounts(id);
--> statement-breakpoint
ALTER TABLE case_revisions ALTER COLUMN confirmed_by DROP NOT NULL,
    ADD COLUMN confirmed_admin_id uuid REFERENCES admin_accounts(id),
    ADD CHECK ((confirmed_by IS NULL) <> (confirmed_admin_id IS NULL));
--> statement-breakpoint
ALTER TABLE payouts ADD COLUMN approved_admin_id uuid REFERENCES admin_accounts(id);
