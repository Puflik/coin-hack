import seed from '../../web/js/seed.js';

// The initial programs have no publication rows in PostgreSQL. A user-created
// event must have both a completed publication and a matching on-chain reserve.
export async function publication(program, data, net) {
  if (seed.programs[program.id]?.key === program.key && program.key) return {status:'seed'};
  const missing={status:'unavailable'};
  try {
    const event=await data?.getEventByProgram(program.id);
    if (!event) return missing;
    if (event.chain_pending) return {status:'pending'};
    if (event.chain_program_id!==program.id || event.id!==program.key ||
        event.budget_psh!==program.budget || !Number.isSafeInteger(program.budget) ||
        program.budget<0 || (program.open ? !['published','closed'].includes(event.status) : event.status!=='archived'))
      return {status:'conflict'};
    if (!/^0x[0-9a-f]{64}$/i.test(event.publication_tx_hash)) return missing;
    const receipt=await net.programPublication(event.publication_tx_hash);
    if (!receipt) return missing;
    return receipt.id===program.id && receipt.budget===program.budget
      ? {status:'matched',reserved:receipt.budget} : {status:'conflict'};
  } catch {return missing;}
}
