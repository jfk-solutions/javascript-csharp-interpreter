import {simple} from './types.js';
import {scalarType} from './generics.js';
import {arithmeticResult,promotion} from './integral.js';
import {Thrown} from './errors.js';

const integers = new Set(['int','uint','long','ulong','short','ushort','sbyte','byte','nint','nuint']);
const comparisons = new Set(['==','!=','<','>','<=','>=']);

function resultType(node,left,right) {
  const a = simple(left), b = simple(right);
  if (integers.has(a) && integers.has(b))
    return promotion(node.op,a,b,node.left,node.right);
  return ['decimal','double','float','bool'].find(type=>type===a || type===b) ?? left ?? right;
}

export function requireValue(value) {
  if (value==null)
    throw new Thrown({Name:'InvalidOperationException',Message:'Nullable object must have a value.'});
  return value;
}

// A lifted operator uses the underlying non-nullable operation only when
// both operands are present. Evaluation of the arguments is still eager.
export function liftedOperators(p,nullableType) {
  function binary(node,a,b,left,right,locals) {
    const l = nullableType(left), r = nullableType(right);
    if (!l && !r) return;
    const op = node.op;
    const x = l ?? left ?? scalarType(a), y = r ?? right ?? scalarType(b);
    if (op==='+' && (simple(x)==='string' || simple(y)==='string'))
      return {type:'string',value:arithmeticResult('+',a??'',b??'',p.format,undefined,locals)};
    const comparison = comparisons.has(op);
    const inner = resultType(node,x ?? y,y ?? x);
    const type = comparison ? 'bool' : inner+'?';
    if (a==null || b==null) {
      if (op==='==' || op==='!=') return {type,value:(a==null && b==null)===(op==='==')};
      if (comparison) return {type,value:false};
      if (inner==='bool') {
        if (op==='&' && (a===false || b===false)) return {type,value:false};
        if (op==='|' && (a===true || b===true)) return {type,value:true};
      }
      return {type,value:null};
    }
    const overloaded = p.binaryOperator(op,locals.checked,a,b,x,y,p.scriptType(locals.receiver));
    if (overloaded) return {type:comparison ? 'bool' : overloaded.type+'?',value:overloaded.value};
    if ((op==='==' || op==='!=') && p.scriptType(a)?.recordStruct)
      return {type,value:p.valueEquals(a,b)===(op==='==')};
    const integral = !comparison && integers.has(inner) ? inner : undefined;
    return {type,value:arithmeticResult(op,a,b,p.format,integral,locals)};
  }

  function unaryType(op,inner) {
    const alias = simple(inner);
    if (op==='-' && alias==='uint') return 'long?';
    if (['short','ushort','sbyte','byte'].includes(alias)) return 'int?';
    return inner+'?';
  }
  return {binary,unaryType};
}
