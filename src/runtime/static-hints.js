import {inferExpressionType,scalarType} from './generics.js';
import {valueType} from './bindings.js';

// Multi-file members carry a compact lexical scope, not the class itself.
// Probe the merged (possibly closed generic) declaration while retaining
// the imports and file-local names of the source containing this expression.
export function inferenceOwner(locals,p) {
  const lexical = locals.owner;
  if (lexical?.fields) return lexical;
  const declaration = locals.declaring ?? p.scriptType(locals.receiver);
  if (!lexical || !declaration) return declaration;
  return {...declaration,usings:lexical.usings,sourcePath:lexical.sourcePath};
}

function conditionalAccess(node) {
  while (node.kind === 'member' || node.kind === 'index' || node.kind === 'call') {
    if (node.optional) return true;
    node = node.target ?? node.callee;
    if (!node || node.parenthesized) break;
  }
  return false;
}

// Probe declarations and syntax only. Reading a reference, a host member
// or an argument value here could run code in a call that C# omits.
export function staticHints(p) {
  return function hint(node,locals) {
    if (!node) return;
    if (node.kind === 'literal') {
      p.tick();
      const {value,numericType} = node;
      // Lowered expressions can carry live objects as literal placeholders.
      // Their declared type is useful, but they are never source constants.
      if (value !== null && !['string','number','bigint','boolean'].includes(typeof value))
        return numericType ? {type:numericType} : undefined;
      const type = numericType ?? scalarType(value);
      return node.constant === false ? {type} : {type,constant:true,value};
    }
    const owner = inferenceOwner(locals,p);
    const type = inferExpressionType(node,locals,p.tick,owner,p.isType);
    if (!type || type === 'var' || type === 'dynamic') return;
    if (!type.endsWith('?') && conditionalAccess(node) && valueType(type,p.isType))
      return {type:type+'?'};
    // Signed integer constants may select a narrower integral overload.
    if (node.kind === 'unary' && (node.op === '-' || node.op === '+') &&
        node.arg.kind === 'literal' && node.arg.constant !== false &&
        typeof node.arg.value === 'number' && ['int','long'].includes(type))
      return {type,constant:true,value:node.op === '-' ? -node.arg.value : node.arg.value};
    return {type};
  };
}
