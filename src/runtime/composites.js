// Track only values made by the interpreter. Host objects and ordinary
// arrays must not opt in to structural equality via a writable property.
export const compositeKinds = new WeakMap();

export function composite(value,kind) {
  compositeKinds.set(value,kind);
  return value;
}
