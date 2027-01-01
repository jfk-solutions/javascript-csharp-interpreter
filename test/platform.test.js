import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('virtual special folders are snapshots with aliases and no create capability',()=>{
  const source = `using System; class App {
    string Local() => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string Docs() => Environment.GetFolderPath(Environment.SpecialFolder.Personal,
      Environment.SpecialFolderOption.DoNotVerify);
    string Other() => Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    bool Create() {
      try { Environment.GetFolderPath(Environment.SpecialFolder.Desktop,Environment.SpecialFolderOption.Create); }
      catch (PlatformNotSupportedException) { return false; }
      return true;
    }
  }`;
  const specialFolders = Object.assign(Object.create({ProgramFiles:'hidden'}),{
    LocalApplicationData:'/virtual/local',MyDocuments:'/virtual/docs'
  });
  const engine = new CSharpInterpreter({environment:{specialFolders}});
  specialFolders.LocalApplicationData = 'changed';
  const script = engine.create(source);
  assert.equal(script.invoke('Local'),'/virtual/local');
  assert.equal(script.invoke('Docs'),'/virtual/docs');
  assert.equal(script.invoke('Other'),'');
  assert.equal(script.invoke('Create'),false);
  assert.throws(()=>new CSharpInterpreter().create(source).invoke('Local'),/GetFolderPath/);
  for (const invalid of [{get Desktop(){throw Error('getter called');}}, {constructor:'x'},
      {Personal:'a',MyDocuments:'b'}, {Desktop:'a\0b'}])
    assert.throws(()=>new CSharpInterpreter({environment:{specialFolders:invalid}}),/Invalid entry/);
});

test('percent references expand once within the captured virtual environment',()=>{
  const source = `using System; class App {
    string Expand(string text) => Environment.ExpandEnvironmentVariables(text);
  }`;
  const variables = {Root:'/data',Other:'%Root%',Empty:'',Dollar:'$&',Long:'x'.repeat(600000)};
  const app = new CSharpInterpreter({environment:{platform:'Win32NT',variables}}).create(source);
  variables.Root = 'changed';
  try {
    assert.equal(app.invoke('Expand','%root%/Fonts'),'/data/Fonts');
    assert.equal(app.invoke('Expand','%Root%%Other%%Empty%%Dollar%'),'/data%Root%$&');
    assert.equal(app.invoke('Expand','%unknown%Root%/%%'),'%unknown/data/%%');
    assert.equal(app.invoke('Expand','%PATH% %USERPROFILE%'),'%PATH% %USERPROFILE%');
    assert.throws(()=>app.invoke('Expand',null),/Missing text/);
    assert.throws(()=>app.invoke('Expand','%Long%%Long%'),/expansion limit/);
  } finally { app.dispose(); }
  const empty = new CSharpInterpreter().create(source);
  try { assert.equal(empty.invoke('Expand','%PATH%'),'%PATH%'); }
  finally { empty.dispose(); }
});

test('virtual process variables are opt-in snapshots and never inherit machine values',()=>{
  const source = `using System; class App {
    string Read(string key) => Environment.GetEnvironmentVariable(key);
    string Process(string key) => Environment.GetEnvironmentVariable(key, EnvironmentVariableTarget.Process);
    string Machine() => Environment.GetEnvironmentVariable("Mode", EnvironmentVariableTarget.Machine);
  }`;
  const variables = Object.assign(Object.create({Inherited:'no'}),{Mode:'initial',Empty:''});
  const engine = new CSharpInterpreter({environment:{platform:'Win32NT',variables}});
  variables.Mode = 'changed';
  const app = engine.create(source);
  assert.equal(app.invoke('Read','MODE'),'initial');
  assert.equal(app.invoke('Process','Mode'),'initial');
  assert.equal(app.invoke('Read','Empty'),'');
  assert.equal(app.invoke('Read','PATH'),null);
  assert.equal(app.invoke('Read','Inherited'),null);
  assert.equal(app.invoke('Machine'),null);
  app.dispose();
  const unix = new CSharpInterpreter({environment:{platform:'Unix',variables}}).create(source);
  assert.equal(unix.invoke('Read','MODE'),null);
  unix.dispose();
  const trap = {get Hidden(){throw Error('must not execute');}};
  assert.throws(()=>new CSharpInterpreter({environment:{variables:trap}}),/Invalid entry/);
});

