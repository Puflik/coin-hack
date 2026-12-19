import { disputeDb } from './dispute-db.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export const addressKey = (address) => ethers.getAddress(address).toLowerCase();
const addressOut = (value) => value == null ? undefined : ethers.getAddress(value);
const addressOrNull = (value) => value == null ? null : addressKey(value);
const adminId = (actor) => actor && !actor.startsWith('0x') ? actor : null;
const actorWallet = (actor) => adminId(actor) ? null : addressOrNull(actor);
const time = (value) => value == null ? undefined : Math.floor(new Date(value).getTime() / 1000);
const at = (seconds) => seconds == null ? null : new Date(seconds * 1000);
const num = (value) => value == null ? undefined : Number(value);
const hex = (value) => value == null ? undefined : value.toString('hex');
const hexBytes = (value) => value == null ? null : Buffer.from(value.replace(/^0x/, ''), 'hex');
const hash = (value) => createHash('sha256').update(value).digest();
const json = (value) => sql`${JSON.stringify(value ?? null)}::jsonb`;
const intArray = (value) => sql`ARRAY(SELECT jsonb_array_elements_text(${json(value)})::integer)`;
const reportKey = (program, member) => `report:${program}:${member}`;

function reportRow(row) {
  if (!row) return undefined;
  return {
    key: reportKey(row.program_id, row.member_id), program: row.program_id, member: row.member_id,
    address: addressOut(row.address), role: row.role, intervals: row.intervals, signature: row.signature,
    perSession: row.seconds_by_session, seconds: row.total_seconds, expected: num(row.expected_psh),
    submittedAt: time(row.submitted_at), status: row.status, reason: row.status_reason ?? undefined,
    evidence: row.evidence_hash ? '0x' + hex(row.evidence_hash) : undefined, tx: row.tx_hash ?? undefined,
    block: num(row.block_number), amount: num(row.amount_psh), confirmedAt: time(row.confirmed_at),
  };
}

function caseRow(row) {
  if (!row) return undefined;
  const c = {
    id: row.id, address: addressOut(row.wallet_address), program: row.program_id ?? undefined, topic: row.topic,
    arbiterComment: row.arbiter_comment ?? undefined,
    ref: row.reference, source: row.source, text: row.body, status: row.status, createdAt: time(row.created_at),
    amount: num(row.result_amount), tx: row.result_tx_hash ?? undefined, answer: row.legacy_answer ?? undefined,
    checkedBy: row.manual_review_admin_id ?? addressOut(row.manual_review_by),
    answerByAdmin: row.resolution_actor != null && row.resolution_actor !== 'arbiter' && row.resolution_reason === row.legacy_answer,
    approvedBy: row.approved_admin_id ?? addressOut(row.approved_by), approvalAt: time(row.approved_at),
  };
  if (row.active_revision_id) {
    c.evidence = {
      key: reportKey(row.revision_program, row.revision_member), program: row.revision_program,
      revision: row.active_revision_id, signature: row.report_signature, minutes: row.confirmed_minutes,
      hourly_rate: num(row.hourly_rate_psh) ?? null, paid: row.already_paid, expected: num(row.expected_psh),
    };
    c.confirmedBy = row.confirmed_admin_id ?? addressOut(row.confirmed_by);
    c.confirmedAt = time(row.confirmed_at);
  }
  if (row.outcome) {
    c.review = { outcome: row.outcome, source: row.review_source, explanation: row.explanation };
    if (row.model_explanation) c.review.model_explanation = row.model_explanation;
    c.reviewedAt = time(row.reviewed_at);
  } else if (row.legacy_review) c.review = row.legacy_review;
  return c;
}

const selectReports = sql`SELECT r.*, w.address, p.evidence_hash, p.tx_hash, p.block_number, p.amount_psh, p.confirmed_at
  FROM attendance_reports r JOIN wallets w ON w.member_id = r.member_id
  LEFT JOIN payouts p ON p.program_id = r.program_id AND p.member_id = r.member_id AND p.status = 'confirmed'`;
