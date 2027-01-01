import { math as clrMath } from '../clr/system/math.js';
import { hostCall } from '../runtime/host.js';
import { methodSignature } from './signatures.js';

// AssemblyRef is an identity check for the intrinsic, never a request to
// resolve an assembly, load a module or look up a member on a host object.
const tokens = new Map([
  ['System.Runtime','b03f5f7f11d50a3a'],
  ['System.Runtime.Extensions','b03f5f7f11d50a3a'],
  ['System.Private.CoreLib','7cec85d7bea7798e'],
  ['mscorlib','b77a5c561934e089']
]);

const methods = new Map();
function allow(names,result,...parameters) {
  for (const name of names.split(' ')) {
    if (!methods.has(name)) methods.set(name,new Set());
    methods.get(name).add(result+'('+parameters.join(',')+')');
  }
}
allow('Sqrt Cbrt Floor Ceiling Truncate Round Log Log2 Log10 Exp','double','double');
allow('Sin Cos Tan Asin Acos Atan Sinh Cosh Tanh Asinh Acosh Atanh','double','double');
allow('Pow Atan2 IEEERemainder Log','double','double','double');
allow('Round','double','double','int');
allow('BigMul','long','int','int');
allow('BigMul','ulong','uint','uint');
for (const type of ['int','long','double']) {
  allow('Abs',type,type);
  allow('Sign','int',type);
}
for (const type of ['int','uint','long','ulong','double']) {
  allow('Min Max',type,type,type);
  allow('Clamp',type,type,type,type);
}

function checkAssembly(row,heaps) {
  const [,,,,flags,key,name,culture]=row;
  const expected=tokens.get(heaps.string(name));
  if (!expected || flags!==0 || heaps.string(culture)!=='')
    throw new TypeError('Unsupported System.Math assembly reference');
  const bytes=heaps.blob(key);
  if (bytes.length!==8 || !bytes.every((byte,i)=>byte===parseInt(expected.slice(i*2,i*2+2),16)))
    throw new TypeError('Invalid System.Math public key token');
}

export function resolveMath(token,{tables,heaps},math) {
  if (math!==clrMath || !Number.isInteger(token) || token<=0x0a000000 || token>0x0affffff)
    throw new TypeError('Expected a managed System.Math MemberRef');
  // ECMA-335 II.24.2.6. MemberRefParent tag 1 is TypeRef. Its
  // ResolutionScope must be AssemblyRef (tag 2), never a local type.
  const [parent,method,signature]=tables.row(0x0a,token & 0xffffff);
  if ((parent & 7)!==1) throw new TypeError('Expected a System.Math TypeRef');
  const [scope,name,namespace]=tables.row(0x01,parent>>>3);
  if ((scope & 3)!==2 || heaps.string(namespace)!=='System' || heaps.string(name)!=='Math')
    throw new TypeError('Expected an external System.Math type');
  checkAssembly(tables.row(0x23,scope>>>2),heaps);

  const member=heaps.string(method);
  const {parameters,result}=methodSignature(heaps.blob(signature));
  if (!methods.get(member)?.has(result+'('+parameters.join(',')+')'))
    throw new TypeError('Unsupported System.Math signature');
  const fn=Object.getOwnPropertyDescriptor(math,member)?.value;
  if (typeof fn!=='function') throw new TypeError('Unavailable System.Math operation');
  const hints=parameters.map(type=>({type}));
  function invoke(args) {
    if (args.length!==parameters.length) throw new TypeError('Invalid System.Math argument count');
    // Keep signedness and width for CLR overloads such as Abs and BigMul.
    const values=parameters.map((_,i)=>args[i]);
    Object.defineProperty(values,Symbol.for('csharp.hints'),{value:hints});
    return hostCall(fn,values);
  }
  return Object.freeze({parameters:Object.freeze(parameters),result,invoke});
}