const clockProbe = `
  class ClockProbe {
    int Cores() => Environment.ProcessorCount;
    int Ticks() => System.Environment.TickCount;
    long Uptime() => Environment.TickCount64;
    string Types() {
      var ticks = Environment.TickCount64;
      return $"{ticks.GetType().Name} {Environment.TickCount.GetType().Name} {Environment.ProcessorCount.GetType().Name}";
    }
    void SetCores() { Environment.ProcessorCount = 8; }
    void Reset() { Environment.TickCount64 = 0; }
  }`;

test('virtual processor and clock defaults are independent of host machine properties',()=>{
  const environment = Object.create({processorCount:99,tickCount64:()=>-1});
  const instance = new CSharpInterpreter({environment}).create(clockProbe);
  assert.equal(instance.invoke('Cores'),1);
  const start = instance.invoke('Uptime');
  assert.ok(Number.isSafeInteger(start) && start >= 0);
  assert.ok(instance.invoke('Uptime') >= start);
  assert.equal(instance.invoke('Types'),'Int64 Int32 Int32');
  assert.throws(()=>instance.invoke('SetCores'),/assignment|Read-only/);
  assert.throws(()=>instance.invoke('Reset'),/assignment|Read-only/);
});

test('virtual clock is sampled once per access and TickCount wraps the low signed 32 bits',()=>{
  let ms = 0, calls = 0;
  const environment = {processorCount:4,tickCount64:()=>{ calls++; return ms; }};
  const engine = new CSharpInterpreter({environment});
  environment.processorCount = 9;
  environment.tickCount64 = ()=>-1;
  const instance = engine.create(clockProbe);
  assert.equal(instance.invoke('Cores'),4);
  assert.equal(calls,0);
  for (const [time,uptime,low] of [
    [42.9,42,42], [2147483648,2147483648,-2147483648], [4294967296n,4294967296,0],
    [9007199254740993n,9007199254740993n,1], [9223372036854775807n,9223372036854775807n,-1]
  ]) {
    ms = time;
    const before = calls;
    assert.equal(instance.invoke('Ticks'),low);
    assert.equal(instance.invoke('Uptime'),uptime);
    assert.equal(calls,before+2);
  }
});

test('environment validates processor counts and rejects invalid virtual clock results without coercion',()=>{
  for (const processorCount of [0,-1,1.1,2147483648,'2',null])
    assert.throws(()=>new CSharpInterpreter({environment:{processorCount}}),/environment\.processorCount/);
  assert.throws(()=>new CSharpInterpreter({environment:{tickCount64:0}}),/environment\.tickCount64/);
  let ms;
  const instance = new CSharpInterpreter({environment:{tickCount64:()=>ms}}).create(clockProbe);
  for (ms of [-1,-1n,Infinity,NaN,Number.MAX_SAFE_INTEGER+1,9223372036854775808n,{valueOf:()=>0}])
    assert.throws(()=>instance.invoke('Ticks'),/environment\.tickCount64/);
});

