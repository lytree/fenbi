using System.Text.Json;
using QBank.Server.Domain;
using QBank.Server.Data.Entities;
using Xunit;

namespace QBank.Server.ContractTests;
public sealed class PoemInlineProjectionTests
{
    [Fact]
    public void ExplicitMaskedSourceRejectsDriftWithoutRewritingLegacy()
    {
        const string stem="[1]，明月松间照。\n[2]，但闻人语响。";
        string[] ids=["p1","p2"];
        var fingerprint=PoemInlineProjection.Fingerprint(stem,ids);
        var spec=JsonSerializer.Serialize(new {version=1,kind="blanks",expectedCount=2,blankIds=ids,poemInline=new {version=1,source="stem",fingerprint}});
        var q=new Question{Type="fill",Stem=stem,ResponseJson=spec,Score=2,Answer="甲||乙"};
        Assert.True(QuestionCompleteness.Evaluate(q).StructurallyValid);
        Assert.True(PoemInlineProjection.HasExplicitProperty(spec.Replace("poemInline","\\u0070oemInline")));
        q.Stem+="改";Assert.Contains(QuestionCompleteness.Evaluate(q).Issues,x=>x.Code=="INVALID_POEM_INLINE"&&x.Severity=="error");
        q.Stem=stem;q.Material="shared";Assert.False(QuestionCompleteness.Evaluate(q).StructurallyValid);
        q.Material="";q.ResponseJson=spec.Replace("p1","p2");Assert.False(QuestionCompleteness.Evaluate(q).StructurallyValid);
        q.ResponseJson="""{"version":1,"kind":"blanks","expectedCount":2,"blankIds":["b1","b2"]}""";
        Assert.True(QuestionCompleteness.Evaluate(q).StructurallyValid);
        Assert.False(PoemInlineProjection.HasExplicitProperty(q.ResponseJson));
        Assert.Equal("甲||乙",q.Answer);
    }
}
