// An error whose message is safe and useful to show the writer.
export class StoreError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
