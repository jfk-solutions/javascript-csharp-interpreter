// Plain data so Playwright can send the exact Node workloads to the browser.
// The input array is created once. Each invocation constructs a fresh query.
export const linqSource = `
  using System.Linq;
  class Queries {
    int[] values = Enumerable.Range(1, 1000).ToArray();

    public int RangeSum() => Enumerable.Range(1, 1000)
      .Where(x => x % 2 == 0).Select(x => x * 3).Sum();

    public int ProjectLast() => values.Select(x => x + 5).Last();
    public int ProjectFirst() => values.Select(x => x + 5).FirstOrDefault();
    public int FindFirst() => values.FirstOrDefault(x => x > 995);
    public int SignedSum() => values.Select(x => x % 2 == 0 ? x : -x).Sum();

    public int Materialize() {
      var result = values.Where(x => x % 2 == 0).Select(x => x * 3).ToArray();
      return result.Length + result[0] + result[250] + result[499];
    }
  }`;

// Name, operations per batch, exact batch checksum, public method.
// The projected even numbers are 6, 12, ..., 3000.
export const linqBatches = [
  ['linq',4,4 * 3 * 500 * 501,'RangeSum'],
  ['linq-array-select-last',16,16 * 1005,'ProjectLast'],
  ['linq-array-select-first-default',16,16 * 6,'ProjectFirst'],
  ['linq-array-first-default',8,8 * 996,'FindFirst'],
  // Each pair of consecutive odd and even numbers contributes one.
  ['linq-array-select-ternary',4,4 * 500,'SignedSum'],
  ['linq-array-where-select-to-array',8,8 * (500 + 6 + 1506 + 3000),'Materialize']
];
