import {read} from './sequence.js';
import {typeArguments} from '../runtime/types.js';
import {canonical} from '../runtime/generics.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {markBox} from '../runtime/boxing.js';

const arrayType = Symbol.for('csharp.arrayType');
const maxLength = 100000;
const maxCached = 256;

function positive(value,param,min=1) {
  if (!Number.isInteger(value) || value<min || value>0x7fffffff)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid array pool argument',null,param));
}

function bucket(length) {
  if (!length) return 0;
  let capacity = 16;
  while (capacity<length) capacity *= 2;
  return Math.min(capacity,maxLength);
}

// Each library instance owns both its closed Shared pools and its leases.
// A compatible array tag alone does not grant permission to retain a buffer.
export function buffers({tick,defaultValue,tag,extraLevels}) {
  const ArrayPool = Object.freeze(Object.create(null));
  const shared = new Map(), pools = new WeakMap(), leases = new WeakMap();
  const cached = new Map();
  let slots = 0, count = 0;

  function create(type,...args) {
    if (args.length!==0 && args.length!==2) throw new TypeError('Expected zero or two ArrayPool.Create arguments');
    const [length,limit] = args.length ? args : [maxLength,50];
    positive(length,'maxArrayLength');
    positive(limit,'maxArraysPerBucket');
    const pool = Object.freeze(Object.create(null));
    pools.set(pool,{type,capacity:bucket(length),limit});
    tag(pool,'ArrayPool<'+type+'>','ArrayPool');
    return pool;
  }

  function rent(pool,minimumLength) {
    positive(minimumLength,'minimumLength',0);
    if (minimumLength>maxLength) throw new RangeError('Array pool length limit exceeded');
    const {type,capacity} = pools.get(pool);
    const length = minimumLength>capacity ? minimumLength : bucket(minimumLength);
    const buckets = cached.get(pool);
    const list = buckets?.get(length);
    let array;
    if (list?.length) {
      array = list.pop();
      if (!list.length) buckets.delete(length);
      if (!buckets.size) cached.delete(pool);
      slots -= length;
      count--;
    } else {
      array = new Array(length);
      for (let i=0;i<length;i++) {
        tick();
        array[i] = defaultValue(type);
      }
      Object.defineProperty(array,arrayType,{value:type+'[]'});
      Object.defineProperty(array,'length',{writable:false});
      Object.seal(array);
    }
    leases.set(array,pool);
    return array;
  }

  function release(pool,array,clearArray=false) {
    if (array==null) throw new Thrown(makeException('ArgumentNullException','Missing buffer',null,'array'));
    if (leases.get(array)!==pool)
      throw new Thrown(makeException('ArgumentException','Buffer was not rented from this pool',null,'array'));
    if (typeof clearArray!=='boolean') throw new TypeError('Expected a Boolean clearArray');
    const {type,capacity,limit} = pools.get(pool);
    const length = array.length;
    if (clearArray) {
      for (let i=0;i<length;i++) {
        tick();
        array[i] = defaultValue(type);
        markBox(array,i);
      }
    }
    leases.delete(array);
    if (!length || length>capacity || count>=maxCached || slots+length>maxLength) return;
    let buckets = cached.get(pool);
    if (!buckets) cached.set(pool,buckets=new Map());
    let list = buckets.get(length);
    if (!list) buckets.set(length,list=[]);
    if (list.length>=limit) return;
    list.push(array);
    count++;
    slots += length;
  }

  function operation(name,result,fn,parameters) {
    extraLevels?.set(fn,[{methods:[{name,result,parameters}]}]);
    return {result,...read(fn)};
  }

  function member(value,key,options) {
    if (value===ArrayPool && (key==='Shared' || key==='Create')) {
      const args = typeArguments(options.receiverType ?? '');
      if (args.length!==1 || !args[0] || args[0].length>1024)
        throw new TypeError('Expected ArrayPool<T> element type');
      const type = canonical(args[0]);
      const name = 'ArrayPool<'+type+'>';
      if (key==='Create') return operation(key,name,(...args)=>create(type,...args),[
        {name:'maxArrayLength',type:'int'}, {name:'maxArraysPerBucket',type:'int'}
      ]);
      if (!shared.has(type)) {
        if (shared.size>=maxCached) throw new RangeError('Shared array pool limit exceeded');
        shared.set(type,create(type));
      }
      return {type:name,...read(shared.get(type))};
    }
    const pool = pools.get(value);
    if (!pool) return;
    if (key==='Rent') return {result:pool.type+'[]',...read(length=>rent(value,length))};
    if (key==='Return') return operation(key,'void',(array,clear)=>release(value,array,clear),[
      {name:'array',type:pool.type+'[]'}, {name:'clearArray',type:'bool'}
    ]);
  }
  return {globals:{ArrayPool},member,dispose(){shared.clear();cached.clear();}};
}
