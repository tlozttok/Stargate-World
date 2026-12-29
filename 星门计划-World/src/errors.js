'use strict';

class WorldError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorldError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new WorldError(code, message, details);
}

module.exports = { WorldError, fail };
