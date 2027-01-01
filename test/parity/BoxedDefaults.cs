using System;
using System.Linq;

public class BoxedDefaults
{
    private object[] empty = Array.Empty<object>();
    private object[] one = new object[] { 5 };
    private object fallback = 9U;

    public string FirstMissing() => empty.FirstOrDefault(2L).GetType().Name;
    public string LastMissing() => Enumerable.LastOrDefault(empty, 'a').GetType().Name;
    public string SingleFiltered() => one.SingleOrDefault(x => false, fallback).GetType().Name;
    public string InjectedDefault() => empty.DefaultIfEmpty(3.0).First().GetType().Name;

    public string FirstPresent() => one.FirstOrDefault(3L).GetType().Name;
    public string LastPresent() => one.LastOrDefault(x => true, 4L).GetType().Name;
    public string SinglePresent() => one.SingleOrDefault(2L).GetType().Name;
    public string RetainedElement() => Enumerable.DefaultIfEmpty(one, 3.0).First().GetType().Name;
}
