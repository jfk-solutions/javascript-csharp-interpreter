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

const modes = `
  using System;
  using System.IO;
  class Probe {
    FileStream Read() => new FileStream("a",FileMode.Open,FileAccess.Read,FileShare.ReadWrite);
    FileStream Open() => new FileStream("a",FileMode.Open);
    FileStream Create() => new FileStream("a",FileMode.Create);
    FileStream CreateNew() => new FileStream("a",FileMode.CreateNew);
    FileStream Append() => new FileStream("a",FileMode.Append);
    FileStream Truncate() => new FileStream("a",FileMode.Truncate,FileAccess.Write);
    FileStreamOptions Options() => new FileStreamOptions {
      Access = FileAccess.ReadWrite, Mode = FileMode.OpenOrCreate, Share = FileShare.ReadWrite
    };
    void Write(string path) {
      using var writer = new StreamWriter(path,Options());
      writer.Write("ä");
    }
    void Reject(dynamic supplied) {
      using var writer = new StreamWriter("a",supplied);
      writer.Write("invalid");
    }
    string Contents(string path) => File.ReadAllText(path);
    bool Missing(string path) => !File.Exists(path);
    string Exercise() {
      using var original = Read();
      using (var file = Open()) {
        if (!file.CanRead || !file.CanWrite || file.ReadByte()!=65) return "access";
        file.WriteByte(67);
        file.Flush();
      }
      using (var file = Append()) {
        if (file.CanRead || !file.CanWrite || file.Position!=2) return "append";
        file.WriteByte(68);
      }
      using var reader = new StreamReader(original);
      return reader.ReadToEnd() + "/" + Contents("a");
    }
  }`;

test('virtual FileStream supports mounted sharing flags but short-form Open requires write access',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['a','AB']]}).createAsync(modes);
  t.after(()=>instance.dispose());
  const read = instance.invoke('Read');
  assert.equal(read.ReadByte(),65);
  assert.equal(read.CanWrite,false);
  for (const method of ['Open','Create','Append','Truncate'])
    assert.throws(()=>instance.invoke(method),e=>e.value?.Name==='UnauthorizedAccessException');
  assert.throws(()=>instance.invoke('Write','absent'));
  assert.equal(instance.invoke('Missing','absent'),true);
  assert.equal(instance.invoke('Contents','a'),'AB');
  const absent = await new CSharpInterpreter().createAsync(modes);
  t.after(()=>absent.dispose());
  assert.throws(()=>absent.invoke('Options'),/Unavailable/);
});

test('writable virtual FileStreams edit snapshots, support creation modes and restrict append handles',async t=>{
  const instance = await new CSharpInterpreter({virtualFiles:[['a','AB']],virtualWritable:true}).createAsync(modes);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Exercise'),'AB/ACD');
  assert.throws(()=>instance.invoke('CreateNew'),e=>e.value?.Name==='IOException');
  const append = instance.invoke('Append');
  assert.throws(()=>append.ReadByte(),/reading/);
  assert.throws(()=>append.Seek(-1,1),/append/);
  assert.throws(()=>append.SetLength(0),/append/);
  assert.throws(()=>{append.Position=0;},/append/);
  append.Dispose();
  const stale = instance.invoke('Open');
  stale.WriteByte(90);
  const created = instance.invoke('Create');
  assert.equal(created.Length,0);
  assert.equal(instance.invoke('Contents','a'),'');
  created.WriteByte(88);
  created.Dispose();
  assert.throws(()=>stale.Dispose(),/replaced/);
  assert.equal(instance.invoke('Contents','a'),'X');
  const truncated = instance.invoke('Truncate');
  assert.equal(truncated.CanRead,false);
  truncated.Dispose();
  assert.equal(instance.invoke('Contents','a'),'');
});

test('copying or moving identical bytes back never revives a stale virtual file writer',async t=>{
  const instance = await new CSharpInterpreter({virtualWritable:true,
    virtualFiles:[['a','safe'],['b',new Uint8Array([0,255,1])]]}).createAsync(`
      using System;
      using System.IO;
      class Probe {
        string Restore(string path,bool move) {
          var stale = new FileStream(path,FileMode.Open);
          stale.WriteByte(88);
          if (move) {
            File.Move(path,"backup");
            File.Move("backup",path);
          } else {
            File.Copy(path,"backup");
            File.Delete(path);
            File.Copy("backup",path);
            File.Delete("backup");
          }
          try { stale.Dispose(); }
          catch (IOException) { return Convert.ToHexString(File.ReadAllBytes(path)); }
          return "stale write accepted";
        }
      }`,'Probe');
  t.after(()=>instance.dispose());
  for (const move of [false,true]) {
    assert.equal(instance.invoke('Restore','a',move),'73616665');
    assert.equal(instance.invoke('Restore','b',move),'00FF01');
  }
});

test('StreamWriter uses local FileStreamOptions and OpenOrCreate overwrites bytes without truncating',async t=>{
  const engine = new CSharpInterpreter({virtualFiles:[['a','ABCD']],virtualWritable:true});
  const instance = await engine.createAsync(modes);
  const other = await engine.createAsync(modes);
  t.after(()=>instance.dispose());
  t.after(()=>other.dispose());
  instance.invoke('Write','a');
  instance.invoke('Write','new');
  assert.equal(instance.invoke('Contents','a'),'äCD');
  assert.equal(instance.invoke('Contents','new'),'ä');
  assert.equal(other.invoke('Contents','a'),'ABCD');
  const trap = {get Mode(){assert.fail('read untrusted file options');}};
  for (const options of [trap,other.invoke('Options')])
    assert.throws(()=>instance.invoke('Reject',options),e=>e.value?.Name==='ArgumentException');
  assert.equal(instance.invoke('Contents','a'),'äCD');
});
