using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QBank.Server.Domain;
using QBank.Server.Data.Entities;
using Xunit;
namespace QBank.Server.ContractTests;
public sealed class MaterialEvidenceTests
{
    [Fact]
    public void ExactSnapshotAndNonBlockingWarnings()
    {
        var material="前文。\n重复🙂。\n末段重复🙂。";
        int start=material.LastIndexOf("重复",StringComparison.Ordinal),end=material.Length;
        var grading=JsonSerializer.Serialize(new { mode="manual", materialEvidence=new {version=1,state="linked",
            materialSha256=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(material))).ToLowerInvariant(),
            start,end,quote=material[start..end]} });
        Assert.Null(MaterialEvidenceAnnotation.Warning(grading,material));
        Assert.Equal("MATERIAL_EVIDENCE_STALE", MaterialEvidenceAnnotation.Warning(grading,material+"新"));
        var q=new Question{Type="subjective",Stem="说明理由",Material=material+"新",Score=5,GradingJson=grading};
        var result=QuestionCompleteness.Evaluate(q);
        Assert.Contains(result.Issues,x=>x.Code=="MATERIAL_EVIDENCE_STALE"&&x.Severity=="warning");
        Assert.True(result.StructurallyValid);
        Assert.True(result.ContentComplete);
        q.GradingJson="""{"mode":"manual","materialEvidence":{"version":1,"state":"pending"}}""";
        Assert.Contains(QuestionCompleteness.Evaluate(q).Issues,x=>x.Code=="MATERIAL_EVIDENCE_PENDING"&&x.Severity=="warning");
    }
    [Fact]
    public void V2IndependentPendingAndInvalidEntries()
    {
        const string material="明文。";
        string hash=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(material))).ToLowerInvariant();
        var linked=new {id="valid",state="linked",materialSha256=hash,start=0,end=3,quote=material};
        string Build(params object[] refs)=>JsonSerializer.Serialize(new{materialEvidence=new{version=2,refs}});
        var pending=new{id="pending",state="pending"};
        Assert.Equal("MATERIAL_EVIDENCE_PENDING",MaterialEvidenceAnnotation.Warning(Build(linked,pending),material));
        Assert.False(MaterialEvidenceAnnotation.BlocksPublish(Build(linked,pending),material));
        Assert.True(MaterialEvidenceAnnotation.BlocksPublish(Build(linked,new{id="bad",state="stale",quote="旧文"}),material));
        Assert.True(MaterialEvidenceAnnotation.BlocksPublish(Build(linked,new{id="pending",state="pending",quote="禁止发布"}),material));
        Assert.True(MaterialEvidenceAnnotation.BlocksPublish(Build(linked,linked),material));
        Assert.True(MaterialEvidenceAnnotation.BlocksPublish(Build(linked,pending),material+"变化"));
    }
}
