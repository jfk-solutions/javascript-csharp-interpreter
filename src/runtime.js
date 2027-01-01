import { parse } from './parser.js';
import { captureVirtualPing,captureVirtualTcpListeners } from './clr/network-fixtures.js';
import { captureNetworkInterfaces } from './clr/network-profile.js';
import { captureFileData } from './clr/virtual-file-data.js';
import { captureEnvironment, loadNamespaces } from './clr/index.js';
import { createSession } from './runtime/instance.js';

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
  try { return {...session.create(className),dispose:session.dispose,flush:session.flush,refreshFiles:session.refreshFiles}; }
  catch (error) { session.dispose(); throw error; }
}

function captureFiles(entries,allowMetadata = false) {
  if (entries === undefined) return;
  const files = [];
  for (const pair of entries) {
    if (files.length >= 100000) throw new RangeError('Virtual file index limit');
    if (!Array.isArray(pair) || pair.length < 1 || pair.length > 2)
      throw new TypeError('Expected virtual file [path, data?]');
    const path = Object.getOwnPropertyDescriptor(pair,0);
    const content = Object.getOwnPropertyDescriptor(pair,1);
    if (typeof path?.value !== 'string' || content && !Object.hasOwn(content,'value') ||
        !allowMetadata && content?.value !== undefined && typeof content.value !== 'string')
      throw new TypeError('Expected virtual file data');
    files.push(Object.freeze([path.value,captureFileData(content?.value)]));
  }
  return Object.freeze(files);
}

function captureAliases(aliases,files) {
  if (aliases === undefined) return;
  if (!files || !aliases || typeof aliases !== 'object' ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(aliases)))
    throw new TypeError('Expected virtualFiles and a virtualPathAliases record');
  const result = Object.create(null);
  let size = 0;
  for (const prefix of Object.keys(aliases)) {
    const target = Object.getOwnPropertyDescriptor(aliases,prefix)?.value;
    const absolute = /^[\\/]/.test(prefix);
    if (!prefix || prefix==='.' || prefix==='..' || prefix.includes('\0') ||
        !absolute && /[\\/]/.test(prefix) ||
        typeof target !== 'string' || !/^[\\/]/.test(target) || target.includes('\0'))
      throw new TypeError('Expected an alias segment or absolute prefix and an absolute virtual directory');
    size += prefix.length + target.length;
    if (size > 1048576) throw new RangeError('Virtual path alias limit');
    let key = prefix;
    if (absolute) {
      const parts = prefix.split(/[\\/]+/).filter(part=>part && part!=='.');
      if (!parts.length || parts.includes('..')) throw new TypeError('Invalid absolute virtual path alias');
      if (parts.length>256) throw new RangeError('Virtual directory depth limit');
      key = '/'+parts.join('/');
    }
    if (Object.hasOwn(result,key)) throw new TypeError('Duplicate virtual path alias');
    result[key] = target;
  }
  return Object.freeze(result);
}

function callback(provider,name,legacy) {
  if (provider === undefined) return legacy;
  if (legacy !== undefined || typeof provider?.[name] !== 'function')
    throw new TypeError('Expected one provider for '+name);
  return provider[name].bind(provider);
}

