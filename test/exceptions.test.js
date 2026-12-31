import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const make = (members,options)=>new CSharpInterpreter(options).create('class Sample {'+members+'}');

test('exception diagnostics use script frames and retain the original throw site on rethrow', () => {
  const instance = make(`
    void Fail() => throw new InvalidProgramException("bad instruction");
    void Forward() { try { Fail(); } catch { throw; } }
    string Run() {
      try { Forward(); }
      catch (SystemException e) { return e.ToString(); }
      return "";
    }
    object BeforeThrow() => new InvalidCastException().StackTrace;
  `);
  assert.equal(instance.invoke('BeforeThrow'),null);
  const diagnostic=instance.invoke('Run');
  assert.match(diagnostic,/^System\.InvalidProgramException: bad instruction/);
  assert.match(diagnostic,/Fail\(\)[\s\S]*Forward\(\)[\s\S]*Run\(\)/);
  assert.doesNotMatch(diagnostic,/node:|\.js\b|file:|[\\/]/);
  assert.throws(()=>instance.invoke('Fail'),error=>{
    assert.match(error.stack,/bad instruction[\s\S]*Fail\(\)/);
    assert.doesNotMatch(error.stack,/node:|\.js\b|file:|[\\/]/);
    return true;
  });
});

test('caught exception metadata reports the concrete type and its immediate base', () => {
  const script=make(`
    string Name() {
      try { throw new MissingMethodException("missing"); }
      catch (Exception e) {
        return e.GetType().FullName + "/" + e.GetType().BaseType.Name;
      }
      return "";
    }`);
  assert.equal(script.invoke('Name'),'System.MissingMethodException/MissingMemberException');
});

test('wrapped CLR exceptions include their cause and retain typed catch behavior', () => {
  const script=make(`
    int Read() => int.Parse("bad");
    string Run() {
      try { Read(); }
      catch (FormatException e) {
        var error = new InvalidCastException("invalid reading", e);
        if (error.GetBaseException() == e && error.InnerException == e)
          return error.ToString();
      }
      return "";
    }
    string Missing() {
      try { throw new MissingMethodException("Driver", "Update"); }
      catch (MemberAccessException e) { return e.Message; }
    }
    string Unsupported() {
      try { throw new PlatformNotSupportedException("unsupported"); }
      catch (NotSupportedException e) { return e.Name; }
    }
  `);
  assert.match(script.invoke('Run'),/System\.InvalidCastException: invalid reading\s+---> System\.FormatException:[\s\S]*Read\(\)/);
  assert.match(script.invoke('Missing'),/Driver\.Update/);
  assert.equal(script.invoke('Unsupported'),'PlatformNotSupportedException');
});

test('Console.Error supports separate output and falls back to the configured sink', () => {
  const output=[],diagnostics=[];
  const source=`
    void Run() {
      Console.Out.Write("ok");
      Console.Error.Write("warning: ");
      Console.Error.WriteLine(new InvalidProgramException("invalid"));
    }`;
  make(source,{write:text=>output.push(text),writeError:text=>diagnostics.push(text)}).invoke('Run');
  assert.deepEqual(output,['ok']);
  assert.deepEqual(diagnostics,['warning: ','System.InvalidProgramException: invalid\n']);
  const all=[];
  make(source,{write:text=>all.push(text)}).invoke('Run');
  assert.deepEqual(all,[...output,...diagnostics]);
});

test('diagnostics never include host stack fields or frames from another engine', () => {
  const inner=make(`
    string Inner() {
      try { throw Foreign; }
      catch (Exception e) { return e.ToString(); }
    }`,{globals:{Foreign:new Error('sensitive host metadata')}});
  const outer=make('string Outer() => InvokeInner();',{globals:{InvokeInner:()=>inner.invoke('Inner')}});
  const text=outer.invoke('Outer');
  assert.match(text,/Inner\(\)/);
  assert.doesNotMatch(text,/Outer|sensitive|node:|\.js\b|file:|[\\/]/);
});

test('async diagnostic frames survive suspension without crossing concurrent invocations', async () => {
  const instance=await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class Sample {
      async Task<string> Trace() {
        await Task.Delay(1);
        try { throw new Exception("async"); }
        catch (Exception e) { return e.StackTrace; }
      }
      async Task<string> Left() => await Trace();
      async Task<string> Right() => await Trace();
    }`);
  const [left,right]=await Promise.all([instance.invoke('Left'),instance.invoke('Right')]);
  assert.match(left,/Trace\(\)[\s\S]*Left\(\)/);
  assert.doesNotMatch(left,/Right/);
  assert.match(right,/Trace\(\)[\s\S]*Right\(\)/);
  assert.doesNotMatch(right,/Left/);
});
