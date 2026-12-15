import { ethers } from 'ethers';
import { fail } from './management-db.mjs';

export function shopPayments(data, net) {
  const chainId = 734903n;
  const contract = new ethers.Interface(net.abi);
  const signature = (order) => [net.roles.partner.address, order.total_psh, ethers.id('pshik:cart:' + order.id)];

  function quoted(order) {
    return order.status === 'quoted' ? {
      ...order,
      expires_at: new Date(new Date(order.created_at).getTime() + 10 * 60 * 1000).toISOString(),
      transfer_args: signature(order),
    } : order;
  }

  async function details(order) {
    if (order.status !== 'paid') return quoted(order);
    const receipt = await net.transactionReceipt(order.payment_tx_hash);
    return { ...order, payment_receipt: receipt?.status === 1 ? { hash: receipt.hash, block: receipt.block } : null };
  }

  async function reconcile(payment) {
    let receipt = await net.transactionReceipt(payment.payment_tx_hash);
    const tx = ethers.Transaction.from(payment.pending_transaction);
    if (!receipt && await net.nonce(payment.wallet_address) <= tx.nonce) {
      try {
        receipt = await net.broadcast(payment.pending_transaction);
      } catch {
        receipt = await net.transactionReceipt(payment.payment_tx_hash);
      }
    }
    if (receipt) {
      const order = await data.finishPayment(payment, receipt.status === 1);
      if (receipt.status === 1) net.invalidateSnapshot();
      return order;
    }
    if (await net.nonce(payment.wallet_address) > tx.nonce) return data.finishPayment(payment, false);
    return data.getOrder(payment.id, payment.wallet_address);
  }

  async function pay(wallet, id, raw) {
    const order = await data.getOrder(id, wallet);
    if (!order) fail(404, 'order_not_found');
    let tx;
    try { tx = ethers.Transaction.from(raw); } catch { fail(422, 'invalid_payment'); }
    if (!tx.isSigned() || tx.from.toLowerCase() !== wallet || tx.chainId !== chainId
      || tx.to !== net.address || tx.value !== 0n || tx.type !== 0 || tx.gasPrice !== 0n
      || tx.gasLimit !== 3000000n || tx.data !== contract.encodeFunctionData('transfer', signature(order))) {
      fail(422, 'invalid_payment', 'Подпись не соответствует этому заказу');
    }
    if (order.status !== 'quoted') {
      if (order.payment_tx_hash !== tx.hash) fail(409, 'payment_already_submitted');
      if (order.status !== 'paying') return order;
      return reconcile({ id, wallet_address: wallet, payment_tx_hash: tx.hash, pending_transaction: raw });
    }
    if (tx.nonce !== await net.nonce(wallet)) fail(409, 'stale_wallet_nonce', 'Подпишите операцию повторно');
    try {
      await net.checkTransaction(tx);
    } catch (error) {
      fail(409, 'payment_rejected', error.message);
    }
    return reconcile(await data.beginPayment(wallet, id, tx.hash, raw));
  }

  return {
    quoted,
    details,
    pay,
    recover: async () => {
      for (const payment of await data.pendingPayments()) await reconcile(payment);
    },
  };
}