const selectCases = sql`SELECT c.*,
    (SELECT COALESCE(rec.model_explanation,rec.explanation) FROM case_recommendations rec
      JOIN case_revisions rev ON rev.id = rec.revision_id
      WHERE rev.case_id = c.id AND rec.source <> 'external'
      ORDER BY rec.created_at DESC LIMIT 1) AS arbiter_comment,
    r.program_id AS revision_program, r.member_id AS revision_member,
    r.report_signature, r.confirmed_minutes, r.hourly_rate_psh, r.expected_psh, r.already_paid,
    r.confirmed_by, r.confirmed_admin_id, r.confirmed_at, d.outcome, d.source AS review_source, d.explanation, d.model_explanation,
    d.created_at AS reviewed_at, p.approved_by, p.approved_admin_id, p.approved_at,
    cr.actor AS resolution_actor, cr.reason AS resolution_reason
  FROM cases c LEFT JOIN case_revisions r ON r.id = c.active_revision_id
  LEFT JOIN case_recommendations d ON d.revision_id = r.id LEFT JOIN payouts p ON p.revision_id = r.id
  LEFT JOIN case_resolutions cr ON cr.case_id = c.id`;

export function repository(db) {
  const rows = async (query) => (await db.execute(query)).rows;
  const one = async (query) => (await rows(query))[0];
  const transaction = (action) => db.transaction((tx) => action(repository(tx)));

  async function getProfile(address) {
    const row = await one(sql`SELECT * FROM wallets WHERE address = ${addressKey(address)}`);
    return row && { name: row.display_name, group: row.group_name, memberId: row.member_id, joinedAt: time(row.joined_at) };
  }
  const saveProfile = (address, profile) => rows(sql`INSERT INTO wallets (address, member_id, display_name, group_name, joined_at)
    VALUES (${addressKey(address)}, ${profile.memberId}, ${profile.name}, ${profile.group ?? ''}, ${at(profile.joinedAt)})
    ON CONFLICT (address) DO UPDATE SET member_id = excluded.member_id, display_name = excluded.display_name,
      group_name = excluded.group_name, joined_at = excluded.joined_at`);

  async function getReport(key) {
    const [, program, member] = key.split(':');
    if (!/^\d+$/.test(program ?? '') || !member) return undefined;
    return reportRow(await one(sql`${selectReports} WHERE r.program_id = ${Number(program)} AND r.member_id = ${member}`));
  }
  const listReports = async (member) => (await rows(member
    ? sql`${selectReports} WHERE r.member_id = ${member} ORDER BY r.program_id`
    : sql`${selectReports} ORDER BY r.submitted_at DESC, r.program_id, r.member_id`)).map(reportRow);
  const listProgramReports = async (program) => (await rows(sql`${selectReports}
    WHERE r.program_id = ${program} ORDER BY r.submitted_at DESC, r.member_id`)).map(reportRow);

  async function saveReport(report) {
    const signedMessage = report.message ?? ['Табель «Пшик»', `Программа: ${report.program}`, `Адрес: ${report.address}`,
      `Интервалы: ${JSON.stringify(report.intervals)}`].join('\n');
    await rows(sql`INSERT INTO attendance_reports (program_id, member_id, role, intervals, signed_message, signature,
        seconds_by_session, total_seconds, expected_psh, status, status_reason, submitted_at)
      VALUES (${report.program}, ${report.member}, ${report.role}, ${json(report.intervals)}, ${signedMessage}, ${report.signature},
        ${intArray(report.perSession)}, ${report.seconds}, ${report.expected}, ${report.status}, ${report.reason ?? null}, ${at(report.submittedAt)})
      ON CONFLICT (program_id, member_id) DO UPDATE SET role = excluded.role, intervals = excluded.intervals,
        signed_message = excluded.signed_message, signature = excluded.signature, seconds_by_session = excluded.seconds_by_session,
        total_seconds = excluded.total_seconds, expected_psh = excluded.expected_psh, status = excluded.status,
        status_reason = excluded.status_reason, submitted_at = excluded.submitted_at`);
    if (report.status !== 'paid' || !report.tx) return;
    await rows(sql`INSERT INTO payouts (program_id, member_id, status, evidence_hash, tx_hash, block_number, amount_psh, confirmed_at)
      VALUES (${report.program}, ${report.member}, 'confirmed', ${hexBytes(report.evidence)}, ${report.tx},
        ${report.block ?? null}, ${report.amount ?? null}, ${at(report.confirmedAt)})
      ON CONFLICT (program_id, member_id) DO UPDATE SET status = 'confirmed', evidence_hash = excluded.evidence_hash,
        tx_hash = excluded.tx_hash, block_number = excluded.block_number, amount_psh = excluded.amount_psh,
        confirmed_at = excluded.confirmed_at, last_error = NULL`);
  }

  const getCase = async (id) => caseRow(await one(sql`${selectCases} WHERE c.id = ${id}`));
  const attendanceCases = async (program) => (await rows(sql`${selectCases}
    WHERE (c.source = 'event_attendance' OR (c.source = 'organizer' AND r.id IS NOT NULL))
      ${program == null ? sql`` : sql`AND COALESCE(c.program_id, r.program_id) = ${program}`}
    ORDER BY c.updated_at DESC, c.id`)).map(caseRow);
  const lockCase = (id) => one(sql`SELECT id FROM cases WHERE id = ${id} FOR UPDATE`);

  async function listCases({ wallet, queue = false, reconciliation = false, limit } = {}) {
    const filter = wallet ? sql`WHERE c.wallet_address = ${addressKey(wallet)}` : queue
      ? sql`WHERE c.status = 'in_review' AND c.active_revision_id IS NOT NULL` : reconciliation
      ? sql`WHERE c.source IN ('telegram','site') AND c.topic='reward' AND c.program_id IS NOT NULL
              AND c.status IN ('open','in_review','awaiting_approval')` : sql``;
    const cap = limit == null ? sql`` : sql`LIMIT ${limit}`;
    return (await rows(sql`${selectCases} ${filter} ORDER BY c.created_at DESC, c.id DESC ${cap}`)).map(caseRow);
  }

  async function saveCase(c) {
    await rows(sql`INSERT INTO cases (id, wallet_address, program_id, topic, source, body, reference, status, created_at,
        active_revision_id, manual_review_by, manual_review_admin_id, legacy_answer, legacy_review, result_amount, result_tx_hash)
      VALUES (${c.id}, ${addressKey(c.address)}, ${c.program ?? null}, ${c.topic}, ${c.source ?? 'site'}, ${c.text},
        ${c.ref ?? ''}, ${c.status ?? 'open'}, ${at(c.createdAt)}, ${c.evidence?.revision ?? null}, ${actorWallet(c.checkedBy)}, ${adminId(c.checkedBy)},
        ${c.answer ?? null}, ${json(c.evidence ? null : c.review)}, ${c.amount ?? null}, ${c.tx ?? null})
      ON CONFLICT (id) DO UPDATE SET status = excluded.status, active_revision_id = excluded.active_revision_id,
        manual_review_by = excluded.manual_review_by, manual_review_admin_id = excluded.manual_review_admin_id,
        legacy_answer = excluded.legacy_answer, legacy_review = excluded.legacy_review,
        result_amount = excluded.result_amount, result_tx_hash = excluded.result_tx_hash, updated_at = now()`);
    return c;
  }

  const saveRevision = (c) => rows(sql`INSERT INTO case_revisions (id, case_id, program_id, member_id, report_signature,
      confirmed_minutes, hourly_rate_psh, expected_psh, already_paid, confirmed_by, confirmed_admin_id, confirmed_at)
    VALUES (${c.evidence.revision}, ${c.id}, ${c.evidence.program}, ${c.evidence.key.split(':')[2]}, ${c.evidence.signature},
      ${intArray(c.evidence.minutes)}, ${c.evidence.hourly_rate ?? null}, ${c.evidence.expected}, ${c.evidence.paid},
      ${actorWallet(c.confirmedBy)}, ${adminId(c.confirmedBy)}, ${at(c.confirmedAt)})`);

  const saveRecommendation = (c) => rows(sql`INSERT INTO case_recommendations (revision_id, outcome, source, explanation,
      model_explanation, created_at) VALUES (${c.evidence.revision}, ${c.review.outcome}, ${c.review.source},
      ${c.review.explanation}, ${c.review.model_explanation ?? null}, ${at(c.reviewedAt)})`);
  const enqueueReview = (revision) => rows(sql`INSERT INTO review_jobs (revision_id, status) VALUES (${revision}, 'pending')
    ON CONFLICT (revision_id) DO NOTHING`);

  async function claimReview() {
    return one(sql`WITH candidate AS (
      SELECT j.revision_id FROM review_jobs j JOIN cases c ON c.active_revision_id = j.revision_id
      WHERE c.status = 'in_review' AND j.attempts < 3 AND ((j.status = 'pending' AND j.next_attempt_at <= now())
        OR (j.status = 'running' AND j.lease_until <= now()))
      ORDER BY j.next_attempt_at, j.revision_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
    ) UPDATE review_jobs j SET status = 'running', attempts = j.attempts + 1, lease_until = now() + interval '60 seconds'
    FROM candidate, case_revisions r WHERE j.revision_id = candidate.revision_id AND r.id = j.revision_id
    RETURNING j.revision_id, j.attempts, r.case_id, r.confirmed_minutes, r.hourly_rate_psh, r.already_paid, r.expected_psh`);
  }

  const finishReview = (revision) => rows(sql`UPDATE review_jobs SET status = 'done', lease_until = NULL WHERE revision_id = ${revision}`);
  const retryReview = (job, error) => rows(sql`UPDATE review_jobs SET status = ${job.attempts >= 3 ? 'failed' : 'pending'},
    last_error = ${error}, lease_until = NULL, next_attempt_at = now() + interval '15 seconds'
    WHERE revision_id = ${job.revision_id} AND status = 'running' AND attempts = ${job.attempts}`);

  const pendingPayoutCases = () => rows(sql`SELECT c.id FROM payouts p JOIN cases c ON c.active_revision_id = p.revision_id
    WHERE p.status = 'paying' AND c.status = 'paying' ORDER BY p.approved_at, c.id`);
  const claimPayout = (c, actor, r) => one(sql`INSERT INTO payouts (program_id, member_id, revision_id, status, approved_by, approved_admin_id, approved_at)
    VALUES (${r.program}, ${r.member}, ${c.evidence.revision}, 'paying', ${actorWallet(actor)}, ${adminId(actor)}, now())
    ON CONFLICT (program_id, member_id) DO UPDATE SET revision_id = excluded.revision_id, status = 'paying',
      approved_by = CASE WHEN payouts.status = 'paying' THEN payouts.approved_by ELSE excluded.approved_by END,
      approved_admin_id = CASE WHEN payouts.status = 'paying' THEN payouts.approved_admin_id ELSE excluded.approved_admin_id END,
      approved_at = CASE WHEN payouts.status = 'paying' THEN payouts.approved_at ELSE excluded.approved_at END, last_error = NULL
    WHERE payouts.status = 'failed' OR (payouts.status = 'paying' AND payouts.revision_id = excluded.revision_id)
    RETURNING revision_id`);
  const payoutError = (revision, error, terminal = false) => rows(sql`UPDATE payouts SET last_error = ${error},
    status = ${terminal ? 'failed' : 'paying'} WHERE revision_id = ${revision} AND status = 'paying'`);
  const importPayoutContext = (c, report) => rows(sql`INSERT INTO payouts
    (program_id, member_id, revision_id, status, approved_by, approved_at)
    VALUES (${report.program}, ${report.member}, ${c.evidence.revision}, 'paying', ${addressOrNull(c.approvedBy)}, ${at(c.approvalAt)})
    ON CONFLICT (program_id, member_id) DO UPDATE SET revision_id = excluded.revision_id,
      approved_by = excluded.approved_by, approved_at = excluded.approved_at WHERE payouts.revision_id IS NULL`);

  async function getAccount(login) {
    const row = await one(sql`SELECT * FROM accounts WHERE login_normalized = ${login}`);
    return row && { address: addressOut(row.wallet_address), proof: hex(row.login_proof_hash), keystore: row.encrypted_keystore_json };
  }
  const accountForWallet = (address) => one(sql`SELECT login_normalized FROM accounts WHERE wallet_address = ${addressKey(address)}`);
  const saveAccount = (login, address, proof, keystore) => rows(sql`INSERT INTO accounts
    (wallet_address, login_normalized, login_proof_hash, encrypted_keystore_json)
    VALUES (${addressKey(address)}, ${login}, ${hexBytes(proof)}, ${keystore})`);
  const isAdmin = async (actor) => !!actor && Boolean(await one(adminId(actor)
    ? sql`SELECT 1 FROM admin_accounts WHERE id = ${actor} AND password_hash IS NOT NULL AND disabled_at IS NULL`
    : sql`SELECT 1 FROM operator_roles WHERE wallet_address = ${addressKey(actor)}`));
  const grantOperator = (address, grantedAt = new Date()) => rows(sql`INSERT INTO operator_roles (wallet_address, granted_at)
    VALUES (${addressKey(address)}, ${grantedAt}) ON CONFLICT (wallet_address) DO UPDATE SET granted_at = excluded.granted_at`);
  const revokeOperator = (address) => rows(sql`DELETE FROM operator_roles WHERE wallet_address = ${addressKey(address)}`);
  const sessionOwner = async (token) => token && addressOut((await one(sql`SELECT wallet_address FROM sessions
    WHERE token_hash = ${hash(token)} AND expires_at > now()`))?.wallet_address);
  const addSession = (token, address) => rows(sql`INSERT INTO sessions (token_hash, wallet_address, expires_at)
    VALUES (${hash(token)}, ${addressKey(address)}, now() + interval '1 day')`);
  const deleteSession = (token) => token && rows(sql`DELETE FROM sessions WHERE token_hash = ${hash(token)}`);
  const setChallenge = (address, challenge) => rows(sql`INSERT INTO wallet_challenges (wallet_address, message, expires_at)
    VALUES (${addressKey(address)}, ${challenge.message}, ${at(challenge.exp)})
    ON CONFLICT (wallet_address) DO UPDATE SET message = excluded.message, expires_at = excluded.expires_at`);
  const takeChallenge = async (address) => {
    const row = await one(sql`DELETE FROM wallet_challenges WHERE wallet_address = ${addressKey(address)} RETURNING message, expires_at`);
    return row && { message: row.message, exp: time(row.expires_at) };
  };
  const purgeExpiredLogin = async () => {
    await rows(sql`DELETE FROM sessions WHERE expires_at <= now()`);
    await rows(sql`DELETE FROM wallet_challenges WHERE expires_at <= now()`);
  };
  const lockTelegramBinding = (uid, wallet) => one(sql`SELECT binding_id FROM telegram_links
    WHERE telegram_user_id = ${uid} AND wallet_address = ${addressKey(wallet)} FOR UPDATE`);
  const telegramStatus = (wallet) => one(sql`SELECT binding_id, telegram_user_id::text AS uid
    FROM telegram_links WHERE wallet_address = ${addressKey(wallet)}`);
  async function unlinkTelegram(wallet, binding) {
    const removed = await one(sql`DELETE FROM telegram_links WHERE wallet_address = ${addressKey(wallet)}
      AND binding_id = ${binding} RETURNING binding_id`);
    if (removed) await rows(sql`DELETE FROM sessions WHERE wallet_address = ${addressKey(wallet)}`);
    return !!removed;
  }
  const enabledAlerts = () => rows(sql`SELECT telegram_user_id::text AS uid, binding_id, subscriptions
    FROM telegram_links WHERE subscriptions <> '{}'::jsonb`);
  const alertBinding = uid => one(sql`SELECT binding_id FROM telegram_links WHERE telegram_user_id = ${uid}`);
  const saveAlerts = (uid, binding, state) => one(sql`UPDATE telegram_links SET subscriptions = ${json(state)}
    WHERE telegram_user_id = ${uid} AND binding_id = ${binding} RETURNING binding_id`);
  const eventReviewers = program => rows(sql`SELECT l.telegram_user_id::text AS uid, w.display_name AS name
    FROM event_reviewers r JOIN telegram_links l USING (binding_id) JOIN wallets w ON l.wallet_address = w.address
    WHERE r.program_id = ${program} ORDER BY r.assigned_at`);
  const reviewPrograms = async uid => new Set((await rows(sql`SELECT r.program_id FROM event_reviewers r
    JOIN telegram_links l USING(binding_id) WHERE l.telegram_user_id = ${uid}`)).map(row=>row.program_id));
  const assignReviewer = (program, uid, admin, enabled) => enabled
    ? one(sql`INSERT INTO event_reviewers(program_id,binding_id,assigned_by)
      SELECT ${program}, binding_id, ${admin} FROM telegram_links WHERE telegram_user_id = ${uid}
      ON CONFLICT (program_id,binding_id) DO UPDATE SET assigned_by=excluded.assigned_by RETURNING program_id`)
    : one(sql`DELETE FROM event_reviewers USING telegram_links l WHERE event_reviewers.binding_id=l.binding_id
      AND l.telegram_user_id = ${uid} AND program_id = ${program} RETURNING program_id`);
  const recordResolution = (id, actor, reason) => rows(sql`INSERT INTO case_resolutions(case_id,actor,reason)
    VALUES (${id},${actor},${reason})`);
  const linkedWallet = async (id) => addressOut((await one(sql`SELECT wallet_address FROM telegram_links WHERE telegram_user_id = ${id}`))?.wallet_address);
  const telegramLink = async (id, address) => {
    await rows(sql`INSERT INTO telegram_users (telegram_user_id, private_chat_id) VALUES (${id}, ${id}) ON CONFLICT (telegram_user_id) DO NOTHING`);
    await rows(sql`INSERT INTO telegram_links (telegram_user_id, wallet_address) VALUES (${id}, ${addressKey(address)})`);
  };
  const lockWallet = (wallet) => one(sql`SELECT address FROM wallets WHERE address = ${addressKey(wallet)} FOR UPDATE`);
  async function getRequest(owner, source, key) {
    const row = await one(sql`SELECT payload_hash, case_id FROM idempotency_keys WHERE wallet_address = ${addressKey(owner)}
      AND source = ${source} AND request_key_hash = ${hash(key)}`) ?? await one(sql`SELECT payload_hash, case_id FROM legacy_case_requests
      WHERE request_hash = ${hash(JSON.stringify([owner, source, key]))}`);
    return row && { id: row.case_id, fingerprint: hex(row.payload_hash) };
  }
  const saveRequest = (owner, source, key, fingerprint, id) => rows(sql`INSERT INTO idempotency_keys
    (wallet_address, source, request_key_hash, payload_hash, case_id) VALUES
    (${addressKey(owner)}, ${source}, ${hash(key)}, ${hexBytes(fingerprint)}, ${id})`);
  const importRequest = (key, fingerprint, id) => rows(sql`INSERT INTO legacy_case_requests (request_hash, payload_hash, case_id)
    VALUES (${hexBytes(key)}, ${hexBytes(fingerprint)}, ${id})`);
  const getSetting = async (key) => (await one(sql`SELECT value FROM app_settings WHERE name = ${key}`))?.value;
  const setSetting = (key, value) => rows(sql`INSERT INTO app_settings (name, value) VALUES (${key}, ${json(value)})
    ON CONFLICT (name) DO UPDATE SET value = excluded.value`);
  const lockLegacyImport = () => rows(sql`SELECT pg_advisory_xact_lock(734903, 1)`);

  // The chain adapter also runs against the in-memory store in the browser and in its existing tests.
  const store = {
    async get(key) {
      if (key === 'meta') return getSetting(key);
      if (key.startsWith('profile:')) return getProfile(key.slice(8));
      if (key.startsWith('report:')) return getReport(key);
      if (key.startsWith('appeal:')) return getCase(key.slice(7));
      throw new Error(`Unknown chain storage key: ${key}`);
    },
    async set(key, value) {
      if (key === 'meta') return setSetting(key, value);
      if (key.startsWith('profile:')) return saveProfile(key.slice(8), value);
      if (key.startsWith('report:')) return transaction((tx) => tx.saveReport(value));
      if (key.startsWith('appeal:')) return saveCase(value);
      throw new Error(`Unknown chain storage key: ${key}`);
    },
    async keys(prefix) {
      if (prefix === 'profile:') return (await rows(sql`SELECT address FROM wallets ORDER BY address`)).map((r) => 'profile:' + r.address);
      if (prefix === 'report:') return (await rows(sql`SELECT program_id, member_id FROM attendance_reports`)).map((r) => reportKey(r.program_id, r.member_id));
      if (prefix === 'appeal:') return (await listCases()).map((c) => 'appeal:' + c.id);
      throw new Error(`Unknown chain storage prefix: ${prefix}`);
    },
    listReports, listCases, setChallenge, takeChallenge,
  };
  return { disputes:disputeDb(one), lockTelegramBinding, telegramStatus, unlinkTelegram, enabledAlerts, alertBinding, saveAlerts, eventReviewers, reviewPrograms, assignReviewer, recordResolution,
    store, transaction, getProfile, saveProfile, getAccount, accountForWallet, saveAccount, isAdmin, grantOperator,
    revokeOperator, sessionOwner, addSession, deleteSession, purgeExpiredLogin, linkedWallet, telegramLink, getCase, lockCase,
    listCases, saveCase, getReport, listReports, listProgramReports, attendanceCases, saveReport, saveRevision, saveRecommendation, enqueueReview, claimReview,
    finishReview, retryReview, pendingPayoutCases, claimPayout, payoutError, importPayoutContext, lockWallet, getRequest, saveRequest,
    importRequest, getSetting, setSetting, lockLegacyImport };
}

export async function connectDb({ connectionString = process.env.DATABASE_URL, schema = process.env.PSH_DB_SCHEMA || 'public' } = {}) {
  if (!connectionString) throw Error('Укажите DATABASE_URL для PostgreSQL');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error('Некорректное имя схемы PostgreSQL');
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema, connectionTimeoutMillis: 10000 });
  const db = drizzle(pool);
  try {
    await db.execute(sql`CREATE SCHEMA IF NOT EXISTS ${sql.identifier(schema)}`);
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('./migrations/', import.meta.url)),
      migrationsSchema: schema, migrationsTable: '_pshik_migrations' });
  } catch (error) {
    await pool.end();
    throw error;
  }
  return { repo: repository(db), pool, close: () => pool.end() };
}
