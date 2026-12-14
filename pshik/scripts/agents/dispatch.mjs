// The durable job descriptor belongs to the case. Prompts stay out of the queue.
export function dispatcher({ concurrency = 2, capacity = 64 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64 ||
      !Number.isInteger(capacity) || capacity < 0 || capacity > 1000) throw Error('Invalid agent limits');
  const pending = [];
  let active = 0;
  let completed = 0;
  let failed = 0;
  let refused = 0;
  const stats = () => ({ active, waiting: pending.length, concurrency, capacity, completed, failed, refused });
  function pump() {
    while (active < concurrency && pending.length) {
      const job = pending.shift();
      active++;
      run(job);
    }
  }
  async function run({ work, onError }) {
    try {
      await work();
      completed++;
    } catch (error) {
      failed++;
      try { onError(error); } catch { console.warn('Не удалось сохранить статус проверки'); }
    } finally {
      active--;
      pump();
    }
  }
  function submit(work, onError) {
    if (active >= concurrency && pending.length >= capacity) {
      refused++;
      onError(new Error('queue_full'));
      return;
    }
    pending.push({ work, onError });
    pump();
  }
  return { submit, stats };
}
