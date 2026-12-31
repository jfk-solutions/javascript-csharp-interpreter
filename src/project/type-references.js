import {typePath} from '../runtime/types.js';
import {tupleFields} from '../runtime/tuples.js';

// Work on the parser's type spellings, not arbitrary identifiers: a tuple
// label, namespace or calling convention is not a dependency.
function element(text) {
  return text.trim().replace(/^(?:ref readonly|ref|in|out)\s+/,'')
    .replace(/^global::/,'').replaceAll('::','.')
    .replace(/(?:\?|\*|\[,*\])+$/,'');
}

export function referencedTypes(text,owner,names,methodParameters,aliasUsed) {
  if (!text) return [];
  const found = new Set(), visited = new Set(), pending = [text];
  const parameters = new Set(owner?.generic);
  for (const name of methodParameters ?? []) parameters.add(name);
  for (let parent = owner?.declaringType && names.declaring(owner); parent; parent = names.declaring(parent))
    for (const parameter of parent.generic) parameters.add(parameter);

  while (pending.length) {
    const type = element(pending.pop());
    if (!type || parameters.has(type) || visited.has(type)) continue;
    visited.add(type);

    // An alias can introduce its own arrays, tuple or constructed arguments.
    // Keep the original spelling for lookup so the resolver expands it once.
    const expanded = names.expand(type,owner);
    if (expanded!==type) aliasUsed?.(type.split(/[.<]/,1)[0]);
    const target = expanded === type ? type : element(expanded);
    const fields = tupleFields(target);
    if (fields) {
      for (let i=fields.length-1;i>=0;i--) pending.push(fields[i].type);
      continue;
    }

    if (!target.startsWith('delegate*')) {
      const declaration = names.lookupType(target === expanded ? type : target,owner);
      if (declaration && !found.has(declaration)) {
        const chain = [];
        for (let current = declaration; current; current = names.declaring(current))
          chain.push(current);
        while (chain.length) found.add(chain.pop());
      }
    }
    // Even an unknown framework type can contain script-defined arguments.
    if (target.includes('<')) {
      const parts = typePath(target);
      for (let i=parts.length-1;i>=0;i--) {
        const args = parts[i].args;
        for (let j=args.length-1;j>=0;j--) pending.push(args[j]);
      }
    }
  }
  return [...found];
}
