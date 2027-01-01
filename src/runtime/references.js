// Only interpreter-created cells have this brand. A host value with a matching
// shape, global symbol or throwing accessor must never be treated as a cell.
const references = new WeakSet();
const inferredOutputs = new WeakMap();

// The formal out parameter determines the local's type. A value assigned
// inside a method can have a narrower type, or be null on a lookup miss.
export function inferOutType(reference, type) {
  const location = inferredOutputs.get(reference);
  if (location?.type === 'var' && type && type !== 'var') location.type = type;
}

export function isReference(value) {
  return references.has(value);
}

// Capture the owner at argument creation. A retained cell may be called by
// the host after control has returned or while another entry is active.
export function scriptReference(p,type,modifier,read,write,location) {
  return referenceArgument(type,modifier,read,write,p.entrySignal?.() ?? p.signal,location);
}

// Host cells outlive a session. Bind checks only to the argument passed to
// this call, so reusing a cell never retains an earlier session's grants.
export function checkedHostArguments(args,isType,signal) {
  for (let i=0;i<args.length;i++) {
    const cell = args[i];
    if (!isReference(cell)) continue;
    const {type,modifier} = cell;
    function check(value) {
      // The public cell already checks scalar ranges and nullability.
      // Script instances and opaque wrappers additionally need identity.
      if (value!==null && !isType(value,type)) throw new TypeError('Expected a value of type '+type);
      return value;
    }
    if (modifier!=='out') check(cell.get());
    args[i] = referenceArgument(type,modifier,()=>check(cell.get()),
      (value,...hints)=>cell.set(check(value),...hints),signal,cell);
  }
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
    get boxedType() {
      check();
      return assigned ? location?.boxedType : undefined;
    },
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
      const declared = type === 'var' ? location?.type : type;
      if (location && (declared === 'object' || declared === 'dynamic' || declared === 'System.Object'))
        location.boxedType = boxedType ?? sourceType;
      assigned = true;
    }
  });
  const reference = Object.freeze(Object.create(methods));
  references.add(reference);
  if (modifier === 'out' && type === 'var' && location) inferredOutputs.set(reference,location);
  return reference;
}
