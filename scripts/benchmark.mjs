// Alternate old and new implementations within each workload to reduce timing drift.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { existsSync,readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {linqBatches,linqSource} from './benchmark-linq.mjs';
import {conditionBatches,conditionSource} from './benchmark-conditions.mjs';
import {numericBatches,numericSource} from './benchmark-numeric.mjs';

const { values } = parseArgs({options:{
  root:{type:'string',default:fileURLToPath(new URL('../',import.meta.url))},
  compare:{type:'string'},
  rounds:{type:'string',default:'5'},
  generic:{type:'boolean'},
  json:{type:'boolean'},
  help:{type:'boolean',short:'h'}
}});
const warmups = 3;
if (values.help) {
  console.log('Usage: node scripts/benchmark.mjs [--root checkout] [--compare baseline] [--rounds N] [--generic] [--json]');
  console.log(`Runs ${warmups} warm-up batches per workload. Each measured batch checks its result.`);
  process.exit(0);
}
const rounds = Number(values.rounds);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 1000)
  throw new RangeError('--rounds must be an integer from 1 to 1000');
const root = resolve(values.root);
const results = [];
const baseline = values.compare && resolve(values.compare);

// Keep the control out of the shipped interpreter. Disable exactly one loop
// specialization in the benchmark process, with identical source and budgets.
if (values.generic) {
  const {registerHooks} = await import('node:module');
  const targets = new Set([root,baseline].filter(Boolean).map(directory=>
    pathToFileURL(resolve(directory,'src/runtime/int-loop.js')).href));
  registerHooks({load(url,context,next) {
    if (url.endsWith('/runtime/source-bytecode.js') && targets.has(url.replace('source-bytecode.js','int-loop.js')))
      return {format:'module',shortCircuit:true,source:'export function sourceBytecode(){return null}'};
    if (!targets.has(url)) return next(url,context);
    return {format:'module',shortCircuit:true,source:'export function runIntLoop(){return false}'};
  }});
}

