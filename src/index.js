import { parse } from './parser.js';
import { loadNamespaces } from './clr/index.js';
import { instantiate } from './runtime/instance.js';

function limit(n, fallback) {
  if (n === undefined) return fallback;
  if (!Number.isSafeInteger(n) || n < 1 || n > fallback)
    throw new RangeError('Expected a positive limit up to ' + fallback);
  return n;
}

export class CSharpInterpreter {
  constructor({ globals = {}, classes = {}, maxSteps, maxDepth, write } = {}) {
    this.globals = globals;
    this.classes = classes;
    this.write = write;
    this.maxSteps = limit(maxSteps, 100000);
    this.maxDepth = limit(maxDepth, 64);
  }

  create(source, className) {
    return instantiate(parse(source), className, this, []);
  }

  async createAsync(source, className) {
    const unit = parse(source);
    return instantiate(unit, className, this, await loadNamespaces(unit, source));
  }
}
