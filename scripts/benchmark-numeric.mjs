// Binary fractions keep the expected checksums exact, including the LINQ sum.
export const numericSource = `
  using System.Linq;
  class Numeric {
    public double Sum(int n, double scale) {
      double total = 0.0;
      for (int i = 1; i <= n; i++) total += i * scale;
      return total;
    }

    public int Control(int n, int scale) {
      int total = 0;
      for (int i = 1; i <= n; i++) total += i * scale;
      return total;
    }

    public double Conditional(double x) => x < 0.0 ? -x : x * 1.5;
    public double Arithmetic(double x) => x * x / 2.0 + x * 1.25 - 0.5;

    double[] values = Enumerable.Range(1, 1000).Select(i => i * 0.5).ToArray();
    public double Projection() => values.Select(x => x * 1.25 + 0.5).Sum();
  }`;

// Fixed arguments for loops and LINQ. Scalar methods receive -499.5 .. 499.5.
export const numericBatches = [
  ['source-double-loop',32,32 * 500500 * 1.25,'Sum',[1000,1.25]],
  ['source-int-loop-control',32,32 * 500500 * 2,'Control',[1000,2]],
  ['source-double-conditional',1000,125000 * 2.5,'Conditional'],
  ['source-double-arithmetic',1000,83333250 / 2 - 500,'Arithmetic'],
  ['linq-double-array-projection',4,4 * (500500 * 0.5 * 1.25 + 500),'Projection',[]]
];
