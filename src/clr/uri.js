import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';

const UriKind = Object.freeze({RelativeOrAbsolute:0, Absolute:1, Relative:2});
const UriHostNameType = Object.freeze({Unknown:0, Basic:1, Dns:2, IPv4:3, IPv6:4});
const defaults = new Map([['http',80],['https',443],['ftp',21],['ws',80],['wss',443]]);
const absoluteMembers = ['AbsoluteUri','AbsolutePath','Host','HostNameType','Scheme','UserInfo',
  'IsDefaultPort','Port','Query','Fragment','PathAndQuery','Authority'];

function exception(Name,Message) {
  throw new Thrown({Name,Message});
}

function escapeDataString(text) {
  if (text == null) exception('ArgumentNullException','Expected a URI component');
  if (typeof text !== 'string') throw new TypeError('Expected a URI component');
  if (text.length > 1048576) throw new RangeError('String limit');
  const result = encodeURIComponent(text.toWellFormed()).replace(/[!'()*]/g,
    c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  if (result.length > 1048576) throw new RangeError('String limit');
  return result;
}

// Keep escaped delimiters such as %2F intact. Only unreserved characters
// may be decoded without changing the meaning of the path.
function canonical(text) {
  return text.replace(/%([\da-f]{2})?| /gi,(part,hex)=>{
    if (!hex) return part === ' ' ? '%20' : '%25';
    const character = String.fromCharCode(parseInt(hex,16));
    return /^[a-z0-9._~-]$/i.test(character) ? character : part;
  });
}

function hostType(host,hasAuthority) {
  if (!host) return hasAuthority ? UriHostNameType.Basic : UriHostNameType.Unknown;
  if (host.startsWith('[')) return UriHostNameType.IPv6;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) &&
      host.split('.').every(part=>Number(part)<=255 && String(Number(part))===part))
    return UriHostNameType.IPv4;
  return UriHostNameType.Dns;
}

function relative(OriginalString) {
  const result = {OriginalString, IsAbsoluteUri:false, ToString:()=>OriginalString};
  for (const key of absoluteMembers) {
    Object.defineProperty(result,key,{get() {
      exception('InvalidOperationException','This operation requires an absolute URI');
    }});
  }
  return Object.freeze(result);
}

// URL is used only as a syntax parser. No URL object, resolver, credentials
// store, filesystem operation or network capability is handed to the script.
function parse(OriginalString,kind) {
  if (![0,1,2].includes(kind)) exception('ArgumentException','Invalid UriKind');
  if (typeof OriginalString !== 'string' || OriginalString.length > 65519) return null;
  const text = OriginalString.trim();
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (!match) return kind === UriKind.Absolute ? null : relative(OriginalString);
  if (match[1].length === 1 || kind === UriKind.Relative) return null;
  const Scheme = match[1].toLowerCase();
  const hasAuthority = text.startsWith('//',match[0].length);
  if (defaults.has(Scheme) && (!hasAuthority || text[match[0].length+2] === '/')) return null;
  if (/[\u0000-\u001f]/.test(text)) return null;
  let url,Host;
  try {
    url = new URL(text);
    // Non-special schemes keep percent-encoded host text and its original case.
    Host = decodeURIComponent(url.hostname).toLowerCase();
  } catch (error) {
    if (error instanceof TypeError || error instanceof URIError) return null;
    throw error;
  }
  if (!Host.startsWith('[') && /[\s%/\\?#@:\[\]]/.test(Host)) return null;
  const fallback = defaults.get(Scheme) ?? -1;
  const Port = url.port ? Number(url.port) : fallback;
  const IsDefaultPort = Port === fallback;
  const Authority = Host + (IsDefaultPort ? '' : ':' + Port);
  const UserInfo = canonical(url.username + (url.password ? ':' + url.password : ''));
  const AbsolutePath = canonical(url.pathname || (hasAuthority ? '/' : ''));
  const Query = canonical(url.search), Fragment = canonical(url.hash);
  const PathAndQuery = AbsolutePath + Query;
  const prefix = hasAuthority ? '//' + (UserInfo ? UserInfo + '@' : '') + Authority : '';
  const AbsoluteUri = Scheme + ':' + prefix + PathAndQuery + Fragment;
  return Object.freeze({
    OriginalString, IsAbsoluteUri:true, AbsoluteUri, AbsolutePath, Host,
    HostNameType:hostType(Host,hasAuthority), Scheme, UserInfo, Port, IsDefaultPort,
    Authority, Query, Fragment, PathAndQuery,
    ToString:()=>AbsoluteUri.replace(/%20/g,' '),
  });
}

function isWellFormedUriString(text,kind) {
  if (typeof text !== 'string' || /[\s\\<>"\x60{}|^\u0000-\u001f]|%(?![\da-f]{2})/i.test(text)) return false;
  const value = parse(text,kind);
  return !!value && (value.IsAbsoluteUri || (!text.includes('#') && !/^[^/?#]*:/.test(text)));
}

export function uri({tag} = {}) {
  // TryCreate bypasses the constructor path. Tag either result so it can
  // participate in type tests and overload resolution after an out var.
  function create(text,kind) {
    const value = parse(text,kind);
    if (value) tag?.(value,'Uri','System.Uri');
    return value;
  }
  function TryCreate(text,kind,result) {
    if (!isReference(result) || result.modifier !== 'out') throw new TypeError('Expected an out argument');
    const value = create(text,kind);
    result.set(value);
    return value !== null;
  }
  const Uri = Object.freeze({EscapeDataString:escapeDataString,IsWellFormedUriString:isWellFormedUriString,TryCreate});
  return {
    globals:{Uri,UriKind,UriHostNameType},
    classes:{
      Uri(text,kind = UriKind.Absolute) {
        if (text == null) exception('ArgumentNullException','Expected a URI');
        return create(text,kind) ?? exception('UriFormatException','Invalid URI');
      },
      UriFormatException: (Message='Invalid URI')=>({Name:'UriFormatException',Message}),
    },
  };
}
