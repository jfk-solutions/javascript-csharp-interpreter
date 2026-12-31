import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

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
