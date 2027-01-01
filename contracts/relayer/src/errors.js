// An error whose code and message are safe to show to a client. Anything else that reaches the
// HTTP layer is reported as a bare "internal" so that no stack, RPC URL or key can leak.
export class PublicError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.name = 'PublicError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
