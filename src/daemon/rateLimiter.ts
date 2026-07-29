/**
 * Hard cap on AI invocations, because the daemon spends the user's money
 * unattended (see spec.md, "Custo nao supervisionado"). Timestamps are kept in
 * memory only: a restart resetting the window is acceptable, silently blocking
 * work after a crash is not.
 */
export class RateLimiter {
  private readonly invocations: number[] = [];

  private readonly maxPerHour: number;

  constructor(
    maxPerHour: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    // A non-positive cap would make msUntilNextSlot() read invocations[0] on an
    // empty array and return NaN, which poisons readyAt so the item can never
    // become eligible again. Someone setting 0 means "pause", so route them to
    // `sinapse daemon pause` instead of a silently stuck queue.
    this.maxPerHour = Number.isFinite(maxPerHour) && maxPerHour > 0 ? Math.floor(maxPerHour) : 1;
  }

  private prune(): void {
    const cutoff = this.now() - 3_600_000;
    while (this.invocations.length > 0 && this.invocations[0] < cutoff) {
      this.invocations.shift();
    }
  }

  canInvoke(): boolean {
    this.prune();
    return this.invocations.length < this.maxPerHour;
  }

  record(): void {
    this.invocations.push(this.now());
  }

  /** Milliseconds until a slot frees up, or 0 when one is available now. */
  msUntilNextSlot(): number {
    this.prune();
    if (this.invocations.length < this.maxPerHour) return 0;
    return Math.max(0, this.invocations[0] + 3_600_000 - this.now());
  }

  usage(): { used: number; max: number } {
    this.prune();
    return { used: this.invocations.length, max: this.maxPerHour };
  }
}
