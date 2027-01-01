const parents = new Map(Object.entries({
  SystemException:'Exception',
  ArgumentException:'SystemException',
  ArgumentNullException:'ArgumentException',
  ArgumentOutOfRangeException:'ArgumentException',
  ArithmeticException:'SystemException',
  DivideByZeroException:'ArithmeticException',
  OverflowException:'ArithmeticException',
  FormatException:'SystemException',
  IndexOutOfRangeException:'SystemException',
  InvalidCastException:'SystemException',
  InvalidOperationException:'SystemException',
  InvalidProgramException:'SystemException',
  MemberAccessException:'SystemException',
  MissingMemberException:'MemberAccessException',
  MissingMethodException:'MissingMemberException',
  NotImplementedException:'SystemException',
  NotSupportedException:'SystemException',
  NullReferenceException:'SystemException',
  ObjectDisposedException:'InvalidOperationException',
  PlatformNotSupportedException:'NotSupportedException',
  TimeoutException:'SystemException'
}));

export const exceptionNames = Object.freeze(['Exception',...parents.keys()]);
// Exceptions from optional namespaces stay out of the System export list.
parents.set('OperationCanceledException','SystemException');
parents.set('TaskCanceledException','OperationCanceledException');
parents.set('HttpRequestException','Exception');
parents.set('SocketException','SystemException');
parents.set('WebSocketException','Exception');
parents.set('CryptographicException','SystemException');
parents.set('HttpListenerException','SystemException');
parents.set('ProtocolViolationException','InvalidOperationException');
parents.set('IOException','SystemException');
parents.set('EndOfStreamException','IOException');
parents.set('FileNotFoundException','IOException');
parents.set('DirectoryNotFoundException','IOException');
parents.set('UnauthorizedAccessException','SystemException');
parents.set('InvalidDataException','SystemException');
parents.set('EncoderFallbackException','ArgumentException');
parents.set('DecoderFallbackException','ArgumentException');
export const exceptionBase = name => parents.get(name);
const traces = new WeakMap();
export const isException = value => traces.has(value);
export const exceptionTypeName = value => isException(value) ? value.Name : undefined;

export function matchesException(value,name) {
  if (!isException(value)) return false;
  if (name === 'Exception') return true;
  for (let type=value.Name; type; type=parents.get(type))
    if (type === name) return true;
  return false;
}

// Keep only script method names. Each synchronous turn restores its caller,
// including when a host callback starts an unrelated interpreter instance.
let frame;
function runInFrame(next,run) {
  const saved = frame;
  frame = next;
  try { return run(); }
  finally { frame = saved; }
}
export function withExceptionFrame(owner,name,run) {
  const parent = frame?.owner === owner ? frame : null;
  return runInFrame({owner,name,parent},run);
}
export function captureExceptionFrames() {
  const saved = frame;
  return run=>runInFrame(saved,run);
}
function trace() {
  const lines = [];
  for (let f=frame; f && lines.length<64; f=f.parent)
    lines.push('   at ' + f.name.slice(0,256) + '()');
  return lines.join('\n') || '   at <script>';
}

function describe(exception) {
  const chain = [];
  let text = '';
  function append(s) {
    if (text.length + s.length > 1048576) throw new RangeError('String limit');
    text += s;
  }
  for (let e=exception; e; e=e.InnerException) {
    if (chain.length >= 64) throw new RangeError('Exception nesting limit');
    if (chain.length) append('\n ---> ');
    chain.push(e);
    const namespace = e.Name === 'InvalidEnumArgumentException' ? 'System.ComponentModel.'
      : e.Name === 'EncoderFallbackException' || e.Name === 'DecoderFallbackException' ? 'System.Text.'
      : ['InvalidDataException','IOException','EndOfStreamException','FileNotFoundException','DirectoryNotFoundException'].includes(e.Name) ? 'System.IO.'
      : e.Name === 'SocketException' ? 'System.Net.Sockets.'
      : e.Name === 'WebSocketException' ? 'System.Net.WebSockets.'
      : e.Name === 'CryptographicException' ? 'System.Security.Cryptography.'
      : ['HttpListenerException','ProtocolViolationException'].includes(e.Name) ? 'System.Net.'
      : e.Name === 'HttpRequestException' ? 'System.Net.Http.' : 'System.';
    append(namespace + e.Name);
    if (e.Message) append(': ' + e.Message);
  }
  for (let i=chain.length-1;i>=0;i--) {
    const stack = traces.get(chain[i]);
    if (stack) append('\n' + stack);
    if (i) append('\n   --- End of inner exception stack trace ---');
  }
  return text;
}

export function makeCancellationException(name,token) {
  return makeException(name,'The operation was canceled.',null,undefined,token);
}

export function makeException(name,message,inner = null,paramName,cancellationToken) {
  if (inner !== null && !isException(inner)) throw new TypeError('Expected an inner exception');
  const value = {
    Name:name, Message:message, InnerException:inner,
    get StackTrace() { return traces.get(value); },
    ToString:()=>describe(value),
    GetBaseException() {
      let base = value;
      for (let i=0;base.InnerException;i++) {
        if (i>=64) throw new RangeError('Exception nesting limit');
        base = base.InnerException;
      }
      return base;
    }
  };
  if (paramName !== undefined) value.ParamName = paramName;
  if (cancellationToken !== undefined) value.CancellationToken = cancellationToken;
  traces.set(value,null);
  return Object.freeze(value);
}

function normalize(value) {
  if (isException(value)) return value;
  if (value == null) return makeException('NullReferenceException','Object reference not set to an instance of an object.');
  if (value instanceof Error) return makeException('Exception','Host exception');
  if (typeof value !== 'object') return value;
  // CLR helpers throw small records. Never copy a foreign stack, getter,
  // arbitrary property or callable into the public diagnostic.
  const name = Object.getOwnPropertyDescriptor(value,'Name')?.value;
  const message = Object.getOwnPropertyDescriptor(value,'Message')?.value;
  if (typeof name === 'string' && /^\w*Exception$/.test(name) && typeof message === 'string')
    return makeException(name,message);
  return value;
}

// Script catch blocks must never intercept evaluator limits or access violations.
export class Thrown extends Error {
  constructor(value) {
    value = normalize(value);
    super(typeof value === 'string' ? value : isException(value) ? value.Message : 'Script exception');
    if (isException(value)) traces.set(value,trace());
    this.value = value;
    // Hosts may log an uncaught script exception directly. Keep the error's
    // stack on the same side of the boundary as the script-visible diagnostic.
    const stack = isException(value) ? value.StackTrace : trace();
    Object.defineProperty(this,'stack',{value:this.message + '\n' + stack,configurable:true});
  }
}
