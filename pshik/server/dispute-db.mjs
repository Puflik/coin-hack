import { sql } from 'drizzle-orm';

export function disputeDb(one) {
  const pair=id=>one(sql`SELECT id,first_case,second_case,binding_id,selection,confirmed_at
    FROM dispute_venues WHERE first_case=${id} OR second_case=${id}`);
  const linkPair=(a,b,binding,selection)=>one(sql`INSERT INTO dispute_venues
    (first_case,second_case,binding_id,selection) VALUES (${a},${b},${binding},${JSON.stringify(selection)}::jsonb)
    ON CONFLICT DO NOTHING RETURNING id`);
  const confirmPair=id=>one(sql`UPDATE dispute_venues SET confirmed_at=clock_timestamp()
    WHERE id=${id} AND confirmed_at IS NULL RETURNING id`);
  const lockEvidence=(program,member)=>one(sql`SELECT signature FROM attendance_reports
    WHERE program_id=${program} AND member_id=${member} FOR UPDATE`);
  const lockReviewer=(program,binding)=>one(sql`SELECT assigned_by FROM event_reviewers
    WHERE program_id=${program} AND binding_id=${binding} FOR SHARE`);
  const latestRecord=(program,member,kind)=>one(sql`SELECT p.*,r.binding_id IS NOT NULL AS active
    FROM participation_records p LEFT JOIN event_reviewers r
      ON r.program_id=p.program_id AND r.binding_id=p.author_binding AND r.assigned_at<=p.recorded_at
    WHERE p.program_id=${program} AND member_id=${member} AND p.kind=${kind}
    ORDER BY p.version DESC LIMIT 1`);
  const lockRecords=(program,member)=>one(sql`SELECT pg_advisory_xact_lock(hashtextextended(${program}::text || '/' || ${member}, 0))`);
  const record=({program,member,kind,version,binding,author,role,start,end,from,to,rate,revoked})=>one(sql`
    INSERT INTO participation_records (program_id,member_id,kind,version,author_binding,author_wallet,
      role_number,start_at,end_at,coverage_start,coverage_end,rate_psh,revoked)
    VALUES (${program},${member},${kind},${version},${binding},${author.toLowerCase()},
      ${role},${start},${end},${from},${to},${rate},${revoked})
    ON CONFLICT DO NOTHING RETURNING id,version`);
  return {lockRecords,pair,linkPair,confirmPair,lockEvidence,lockReviewer,latestRecord,record};
}
