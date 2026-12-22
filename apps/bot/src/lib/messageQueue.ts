const pending = new Map<string, Promise<void>>();

export async function runMessageTask(messageId: string, task: () => Promise<void>) {
  const previous = pending.get(messageId);
  const { promise, resolve } = Promise.withResolvers<void>();
  pending.set(messageId, promise);
  await previous;
  try {
    await task();
  } finally {
    resolve();
    if (pending.get(messageId) === promise) pending.delete(messageId);
  }
}
