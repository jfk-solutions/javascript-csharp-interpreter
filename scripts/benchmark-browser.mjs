// Build each checkout in memory. An offline, empty Chromium page runs the
// same source and managed fixture for each build. Only invocation is timed.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'vite';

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
const fixture = await readFile(new URL('../test/fixtures/managed.b64',import.meta.url),'utf8');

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
  ['source-int-gcd',840,11700],
  ['source-sum-100',100,505000],
  ['managed-sum-100',100,505000]
];

async function prepare(browser,code) {
  const page = await browser.newPage({offline:true,serviceWorkers:'block'});
  await page.addScriptTag({content:code});
  await page.evaluate(base64=>{
    const engine = new Bench.CSharpInterpreter();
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
    const sum = engine.create(`
      class Work {
        public int Run(int n) {
          int total = 0;
          for (int i = 1; i <= n; i++) total += i;
          return total;
        }
      }`, 'Work');
    const assembly = Bench.loadAssembly(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)));
    const managed = assembly.bind('Samples.Calculator','Sum',['int']);
    const cases = {
      'source-int-polynomial':i=>polynomial.invoke('Run',i),
      'source-int-gcd':i=>gcd.invoke('Run',i+1),
      'source-sum-100':()=>sum.invoke('Run',100),
      'managed-sum-100':()=>managed(100)
    };
    window.batch = ([name,count])=>{
      const run = cases[name];
      let checksum = 0;
      const start = performance.now();
      for (let i=0;i<count;i++) checksum += run(i);
      return {elapsed:performance.now()-start,checksum};
    };
  },fixture);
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
