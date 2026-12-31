import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';

const versions = new WeakMap();

function fail(Name, Message) {
  throw new Thrown({ Name, Message });
}

function parseParts(text) {
  if (text == null) fail('ArgumentNullException', 'Version string is null');
  if (typeof text !== 'string') fail('ArgumentException', 'Expected a version string');
  const components = text.split('.', 5);
  if (components.length < 2 || components.length > 4)
    fail('ArgumentException', 'A version must contain two to four components');
  return components.map(part => {
    const digits = part.trim();
    if (!/^[+-]?\d+$/.test(digits)) fail('FormatException', 'Invalid version component');
    const n = Number(digits);
    if (n < -2147483648 || n > 2147483647) fail('OverflowException', 'Version component outside Int32 range');
    return n || 0;
  });
}

// Missing build or revision components are represented by -1, so 1.0 < 1.0.0.
function compare(left, right) {
  if (left == null || right == null) return left == null ? (right == null ? 0 : -1) : 1;
  const a = versions.get(left), b = versions.get(right);
  if (!a || !b) fail('ArgumentException', 'Expected a Version');
  for (let i = 0; i < 4; i++) {
    const difference = (a[i] ?? -1) - (b[i] ?? -1);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

export function versionBinary(op, a, b) {
  if (!versions.has(a) && !versions.has(b)) return;
  if (a != null && !versions.has(a) || b != null && !versions.has(b)) return;
  switch (op) {
    case '==': return compare(a,b) === 0;
    case '!=': return compare(a,b) !== 0;
    case '<': return compare(a,b) < 0;
    case '<=': return compare(a,b) <= 0;
    case '>': return compare(a,b) > 0;
    case '>=': return compare(a,b) >= 0;
  }
}

export function formatVersion(value) {
  return versions.get(value)?.join('.');
}

export function version({ tag } = {}) {
  function create(...parts) {
    if (!parts.length) parts = [0, 0];
    if (parts.length === 1) parts = parseParts(parts[0]);
    if (parts.length > 4) fail('ArgumentException', 'Too many version components');
    if (!parts.every(n => Number.isInteger(n) && n >= 0 && n <= 2147483647))
      fail('ArgumentOutOfRangeException', 'Expected nonnegative Int32 version components');
    const [Major, Minor, Build = -1, Revision = -1] = parts;
    const value = Object.freeze({
      Major, Minor, Build, Revision,
      CompareTo: other => compare(value, other),
      Equals: other => versions.has(other) && compare(value, other) === 0,
      ToString(count = parts.length) {
        if (!Number.isInteger(count) || count < 0 || count > parts.length)
          fail('ArgumentException', 'Invalid version field count');
        return parts.slice(0, count).join('.');
      },
    });
    versions.set(value, parts);
    tag?.(value, 'Version', 'System.Version');
    return value;
  }
  const Version = Object.freeze({
    Parse: text => create(text),
    TryParse(text, out) {
      if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
      let value;
      try { value = create(text); }
      catch (error) {
        if (!(error instanceof Thrown)) throw error;
        out.set(null);
        return false;
      }
      out.set(value);
      return true;
    },
  });
  return { globals: { Version }, classes: { Version: create } };
}
