import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

export function readLegacy(dataDir) {
  const file = path.join(dataDir, 'kv.json');
  if (!fs.existsSync(file)) return undefined;
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) || !legacy.config?.mnemonic) throw Error('Некорректный kv.json Пшика');
  return legacy;
}

export function loadChainIdentity(dataDir, legacy, artifact) {
  const file = path.join(dataDir, 'chain-identity.json');
  let identity;
  if (fs.existsSync(file)) identity = JSON.parse(fs.readFileSync(file, 'utf8'));
  else if (legacy) identity = legacy.config;
  else {
    const ledger = path.join(dataDir, 'ledger');
    if (fs.existsSync(ledger) && fs.readdirSync(ledger).length) throw Error('Для существующего ledger нужен chain-identity.json или исходный kv.json');
    identity = { mnemonic: ethers.Wallet.createRandom().mnemonic.phrase, time: Date.now(), source: artifact.sourceHash };
  }
  if (identity.source !== artifact.sourceHash) throw Error('Для новой версии контракта требуется миграция данных');
  if (!ethers.Mnemonic.isValidMnemonic(identity.mnemonic) || !Number.isFinite(identity.time)) throw Error('Повреждены настройки учебной сети');
  if (legacy && legacy.config.mnemonic !== identity.mnemonic) throw Error('kv.json и chain-identity.json относятся к разным сетям');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
  return identity;
}

export async function importLegacy(repo, legacy) {
  if (!legacy) return;
  const records = (prefix) => Object.entries(legacy).filter(([key]) => key.startsWith(prefix));
  await repo.transaction(async (data) => {
    await data.lockLegacyImport();
    if (await data.getSetting('legacy_imported')) return;
    if (await data.getSetting('meta')) throw Error('PostgreSQL уже используется. Для импорта kv.json нужна пустая схема');

    for (const [key, profile] of records('profile:')) await data.saveProfile(key.slice(8), profile);
    for (const [key, account] of records('login:')) {
      await data.saveAccount(key.slice(6), ethers.getAddress(JSON.parse(account.keystore).address), account.proof, account.keystore);
    }
    for (const [key, admin] of records('admin:')) await data.grantOperator(key.slice(6), new Date(admin.grantedAt));
    for (const [key, wallet] of records('linked:')) await data.telegramLink(key.slice(7), wallet);
    for (const [, report] of records('report:')) await data.saveReport(report);

    for (const [, c] of records('appeal:')) {
      await data.saveCase({ ...c, evidence: undefined, review: c.evidence ? undefined : c.review });
      if (!c.evidence) continue;
      await data.saveRevision(c);
      if (c.review) await data.saveRecommendation({ ...c, reviewedAt: c.reviewedAt ?? c.confirmedAt });
      await data.saveCase(c);
      if (c.status === 'in_review') await data.enqueueReview(c.evidence.revision);
      if (['approved', 'paying'].includes(c.status) && legacy['payout-case:' + c.evidence.key] === c.id) {
        const report = await data.getReport(c.evidence.key);
        await data.importPayoutContext(c, report);
        if (c.status === 'approved' && report.status !== 'paid') await data.saveCase({ ...c, status: 'paying' });
      }
    }
    for (const [key, entry] of records('case-request:')) await data.importRequest(key.slice(13), entry.fingerprint, entry.id);
    if (legacy.meta) await data.setSetting('meta', legacy.meta);
    await data.setSetting('legacy_imported', { at: new Date().toISOString() });
  });
}
