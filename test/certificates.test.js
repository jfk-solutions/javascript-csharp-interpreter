import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source=`
using System;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
class Demo {
  X509Certificate2 certificate;
  public string Load() {
    certificate = new X509Certificate2("sample", "test", X509KeyStorageFlags.Exportable);
    return $"{certificate.Subject}|{certificate.Issuer}|{certificate.Thumbprint}|{certificate.SerialNumber}";
  }
  public string Root() {
    using var root = X509Certificate.CreateFromCertFile("root");
    return root.GetFormat() + "/" + root.Subject;
  }
  public bool Matches() => certificate is X509Certificate && certificate is X509Certificate2;
  public byte[] Raw() => certificate.GetRawCertData();
  public byte[] Export() => certificate.Export(X509ContentType.Pfx);
  public byte[] Denied() => new X509Certificate2("sample").Export(X509ContentType.Pkcs12);
  public void Password() => certificate.Export(X509ContentType.Pfx,"test");
  public void Close() => certificate.Dispose();
  public void Fake(object path) => X509Certificate.CreateFromCertFile(path);
  public bool Missing() {
    try { var c=new X509Certificate2("unknown"); return false; }
    catch (CryptographicException) { return true; }
  }
  public string Flags() {
    SslPolicyErrors errors = SslPolicyErrors.RemoteCertificateNameMismatch | SslPolicyErrors.RemoteCertificateChainErrors;
    return $"{errors}/{errors.HasFlag(SslPolicyErrors.RemoteCertificateNameMismatch)}";
  }
}`;
async function create(t,virtualCertificate,settings={}) {
  const script=await new CSharpInterpreter({virtualCertificate,...settings}).createAsync(source,'Demo');
  t.after(()=>script.dispose());
  return script;
}
const fields={subject:'CN=Sample',issuer:'CN=Root',serialNumber:'01',thumbprint:'02'};

test('explicit virtual fixtures expose copied values and require separate export permission',async t=>{
  const certificate=Uint8Array.of(7,8),pfx=Uint8Array.of(9,10),requests=[];
  const script=await create(t,request=>{
    requests.push(request);
    if (request.path==='unknown') return null;
    return {...fields,certificate,pfx};
  });
  assert.equal(script.invoke('Load'),'CN=Sample|CN=Root|02|01');
  assert.ok(Object.isFrozen(requests[0]));
  assert.deepEqual(requests[0],{path:'sample',password:'test',keyStorageFlags:4});
  certificate.fill(0); pfx.fill(0);
  assert.equal(script.invoke('Matches'),true);
  assert.deepEqual(script.invoke('Raw'),[7,8]);
  script.invoke('Export').fill(0);
  assert.deepEqual(script.invoke('Export'),[9,10]);
  assert.throws(()=>script.invoke('Denied'),/explicitly supplied/);
  assert.throws(()=>script.invoke('Password'),/Password-protected/);
  assert.equal(script.invoke('Root'),'X509/CN=Sample');
  assert.equal(script.invoke('Missing'),true);
  script.invoke('Close');
  assert.throws(()=>script.invoke('Raw'),/disposed/);
});

test('flags work offline while certificate lookup requires an explicit provider',async t=>{
  const app=await create(t,undefined,{virtualFiles:[['sample','text']]});
  assert.equal(app.invoke('Flags'),'RemoteCertificateNameMismatch, RemoteCertificateChainErrors/True');
  assert.throws(()=>app.invoke('Load'),/requires virtualCertificate/);
  assert.throws(()=>app.invoke('Root'),/requires virtualCertificate/);
});

test('fixture boundaries reject implicit coercion, accessors and hidden host errors',async t=>{
  let touched=0;
  const app=await create(t,request=>{
    if (request.path==='unknown') throw new Error('host detail');
    return {...fields,get certificate(){touched++;}};
  });
  assert.throws(()=>app.invoke('Fake',{toString(){touched++;return 'root';}}),/bounded certificate text/);
  assert.throws(()=>app.invoke('Load'),/plain certificate/);
  assert.equal(touched,0);
  assert.equal(app.invoke('Missing'),true);
  const bytes=await create(t,()=>({...fields,certificate:new Uint8Array(100001)}));
  assert.throws(()=>bytes.invoke('Load'),/size limit/);
  const limited=await create(t,()=>({...fields,certificate:new Uint8Array(1000)}),{maxSteps:100});
  assert.throws(()=>limited.invoke('Load'),/step limit/i);
});
