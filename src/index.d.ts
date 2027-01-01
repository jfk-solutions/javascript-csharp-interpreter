export type {
  Providers, ConsoleProvider, ConsoleKeyInfo, HttpProvider, HttpListenerProvider,
  TcpProvider, TcpEndpoint, TcpPeer, WebSocketProvider, WebSocketEndpoint,
  FileSystemProvider, FileEntry, FileChange
} from './providers/types.js';

declare const decimalBrand: unique symbol;
export interface DecimalValue {
  readonly [decimalBrand]: true;
  toString(): string;
}
/** Use decimal text to retain all significant digits and trailing zeros. */
export function createDecimal(value: string | number | bigint | DecimalValue): DecimalValue;
export function isDecimal(value: unknown): value is DecimalValue;
export function decimalText(value: DecimalValue): string;

export interface Reference<T = unknown> {
  readonly type: string;
  readonly modifier: 'ref' | 'out' | 'in';
  get(): T;
  set(value: T): void;
}
export function createReference<T = unknown>(type: string, initial?: T): Reference<T>;
export function isReference(value: unknown): value is Reference;
export function createRectangularArray<T>(elementType: string, dimensions: readonly [number, number], values?: Iterable<T>): T[][];
export function createRectangularArray<T>(elementType: string, dimensions: readonly [number], values?: Iterable<T>): T[];
export function createRectangularArray(elementType: string, dimensions: readonly number[], values?: Iterable<unknown>): unknown[];
export function arrayDimensions(value: unknown): readonly number[] | undefined;
export interface SyntaxNode {
  readonly location?: ScriptLocation;
  readonly kind: string;
  readonly [key: string]: unknown;
}
export interface UsingDirective {
  readonly name: string;
  readonly namespace: string;
  readonly global: boolean;
  readonly globalQualified?: true;
  readonly unsafe: boolean;
  readonly sourcePath?: string;
  readonly alias?: string;
  readonly static: boolean;
}
export interface ParameterDeclaration {
  readonly name: string;
  readonly attributes?: readonly AttributeDeclaration[];
  readonly definitionName?: string;
  readonly type: string;
  readonly modifier?: string | null;
  readonly init?: SyntaxNode | null;
}
export interface GenericParameterDeclaration {
  readonly name: string;
  readonly attributes: readonly AttributeDeclaration[];
  readonly variance: 'in' | 'out' | null;
}
export interface GenericConstraint {
  readonly parameter: string;
  readonly types: readonly string[];
}
export type Architecture = 'X86' | 'X64' | 'Arm' | 'Arm64' | 'Wasm' | 'S390x' | 'LoongArch64' | 'Armv6' | 'Ppc64le' | 'RiscV64';
export interface AttributeDeclaration {
  readonly name: string;
  readonly aliasTarget?: string;
  readonly target: string | null;
  readonly args: readonly SyntaxNode[];
}
export interface MethodDeclaration {
  readonly sourcePath?: string;
  readonly attributes?: readonly AttributeDeclaration[];
  readonly modifiers?: readonly string[];
  readonly generic?: readonly string[];
  readonly genericParameters?: readonly GenericParameterDeclaration[];
  readonly constraints?: readonly GenericConstraint[];
  readonly name: string;
  readonly result: string;
  readonly static: boolean;
  readonly params: readonly string[];
  readonly parameters: readonly ParameterDeclaration[];
  readonly body: SyntaxNode | null;
}
export interface FieldDeclaration {
  readonly sourcePath?: string;
  readonly name: string;
  readonly type: string;
  readonly static: boolean;
  readonly property?: boolean;
  readonly initOnly?: boolean;
  readonly required?: boolean;
  readonly event?: boolean;
  readonly init: SyntaxNode | null;
}
export interface TypeDeclaration extends SyntaxNode {
  readonly sourcePath?: string;
  readonly attributes?: readonly AttributeDeclaration[];
  readonly modifiers?: readonly string[];
  readonly generic: readonly string[];
  readonly genericParameters?: readonly GenericParameterDeclaration[];
  readonly constraints: readonly GenericConstraint[];
  readonly name: string;
  readonly namespace: string;
  readonly declaringType?: string;
  readonly base: string | null;
  readonly bases: readonly string[];
  readonly fields: readonly FieldDeclaration[];
  readonly methods: readonly MethodDeclaration[];
}
export interface CompilationUnit {
  readonly classes: readonly TypeDeclaration[];
  readonly usings: readonly UsingDirective[];
  readonly qualified: ReadonlySet<string>;
}
/** A host-provided source tree. The path is an opaque identifier, never read from disk. */
export interface SourceFile {
  readonly path: string;
  readonly source: string;
}
export type SourceInput = string | readonly SourceFile[];
export interface ProjectDependencies {
  readonly types: readonly string[];
  readonly files: readonly string[];
}
export interface ProjectAnalysis {
  dependencies(className: string): ProjectDependencies;
}
/** Parse source without loading namespaces, running initializers or calling the host. */
export function parse(source: SourceInput, symbols?: readonly string[]): CompilationUnit;
export function genericMethod<T extends unknown[], R>(
  method: (types: readonly string[], ...args: T) => R
): (types: readonly string[], ...args: T) => R;
export function hostEvent<T extends unknown[]>(
  subscribe: (handler: (...args: T) => void) => () => void
): object;
export type HostConverter = (targetType: string, mode: 'explicit' | 'implicit') => unknown;
export interface HttpTransportRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string,string>>;
  readonly body?: string;
  /** Per request. Aborts on CancelPendingRequests or disposal of the client,
   * its owning entry, the caller, or the session while the request is pending. */
  readonly signal: AbortSignal;
}
export interface HttpTransportResponse {
  status: number;
  headers?: Readonly<Record<string,string>>;
  body?: string;
}
export interface ScriptLocation {
  readonly sourcePath: string | null;
  readonly className: string;
  readonly methodName: string;
  readonly line: number;
  readonly column: number;
}
export interface VirtualProcessRequest {
  readonly fileName: string;
  readonly arguments: string;
  readonly workingDirectory: string;
  readonly verb: string;
  readonly useShellExecute: boolean;
  readonly createNoWindow: boolean;
  readonly redirectStandardOutput: boolean;
  readonly redirectStandardError: boolean;
  readonly redirectStandardInput: boolean;
  readonly windowStyle: number;
}
export interface VirtualProcessSnapshot {
  readonly id: number;
  readonly processName: string;
  readonly workingSet64?: number;
  readonly totalProcessorMilliseconds?: number;
}
export interface VirtualProcessResult {
  readonly exitCode: number;
  readonly stdout?: string;
  readonly stderr?: string;
}
export interface VirtualHttpRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string,string>>;
  readonly body?: string | Uint8Array;
}
export interface VirtualHttpResponse {
  readonly status: number;
  readonly description: string | null;
  readonly headers: Readonly<Record<string,string>>;
  readonly body: Uint8Array;
}
export interface VirtualWebSocketFrame {
  readonly type: 'text' | 'binary' | 'close';
  readonly body: Uint8Array;
  readonly endOfMessage: boolean;
  readonly status?: number;
  readonly description?: string | null;
}
export interface VirtualWebSocketPeer {
  readonly protocol: string | null;
  /** The peer signals the end of its connection, including normal closure. */
  readonly signal: AbortSignal;
  send(body: string | Uint8Array, type?: 'text' | 'binary', endOfMessage?: boolean): void;
  receive(): Promise<VirtualWebSocketFrame>;
  close(status?: number, description?: string | null): void;
  abort(): void;
}
export interface VirtualHttpRegistration {
  readonly prefixes: readonly string[];
  /** Aborts on listener stop, close, or owner disposal. Restarting creates a new registration. */
  readonly signal: AbortSignal;
  request(input: VirtualHttpRequest): Promise<VirtualHttpResponse>;
  openWebSocket(input: VirtualHttpRequest): Promise<VirtualWebSocketPeer>;
}
export interface InterpreterOptions {
  providers?: import('./providers/types.js').Providers;
  /** Synchronous synthetic fixtures only. Never return private material. */
  virtualCertificate?: (request: {
    readonly path: string;
    readonly password: string | null;
    readonly keyStorageFlags: number;
  }) => {
    readonly subject: string;
    readonly issuer: string;
    readonly serialNumber?: string;
    readonly thumbprint?: string;
    readonly certificate?: Uint8Array;
    readonly pfx?: Uint8Array;
  } | null;
  /** Receives a session-local endpoint on Start. No real port is bound. */
  virtualHttpListener?: (listener: VirtualHttpRegistration) => void;
  /** Synchronous in-memory TCP peer. Return null to reject the endpoint. */
  virtualTcp?: (endpoint: { readonly host: string; readonly port: number }) => {
    readonly initial?: Uint8Array | readonly number[];
    readonly write?: (bytes: Uint8Array) => Uint8Array | readonly number[] | void;
  } | null;
  /** Synchronous simulations only. Treat all request fields as untrusted script data. */
  virtualProcesses?: {
    start?: (request: VirtualProcessRequest) => VirtualProcessResult | null;
    current?: () => VirtualProcessSnapshot;
    list?: () => readonly VirtualProcessSnapshot[];
  };
  /** Omit data for names only, or provide byteLength for size metadata without readable content.
   * A trailing slash declares a directory. The supplied tree is captured at construction. */
  virtualFiles?: Iterable<readonly [path: string, data?: string | Uint8Array | { readonly byteLength: number } | undefined]>;
  /** Enable session-local in-memory changes. Requires virtualFiles. Defaults to false. */
  virtualWritable?: boolean;
  /** Explicit virtual drive roots and kinds. Requires virtualFiles. */
  virtualDrives?: Iterable<readonly [root: string, type: 'Unknown'|'NoRootDirectory'|'Removable'|'Fixed'|'Network'|'CDRom'|'Ram']>;
  /** Absolute directory from virtualFiles for resolving relative script paths. Defaults to '/'. */
  virtualWorkingDirectory?: string;
  /** Map a leading relative segment or absolute path prefix to a directory in virtualFiles. */
  virtualPathAliases?: Readonly<Record<string, string>>;
  /** Snapshot of ping responses. No DNS resolution or network traffic. */
  virtualPing?: readonly {readonly host:string; readonly address?:string; readonly status?:number; readonly roundtripTime?:number}[];
  /** Active listener snapshot for IPGlobalProperties. */
  virtualTcpListeners?: readonly {readonly address:string; readonly port:number}[];
  /** Virtual network interfaces. Uses numeric .NET enum values. */
  networkInterfaces?: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly networkInterfaceType?: number;
    readonly operationalStatus?: number;
    readonly speed?: number;
    readonly physicalAddress?: string;
    readonly addresses?: readonly string[];
  }[];
  diagnostics?: boolean;
  /** No HTTP requests are made without an explicit host callback. */
  httpTransport?: (request: HttpTransportRequest) => HttpTransportResponse | Promise<HttpTransportResponse>;
  /** Virtual identity only. Location never grants access to a file. */
  scriptAssembly?: { readonly location: string; readonly fileVersion?: string; readonly productVersion?: string };
  /** Virtual System.Environment values. Undefined machine and platform properties throw when accessed. */
  environment?: {
    osPlatform?: string;
    osDescription?: string;
    osArchitecture?: Architecture;
    processArchitecture?: Architecture;
    frameworkDescription?: string;
    runtimeIdentifier?: string;
    machineName?: string;
    /** Virtual processor count, defaults to one. */
    processorCount?: number;
    /** Elapsed milliseconds. Defaults to elapsed time since interpreter construction. */
    tickCount64?: () => number | bigint;
    /** Explicit virtual process variables. No host variables are inherited. */
    variables?: Readonly<Record<string, string>>;
    /** Virtual labels keyed by Environment.SpecialFolder names. No filesystem access. */
    specialFolders?: Readonly<Record<string, string>>;
    /** Windows platforms use CRLF. Unspecified and other platforms use LF. */
    platform?: 'Win32S' | 'Win32Windows' | 'Win32NT' | 'WinCE' | 'Unix' | 'Xbox' | 'MacOSX' | 'Other';
  };
  hostTypes?: Pick<WeakMap<object, readonly string[]>, 'get'>;
  hostConversions?: Pick<WeakMap<object, HostConverter>, 'get'>;
  /** Preferred scalar type for operators on an explicitly convertible wrapper. */
  hostScalarTypes?: Pick<WeakMap<object, 'int' | 'uint' | 'long' | 'ulong' | 'short' | 'ushort' |
    'byte' | 'sbyte' | 'float' | 'double' | 'decimal' | 'bool' | 'Boolean' | 'System.Boolean' | 'string'>, 'get'>;
  onError?: (error: unknown) => void;
  symbols?: readonly string[];
  globals?: Record<string, unknown>;
  classes?: Record<string, (...args: any[]) => object>;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
  /** Receives histogram measurements synchronously. No implicit telemetry. */
  onMeasurement?: (sample: {meter: string; name: string; value: number | bigint; unit?: string}) => void;
  /** Synchronous Thread.Sleep adapter, e.g. to advance a virtual clock. */
  sleep?: (milliseconds: number) => void;
  /** createAsync may suspend ordinary methods that call Thread.Sleep. Await their invocation. */
  cooperativeSleep?: boolean;
  maxSteps?: number;
  maxDepth?: number;
}
export interface ScriptBindings extends Pick<InterpreterOptions, 'globals' | 'classes' | 'onError'> {
  /** Called when this entry is disposed. */
  onDispose?: () => void;
}
export interface ScriptEntry {
  /** Aborted when the entry or its session is disposed. */
  readonly signal: AbortSignal;
  dispose(): void;
  /** Filter entry candidates before overload resolution. Only synchronous true permits a candidate. */
  invokeWhere(name: string, allow: (method: MethodDeclaration, declaringType: string) => boolean, ...args: unknown[]): unknown;
  /** Only public instance methods of objects created by this script are candidates. */
  invokeOnWhere(receiver: object, name: string, allow: (method: MethodDeclaration, declaringType: string) => boolean, ...args: unknown[]): unknown;
  invoke(name: string, ...args: unknown[]): unknown;
}
export interface ScriptInstance extends ScriptEntry {
  /** Refresh the filesystem snapshot. Set notify to true to raise FileSystemWatcher events. */
  refreshFiles(options?: {readonly notify?: boolean}): Promise<number>;
  /** Persist pending provider edits and return the number of changes. */
  flush(): Promise<number>;
}
export interface ScriptSession {
  /** Refresh the shared filesystem snapshot. Set notify to true to raise FileSystemWatcher events. */
  refreshFiles(options?: {readonly notify?: boolean}): Promise<number>;
  flush(): Promise<number>;
  create(className?: string, ...constructorArgs: unknown[]): ScriptEntry;
  createWithGlobals(entryGlobals: Record<string, unknown>, className?: string, ...constructorArgs: unknown[]): ScriptEntry;
  createWithBindings(bindings: ScriptBindings, className?: string, ...constructorArgs: unknown[]): ScriptEntry;
  dispose(): void;
}
export class CSharpInterpreter {
  constructor(options?: InterpreterOptions);
  parse(source: SourceInput): CompilationUnit;
  analyzeProject(files: readonly SourceFile[]): ProjectAnalysis;
  createSession(source: SourceInput): ScriptSession;
  createSessionAsync(source: SourceInput): Promise<ScriptSession>;
  createAsync(source: SourceInput, className?: string): Promise<ScriptInstance>;
  create(source: SourceInput, className?: string): ScriptInstance;
}

