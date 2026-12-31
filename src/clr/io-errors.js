import { makeException } from '../runtime/errors.js';
import { stringWriter } from './string-writer.js';
import { stringReader } from './string-reader.js';
import { memoryStream } from './memory-stream.js';
import { streamText } from './stream-text.js';
import { binaryReader } from './binary-reader.js';
import { binaryWriter } from './binary-writer.js';
import { virtualFiles } from './virtual-files.js';

function constructorFor(name, fallback) {
  return (message, inner = null) => {
    if (message != null && typeof message !== 'string') throw new TypeError('Expected a string message');
    return makeException(name, message ?? fallback, inner);
  };
}

// The module accepts local memory buffers only. No path or OS backends.
export function ioErrors(context = {}) {
  const memory = memoryStream(context);
  if (context.virtualFiles !== undefined) {
    const {DirectoryInfo,FileInfo,...globals} = virtualFiles(context.virtualFiles,context);
    Object.assign(memory.classes,{DirectoryInfo,FileInfo});
    Object.assign(memory.globals,globals);
  }
  return { ...memory, classes: {
    ...memory.classes,
    ...streamText(context).classes,
    BinaryReader:binaryReader(context),
    BinaryWriter:binaryWriter(context),
    EndOfStreamException: constructorFor('EndOfStreamException','Unable to read beyond the end of the stream.'),
    StringWriter: stringWriter(context),
    StringReader: stringReader(context),
    IOException: constructorFor('IOException','I/O error occurred.'),
    InvalidDataException: constructorFor('InvalidDataException','Found invalid data while decoding.'),
  } };
}
