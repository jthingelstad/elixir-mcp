export class ManageError extends Error {
  constructor(status, code, message, detail = null) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}
