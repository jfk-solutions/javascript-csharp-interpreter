import { collections, list } from './collections.js';
import { integer, iterate } from './sequence.js';

export function legacy(context) {
  const generic = collections(context);
  const instances = new WeakSet();
  function ArrayList(source) {
    if (typeof source === 'number') {
      integer(source);
      source = undefined;
    }
    const result = list(source == null ? [] : iterate(source, context.tick), true, context.copyValue);
    instances.add(result);
    return result;
  }
  return {
    classes: { ArrayList },
    member(value, key, options) {
      if (instances.has(value)) return generic.member(value, key, options);
    }
  };
}
