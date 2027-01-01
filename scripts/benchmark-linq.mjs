// Plain data so Playwright can send the exact Node workloads to the browser.
// The input array is created once. Each invocation constructs a fresh query.
export const linqSource = `
  using System;
  using System.Linq;
  class Queries {
    int[] values = Enumerable.Range(1, 1000).ToArray();
    long[] wide = Enumerable.Range(1, 1000).Select(x => x * 5000L).ToArray();

    public int RangeSum() => Enumerable.Range(1, 1000)
      .Where(x => x % 2 == 0).Select(x => x * 3).Sum();

    readonly Func<int,bool> even = x => x % 2 == 0;
    readonly Func<int,int> triple = x => x * 3;
    public int DelegateSum() => Enumerable.Range(1, 1000).Where(even).Select(triple).Sum();

    public int CapturedFilterAndMap() {
      int threshold = 500;
      int multiplier = 3;
      return values.Where(x => x > threshold).Select(x => x * multiplier).Sum();
    }

    public int DualCapture() {
      int scale = 3;
      int offset = 7;
      return values.Select(x => x * scale + offset).Sum();
    }

    public int IndexedSelect() => values.Select((x, i) => x + i).Sum();
    public int IndexedWhere() => values.Where((x, i) => i % 2 == 1).Sum();

    public int DirectDelegate() {
      int offset = 7;
      Func<int,int> add = x => x + offset;
      int total = 0;
      for (int i = 1; i <= 1000; i++) total += add(i);
      return total;
    }

    public int ArraySum() => values.Sum();
    public int SelectorSum() => values.Sum(x => x * x);
    public int FilteredSum() => values.Where(x => x % 2 == 0).Sum();
    public double FilteredAverage() => values.Where(x => x % 2 == 0).Average();
    public long WideSum() => wide.Sum();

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
  ['linq-delegate-sum',4,4 * 3 * 500 * 501,'DelegateSum'],
  ['linq-array-captured-where-select',4,4 * 3 * (500500 - 125250),'CapturedFilterAndMap'],
  ['linq-array-dual-capture',4,4 * (3 * 500500 + 7 * 1000),'DualCapture'],
  ['linq-array-indexed-select',4,4 * (500500 + 499500),'IndexedSelect'],
  // Odd zero-based indices select the same even values as FilteredSum.
  ['linq-array-indexed-where',4,4 * 500 * 501,'IndexedWhere'],
  ['delegate-direct-captured',2,2 * (500500 + 7 * 1000),'DirectDelegate'],
  ['linq-array-sum',16,16 * 500500,'ArraySum'],
  ['linq-array-sum-selector',4,4 * (1000 * 1001 * 2001 / 6),'SelectorSum'],
  ['linq-array-where-sum',4,4 * 500 * 501,'FilteredSum'],
  ['linq-array-where-average',4,4 * 501,'FilteredAverage'],
  // Every element fits in Int32, but the sum requires a wider accumulator.
  ['linq-long-array-sum',16,16 * 500500 * 5000,'WideSum'],
  ['linq-array-select-last',16,16 * 1005,'ProjectLast'],
  ['linq-array-select-first-default',16,16 * 6,'ProjectFirst'],
  ['linq-array-first-default',8,8 * 996,'FindFirst'],
  // Each pair of consecutive odd and even numbers contributes one.
  ['linq-array-select-ternary',4,4 * 500,'SignedSum'],
  ['linq-array-where-select-to-array',8,8 * (500 + 6 + 1506 + 3000),'Materialize']
];
