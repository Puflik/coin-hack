-- Append-only history. Removing reviewer access invalidates their attestations
-- without erasing the evidence used for earlier decisions.
CREATE TABLE participation_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    program_id integer NOT NULL REFERENCES events(chain_program_id),
    member_id text NOT NULL REFERENCES wallets(member_id),
    kind text NOT NULL CHECK (kind IN ('visit','assignment')),
    version integer NOT NULL CHECK (version > 0),
    author_binding uuid NOT NULL,
    author_wallet text NOT NULL REFERENCES wallets(address),
    role_number smallint NOT NULL CHECK (role_number BETWEEN 1 AND 3),
    start_at bigint NOT NULL,
    end_at bigint NOT NULL CHECK (end_at > start_at),
    coverage_start bigint NOT NULL,
    coverage_end bigint NOT NULL CHECK (coverage_end > coverage_start),
    rate_psh integer NOT NULL CHECK (rate_psh >= 0),
    revoked boolean NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(program_id, member_id, kind, version)
);
--> statement-breakpoint
CREATE TABLE dispute_venues (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    first_case text NOT NULL UNIQUE REFERENCES cases(id),
    second_case text NOT NULL UNIQUE REFERENCES cases(id),
    binding_id uuid NOT NULL,
    selection jsonb NOT NULL,
    confirmed_at timestamptz,
    CHECK (first_case <> second_case)
);
