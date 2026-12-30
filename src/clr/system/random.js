const limit = 2147483647;
const valid = n => Number.isInteger(n) && n >= -2147483648 && n <= limit;

// Seeded System.Random uses a subtractive sequence with a 55-element ring.
// Use 32-bit intermediates to match C# unchecked arithmetic for large seeds.
function seeded(seed) {
  if (!valid(seed)) throw new RangeError('Invalid Random seed');
  const ring = new Int32Array(55);
  let current = 161803398 - Math.min(Math.abs(seed), limit);
  let next = 1;
  ring[54] = current;
  for (let i = 1; i < 55; i++) {
    ring[(21 * i) % 55 - 1] = next;
    let delta = (current - next) | 0;
    if (delta < 0) delta += limit;
    current = next;
    next = delta;
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < 55; i++) {
      ring[i] -= ring[(i + 31) % 55];
      if (ring[i] < 0) ring[i] += limit;
    }
  }
  let index = 0;
  return () => {
    let n = ring[index] - ring[(index + 21) % 55];
    if (n === limit) n--;
    if (n < 0) n += limit;
    ring[index] = n;
    index = (index + 1) % 55;
    return n;
  };
}

export function random(seed) {
  const draw = seed === undefined ? null : seeded(seed);
  const sample = draw ? () => draw() * (1 / limit) : Math.random;
  return {
    NextDouble: sample,
    NextSingle() {
      let n;
      do { n = Math.fround(sample()); } while (n === 1);
      return n;
    },
    Next(min = limit, max) {
      if (arguments.length === 0 && draw) return draw();
      if (max === undefined) [min, max] = [0, min];
      if (!valid(min) || !valid(max) || max < min) throw new RangeError('Invalid random range');
      if (draw && max - min > limit) {
        const magnitude = draw();
        const signed = draw() % 2 ? magnitude : -magnitude;
        return min + Math.floor((signed + limit - 1) / (2 * limit - 1) * (max - min));
      }
      return min + Math.floor(sample() * (max - min));
    },
  };
}
