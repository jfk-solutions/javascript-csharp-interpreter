// A C# boolean context first uses an implicit conversion to bool. Only
// a condition (not an arbitrary conversion to bool) can use operator true.
export function conditions(p) {
  function boolean(value) {
    if (typeof value !== 'boolean') throw new TypeError('Expected a boolean condition');
    return value;
  }

  function asBool(value,hint={}) {
    if (typeof value==='boolean') return value;
    const conversion = p.userConversion?.(value,'bool','implicit',false,hint.type);
    return conversion ? boolean(conversion()) : p.operand(value,hint,'bool');
  }

  function condition(value,locals) {
    const converted = asBool(value);
    if (typeof converted==='boolean') return converted;
    const result = p.unaryOperator('true',false,value,undefined,p.scriptType(locals.receiver));
    return boolean(result?.value);
  }

  // A three-state value can be neither definitely true nor definitely false.
  // The short-circuit test for && is operator false, not !operator true.
  function logicalStart(op,value,hint,locals) {
    const and = op==='&&';
    const owner = p.scriptType(locals.receiver);
    if (p.scriptType(value) && p.hasLogicalOperator(value,and?'&':'|',hint.type,owner)) {
      const test = p.unaryOperator(and?'false':'true',false,value,hint.type,owner);
      return {done:boolean(test?.value),value,type:hint.type,custom:true};
    }
    const result = boolean(asBool(value,hint));
    return {done:and ? !result : result,value:result,type:'bool',custom:false};
  }

  function logicalEnd(op,first,value,hint,locals) {
    if (!first.custom) return {value:boolean(asBool(value,hint)),type:'bool'};
    const result = p.binaryOperator(op==='&&'?'&':'|',locals.checked,first.value,value,
      first.type,hint.type,p.scriptType(locals.receiver));
    if (!result) throw new TypeError('Missing conditional operator '+op);
    return result;
  }

  return {condition,logicalStart,logicalEnd,asBool};
}
