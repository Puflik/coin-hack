// Child process for local.test.mjs only. No extra HTTP routes.
import { server, repo, net, core } from '../server/main.mjs';

process.on('message', async message => {
  if (!message?.method) return;
  const { method, args, cookie } = message;
  try {
    const value = await server.enqueue(async () => {
      const owner = await repo.sessionOwner(cookie?.split('=')[1]);
      if (method === 'snapshot') return net.snapshot(owner && owner === args[0] ? owner : null);
      if (!owner) throw Error('Missing test session');
      if (method === 'caseAdmin') return core.adminCall(owner, ...args);
      if (method === 'submit') return net.broadcast(args[0]);
      if (['nonce', 'reportMessage', 'report'].includes(method)) return net[method](...args);
      throw Error('Unknown fixture method');
    });
    process.send({ value });
  } catch (error) {
    process.send({ error: error.message });
  }
});
