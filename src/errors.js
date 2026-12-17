'use strict';

class HttpError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers || null;
  }
}

function httpError(status, code, message, headers) {
  return new HttpError(status, code, message, headers);
}

module.exports = { HttpError, httpError };
