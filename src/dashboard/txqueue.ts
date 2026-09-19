/**
 * Serializes everything the dashboard sends from the hot wallet. viem picks the nonce when a transaction is
 * signed, so two sends in flight at once would collide; claims and swaps share one queue instead.
 */
export class TxQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
