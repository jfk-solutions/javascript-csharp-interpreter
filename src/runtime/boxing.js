// JS primitives alone cannot distinguish e.g. a boxed Int64 from an Int32.
// Keep per-slot information outside the array and out of the host API.
const slots = new WeakMap();

export function aliasBoxes(view,source) {
  let entries = slots.get(source);
  if (!entries) slots.set(source,entries = new Map());
  slots.set(view,entries);
}

export function boxedAt(array,index) {
  const entry = slots.get(array)?.get(index);
  if (!entry) return;
  const descriptor = Object.getOwnPropertyDescriptor(array,index);
  if (descriptor && Object.hasOwn(descriptor,'value') && Object.is(descriptor.value,entry.value))
    return entry.type;
  slots.get(array).delete(index);
}

export function markBox(array,index,type) {
  let entries = slots.get(array);
  if (!type || type === 'object' || type === 'dynamic' || type === 'System.Object') {
    entries?.delete(index);
    return;
  }
  const value = Object.getOwnPropertyDescriptor(array,index)?.value;
  if (value == null || typeof value === 'object' || typeof value === 'function') {
    entries?.delete(index);
    return;
  }
  if (!entries) slots.set(array, entries = new Map());
  entries.set(index,{type,value});
}