export class CSharpInterpreter {
  constructor({ globals = {}, classes = {}, maxSteps, maxDepth, write, writeError, onError, symbols = [], environment, sleep, cooperativeSleep = false,
    hostTypes, hostConversions = new WeakMap(), hostScalarTypes = new WeakMap(),
    virtualPing, virtualTcpListeners,
    diagnostics = false, scriptAssembly, httpTransport, onMeasurement, networkInterfaces, virtualFiles, virtualDrives, virtualProcesses, virtualTcp,
    providers = {}, virtualWorkingDirectory, virtualPathAliases, virtualWritable = false, virtualHttpListener, virtualCertificate } = {}) {
    const {filesystem,http,httpListener,tcp,websocket} = providers;
    this.fileSystemProvider = filesystem;
    if (filesystem !== undefined) {
      if (virtualFiles !== undefined || virtualWritable !== false || typeof filesystem?.load !== 'function')
        throw new TypeError('Expected a filesystem provider without virtualFiles or virtualWritable');
      if (filesystem.writable !== undefined && typeof filesystem.writable !== 'boolean')
        throw new TypeError('Expected a boolean writable flag');
      for (const key of ['readFile','commit','validate','canWrite'])
        if (filesystem[key] !== undefined && typeof filesystem[key] !== 'function')
          throw new TypeError('Expected a filesystem '+key+' callback');
      virtualFiles = [];
      virtualWritable = filesystem.writable !== false && !!filesystem.commit;
    }
    httpTransport = callback(http,'request',httpTransport);
    virtualHttpListener = callback(httpListener,'register',virtualHttpListener);
    const terminal = providers.console;
    if (terminal !== undefined) {
      if (!terminal || typeof terminal !== 'object') throw new TypeError('Expected a console provider');
      if (terminal.write !== undefined) write = callback(terminal,'write',write);
      if (terminal.writeError !== undefined) writeError = callback(terminal,'writeError',writeError);
      for (const key of ['read','readLine','readKey','keyAvailable']) {
        if (terminal[key] !== undefined)
          (this.consoleProvider ??= {})[key] = callback(terminal,key);
      }
    }
    if (tcp !== undefined) this.tcpProvider = {connect:callback(tcp,'connect',virtualTcp)};
    if (websocket !== undefined) this.webSocketProvider = {connect:callback(websocket,'connect')};
    if (typeof virtualWritable !== 'boolean' || virtualWritable && virtualFiles === undefined)
      throw new TypeError('Expected boolean virtualWritable and virtualFiles when enabled');
    this.virtualWritable = virtualWritable;
    this.virtualFiles = captureFiles(virtualFiles,true);
    this.virtualPathAliases = captureAliases(virtualPathAliases,this.virtualFiles);
    if (virtualDrives !== undefined && virtualFiles === undefined)
      throw new TypeError('Virtual drives require virtualFiles');
    this.virtualDrives = captureFiles(virtualDrives);
    if (virtualWorkingDirectory !== undefined && (virtualFiles === undefined ||
        typeof virtualWorkingDirectory !== 'string' || !/^[\\/]/.test(virtualWorkingDirectory)))
      throw new TypeError('Expected virtualFiles and an absolute virtual working directory');
    this.virtualWorkingDirectory = virtualWorkingDirectory;
    this.networkInterfaces = captureNetworkInterfaces(networkInterfaces);
    this.virtualPing = captureVirtualPing(virtualPing);
    this.virtualTcpListeners = captureVirtualTcpListeners(virtualTcpListeners);
    if (virtualTcp !== undefined && typeof virtualTcp !== 'function') throw new TypeError('Expected a virtual TCP callback');
    this.virtualTcp = virtualTcp;
    if (virtualHttpListener !== undefined && typeof virtualHttpListener !== 'function')
      throw new TypeError('Expected a virtual HTTP listener callback');
    this.virtualHttpListener = virtualHttpListener;
    if (virtualCertificate !== undefined && typeof virtualCertificate !== 'function')
      throw new TypeError('Expected a virtual certificate callback');
    this.virtualCertificate = virtualCertificate;
    if (virtualProcesses !== undefined) {
      if (!virtualProcesses || typeof virtualProcesses !== 'object') throw new TypeError('Expected virtualProcesses options');
      const callbacks = Object.create(null);
      for (const key of ['start','current','list']) {
        const descriptor = Object.getOwnPropertyDescriptor(virtualProcesses,key);
        if (!descriptor) continue;
        if (typeof descriptor.value !== 'function') throw new TypeError('Expected virtualProcesses.'+key+' callback');
        callbacks[key] = descriptor.value;
      }
      this.virtualProcesses = Object.freeze(callbacks);
    }
    if (httpTransport !== undefined && typeof httpTransport !== 'function') throw new TypeError('Expected an HTTP transport callback');
    this.httpTransport = httpTransport;
    if (onMeasurement !== undefined && typeof onMeasurement !== 'function')
      throw new TypeError('Expected a measurement callback');
    this.onMeasurement = onMeasurement;
    this.diagnostics = diagnostics === true;
    this.hostScalarTypes = hostScalarTypes;
    this.checkHostReferences = hostTypes !== undefined;
    this.hostTypes = hostTypes ?? new WeakMap();
    this.hostConversions = hostConversions;
    this.onError = onError;
    if (sleep !== undefined && typeof sleep !== 'function') throw new TypeError('Expected a sleep callback');
    this.sleep = sleep;
    if (typeof cooperativeSleep!=='boolean' || cooperativeSleep && sleep)
      throw new TypeError('Expected boolean cooperativeSleep without a synchronous sleep adapter');
    this.cooperativeSleep = cooperativeSleep;
    this.environment = captureEnvironment(environment);
    if (scriptAssembly !== undefined) {
      if (!scriptAssembly || typeof scriptAssembly !== 'object') throw new TypeError('Expected scriptAssembly options');
      const metadata = {};
      for (const key of ['location','fileVersion','productVersion']) {
        const entry = Object.getOwnPropertyDescriptor(scriptAssembly,key);
        if (!entry && key !== 'location') continue;
        if (typeof entry?.value !== 'string' || !entry.value || entry.value.length > 4096 || entry.value.includes('\0'))
          throw new TypeError('Invalid scriptAssembly.'+key);
        metadata[key] = entry.value;
      }
      this.scriptAssembly = Object.freeze(metadata);
    }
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
    if (this.fileSystemProvider) throw new TypeError('Filesystem providers require createAsync');
    return standalone(createSession(parse(source,this.symbols,true,this.diagnostics),this,[],false),className);
  }

  async createAsync(source, className) {
    return standalone(await this.#loadSession(source,false),className);
  }

  createSession(source) {
    if (this.fileSystemProvider) throw new TypeError('Filesystem providers require createSessionAsync');
    return createSession(parse(source,this.symbols,true,this.diagnostics),this,[]);
  }

  createSessionAsync(source) {
    return this.#loadSession(source,true);
  }

  async #loadSession(source,perEntry) {
    const unit = parse(source,this.symbols,true,this.diagnostics);
    const modules = await loadNamespaces(unit,this.virtualFiles !== undefined);
    const sleep = this.cooperativeSleep && modules.some(([name])=>name==='System.Threading');
    const tcp = !!this.tcpProvider;
    const files = !!this.fileSystemProvider?.readFile && modules.some(([name])=>name==='System.IO');
    const input = this.consoleProvider;
    const consoleInput = !!(input?.read || input?.readLine || input?.readKey);
    if (sleep || tcp || files || consoleInput) {
      const {markCooperative} = await import('./runtime/cooperative-analysis.js');
      markCooperative(unit,{sleep,tcp,files,consoleInput});
    }
    if (!this.fileSystemProvider || !modules.some(([name])=>['System.IO','System.Xml.Linq','System.IO.Compression'].includes(name)))
      return createSession(unit,this,modules,perEntry);
    const {mountSession} = await import('./providers/session.js');
    const mount = await mountSession(this.fileSystemProvider,captureFiles);
    const session = createSession(unit,Object.assign(Object.create(this),mount.options),modules,perEntry);
    return {...session,flush:mount.flush,refreshFiles:mount.refreshFiles};
  }
}
