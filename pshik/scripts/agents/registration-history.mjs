// The alpha explorer presents successful calls, not organizer-certified work.
// Never return raw explorer objects to agents. Bound reads to one pinned page.
const windowSize = 50;
const unavailable = () => ({status:'unavailable'});
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);
const address = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase()===b.toLowerCase();

export async function registrationHistory(net, view, report, timeoutMs = 350) {
  if (!net.explorer || !hash(view.blockHash) || !hash(view.codeHash) ||
      !Number.isSafeInteger(view.chainId) || !Number.isSafeInteger(view.block) || view.block<0 ||
      !address(view.contract,net.address) || !address(view.me?.address,report.address) ||
      view.me.memberId !== report.member) return unavailable();
  const limit = Math.min(windowSize,view.block+1);
  let page, timer;
  try {
    page = await Promise.race([
      net.explorer({before:view.block,limit}),
      new Promise(resolve => {timer = setTimeout(()=>resolve(null),timeoutMs);}),
    ]);
  } catch { return unavailable(); }
  finally { clearTimeout(timer); }
  if (!page || page.chainId !== view.chainId || page.codeHash !== view.codeHash ||
      !address(page.contract,view.contract) || !Array.isArray(page.blocks) ||
      page.blocks.length !== limit) return unavailable();

  const events=[];
  let expected=view.blockHash;
  let number=view.block;
  for (const block of page.blocks) {
    if (!block || block.number !== number || block.hash !== expected || !hash(block.parentHash) ||
        !Array.isArray(block.txs) || !Number.isSafeInteger(block.time) || block.time < 0) return unavailable();
    // Iterate newest first inside each block as well as across blocks.
    for (let i=block.txs.length-1;i>=0;i--) {
      const row=block.txs[i];
      if (!address(row?.from,report.address) || !address(row.to,view.contract) ||
          row.status !== 1 || !['enroll','withdraw'].includes(row.method)) continue;
      const parsed = row.method === 'enroll' ? /^(0|[1-9]\d*), ([1-3])$/.exec(row.args)
        : /^(0|[1-9]\d*)$/.exec(row.args);
      if (!parsed) return unavailable();
      if (parsed[1] !== String(report.program)) continue;
      events.push({block:number,time:block.time,action:row.method,role:Number(parsed[2] || 0)});
    }
    expected=block.parentHash;
    number--;
  }
  events.reverse();
  const from=number+1;
  return {source:'registration_calls',from,to:view.block,coverage:from===0?'from_genesis':'recent',events};
}
