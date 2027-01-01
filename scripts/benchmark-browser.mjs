// Build each checkout in memory. An offline, empty Chromium page runs the
// same source and managed fixture for each build. Only invocation is timed.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'vite';
import {linqBatches,linqSource} from './benchmark-linq.mjs';
import {conditionBatches,conditionSource} from './benchmark-conditions.mjs';
import {numericBatches,numericSource} from './benchmark-numeric.mjs';

const {values} = parseArgs({options:{
  compare:{type:'string'},
  playwright:{type:'string'},
  rounds:{type:'string',default:'5'},
  json:{type:'boolean'},
  help:{type:'boolean',short:'h'}
}});
if (values.help) {
  console.log('Usage: node scripts/benchmark-browser.mjs [--compare checkout] [--playwright /path/to/index.mjs] [--rounds N] [--json]');
  console.log('Requires local Playwright and its Chromium browser. No server, downloads or build output.');
  process.exit(0);
}
const warmups = 3, rounds = Number(values.rounds);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 1000)
  throw new RangeError('--rounds must be an integer from 1 to 1000');
const root = fileURLToPath(new URL('../',import.meta.url));
const baseline = values.compare && resolve(values.compare);
const {chromium} = await import(values.playwright ? pathToFileURL(resolve(values.playwright)).href : 'playwright');
const fixture = await readFile(new URL('../test/fixtures/ManagedFixture.dll',import.meta.url));

async function bundle(directory) {
  const entry = 'virtual:benchmark';
  const {output} = await build({
    root:directory,configFile:false,envFile:false,publicDir:false,logLevel:'silent',
    plugins:[{
      name:'benchmark-entry',
      resolveId:id=>id===entry ? '\0'+entry : null,
      load:id=>id==='\0'+entry ? `
        export {CSharpInterpreter} from '/src/index.js';
        export {loadAssembly} from '/src/managed/index.js';
      ` : null
    }],
    build:{
      target:'es2022',write:false,minify:'oxc',modulePreload:false,reportCompressedSize:false,
      rolldownOptions:{
        input:entry,preserveEntrySignatures:'strict',
        output:{format:'iife',name:'Bench',codeSplitting:false}
      }
    }
  });
  assert.equal(output.length,1,'Expected a self-contained browser bundle');
  return output[0].code;
}

// Keep operation counts, arguments and checksums aligned with benchmark.mjs.
const workloads = [
  ['source-int-polynomial',1000,497337824000],
  ...conditionBatches,
  ...numericBatches,
  ['source-int-gcd',840,11700],
  ['source-field',1000,500500],
  ['source-property',1000,500500],
  ['source-helper-loop',32,32 * (3 * 99 * 100 / 2 + 100)],
  ['script-calls',2,2 * (3 * 499 * 500 / 2 + 500)],
  ['host-access',2,2 * 500 + 1],
  ...linqBatches,
  ['source-sum-100',100,505000],
  ['managed-sum-100',100,505000]
];

