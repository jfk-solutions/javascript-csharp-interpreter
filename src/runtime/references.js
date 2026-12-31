// Only interpreter-created cells have this brand. A host value with a matching
// shape, global symbol or throwing accessor must never be treated as a cell.
const references = new WeakSet();

export function isReference(value) {
  return references.has(value);
}

export function referenceArgument(type, modifier, read, write, signal, location) {
  let assigned = modifier !== 'out';
  function check() {
    if (signal?.aborted) throw new Error('Instance disposed');
  }
  // The host can destructure these methods. Keep them off the object's own
  // properties, which are the only host members available to C# scripts.
  const methods = Object.freeze({
    type, modifier,
    get boxedType() { return assigned ? location?.boxedType : undefined; },
    set boxedType(type) {
      check();
      if (location && modifier !== 'in') location.boxedType = type;
    },
    get() {
      check();
      if (!assigned) throw new Error('Unassigned out argument');
      return read();
    },
    set(value,sourceType,boxedType) {
      check();
      write(value,sourceType,boxedType);
      if (location && (type === 'object' || type === 'dynamic' || type === 'System.Object'))
        location.boxedType = boxedType ?? sourceType;
      assigned = true;
    }
  });
  const reference = Object.freeze(Object.create(methods));
  references.add(reference);
  return reference;
}
