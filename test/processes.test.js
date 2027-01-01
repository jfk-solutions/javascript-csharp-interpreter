import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
using System;
using System.Diagnostics;
class Sample {
  public string Run() {
    var config = new ProcessStartInfo("report", "weekly") {
      RedirectStandardOutput = true, RedirectStandardError = true,
      CreateNoWindow = true, WorkingDirectory = "/data", UseShellExecute = false
    };
    using var p = Process.Start(config);
    string first = p.StandardOutput.ReadLine();
    string rest = p.StandardOutput.ReadToEnd().Trim();
    p.WaitForExit();
    return $"{first}|{rest}|{p.StandardError.ReadToEnd()}|{p.ExitCode}|{p.WaitForExit(0)}";
  }
  public bool Instance() {
    using var p = new Process();
    p.StartInfo.FileName = "view";
    p.StartInfo.UseShellExecute = true;
    return p.Start();
  }
  public bool Forbidden() {
    try { Process.Start("missing"); return false; }
    catch (PlatformNotSupportedException) { return true; }
  }
  public double Metrics() {
    using var p = Process.GetCurrentProcess();
    var start = p.TotalProcessorTime;
    return (p.TotalProcessorTime-start).TotalMilliseconds + p.WorkingSet64 / (1024.0*1024.0);
  }
  public string List() {
    var results = Process.GetProcesses();
    var total = TimeSpan.Zero;
    foreach (var item in results) total += item.TotalProcessorTime;
    return $"{results[0].ProcessName}|{results.Length}|{total.TotalMilliseconds}";
  }
  public void Fake(object fake) => Process.Start(fake);
  public void Closed() { var p = Process.Start("report"); p.Close(); _ = p.ExitCode; }
  public void Clash() => Process.Start(new ProcessStartInfo("bad"){RedirectStandardOutput=true, UseShellExecute=true});
  public void Output() => Process.Start("report").StandardOutput.ReadToEnd();
}`;

async function create(t,virtualProcesses) {
  const script=await new CSharpInterpreter({virtualProcesses}).createAsync(source,'Sample');
  t.after(()=>script.dispose());
  return script;
}

test('virtual starts use immutable scalar requests and separate stream cursors',async t=>{
  const requests=[];
  const script=await create(t,{start(request){
    requests.push(request);
    if (request.fileName==='view') return null;
    return {exitCode:3,stdout:'first\r\nsecond\n',stderr:'warning'};
  }});
  assert.equal(script.invoke('Run'),'first|second|warning|3|True');
  assert.ok(Object.isFrozen(requests[0]));
  assert.deepEqual(requests[0],{fileName:'report',arguments:'weekly',workingDirectory:'/data',
    verb:'',windowStyle:0,createNoWindow:true,useShellExecute:false,redirectStandardInput:false,
    redirectStandardOutput:true,redirectStandardError:true});
  assert.equal(script.invoke('Instance'),false);
  assert.equal(requests[1].useShellExecute,true);
  assert.throws(()=>script.invoke('Clash'),/conflicts/);
  assert.throws(()=>script.invoke('Fake',{FileName:'view'}),/local ProcessStartInfo/);
  assert.equal(requests.length,2);
  assert.throws(()=>script.invoke('Closed'),/No process/);
  assert.throws(()=>script.invoke('Output'),/not redirected/);
  assert.throws(()=>script.invoke('List'),/virtualProcesses.list/);
});

test('current process counters refresh and process lists use bounded snapshots',async t=>{
  let time=0;
  const script=await create(t,{
    current:()=>({id:42,processName:'app',workingSet64:2097152,totalProcessorMilliseconds:time+=7}),
    list:()=>[1,2].map(id=>({id,processName:'job'+id,totalProcessorMilliseconds:50*id}))
  });
  assert.equal(script.invoke('Metrics'),9);
  assert.equal(script.invoke('List'),'job1|2|150');
  assert.equal(script.invoke('Forbidden'),true);
});

test('absent providers deny each capability separately',async t=>{
  const script=await create(t);
  assert.equal(script.invoke('Forbidden'),true);
  assert.throws(()=>script.invoke('Metrics'),/virtualProcesses.current/);
  assert.throws(()=>script.invoke('List'),/virtualProcesses.list/);
});

test('virtual processes reject getters, oversized lists and missing exit codes',async t=>{
  let touched=false;
  const getter={get start(){ touched=true; }};
  assert.throws(()=>new CSharpInterpreter({virtualProcesses:getter}),/callback/);
  const script=await create(t,{start:()=>({exitCode:0,get stdout(){ touched=true; }}),list:()=>Array(4097)});
  assert.throws(()=>script.invoke('Run'),/accessors/);
  assert.throws(()=>script.invoke('List'),/4096/);
  assert.equal(touched,false);
  const other=await create(t,{start:()=>({stdout:'value'})});
  assert.throws(()=>other.invoke('Run'),/process number/);
});
