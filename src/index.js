import { parse } from './parser.js';
import { captureNetworkInterfaces } from './clr/network-profile.js';
import { captureEnvironment, loadNamespaces } from './clr/index.js';
import { createSession } from './runtime/instance.js';
import { markCooperative } from './runtime/cooperative.js';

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

function standalone(session,className) {
  try { return {...session.create(className),dispose:session.dispose}; }
  catch (error) { session.dispose(); throw error; }
}

export class CSharpInterpreter {
  constructor({ globals = {}, classes = {}, maxSteps, maxDepth, write, writeError, onError, symbols = [], environment, sleep, cooperativeSleep = false,
    hostTypes = new WeakMap(), hostConversions = new WeakMap(), hostScalarTypes = new WeakMap(),
    diagnostics = false, httpTransport, networkInterfaces } = {}) {
    this.networkInterfaces = captureNetworkInterfaces(networkInterfaces);
    if (httpTransport !== undefined && typeof httpTransport !== 'function') throw new TypeError('Expected an HTTP transport callback');
    this.httpTransport = httpTransport;
    this.diagnostics = diagnostics === true;
    this.hostScalarTypes = hostScalarTypes;
    this.hostTypes = hostTypes;
    this.hostConversions = hostConversions;
    this.onError = onError;
    if (sleep !== undefined && typeof sleep !== 'function') throw new TypeError('Expected a sleep callback');
    this.sleep = sleep;
    if (typeof cooperativeSleep!=='boolean' || cooperativeSleep && sleep)
      throw new TypeError('Expected boolean cooperativeSleep without a synchronous sleep adapter');
    this.cooperativeSleep = cooperativeSleep;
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
    return parse(source,this.symbols,false,this.diagnostics);
  }

  create(source, className) {
    return standalone(this.createSession(source),className);
  }

  async createAsync(source, className) {
    return standalone(await this.createSessionAsync(source),className);
  }

  createSession(source) {
    return createSession(parse(source,this.symbols,true,this.diagnostics),this,[]);
  }

  async createSessionAsync(source) {
    const unit = parse(source,this.symbols,true,this.diagnostics);
    const modules = await loadNamespaces(unit);
    if (this.cooperativeSleep && modules.some(([name])=>name==='System.Threading')) markCooperative(unit);
    return createSession(unit,this,modules);
  }
}
