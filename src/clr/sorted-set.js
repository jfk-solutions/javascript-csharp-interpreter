import {deferred, isSequence, iterate, method, read} from './sequence.js';
import {stringComparerKey} from './system/strings.js';
import {genericMethod} from '../runtime/host.js';
import {inferOutType, isReference} from '../runtime/references.js';
import {Thrown} from '../runtime/errors.js';

// Persistent AVL nodes let a comparator fail without leaving a partially
// edited set. Only paths to changed entries are rebuilt. Live views share
// the root and version, and can compute their own Count from subtree sizes.
const height = node => node?.height ?? 0;
const size = node => node?.size ?? 0;
function node(item,left,right) {
  return {item,left,right,height:1+Math.max(height(left),height(right)),size:1+size(left)+size(right)};
}
function left(tree) {
  const child = tree.right;
  return node(child.item,node(tree.item,tree.left,child.left),child.right);
}
function right(tree) {
  const child = tree.left;
  return node(child.item,child.left,node(tree.item,child.right,tree.right));
}
function balance(item,a,b) {
  if (height(a) > height(b)+1)
    return right(node(item,height(a.left)<height(a.right) ? left(a) : a,b));
  if (height(b) > height(a)+1)
    return left(node(item,a,height(b.right)<height(b.left) ? right(b) : b));
  return node(item,a,b);
}
function fail(Name,Message) { throw new Thrown({Name,Message}); }
const sets = new WeakMap(), defaultComparers = new WeakSet();

// Both sets count distinct matches under their own comparer. Stop early
// where possible, including when a lazy source has no finite end.
export function setRelations(count,input,lookup) {
  function relation(other,kind,proper=false) {
    const seen = new Set(), n = count();
    let extra = false;
    if (other == null) fail('ArgumentNullException','Missing sequence');
    if (!n && kind === 'subset' && !proper) return true;
    if (!n && kind === 'overlap') return false;
    for (const item of input(other)) {
      const match = lookup(item);
      if (match !== absent) {
        if (kind === 'overlap') return true;
        seen.add(match);
      } else {
        if (kind === 'equal' || kind === 'superset') return false;
        extra = true;
      }
      if (kind === 'subset' && seen.size === n && (!proper || extra)) return true;
      if (kind === 'superset' && proper && seen.size === n) return false;
    }
    if (kind === 'equal') return seen.size === n;
    return kind === 'superset' && (!proper || seen.size < n);
  }
  return {
    IsSubsetOf:other=>relation(other,'subset'),
    IsProperSubsetOf:other=>relation(other,'subset',true),
    IsSupersetOf:other=>relation(other,'superset'),
    IsProperSupersetOf:other=>relation(other,'superset',true),
    Overlaps:other=>relation(other,'overlap'),
    SetEquals:other=>relation(other,'equal'),
  };
}
export const absent = Symbol('absent');

