CREATE TABLE event_checkins (
    event_id uuid NOT NULL REFERENCES events(id),
    wallet_address text NOT NULL REFERENCES wallets(address),
    checked_in_at timestamptz NOT NULL DEFAULT now(),
    checked_in_by uuid NOT NULL REFERENCES admin_accounts(id),
    PRIMARY KEY (event_id, wallet_address)
);
--> statement-breakpoint
ALTER TABLE shop_orders
    ADD COLUMN picked_up_at timestamptz,
    ADD COLUMN picked_up_by uuid REFERENCES admin_accounts(id),
    ADD CHECK ((picked_up_at IS NULL) = (picked_up_by IS NULL)),
    ADD CHECK (picked_up_at IS NULL OR status = 'paid');
