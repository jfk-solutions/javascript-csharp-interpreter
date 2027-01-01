import {convert,simple,typeArguments} from './types.js';
import {itemType} from './patterns.js';
import {tupleField} from './tuples.js';
import {scalarType,widening} from './generics.js';
import {arithmeticResult,promotion} from './integral.js';
import {Thrown} from './errors.js';
import {stringResult} from '../clr/lambda-clr.js';
import {scriptAssignable} from './assignability.js';

const integers = new Set(['int','uint','long','ulong','short','ushort','sbyte','byte','nint','nuint']);
const comparisons = new Set(['==','!=','<','>','<=','>=']);

function fitsConstant(type,value,target) {
  if (typeof value!=='number' && typeof value!=='bigint') return false;
  if (type==='long') return target==='ulong' && value>=0;
  if (type!=='int') return false;
  if (target==='ulong' || target==='uint') return value>=0;
  return ['byte','sbyte','short','ushort'].includes(target) && convert(value,target)===value;
}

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
  // A skipped access has no live receiver to supply a member reference.
  // Resolve only from declarations, never by running getters or arguments.
  function accessType(type,node,owner,call,locals) {
    if (!type) return;
    const index = node.kind==='index';
    const key = index ? 'this' : node.name;
    const storedType = type=>call && simple(type)==='Func' ? typeArguments(type).at(-1) : type;
    if (['HasValue','Value','GetValueOrDefault'].includes(key)) {
      const inner = nullableType(type);
      if (inner) return key==='HasValue' ? 'bool' : inner;
    }
    let declaration = p.lookupType(type,owner);
    if (!declaration && call && key==='Compile' && p.expressionTree) {
      const expanded = p.expand(type,owner);
      if (/^(?:System\.Linq\.Expressions\.)?Expression</.test(expanded))
        return typeArguments(expanded)[0];
    }
    for (let depth=0; declaration && depth<64; depth++) {
      const field = declaration.fields.find(f=>!f.static && f.name===key);
      if (field) return storedType(field.type);
      if (call) {
        const group = declaration.methods.filter(m=>!m.static && m.name===key);
        const exact = group.filter(m=>m.params.length===call.args.length);
        const candidates = exact.length ? exact : group;
        if (candidates.length) {
          if (candidates.every(m=>m.result===candidates[0].result)) return candidates[0].result;
          // A skipped invocation has no runtime arguments. The ordinary
          // metadata probe can still resolve overloads from their declarations.
          if (locals) {
            const result = p.staticHint(call,locals)?.type;
            // The probe describes the entire conditional call. Keep an
            // unlifted return type inside a continuing access chain.
            if (result?.endsWith('?') && !candidates.some(m=>m.result===result))
              return result.slice(0,-1);
            return result;
          }
          return;
        }
      }
      declaration = p.lookupType(declaration.base,declaration);
    }
    const name = simple(type);
    if (index) {
      if (node.args[0]?.kind==='range') return type;
      if (['Dictionary','IDictionary','IReadOnlyDictionary'].includes(name)) return storedType(typeArguments(type)[1]);
      return storedType(itemType(type));
    }
    if (call) {
      if (key==='Invoke' && name==='Func') return typeArguments(type).at(-1);
      if (key==='ToString') return 'string';
      if (key==='Equals') return 'bool';
      if (name==='string') return stringResult(key);
    }
    if (key==='Length' && (name==='string' || /\]\??$/.test(type))) return 'int';
    if (key==='Count' && (itemType(type) || name==='Dictionary')) return 'int';
    return storedType(tupleField(type,key)?.type);
  }

  function finishAccess(context,node,value) {
    // Inside a chain the next operation still sees the underlying type.
    // Only the final operation (or parentheses) exposes Nullable<T>.
    if (context.chain && !node.parenthesized) context.conditionalAccess = true;
    else if (context.type && !nullableType(context.type) && nullableType(context.type+'?'))
      context.type += '?';
    return value;
  }

  // A conditional's natural type precedes conversion to the surrounding
  // target. Even target-typed new() and default can acquire their type from
  // the other arm. Inspect only metadata for that arm, never its value.
  function conditional(node,yes,locals,expected) {
    const arm = yes ? node.yes : node.no;
    const other = yes ? node.no : node.yes;
    const hint = p.staticHint(other,locals);
    const right = hint?.type;
    const infer = !arm.name && (arm.kind==='default' || arm.kind==='new' && !arm.anonymous);
    const target = infer && right ? right : expected;
    function finish(value,context) {
      const left = context.type;
      if (!right || right===left || arm.op==='ref') return value;
      const r = nullableType(right);
      if (!left) {
        if (arm.kind==='literal' && value===null && (r || !nullableType(right+'?')))
          context.type = right;
        return value;
      }
      const l = nullableType(left);
      const a = simple(l ?? left), b = simple(r ?? right);
      if (b==='object' || b==='dynamic') {
        context.type = right;
        context.boxedType ??= l ?? left;
      } else if (widening.has(a) && widening.has(b)) {
        // Prefer a type-level conversion (byte : 1 -> int). Only consider
        // constants when neither type converts to the other (byte? : 1).
        if (l && !r && hint.constant && fitsConstant(b,hint.value,a)) return value;
        const constant = context.constant && (r || !widening.get(b).has(a)) && fitsConstant(a,value,b);
        if (widening.get(a).has(b) || constant) {
          context.type = l && !r ? right+'?' : right;
          return convert(a==='char' && typeof value==='string' ? value.charCodeAt(0) : value,b);
        }
        if (!l && r && (a===b || widening.get(b).has(a))) context.type = left+'?';
      } else if (r===left || scriptAssignable(p.lookupType(left,locals.owner),
          p.lookupType(right,locals.owner),p.lookupType)) {
        context.type = right;
      }
      return value;
    }
    return {arm,target,finish};
  }

  // Both branches of ?? have one static result type. Inspect skipped syntax
  // without evaluating it, even when the operand is an awaited call.
  function coalesce(node,locals,left,context,value,fromLeft,right) {
    const inner = nullableType(left);
    if (!inner) return value;
    const rhs = node.right;
    let hint;
    if (fromLeft) {
      if (rhs.kind==='unary' && rhs.op==='await') {
        const task = p.staticHint(rhs.arg,locals)?.type;
        right = /^(?:System\.Threading\.Tasks\.)?(?:Value)?Task<(.+)>$/.exec(task)?.[1];
      } else {
        hint = p.staticHint(rhs,locals);
        right = hint?.type;
      }
    }
    const nullable = nullableType(right);
    const a = simple(inner), b = simple(nullable ?? right);
    const absent = rhs.kind==='literal' && rhs.value===null;
    const target = nullable || absent ? left : inner;
    context.type = target;
    if (node.op==='??=' || !right || a===b) return value;
    if (b==='object' || b==='dynamic') {
      context.type = right;
      if (fromLeft) context.boxedType = inner;
      return value;
    }
    if (widening.get(a)?.has(b)) {
      // An int constant that fits the underlying smaller type converts
      // toward it before considering a widening conversion to int.
      if (b==='int') {
        hint ??= p.staticHint(rhs,locals);
        if (hint?.constant && convert(hint.value,a)===hint.value) return value;
      }
      context.type = right;
      return fromLeft ? p.convert(value,b) : value;
    }
    if (!fromLeft && value!=null && widening.get(b)?.has(a)) return p.convert(value,a);
    return value;
  }

  function binary(node,a,b,left,right,locals) {
    const l = nullableType(left), r = nullableType(right);
    if (!l && !r) return;
    const op = node.op;
    const x = l ?? left ?? scalarType(a), y = r ?? right ?? scalarType(b);
    if (op==='+' && (simple(x)==='string' || simple(y)==='string'))
      return {type:'string',value:arithmeticResult('+',p.formatEnum(a,undefined,x,locals.owner) ?? a ?? '',
        p.formatEnum(b,undefined,y,locals.owner) ?? b ?? '',p.format,undefined,locals)};
    const comparison = comparisons.has(op);
    const inner = resultType(node,x ?? y,y ?? x);
    // Expression.Equal and related factories can request a nullable Boolean
    // result. Ordinary C# comparison syntax retains its usual null rules.
    const type = comparison ? (node.liftToNull ? 'bool?' : 'bool') : inner+'?';
    if (a==null || b==null) {
      if (comparison && node.liftToNull) return {type,value:null};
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
  return {binary,unaryType,accessType,finishAccess,coalesce,conditional};
}
