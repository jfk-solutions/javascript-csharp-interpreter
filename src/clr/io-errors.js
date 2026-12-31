import { makeException } from '../runtime/errors.js';
import { stringWriter } from './string-writer.js';
import { stringReader } from './string-reader.js';

function constructorFor(name, fallback) {
  return (message, inner = null) => {
    if (message != null && typeof message !== 'string') throw new TypeError('Expected a string message');
    return makeException(name, message ?? fallback, inner);
  };
}

// The text reader and writer only operate on in-memory strings.
export function ioErrors(context = {}) {
  return { classes: {
    StringWriter: stringWriter(context),
    StringReader: stringReader(context),
    IOException: constructorFor('IOException','I/O error occurred.'),
    InvalidDataException: constructorFor('InvalidDataException','Found invalid data while decoding.'),
  } };
}