export function sortedSets(runtime,compare,copyTo,contains,enumerators) {
  const {tick,copyValue = v => v,defaultValue = () => null} = runtime;
  const standard = Object.freeze({Compare:compare});
  defaultComparers.add(standard);
  const construct = genericMethod(([type],source,comparer) => {
    if (source != null && !isSequence(source)) {
      comparer = source;
      source = undefined;
    }
    let order;
    if (comparer == null || defaultComparers.has(comparer)) order = compare;
    else if (stringComparerKey(comparer)) order = comparer.Compare;
    else if (runtime.scriptType?.(comparer) && runtime.isType(comparer,'IComparer'))
      order = runtime.member(comparer,'Compare',{call:true}).get();
    else throw new TypeError('Unsupported sorted set comparer');
    const copy = value => copyValue(value,type);
    const missing = () => defaultValue(type);
    const store = {root:null,version:0};
    function verify(version) {
      if (version !== store.version) fail('InvalidOperationException','Set changed during enumeration');
    }
    function cmp(x,y) {
      tick();
      const version = store.version;
      const result = order(copy(x),copy(y));
      verify(version);
      if (!Number.isInteger(result)) throw new TypeError('Expected integer comparison');
      return result;
    }
    function edit(tree,item,insert) {
      if (!tree) return insert ? node(copy(item),null,null) : null;
      const delta = cmp(item,tree.item);
      if (delta < 0) return balance(tree.item,edit(tree.left,item,insert),tree.right);
      if (delta > 0) return balance(tree.item,tree.left,edit(tree.right,item,insert));
      if (insert) return tree;
      if (!tree.left || !tree.right) return tree.left ?? tree.right;
      let next = tree.right;
      while (next.left) { tick(); next = next.left; }
      return balance(next.item,tree.left,edit(tree.right,next.item,false));
    }
    // Number of entries below a bound, optionally including the bound.
    function rank(item,inclusive) {
      let count = 0;
      for (let tree=store.root;tree;) {
        const d = cmp(tree.item,item);
        if (d < 0 || !d && inclusive) {
          count += size(tree.left)+1;
          tree = tree.right;
        } else tree = tree.left;
      }
      return count;
    }
    function view(bounds) {
      const allowed = item => !bounds || cmp(item,bounds[0]) >= 0 && cmp(item,bounds[1]) <= 0;
      // .NET 11's bounded view updates its cached count on Count reads.
      // ExceptWith checks that cache before requesting an enumerator.
      let viewCount = 0;
      const count = () => bounds ? (viewCount = rank(bounds[1],true)-rank(bounds[0],false)) : size(store.root);
      function find(item) {
        if (!allowed(item)) return;
        for (let tree=store.root;tree;) {
          const delta = cmp(item,tree.item);
          if (!delta) return tree;
          tree = delta < 0 ? tree.left : tree.right;
        }
      }
      function change(item,insert) {
        if (!allowed(item)) {
          if (insert) fail('ArgumentOutOfRangeException','Item outside sorted set view');
          return false;
        }
        const previous = size(store.root);
        store.root = edit(store.root,item,insert);
        if (previous || insert) store.version++;
        return previous !== size(store.root);
      }
      const add = item => change(item,true), remove = item => change(item,false);
      function* walk(tree,reverse,version) {
        verify(version);
        if (!tree) return;
        tick();
        const low = bounds ? cmp(tree.item,bounds[0]) : 1;
        const high = bounds ? cmp(tree.item,bounds[1]) : -1;
        if (reverse ? high < 0 : low > 0) yield* walk(reverse ? tree.right : tree.left,reverse,version);
        if (low >= 0 && high <= 0) yield copy(tree.item);
        verify(version);
        if (reverse ? low > 0 : high < 0) yield* walk(reverse ? tree.left : tree.right,reverse,version);
      }
      const sequence = reverse => deferred(() => walk(store.root,reverse,store.version));
      const value = sequence(false);
      const snapshot = () => Array.from(iterate(value,tick));
      function clear() {
        if (bounds) {
          for (const item of snapshot()) remove(item);
          viewCount = 0;
        }
        else { store.root = null; store.version++; }
      }
      function extreme(reverse) {
        const result = walk(store.root,reverse,store.version).next();
        return result.done ? missing() : result.value;
      }
      const input = source => {
        if (source == null) fail('ArgumentNullException','Missing sequence');
        return iterate(source,tick);
      };
      // Deduplicate using this set's ordering rather than JS identity.
      function distinct(other) {
        let root = null;
        for (const item of input(other)) root = edit(root,item,true);
        return root;
      }
      const methods = {
        Add:add, Remove:remove, Clear:clear,
        Contains:contains(value,item => !!find(item)),
        TryGetValue(item,output) {
          if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
          const match = find(item);
          inferOutType(output,type);
          output.set(match ? copy(match.item) : missing(),type);
          return !!match;
        },
        RemoveWhere(predicate) {
          if (predicate == null) fail('ArgumentNullException','Missing predicate');
          const test = runtime.typedLambda?.(predicate,type) ?? predicate;
          let n = 0;
          for (const item of snapshot()) if (test(copy(item)) && remove(item)) n++;
          return n;
        },
        GetViewBetween(low,high) {
          if (cmp(low,high) > 0) fail('ArgumentException','Lower bound exceeds upper bound');
          if (!allowed(low) || !allowed(high)) fail('ArgumentOutOfRangeException','Invalid nested view bounds');
          return view([copy(low),copy(high)]);
        },
        GetEnumerator() {
          const iterator = value.GetEnumerator();
          enumerators.set(iterator,{type});
          return iterator;
        },
        Reverse:() => sequence(true),
        CopyTo(target,index=0,length=count()) {
          if (length > count()) fail('ArgumentOutOfRangeException','Invalid copy count');
          copyTo(value,target,index,length,type);
        },
        ...setRelations(count,input,item=>find(item) ?? absent),
        UnionWith(other) {
          if (other !== value) for (const item of Array.from(input(other))) add(item);
        },
        ExceptWith(other) {
          if (other == null) fail('ArgumentNullException','Missing sequence');
          if (!(bounds ? viewCount : size(store.root))) return;
          if (other === value) return clear();
          for (const item of Array.from(input(other))) remove(item);
        },
        IntersectWith(other) {
          if (other === value) return;
          const keep = new Set();
          for (const item of input(other)) {
            const match = find(item);
            if (match) keep.add(match.item);
          }
          const discarded = [];
          for (const item of iterate(value,tick)) if (!keep.has(find(item).item)) discarded.push(item);
          for (const item of discarded) remove(item);
        },
        SymmetricExceptWith(other) {
          if (other === value) return clear();
          const items = [];
          function collect(tree) {
            if (!tree) return;
            tick();
            collect(tree.left);
            items.push(tree.item);
            collect(tree.right);
          }
          collect(distinct(other));
          for (const item of items) if (!remove(item)) add(item);
        }
      };
      runtime.tag?.(value,'SortedSet<'+type+'>','SortedSet','ISet<'+type+'>','IEnumerable<'+type+'>');
      sets.set(value,{methods,count,extreme,type,comparer:comparer ?? standard});
      return value;
    }
    const result = view();
    if (source != null) for (const item of iterate(source,tick)) sets.get(result).methods.Add(item);
    return result;
  });
  function member(value,key,context) {
    const data = sets.get(value);
    if (!data) return;
    if (key === 'Count' && !context.call) return read(data.count());
    if ((key === 'Min' || key === 'Max') && !context.call)
      return {type:data.type,get:()=>data.extreme(key==='Max')};
    if (key === 'Comparer') return read(data.comparer);
    return method(data.methods,key);
  }
  return {construct,member};
}