async function workloads(directory) {
  const { CSharpInterpreter } = await import(pathToFileURL(resolve(directory,'src/index.js')).href);
  const cases = new Map();
  function measure(name,operations,run,expected,dispose) {
    cases.set(name,{name,operations,run,expected,dispose,samples:[]});
  }
  const interpreter = new CSharpInterpreter();
  const files = [
    {path:'Entry.cs',source:`namespace Example;
      partial class Work {
        int factor = 3;
        public int Run(int n) {
          int sum = 0;
          for (int i = 0; i < n; i++) sum += Step(i);
          return sum;
        }
      }`},
    {path:'Step.cs',source:`namespace Example;
      partial class Work {
        int Step(int i) => Helper.Scale(i, factor);
      }`},
    {path:'Helper.cs',source:`namespace Example;
      static class Helper {
        public static int Scale(int value, int factor) => value * factor + 1;
      }`}
  ];
  const single = 'namespace Example;\n' + files.map(file=>file.source.replace('namespace Example;', '')).join('\n');

  for (const [label,source] of [['single',single],['multi',files]]) {
    const verify = interpreter.create(source,'Example.Work');
    try { assert.equal(verify.invoke('Run',4),22); }
    finally { verify.dispose(); }
    measure('parse-' + label,60,()=>{
      const { classes } = interpreter.parse(source);
      return classes.length + classes[0].methods.length;
    },240);
    measure('create-dispose-' + label,25,()=>{
      const instance = interpreter.create(source,'Example.Work');
      instance.dispose();
      return 1;
    },25);
  }

  // Entries here intentionally share the compilation and static fields.
  if (interpreter.createSession) {
    const session = interpreter.createSession(files);
    measure('session-entry-multi',25,()=>{
      const instance = session.create('Example.Work');
      return Number(typeof instance.invoke === 'function');
    },25,session.dispose);
  }

  // One operation below is one public invocation. Reuse an initialized instance
  // so the cost of parsing and construction stays in the measurements above.
  function invoke(name, instance, operations, expected, argument = i=>i) {
    measure(name,operations,i=>instance.invoke('Run',argument(i)),expected,instance.dispose);
  }

  invoke('invoke',interpreter.create(`
    class Work { public int Run(int n) => n + 1; }
  `),1000,500500);

  // Use the same assignment and read with either a field or an auto-property.
  for (const [kind,declaration] of [['field','int Value;'],['property','int Value { get; set; }']]) {
    invoke('source-' + kind,interpreter.create(`
      class Work {
        ${declaration}
        public int Run(int n) { Value = n + 1; return Value; }
      }
    `),1000,500500);
  }

  // Check the setter's effect directly without a second interpreted host access.
  let written;
  const sink = {set Value(value) { written = value; }};
  const writer = new CSharpInterpreter({globals:{Sink:sink}}).create(`
    class Work { public void Run(int n) { Sink.Value = n + 1; } }
  `);
  measure('host-setter',1000,i=>{
    written = undefined;
    writer.invoke('Run',i);
    return written;
  },500500,writer.dispose);

  if (interpreter.createSession) {
    const session = interpreter.createSession(`
      class Work { public int Run(int n) => Scale * n; }
    `);
    if (session.createWithGlobals) {
      const entries = [3,5].map(Scale=>session.createWithGlobals({Scale},'Work'));
      // Even inputs sum to 499*500, odd inputs to 500 squared.
      measure('entry-globals',1000,i=>entries[i&1].invoke('Run',i),
        3*499*500 + 5*500*500,session.dispose);
    } else session.dispose();
  }

  const numeric = await interpreter.createAsync(numericSource,'Numeric');
  for (const [name,operations,checksum,method,args] of numericBatches) {
    const run = args ? ()=>numeric.invoke(method,...args) : i=>numeric.invoke(method,i-499.5);
    measure(name,operations,run,checksum,numeric.dispose);
  }

  const conditions = interpreter.create(conditionSource,'Conditions');
  for (const [name,operations,checksum,method] of conditionBatches) {
    measure(name,operations,i=>Number(conditions.invoke(method,i-500)),checksum,conditions.dispose);
  }

  // Inputs -500..499 exercise all three returns in each batch.
  invoke('source-int-branch',interpreter.create(`
    class Work {
      public int Run(int n) {
        if (n < 0) return -n;
        if (n % 2 == 0) return n / 2;
        return 3 * n + 1;
      }
    }
  `),1000,500*501/2 + 249*250/2 + 3*250*250 + 250,i=>i-500);

  // Sum gcd(n,840) across a complete period, 1..840.
  invoke('source-int-gcd',interpreter.create(`
    class Work {
      public int Run(int n) {
        int a = 840;
        while (n != 0) {
          int remainder = a % n;
          a = n;
          n = remainder;
        }
        return a;
      }
    }
  `),840,11700,i=>i+1);

  // Horner's rule stays within Int32. Check the batch using power sums.
  const sumTo999 = 999*1000/2;
  invoke('source-int-polynomial',interpreter.create(`
    class Work {
      public int Run(int n) => ((2 * n - 5) * n + 3) * n - 7;
    }
  `),1000,2*sumTo999*sumTo999 - 5*999*1000*1999/6 + 3*sumTo999 - 7000);

  invoke('arithmetic',interpreter.create(`
    class Work {
      public int Run(int seed) {
        int sum = seed;
        for (int i = 0; i < 1500; i++) sum += 3 * i + 1;
        return sum;
      }
    }
  `),32,32 * (3 * 1499 * 1500 / 2 + 1500) + 31 * 32 / 2);

  invoke('script-calls',interpreter.create(files,'Example.Work'),2,2 * (3 * 499 * 500 / 2 + 500),()=>500);

  invoke('source-helper-loop',interpreter.create(`
    class Work {
      int Step(int x, int scale) => scale * x + 1;
      public int Run(int n) {
        int sum = 0;
        for (int i = 0; i < n; i++) sum += Step(i, 3);
        return sum;
      }
    }
  `),32,32 * (3 * 99 * 100 / 2 + 100),()=>100);

  invoke('conversion-operators',interpreter.create(`
    class Reading {
      public int Value;
      public static implicit operator int(Reading r) => r.Value;
    }
    class Work {
      public int Run(int seed) {
        var r = new Reading();
        int sum = seed;
        for (int i = 0; i < 250; i++) {
          r.Value = i;
          int sample = r;
          sum += sample;
        }
        return sum;
      }
    }
  `,'Work'),2,2 * 249 * 250 / 2 + 1);

  let reading = 0;
  const gauge = {
    get Value() { return reading; },
    set Value(value) { reading = value; },
    Next(value) { return value + 1; }
  };
  invoke('host-access',new CSharpInterpreter({globals:{Gauge:gauge}}).create(`
    class Work {
      public int Run(int seed) {
        Gauge.Value = seed;
        for (int i = 0; i < 500; i++) Gauge.Value = Gauge.Next(Gauge.Value);
        return Gauge.Value;
      }
    }
  `),2,2 * 500 + 1);

  const queries = await interpreter.createAsync(linqSource,'Queries');
  for (const [name,operations,checksum,method] of linqBatches) {
    measure(name,operations,()=>queries.invoke(method),checksum,queries.dispose);
  }

  invoke('linq-range-count',await interpreter.createAsync(`
    using System.Linq;
    class Work {
      public int Run(int seed) => Enumerable.Range(seed,10000).Count();
    }
  `),10,100000);

  invoke('boxing',interpreter.create(`
    class Work {
      public int Run(int seed) {
        int sum = seed;
        object[] items = { 2, 2L, 2U, 2UL };
        for (int i = 0; i < 150; i++) {
          items[1] = (long)i;
          if (items is [int, long n, uint, ulong]) sum += (int)n;
        }
        return sum;
      }
    }
  `),2,2 * 149 * 150 / 2 + 1);

  invoke(values.generic ? 'generic-source-sum-100' : 'source-sum-100',interpreter.create(`
    class Work {
      public int Run(int n) {
        int total = 0;
        for (int i = 1; i <= n; i++) total += i;
        return total;
      }
    }
  `),100,100*5050,()=>100);
  const managed = resolve(directory,'src/managed/index.js');
  if (existsSync(managed)) {
    const {loadAssembly} = await import(pathToFileURL(managed).href);
    const bytes = readFileSync(new URL('../test/fixtures/ManagedFixture.dll',import.meta.url));
    const bind = a=>a.bind('Samples.Calculator','Sum',['int']);
    measure('managed-load-bind',50,()=>{
      const a = loadAssembly(bytes);
      try { return bind(a)(1); } finally { a.dispose(); }
    },50);
    const assembly = loadAssembly(bytes);
    const sum = bind(assembly);
    measure('managed-sum-100',100,()=>sum(100),100*5050,assembly.dispose);
  }
  return cases;
}

