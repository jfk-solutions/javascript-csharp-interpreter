import { parse } from './parser.js';
import { captureEnvironment, loadNamespaces } from './clr/index.js';
import { instantiate } from './runtime/instance.js';

export { parse };
export { decimal as createDecimal, isDecimal, decimalText } from './decimal.js';
export { genericMethod, hostEvent } from './runtime/host.js';
export { createReference, isReference } from './references.js';
export { createRectangularArray, arrayDimensions } from './arrays.js';

function limit(n, fallback) {
  if (n === undefined) return fallback;
  if (!Number.isSafeInteger(n) || n < 1 || n > fallback)
    throw new RangeError('Expected a positive limit up to ' + fallback);
  return n;
}

export class CSharpInterpreter {
  constructor({ globals = {}, classes = {}, maxSteps, maxDepth, write, writeError, onError, symbols = [], environment, sleep,
    hostTypes = new WeakMap(), hostConversions = new WeakMap(), hostScalarTypes = new WeakMap() } = {}) {
    this.hostScalarTypes = hostScalarTypes;
    this.hostTypes = hostTypes;
    this.hostConversions = hostConversions;
    this.onError = onError;
    if (sleep !== undefined && typeof sleep !== 'function') throw new TypeError('Expected a sleep callback');
    this.sleep = sleep;
    this.environment = captureEnvironment(environment);
    this.symbols = [...symbols];
    this.globals = globals;
    this.classes = classes;
    this.write = write;
    this.writeError = writeError;
    this.maxSteps = limit(maxSteps, 100000);
    this.maxDepth = limit(maxDepth, 64);
  }

  parse(source) {
    return parse(source,this.symbols);
  }

  create(source, className) {
    return instantiate(parse(source,this.symbols,true), className, this, []);
  }

  async createAsync(source, className) {
    const unit = parse(source,this.symbols,true);
    return instantiate(unit, className, this, await loadNamespaces(unit));
  }
}
