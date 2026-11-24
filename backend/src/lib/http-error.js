"use strict";

/** خطأ متوقع بحالة HTTP — يلتقطه معالج الأخطاء العام في app.js ويحوّله إلى JSON موحّد. */
class HttpError extends Error {
  constructor(status, errorCode, message) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

const badRequest = (message, code = "validation_error") => new HttpError(400, code, message);
const notFound = (message = "not found") => new HttpError(404, "not_found", message);
const forbidden = (message) => new HttpError(403, "forbidden", message);
const conflict = (message, code = "conflict") => new HttpError(409, code, message);

module.exports = { HttpError, badRequest, notFound, forbidden, conflict };