function batch(work,record) {
  const {run,operations,name,expected} = work;
  let checksum = 0;
  const start = performance.now();
  for (let i=0;i<operations;i++) checksum += run(i);
  const elapsed = performance.now()-start;
  assert.equal(checksum,expected,name+' checksum');
  if (record) work.samples.push(elapsed);
}

function median(samples) {
  const sorted = samples.slice().sort((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}

const current = await workloads(root);
const previous = baseline && await workloads(baseline);
try {
  for (const [name,work] of current) {
    const prior = previous?.get(name);
    for (let round=-warmups;round<rounds;round++) {
      if (prior && round%2===0) batch(prior,round>=0);
      batch(work,round>=0);
      if (prior && round%2!==0) batch(prior,round>=0);
    }
    const {samples:samplesMs,operations} = work;
    const medianMs = median(samplesMs);
    const before = prior && median(prior.samples);
    results.push({name,operations,checksum:work.expected,medianMs,usPerOperation:1000*medianMs/operations,
      baselineUs:prior && 1000*before/operations,speedup:prior && before/medianMs,
      samplesMs,baselineSamplesMs:prior?.samples});
  }
} finally {
  // Several workloads can share one initialized instance.
  const disposers = new Set();
  for (const work of current.values()) disposers.add(work.dispose);
  if (previous) for (const work of previous.values()) disposers.add(work.dispose);
  for (const dispose of disposers) dispose?.();
}

if (values.json) {
  console.log(JSON.stringify({root,baseline,node:process.version,warmups,rounds,results},null,2));
} else {
  console.log(`Node ${process.version} | ${root} | ${warmups} warm-ups, ${rounds} measured rounds`);
  console.table(results.map(({name,operations,medianMs,usPerOperation,baselineUs,speedup})=>({
    workload:name,operations,'median ms/batch':medianMs.toFixed(3),'median µs/op':usPerOperation.toFixed(3),
    ...(baseline && {'before µs/op':baselineUs?.toFixed(3),speedup:speedup?.toFixed(2)})
  })));
}
