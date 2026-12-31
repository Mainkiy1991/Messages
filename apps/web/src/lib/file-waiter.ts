export type PendingFile<TController extends object = object> = {
  controller: TController;
  peerId: string;
  file: File;
};

export class FileWaiter<TController extends object = object> {
  private pending: PendingFile<TController> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: TController | null = null;

  start(
    pending: PendingFile<TController>,
    delayMs: number,
    onTimeout: (pending: PendingFile<TController>) => void,
  ) {
    this.cancel();
    this.pending = pending;
    this.timer = setTimeout(() => {
      if (this.pending !== pending) return;
      this.pending = null;
      this.timer = null;
      onTimeout(pending);
    }, delayMs);
  }

  take(controller: TController): PendingFile<TController> | null {
    if (!this.pending || this.pending.controller !== controller) return null;
    const pending = this.pending;
    this.cancel();
    return pending;
  }

  cancelForController(controller: TController | null): boolean {
    const changed = this.controller !== controller;
    this.controller = controller;
    if (!changed) return false;
    this.cancel();
    return true;
  }

  cancel() {
    this.pending = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  getPending(): PendingFile<TController> | null {
    return this.pending;
  }

  isWaiting(): boolean {
    return this.pending !== null;
  }
}
