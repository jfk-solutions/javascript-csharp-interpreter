import {expressionName} from './expression-types.js';
import {canonical,nullableSyntax,widening} from '../runtime/generics.js';
import {Thrown,makeException} from '../runtime/errors.js';

const arithmetic = new Set(['Add','AddChecked','Subtract','SubtractChecked','Multiply','MultiplyChecked','Divide','Modulo']);
const bitwise = new Set(['And','Or','ExclusiveOr']);
const logical = new Set(['AndAlso','OrElse']);
const shifts = new Set(['LeftShift','RightShift']);
const equality = new Set(['Equal','NotEqual']);
const comparisons = new Set([...equality,'LessThan','LessThanOrEqual','GreaterThan','GreaterThanOrEqual']);
const binary = new Set([...arithmetic,...bitwise,...logical,...shifts,...comparisons,'Coalesce','Power']);
const unary = new Set(['Negate','NegateChecked','UnaryPlus','Increment','Decrement','Not','OnesComplement','IsTrue','IsFalse']);
const casts = new Set(['Convert','ConvertChecked','TypeAs','Unbox']);
const integers = new Set(['byte','sbyte','short','ushort','int','uint','long','ulong']);
const numbers = new Set(['short','ushort','int','uint','long','ulong','float','double','decimal']);
const signed = new Set(['short','int','long','float','double','decimal']);
const normalize = name=>name==='System.Void' ? 'void' : nullableSyntax(canonical(name));
const underlying = name=>name.replace(/\?$/,'');
const operatorNames = {
  Add:'Addition',Subtract:'Subtraction',Divide:'Division',Negate:'UnaryNegation',
  Equal:'Equality',NotEqual:'Inequality',Modulo:'Modulus'
};

function invalid(kind) {
  throw new Thrown(makeException('InvalidOperationException','No matching operator for '+kind+'.'));
}

