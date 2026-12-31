using System;
using System.Linq;

public class DtoQueries
{
    // The projected array type is observable even when no selector runs.
    public string Property()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows select row.Id).ToArray().GetType().Name;
    }

    public string Field()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows select row.Code).ToArray().GetType().Name;
    }

    public string PropertySelector()
    {
        QueryDtoRow[] rows = [];
        return rows.Select(row => row.Id).ToArray().GetType().Name;
    }

    public string FieldSelector()
    {
        QueryDtoRow[] rows = [];
        return rows.Select(row => row.Code).ToArray().GetType().Name;
    }

    public string NestedProperty()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows select row.Detail.Weight).ToArray().GetType().Name;
    }

    public string NestedField()
    {
        QueryDtoRow[] rows = [];
        return rows.Select(row => row.Detail.Label.Length).ToArray().GetType().Name;
    }

    public string Let()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows let detail = row.Detail let label = detail.Label
                select label.Trim()).ToArray().GetType().Name;
    }

    public string Join()
    {
        QueryDtoRow[] rows = [];
        QueryDtoDetail[] details = [];
        return (from row in rows join detail in details on row.Code equals detail.Code
                select detail.Weight).ToArray().GetType().Name;
    }

    public string JoinSelector()
    {
        QueryDtoRow[] rows = [];
        QueryDtoDetail[] details = [];
        return rows.Join(details, row => row.Code, detail => detail.Code,
                         (row, detail) => row.Id).ToArray().GetType().Name;
    }

    public string AnonymousProjection()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows select new { row.Id, row.Code } into pair
                select pair.Id).ToArray().GetType().Name;
    }

    public string AnonymousSelector()
    {
        QueryDtoRow[] rows = [];
        return rows.Select(row => new { Key = row.Code, Value = row.Id })
                   .Select(pair => pair.Key).ToArray().GetType().Name;
    }

    public string AnonymousChain()
    {
        QueryDtoRow[] rows = [];
        return (from row in rows let pair = new { Data = row.Detail }
                select pair.Data.Label).ToArray().GetType().Name;
    }

    public string NestedAnonymousSelector()
    {
        QueryDtoRow[] rows = [];
        return rows.Select(row => new { Pair = new { row.Detail.Weight } })
                   .Select(result => result.Pair.Weight).ToArray().GetType().Name;
    }

    public string FilteredGetter()
    {
        var item = new QueryDtoRow();
        QueryDtoRow[] rows = [item];
        var result = (from row in rows where row.Code < 0 select row.Score).ToArray();
        return result.GetType().Name + "/" + item.Reads;
    }

    public string EvaluatedGetter()
    {
        var item = new QueryDtoRow();
        QueryDtoRow[] rows = [item];
        var result = rows.Select(row => row.Score).ToArray();
        return result.GetType().Name + "/" + result[0] + "/" + item.Reads;
    }
}

public class QueryDtoRow
{
    public long Id { get; set; }
    public int Code = 1;
    public QueryDtoDetail Detail { get; set; } = new QueryDtoDetail();
    public int Reads;
    public uint Score { get { Reads++; return 3U; } }
}

public class QueryDtoDetail
{
    public int Code { get; set; }
    public double Weight { get; set; }
    public string Label = "demo";
}
