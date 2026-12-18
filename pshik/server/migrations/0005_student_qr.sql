-- Both branches used timestamp 1780012800003. Drizzle skips the Telegram
-- migration on databases that already applied the original QR migration.
DO $$
BEGIN
    IF to_regclass('event_reviewers') IS NULL THEN
        ALTER TABLE telegram_links
          ADD COLUMN binding_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
          ADD COLUMN subscriptions jsonb NOT NULL DEFAULT '{}'::jsonb;
        CREATE TABLE event_reviewers (
          program_id integer NOT NULL REFERENCES events(chain_program_id),
          binding_id uuid NOT NULL REFERENCES telegram_links(binding_id) ON DELETE CASCADE,
          assigned_by uuid NOT NULL REFERENCES admin_accounts(id),
          assigned_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (program_id, binding_id)
        );
        CREATE TABLE case_resolutions (
          case_id text PRIMARY KEY REFERENCES cases(id),
          reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 400),
          actor text NOT NULL,
          resolved_at timestamptz NOT NULL DEFAULT now()
        );
    END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
    IF to_regclass('event_checkins') IS NULL THEN
        CREATE TABLE event_checkins (
            event_id uuid NOT NULL REFERENCES events(id),
            wallet_address text NOT NULL REFERENCES wallets(address),
            checked_in_at timestamptz NOT NULL DEFAULT now(),
            checked_in_by uuid NOT NULL REFERENCES admin_accounts(id),
            PRIMARY KEY (event_id, wallet_address)
        );
        ALTER TABLE shop_orders
            ADD COLUMN picked_up_at timestamptz,
            ADD COLUMN picked_up_by uuid REFERENCES admin_accounts(id),
            ADD CHECK ((picked_up_at IS NULL) = (picked_up_by IS NULL)),
            ADD CHECK (picked_up_at IS NULL OR status = 'paid');
    END IF;
END $$;
