ALTER TABLE events ADD COLUMN chain_program_id integer UNIQUE CHECK (chain_program_id >= 0),
    ADD COLUMN publication_tx_hash text UNIQUE;
--> statement-breakpoint
CREATE TABLE event_chain_operations (
    event_id uuid PRIMARY KEY REFERENCES events(id),
    action text NOT NULL CHECK (action IN ('publish', 'archive')),
    admin_id uuid NOT NULL REFERENCES admin_accounts(id),
    tx_hash text NOT NULL UNIQUE,
    signed_transaction text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE event_enrollments (
    event_id uuid NOT NULL,
    wallet_address text NOT NULL REFERENCES wallets(address),
    role_position smallint NOT NULL,
    enrolled_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, wallet_address),
    FOREIGN KEY (event_id, role_position) REFERENCES event_roles(event_id, position)
);
--> statement-breakpoint
CREATE INDEX event_enrollments_role_idx ON event_enrollments (event_id, role_position);
--> statement-breakpoint
CREATE INDEX managed_attendance_cases_idx ON cases (program_id, reference) WHERE source = 'event_attendance';
