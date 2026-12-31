import { makeException } from '../runtime/errors.js';
import { stringWriter } from './string-writer.js';

function constructorFor(name, fallback) {
  return (message, inner = null) => {
    if (message != null && typeof message !== 'string') throw new TypeError('Expected a string message');
    return makeException(name, message ?? fallback, inner);
  };
}

// Exception constructors require no filesystem capability.
export function ioErrors(context = {}) {
  return { classes: {
    StringWriter: stringWriter(context),
    IOException: constructorFor('IOException','I/O error occurred.'),
    InvalidDataException: constructorFor('InvalidDataException','Found invalid data while decoding.'),
  } };
}