const source = `
  using System.Runtime.InteropServices;
  class Probe {
    bool Linux() => RuntimeInformation.IsOSPlatform(OSPlatform.Linux);
    bool Windows() => RuntimeInformation.IsOSPlatform(OSPlatform.Windows);
    bool Mac() => RuntimeInformation.IsOSPlatform(OSPlatform.OSX);
    bool Custom(string name) => RuntimeInformation.IsOSPlatform(OSPlatform.Create(name));
    bool Invalid(object argument) => RuntimeInformation.IsOSPlatform(argument);
    string Name() => RuntimeInformation.OSDescription;
    string Arch() => RuntimeInformation.OSArchitecture.ToString();
    int Code() => (int)RuntimeInformation.OSArchitecture;
    bool Match() => RuntimeInformation.OSArchitecture == Architecture.Arm64 &&
      RuntimeInformation.ProcessArchitecture.Equals(Architecture.X64);
    string Process() => RuntimeInformation.ProcessArchitecture.ToString();
    string Framework() => RuntimeInformation.FrameworkDescription;
    string Runtime() => RuntimeInformation.RuntimeIdentifier;
    void Mutate() { RuntimeInformation.OSDescription = "changed"; }
  }`;

test('virtual platform values are captured per interpreter and remain read-only',async () => {
  const environment = {
    osPlatform:'Linux', osDescription:'Simulated system', osArchitecture:'Arm64',
    processArchitecture:'X64', frameworkDescription:'Simulation', runtimeIdentifier:'virtual-x64',
  };
  const engine = new CSharpInterpreter({environment});
  environment.osPlatform = 'Windows';
  environment.osArchitecture = 'X86';
  const instance = await engine.createAsync(source);
  assert.equal(instance.invoke('Linux'),true);
  assert.equal(instance.invoke('Windows'),false);
  assert.equal(instance.invoke('Mac'),false);
  assert.equal(instance.invoke('Name'),'Simulated system');
  assert.equal(instance.invoke('Arch'),'Arm64');
  assert.equal(instance.invoke('Process'),'X64');
  assert.equal(instance.invoke('Code'),3);
  assert.equal(instance.invoke('Match'),true);
  assert.equal(instance.invoke('Framework'),'Simulation');
  assert.equal(instance.invoke('Runtime'),'virtual-x64');
  assert.throws(()=>instance.invoke('Mutate'),/Read-only/);
  const other = await new CSharpInterpreter({environment}).createAsync(source);
  assert.equal(other.invoke('Windows'),true);
  assert.equal(other.invoke('Code'),0);
});

test('missing virtual properties never fall back to the host',async () => {
  const engine = new CSharpInterpreter({environment:Object.create({osPlatform:'Linux'})});
  const instance = await engine.createAsync(source);
  for (const [method,key] of Object.entries({
    Linux:'osPlatform',Name:'osDescription',Arch:'osArchitecture',Process:'processArchitecture',
    Framework:'frameworkDescription',Runtime:'runtimeIdentifier',
  })) assert.throws(()=>instance.invoke(method),new RegExp('environment\\.'+key));
  assert.throws(()=>new CSharpInterpreter({environment:{osArchitecture:'constructor'}}),/osArchitecture/);
  assert.throws(()=>new CSharpInterpreter({environment:{osPlatform:''}}),/osPlatform/);
});

test('custom platforms and explicit PlatformID mappings work without native APIs',async () => {
  const create = environment=>new CSharpInterpreter({environment}).createAsync(source);
  const simulated = await create({osPlatform:'Demo'});
  assert.equal(simulated.invoke('Custom','DEMO'),true);
  assert.equal(simulated.invoke('Custom','Other'),false);
  assert.throws(()=>simulated.invoke('Invalid',{ToString:()=> 'DEMO'}),/OSPlatform/);
  assert.equal((await create({platform:'MacOSX'})).invoke('Mac'),true);
  assert.equal((await create({platform:'Win32NT'})).invoke('Windows'),true);
  const ambiguous = await create({platform:'Unix'});
  assert.throws(()=>ambiguous.invoke('Linux'),/environment\.osPlatform/);
  const qualified = await new CSharpInterpreter({environment:{osPlatform:'FreeBSD'}}).createAsync(
    'class C { bool Run() => System.Runtime.InteropServices.RuntimeInformation.IsOSPlatform(' +
    'System.Runtime.InteropServices.OSPlatform.FreeBSD); }');
  assert.equal(qualified.invoke('Run'),true);
});