async function prepare(browser,code) {
  const page = await browser.newPage({offline:true,serviceWorkers:'block'});
  await page.addScriptTag({content:code});
  await page.evaluate(async ({fixture,linqSource,linqBatches,conditionSource,conditionBatches,numericSource,numericBatches})=>{
    const engine = new Bench.CSharpInterpreter();
    const numeric = await engine.createAsync(numericSource,'Numeric');
    const conditions = engine.create(conditionSource,'Conditions');
    const queries = await engine.createAsync(linqSource,'Queries');
    const field = engine.create('class Work { int Value; public int Run(int n) { Value=n+1; return Value; } }');
    const property = engine.create('class Work { int Value {get;set;} public int Run(int n) { Value=n+1; return Value; } }');
    const helper = engine.create(`
      class Work {
        int Step(int x, int scale) => scale * x + 1;
        public int Run(int n) {
          int sum = 0;
          for (int i = 0; i < n; i++) sum += Step(i, 3);
          return sum;
        }
      }`);
    const polynomial = engine.create(`
      class Work {
        public int Run(int n) => ((2 * n - 5) * n + 3) * n - 7;
      }`, 'Work');
    const gcd = engine.create(`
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
      }`, 'Work');
    const calls = engine.create([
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
    ],'Example.Work');
    let reading = 0;
    const gauge = {
      get Value() { return reading; },
      set Value(value) { reading = value; },
      Next(value) { return value + 1; }
    };
    const host = new Bench.CSharpInterpreter({globals:{Gauge:gauge}}).create(`
      class Work {
        public int Run(int seed) {
          Gauge.Value = seed;
          for (int i = 0; i < 500; i++) Gauge.Value = Gauge.Next(Gauge.Value);
          return Gauge.Value;
        }
      }`);
    const sum = engine.create(`
      class Work {
        public int Run(int n) {
          int total = 0;
          for (int i = 1; i <= n; i++) total += i;
          return total;
        }
      }`, 'Work');
    const assembly = Bench.loadAssembly(Uint8Array.from(fixture));
    const managed = assembly.bind('Samples.Calculator','Sum',['int']);
    const cases = {
      'source-field':i=>field.invoke('Run',i),
      'source-property':i=>property.invoke('Run',i),
      'source-helper-loop':()=>helper.invoke('Run',100),
      'source-int-polynomial':i=>polynomial.invoke('Run',i),
      'source-int-gcd':i=>gcd.invoke('Run',i+1),
      'script-calls':()=>calls.invoke('Run',500),
      'host-access':i=>host.invoke('Run',i),
      'source-sum-100':()=>sum.invoke('Run',100),
      'managed-sum-100':()=>managed(100)
    };
    for (const [name,,,method] of linqBatches) cases[name] = ()=>queries.invoke(method);
    for (const [name,,,method] of conditionBatches) cases[name] = i=>Number(conditions.invoke(method,i-500));
    for (const [name,,,method,args] of numericBatches) {
      cases[name] = args ? ()=>numeric.invoke(method,...args) : i=>numeric.invoke(method,i-499.5);
    }
    window.batch = ([name,count])=>{
      const run = cases[name];
      let checksum = 0;
      const start = performance.now();
      for (let i=0;i<count;i++) checksum += run(i);
      return {elapsed:performance.now()-start,checksum};
    };
  },{fixture:Array.from(fixture),linqSource,linqBatches,conditionSource,conditionBatches,numericSource,numericBatches});
  return page;
}

function median(samples) {
  const sorted = samples.toSorted((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}

const currentCode = await bundle(root);
const previousCode = baseline && await bundle(baseline);
const browser = await chromium.launch({headless:true});
const results = [], version = browser.version();
try {
  const current = await prepare(browser,currentCode);
  const previous = previousCode && await prepare(browser,previousCode);
  for (const [name,operations,checksum] of workloads) {
    const samplesMs = [], baselineSamplesMs = previous ? [] : undefined;
    for (let round=-warmups;round<rounds;round++) {
      const order = [[current,samplesMs]];
      if (previous) order.push([previous,baselineSamplesMs]);
      if (round%2===0) order.reverse();
      for (const [page,samples] of order) {
        const batch = await page.evaluate(args=>window.batch(args),[name,operations]);
        assert.equal(batch.checksum,checksum,name+' checksum');
        if (round>=0) samples.push(batch.elapsed);
      }
    }
    const medianMs = median(samplesMs);
    const before = previous && median(baselineSamplesMs);
    results.push({name,operations,checksum,medianMs,usPerOperation:1000*medianMs/operations,
      baselineUs:previous && 1000*before/operations,speedup:previous && before/medianMs,
      samplesMs,baselineSamplesMs});
  }
} finally {
  await browser.close();
}

if (values.json) {
  console.log(JSON.stringify({root,baseline,chromium:version,warmups,rounds,results},null,2));
} else {
  console.log(`Chromium ${version} | ${root} | ${warmups} warm-ups, ${rounds} measured rounds`);
  if (baseline) console.log('Baseline:',baseline);
  console.table(results.map(({name,operations,checksum,medianMs,usPerOperation,baselineUs,speedup})=>({
    name,operations,checksum,medianMs:medianMs.toFixed(3),usPerOperation:usPerOperation.toFixed(3),
    ...(baseline && {baselineUs:baselineUs.toFixed(3),speedup:speedup.toFixed(2)+'x'})
  })));
}
