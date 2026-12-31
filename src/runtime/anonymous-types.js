import {typeArguments} from './types.js';

// Anonymous properties may themselves be tuples, arrays or projections.
// Keep their order and use the same balanced type reader as generic arguments.
// The prefix cannot collide with a script identifier.
export function anonymousType(node,read) {
  const fields = [];
  let length = 0;
  for (const item of node.init ?? []) {
    const assigned = item.kind === 'assign';
    const name = assigned ? item.left.name : item.name;
    if (!name) return;
    const value = read(assigned ? item.right : item);
    length += name.length + (value?.length ?? 0) + 2;
    if (length > 1000000) throw new RangeError('Anonymous type size limit');
    fields.push(name+':'+(value ?? ''));
  }
  return '#anon<'+fields.join(',')+'>';
}

export function anonymousField(type,name) {
  const prefix = name+':';
  return typeArguments(type).find(field=>field.startsWith(prefix))?.slice(prefix.length) || undefined;
}
