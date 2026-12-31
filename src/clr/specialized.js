import { deferred, integer, method, read } from './sequence.js';
import { StringComparer, stringComparerKey } from './system/strings.js';

const normalize = stringComparerKey(StringComparer.InvariantCultureIgnoreCase);

export function specialized({ tick }) {
  const instances = new WeakMap();
  function NameValueCollection() {
    const entries = new Map();
    const result = deferred(function* () {
      for (const entry of entries.values()) {
        tick();
        yield entry.key;
      }
    });
    instances.set(result, entries);
    return result;
  }

  function member(value, key, options = {}) {
    const entries = instances.get(value);
    if (!entries) return;

    function entry(name) {
      if (typeof name !== 'number') return entries.get(normalize(name));
      integer(name, entries.size - 1);
      for (const current of entries.values()) {
        tick();
        if (name-- === 0) return current;
      }
    }

    function put(name, item, replace) {
      const normalized = normalize(name);
      if (item != null && typeof item !== 'string') throw new TypeError('Expected string');
      const current = entries.get(normalized);
      const values = replace || !current ? [] : current.values;
      if (item != null) values.push(item);
      entries.set(normalized, {key: current?.key ?? name, values});
    }

    function get(name) {
      const values = entry(name)?.values;
      if (!values?.length) return null;
      let length = values.length - 1;
      for (const item of values) {
        tick();
        length += item.length;
        if (length > 1048576) throw new RangeError('String limit exceeded');
      }
      return values.join(',');
    }

    function copy(items) { return Array.from(items, item => { tick(); return item; }); }
    if (options.index) return {get: () => get(key), set: item => put(key, item, true)};
    if (key === 'Count' && !options.call) return read(entries.size);
    if (key === 'AllKeys') return read(copy(value));
    return method({
      Add: (name, item) => put(name, item, false),
      Set: (name, item) => put(name, item, true),
      Get: get,
      GetValues(name) {
        const values = entry(name)?.values;
        return values?.length ? copy(values) : null;
      },
      Remove(name) { entries.delete(normalize(name)); },
      Clear() { entries.clear(); }
    }, key);
  }
  return {classes: { NameValueCollection }, member};
}
