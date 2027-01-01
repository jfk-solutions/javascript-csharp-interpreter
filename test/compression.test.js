import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync,constants} from 'node:zlib';
import {CSharpInterpreter} from '../src/index.js';
import {inflate} from '../src/clr/compression/inflate.js';
import {writeZip,readZip} from '../src/clr/compression/zip-format.js';

// Produced with System.IO.Compression.ZipArchive and StreamWriter (UTF-8).
const fixture = ()=>Buffer.from('UEsDBBQAAAAIAI8+IV4gbf/wGgAAALgBAAAPAAAAbmVzdGVkL2ZpbGUudHh0SkksSbRSyEjNyclPGWVmDJlwAAAAAP//AwBQSwECFAAUAAAACACPPiFeIG3/8BoAAAC4AQAADwAAAAAAAAAAAAAAAAAAAAAAbmVzdGVkL2ZpbGUudHh0UEsFBgAAAAABAAEAPQAAAEcAAAAAAA==','base64');
const noop = ()=>{};

test('DEFLATE reads stored, fixed and dynamic blocks with bounded output',()=>{
  const text = Buffer.from('abcdefghij'.repeat(10000)+'tail');
  for (const options of [{level:0},{strategy:constants.Z_FIXED},{level:9}]) {
    const raw = deflateRawSync(text,options);
    assert.deepEqual(inflate(raw,text.length,noop),new Uint8Array(text));
    assert.throws(()=>inflate(raw,text.length-1,noop),SyntaxError);
    assert.throws(()=>inflate(raw.subarray(0,-1),text.length,noop),SyntaxError);
  }
});

test('ZIP update and extraction share virtual bytes, aliases and relative paths across namespaces',async t=>{
  const data = fixture();
  const engine = new CSharpInterpreter({virtualWritable:true,virtualWorkingDirectory:'/work',
    virtualPathAliases:{root:'/work'},virtualFiles:[['/work/a.zip',data],['/work/bin',new Uint8Array([0,255,1])]]});
  data.fill(0);
  const app = await engine.createAsync(`
    using System.IO.Compression;
    using System.IO;
    using System;
    class App {
      public string Run() {
        using (var z = ZipFile.Open("root/a.zip",ZipArchiveMode.Update)) {
          z.CreateEntryFromFile("bin","sub/ä.bin");
        }
        ZipFile.ExtractToDirectory("a.zip","out");
        using var r = ZipFile.OpenRead("a.zip");
        return r.GetEntry("sub/ä.bin").FullName + "/" + File.ReadAllText("out/nested/file.txt").Length
          + "/" + Convert.ToHexString(File.ReadAllBytes("out/sub/ä.bin"));
      }
      public string Create() {
        using (var z = ZipFile.Open("new.zip",ZipArchiveMode.Update))
          z.CreateEntryFromFile("bin","b");
        ZipFile.ExtractToDirectory("new.zip","out");
        return Convert.ToHexString(File.ReadAllBytes("out/b"));
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'sub/ä.bin/440/00FF01');
  assert.equal(app.invoke('Create'),'00FF01');
});

test('ZIP reading is isolated from writes without the virtual overlay',async t=>{
  const source = `using System.IO.Compression; class App {
    public long Size() { using var z = ZipFile.OpenRead("a.zip"); return z.GetEntry("nested/file.txt").Length; }
    public void Extract() => ZipFile.ExtractToDirectory("a.zip","out");
    public void Create() { using var z = ZipFile.Open("a.zip",ZipArchiveMode.Update); }
  }`;
  const app = await new CSharpInterpreter({virtualFiles:[['a.zip',fixture()]]}).createAsync(source);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Size'),440);
  for (const name of ['Create','Extract']) assert.throws(()=>app.invoke(name),/permissions/);
  const empty = await new CSharpInterpreter().createAsync(source);
  t.after(()=>empty.dispose());
  assert.throws(()=>empty.invoke('Size'),/permissions/);
});

test('ZIP validates entry paths, collisions and CRC before extracting',async t=>{
  const content = new Uint8Array([3]);
  const archive = name=>writeZip([{name:'ok',content},{name,content}],noop);
  const broken = archive('b');
  broken[32] ^= 1;
  assert.throws(()=>readZip(broken,noop),SyntaxError);
  const bad = ['../escape','folder/../../escape','/root','C:/drive','..\\escape','ok','ok/nested','a//b'].map(archive);
  const bomb = fixture();
  bomb.writeUInt32LE(1048577,22);
  bomb.writeUInt32LE(1048577,bomb.indexOf('PK\u0001\u0002')+24);
  const entries = [...bad,broken,bomb].map((data,n)=>['/'+n,data]);
  const app = await new CSharpInterpreter({virtualWritable:true,virtualFiles:entries}).createAsync(`
    using System.IO;
    using System.IO.Compression;
    class App {
      bool Try(string path) {
        try { ZipFile.ExtractToDirectory(path,"out"); return false; }
        catch (InvalidDataException) {}
        catch (IOException) {}
        return !Directory.Exists("out") && !File.Exists("escape");
      }
    }`);
  t.after(()=>app.dispose());
  for (const [path] of entries) assert.equal(app.invoke('Try',path),true,path);
});
