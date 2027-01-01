// Both hosts pass the same sequence of signed inputs, -500 through 499.
export const conditionSource = `
  class Conditions {
    public int Clamp(int n) => n < 0 ? 0 : n > 100 ? 100 : n;
    public bool InBand(int n) => n >= -200 && n < 200 && (n < -100 || n >= 100);
    public int Weighted(int n) => n * 2 + (n < 0 ? -n : n) * 3;
  }`;

// Name, operations per batch, exact batch checksum, public method.
export const conditionBatches = [
  ['source-int-clamp',1000,100 * 101 / 2 + 399 * 100,'Clamp'],
  ['source-bool-short-circuit',1000,100 + 100,'InBand'],
  ['source-int-ternary-arithmetic',1000,2 * -500 + 3 * 500 * 500,'Weighted']
];
