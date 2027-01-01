import { Thrown,makeException } from '../runtime/errors.js';
import { createRectangularArray } from '../arrays.js';

const ns='System.Security.Cryptography.X509Certificates';
const X509ContentType=Object.freeze({
  Unknown:0,Cert:1,SerializedCert:2,Pfx:3,Pkcs12:3,SerializedStore:4,Pkcs7:5,Authenticode:6
});
const X509KeyStorageFlags=Object.freeze({
  DefaultKeySet:0,UserKeySet:1,MachineKeySet:2,Exportable:4,UserProtected:8,PersistKeySet:16,EphemeralKeySet:32
});
const lengthOf=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
function fail(name,message) {throw new Thrown(makeException(name,message));}
function unsupported(message) {fail('PlatformNotSupportedException',message);}
function field(object,key) {
  const prop=Object.getOwnPropertyDescriptor(object,key);
  if (!prop) return;
  if (!Object.hasOwn(prop,'value')) throw new TypeError('Expected plain certificate fixture data');
  return prop.value;
}
function text(value) {
  if (typeof value!=='string' || value.length>65536) throw new TypeError('Expected bounded certificate text');
  return value;
}

// Only host-supplied test data. No certificate parsing, signing or trust decisions.
export function certificates({virtualCertificate,registerEnum,registerTypes,tag,tick}) {
  const register=registerTypes(ns,['X509Certificate','X509Certificate2']);
  registerEnum(ns+'.X509ContentType',X509ContentType);
  registerEnum(ns+'.X509KeyStorageFlags',X509KeyStorageFlags,true);
  function copy(bytes,script=false) {
    if (bytes===undefined) return;
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected Uint8Array certificate fixture');
    const length=lengthOf.call(bytes);
    if (length>100000) throw new RangeError('Certificate fixture size limit');
    for (let i=0;i<length;i++) tick();
    const snapshot=new Uint8Array(bytes);
    return script ? createRectangularArray('byte',[length],snapshot) : snapshot;
  }
  function load(extended,path,password=null,keyStorageFlags=0) {
    if (!virtualCertificate) unsupported('Certificate loading requires virtualCertificate');
    if (!text(path) || path.includes('\0')) fail('ArgumentException','Invalid certificate identifier');
    if (password!==null) text(password);
    if (!Number.isInteger(keyStorageFlags) || keyStorageFlags<0 || keyStorageFlags>63 ||
        (keyStorageFlags & 48)===48) fail('ArgumentException','Invalid certificate storage flags');
    let fixture;
    try { fixture=virtualCertificate(Object.freeze({path,password,keyStorageFlags})); }
    catch { fail('CryptographicException','Certificate fixture unavailable'); }
    if (fixture===null) fail('CryptographicException','Certificate fixture unavailable');
    if (!fixture || typeof fixture!=='object' || fixture instanceof Promise)
      throw new TypeError('Expected a synchronous certificate fixture');
    const subject=text(field(fixture,'subject')),issuer=text(field(fixture,'issuer'));
    const serial=field(fixture,'serialNumber'),thumbprint=field(fixture,'thumbprint');
    if (serial!==undefined) text(serial);
    if (thumbprint!==undefined) text(thumbprint);
    let cert=copy(field(fixture,'certificate'));
    let pfx=extended && (keyStorageFlags & X509KeyStorageFlags.Exportable) ? copy(field(fixture,'pfx')) : undefined;
    let disposed=false;
    function check(){ if (disposed) fail('ObjectDisposedException','Certificate disposed'); }
    function read(value) {
      check();
      if (value===undefined) unsupported('Certificate fixture field was not supplied');
      return value;
    }
    function raw(){ return copy(read(cert),true); }
    function dispose(){ disposed=true;cert=undefined;pfx=undefined; }
    const value={
      get Subject(){check();return subject;},get Issuer(){check();return issuer;},
      GetFormat(){check();return 'X509';},
      GetRawCertData:raw,GetSerialNumberString:()=>read(serial),GetCertHashString:()=>read(thumbprint),
      Export(type,pass=null){
        check();
        if (pass!==null) unsupported('Password-protected export is unavailable');
        if (type===X509ContentType.Cert) return raw();
        if (type===X509ContentType.Pfx && pfx!==undefined) return copy(pfx,true);
        unsupported('Certificate export was not explicitly supplied');
      },
      Dispose:dispose,Reset:dispose
    };
    if (extended) Object.defineProperties(value,{
      RawData:{get:raw},SerialNumber:{get:()=>read(serial)},Thumbprint:{get:()=>read(thumbprint)}
    });
    const type=extended?'X509Certificate2':'X509Certificate';
    tag(value,'X509Certificate',ns+'.X509Certificate',...(extended?[type,ns+'.'+type]:[]),'IDisposable','System.IDisposable');
    register(value,ns+'.'+type);
    return Object.freeze(value);
  }
  const X509Certificate=Object.freeze({CreateFromCertFile:path=>load(false,path)});
  return {
    globals:{X509ContentType,X509KeyStorageFlags,X509Certificate},
    classes:{X509Certificate:(...args)=>load(false,...args),X509Certificate2:(...args)=>load(true,...args)},
    member(value,key) {
      if ((value===X509ContentType || value===X509KeyStorageFlags) && Object.hasOwn(value,key))
        return {type:ns+(value===X509ContentType?'.X509ContentType':'.X509KeyStorageFlags'),constant:true,get:()=>value[key]};
    }
  };
}
