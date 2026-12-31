// Promise resolution flattens nested promises. A C# Task<Task<T>> must
// instead yield the inner task itself, including its identity and failure.
const nested = new WeakMap();

// Keep the runtime type of a boxed result separate from the public promise
// and its raw value. A JS number alone cannot distinguish Int32 from Int64.
export const resultBoxes = new WeakMap();

export function preserveTask(value) {
  if (!(value instanceof Promise)) return value;
  const carrier = Object.freeze(Object.create(null));
  nested.set(carrier,value);
  return carrier;
}

export function taskValue(value) {
  return nested.get(value) ?? value;
}