export function expressionOperators(api) {
  const {make,info,typeName,runtime,immutable,error} = api;
  function operand(node) {
    // Validate the node's provenance before inspecting any public property.
    const type = normalize(info(node).type);
    const value = node.Type.IsValueType;
    const nullable = value && type.endsWith('?');
    return {type:value ? type : underlying(type),base:underlying(type),nullable,value};
  }
  function noMethod(method) {
    if (method!=null) throw error('Custom operator methods are not supported');
  }
  function methodInfo(kind,base,result) {
    if (kind==='Power') return immutable({Name:'Pow',IsStatic:true,
      DeclaringType:runtime.describe('System.Math'),ReturnType:runtime.describe('double')});
    if (!['decimal','string','System.DateTime','System.TimeSpan'].includes(base)) return null;
    const op = kind.replace(/Checked$/,'');
    return immutable({Name:'op_'+(operatorNames[op] ?? op),IsStatic:true,
      DeclaringType:runtime.describe(base),ReturnType:runtime.describe(underlying(result))});
  }
  function coalesce(a,b) {
    if (a.value && !a.nullable) throw error('Coalesce requires a nullable or reference operand');
    if (a.type===b.type || a.type==='object') return a.type;
    if (a.base===b.type || widening.get(b.type)?.has(a.base)) return a.base;
    if (b.type==='object' || widening.get(a.base)?.has(b.type)) return b.type;
    throw error('Incompatible coalesce operands');
  }

  function pair(kind,left,right,lift=false,method=null,conversion=null,reference=false) {
    if (!binary.has(kind) || typeof lift!=='boolean') throw error('Invalid binary expression');
    noMethod(method);
    if (conversion!=null) throw error('Custom coalesce conversions are not supported');
    const a = operand(left), b = operand(right);
    let result = a.type;
    // Shift counts may independently be nullable. The result then becomes
    // nullable, but BinaryExpression.IsLifted follows the left operand.
    const lifted = kind!=='Coalesce' && a.nullable;
    if (kind==='Coalesce') result = coalesce(a,b);
    else if (kind==='Power') {
      // The built-in factory binds Math.Pow(double, double) without
      // inserting implicit numeric conversions for either argument.
      if (a.base!=='double' || a.type!==b.type) invalid(kind);
    } else if (shifts.has(kind)) {
      if (!integers.has(a.base) || b.base!=='int') invalid(kind);
      if (lifted || b.nullable) result = a.base+'?';
    } else if (comparisons.has(kind)) {
      const references = !a.value && !b.value && equality.has(kind);
      if (reference && !references) invalid(kind);
      if (!references && (left.Type!==right.Type ||
          !widening.has(a.base) && !['System.DateTime','System.TimeSpan','DateTime','TimeSpan'].includes(a.base) &&
          !(equality.has(kind) && (a.base==='bool' || left.Type.IsEnum)))) invalid(kind);
      result = lifted && lift ? 'bool?' : 'bool';
    } else {
      if (left.Type!==right.Type) invalid(kind);
      if (arithmetic.has(kind) && !numbers.has(a.base) ||
          logical.has(kind) && a.base!=='bool' ||
          bitwise.has(kind) && !integers.has(a.base) && a.base!=='bool') invalid(kind);
    }
    return make(kind,result,{Left:left,Right:right,Conversion:null,
      Method:reference || kind==='Coalesce' ? null : methodInfo(kind,a.base,result),
      IsLifted:lifted,IsLiftedToNull:lifted && result.endsWith('?')});
  }

  function single(kind,expression,type,method=null) {
    noMethod(method);
    if (!unary.has(kind) && !casts.has(kind) && kind!=='Throw') throw error('Invalid unary expression');
    const a = operand(expression);
    let result = a.type, lifted = a.nullable;
    if (casts.has(kind)) {
      result = normalize(typeName(type));
      if (result==='void' || type.ContainsGenericParameters) throw error('Invalid conversion target');
      const nullable = type.IsValueType && result.endsWith('?');
      if (kind==='TypeAs' && type.IsValueType && !nullable)
        throw error('TypeAs requires a reference or nullable target');
      if (kind==='Unbox' && (!type.IsValueType || a.value)) throw error('Invalid unboxing conversion');
      if (kind==='Convert' || kind==='ConvertChecked') {
        const to = underlying(result);
        // Expression.Convert never parses a string as a primitive or formats
        // one as text. Both operations require an explicit method call.
        if (a.base==='string' && (widening.has(to) || to==='bool') ||
            to==='string' && (widening.has(a.base) || a.base==='bool') ||
            to==='bool' && widening.has(a.base)) invalid(kind);
      }
      lifted = a.nullable || nullable;
    } else if (kind==='Throw') {
      if (a.value) throw error('Expected an exception object');
      result = type==null ? 'void' : normalize(typeName(type));
    } else {
      const valid = kind==='Not' ? a.base==='bool' || integers.has(a.base)
        : kind==='OnesComplement' ? integers.has(a.base)
        : kind==='IsTrue' || kind==='IsFalse' ? a.base==='bool'
        : kind.startsWith('Negate') ? signed.has(a.base) : numbers.has(a.base);
      if (!valid) invalid(kind);
    }
    return make(kind,result,{Operand:expression,Method:unary.has(kind) ? methodInfo(kind,a.base,result) : null,
      IsLifted:lifted,IsLiftedToNull:lifted && result.endsWith('?')});
  }

  function condition(test,yes,no,type) {
    if (operand(test).type!=='bool') throw error('Condition requires a Boolean test');
    const a = operand(yes), b = operand(no);
    const result = type==null ? a.type : normalize(typeName(type));
    if (result!=='void' && (yes.Type!==no.Type || type!=null && type!==yes.Type) &&
        !(result==='object' && !a.value && !b.value))
      throw error('Incompatible condition branches');
    return make('Conditional',result,{Test:test,IfTrue:yes,IfFalse:no});
  }
  const factories = {
    MakeBinary:(kind,left,right,lift,method,conversion)=>pair(expressionName(kind),left,right,lift,method,conversion),
    MakeUnary:(kind,operand,type,method)=>single(expressionName(kind),operand,type,method),
    TypeIs(expression,type) {
      info(expression);
      typeName(type);
      return make('TypeIs','bool',{Expression:expression,TypeOperand:type});
    },
    Condition:condition,
    IfThen:(test,yes)=>condition(test,yes,make('Default','void',{}),runtime.describe('void')),
    IfThenElse:(test,yes,no)=>condition(test,yes,no,runtime.describe('void')),
    ReferenceEqual:(a,b)=>pair('Equal',a,b,false,null,null,true),
    ReferenceNotEqual:(a,b)=>pair('NotEqual',a,b,false,null,null,true),
    Coalesce:(a,b,conversion)=>pair('Coalesce',a,b,false,null,conversion),
    Throw:(expression,type)=>single('Throw',expression,type)
  };
  for (const kind of binary) {
    if (kind==='Coalesce') continue;
    factories[kind] = comparisons.has(kind)
      ? (a,b,lift,method)=>pair(kind,a,b,lift,method)
      : (a,b,method)=>pair(kind,a,b,false,method);
  }
  for (const kind of unary)
    factories[kind] = (expression,method)=>single(kind,expression,undefined,method);
  for (const kind of casts)
    factories[kind] = (expression,type,method)=>single(kind,expression,type,method);
  return factories;
}
