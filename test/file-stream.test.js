import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.IO;
  class Probe {
    FileStream Open(string path) => new FileStream(path,FileMode.Open,FileAccess.Read);
    string Read(string path) {
      try {
        using var file = Open(path);
        using var input = new StreamReader(file);
        return file.Name + "=" + input.ReadToEnd();
      } catch (FileNotFoundException) { return "missing file"; }
        catch (DirectoryNotFoundException) { return "missing directory"; }
        catch (UnauthorizedAccessException) { return "denied"; }
        catch (ArgumentNullException) { return "null path"; }
        catch (ArgumentException) { return "invalid path"; }
    }
    bool Denied(string path,int mode,int access) {
      try { using var file = new FileStream(path,(FileMode)mode,(FileAccess)access); }
      catch (UnauthorizedAccessException) { return true; }
      return false;
    }
    bool Inspect(string path) {
      using var file = Open(path);
      if (!file.CanSeek || file.CanWrite || !file.CanRead || file.Length != 4) return false;
      file.Seek(-1,SeekOrigin.End);
      if (file.ReadByte() != 90 || file.ReadByte() != -1) return false;
      try { file.SetLength(0); }
      catch (NotSupportedException) { return file.Length == 4; }
      return false;
    }
  }`;

test('virtual FileStream resolves mounted UTF-8 data and exposes catchable path failures',async t=>{
  const instance = await new CSharpInterpreter({
    virtualFiles:[['/work/a','AäZ'],['/private'],['/empty/']],virtualWorkingDirectory:'/work'
  }).createAsync(source);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Read','./a'),'/work/a=AäZ');
  assert.equal(instance.invoke('Inspect','a'),true);
  assert.equal(instance.invoke('Read','missing'),'missing file');
  assert.equal(instance.invoke('Read','absent/a'),'missing directory');
  for (const path of ['../private','../empty','../../work/a','..\\..\\work\\a','/'])
    assert.equal(instance.invoke('Read',path),'denied');
  assert.equal(instance.invoke('Read',null),'null path');
  assert.equal(instance.invoke('Read',''),'invalid path');
  assert.equal(instance.invoke('Read','bad\0path'),'invalid path');
});

test('opening a virtual FileStream never creates, truncates or exposes mutable storage',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['a','safe']]}).createAsync(source);
  t.after(()=>instance.dispose());
  for (const mode of [1,2,4,5,6]) assert.equal(instance.invoke('Denied','absent',mode,1),true);
  for (const access of [2,3]) assert.equal(instance.invoke('Denied','a',3,access),true);
  assert.equal(instance.invoke('Read','absent'),'missing file');
  const handle = instance.invoke('Open','a');
  for (const key of ['GetBuffer','ToArray','SafeFileHandle','Handle']) assert.equal(Object.hasOwn(handle,key),false);
  assert.throws(()=>handle.Write([1],0,1),/writing/);
  assert.equal(instance.invoke('Read','a'),'/a=safe');
  instance.dispose();
  assert.equal(handle.CanRead,false);
});

test('FileStream is unavailable without an explicit virtual tree',async t=>{
  const instance = await new CSharpInterpreter().createAsync(source);
  t.after(()=>instance.dispose());
  assert.throws(()=>instance.invoke('Open','absent'),/Unavailable/);
});
