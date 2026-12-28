using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Domain;

namespace QBank.Server.Grading;

public sealed record EssayGradingBinding(string ConfigHash,int ConfigRevision,string Kind,string[] MaterialGids,string[] MaterialTitles,string[]? AvailableMaterialGids=null,string[]? AvailableMaterialTitles=null);

/// <summary>S4 resolves only the private immutable S1 configuration bound by a submitted S2 attempt.</summary>
public static class EssayGradingPreparation
{
    public static async Task<AiGradingRequest?> BuildAsync(QBankDbContext db,string owner,string recordGid,string questionGid,
        string userAnswer,string reportMode,string[]? requestedMaterials,PrivateAnswerManifest? manifest,CancellationToken ct)
    {
        var attempt=await db.EssayAttempts.AsNoTracking().SingleOrDefaultAsync(a=>a.AccountId==owner&&a.RecordGid==recordGid,ct);
        if(attempt is null||attempt.State!=EssayAttemptSubmission.Submitted)return null;
        if(!await db.Records.AsNoTracking().AnyAsync(r=>r.AccountId==owner&&r.Gid==recordGid&&r.Status=="done"&&r.ContentFingerprint==attempt.ConfigHash,ct))return null;
        var saved=await db.EssayConfigurationVersions.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner&&x.PaperGid==attempt.PaperGid&&x.Revision==attempt.ConfigRevision,ct);
        var snap=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==questionGid,ct);
        if(saved is null||snap is null||saved.SnapshotHash!=attempt.ConfigHash||ContentVersioning.Sha256(saved.SnapshotJson)!=saved.SnapshotHash)return null;
        try
        {
            using var doc=JsonDocument.Parse(saved.SnapshotJson);
            var spec=doc.RootElement.GetProperty("configuration").Deserialize<EssayTrainingContract.Paper>(JsonSerializerOptions.Web);
            if(spec is null||spec.Gid!=attempt.PaperGid||spec.Revision!=saved.PaperContentRev||EssayTrainingContract.Validate(spec).Count!=0)return null;
            var question=spec.Questions.SingleOrDefault(q=>q.Gid==questionGid);
            if(question is null||question.Revision!=snap.SourceQuestionRev)return null;
            using var questionDoc=JsonDocument.Parse(snap.ContentJson);
            if(Api.Text(questionDoc.RootElement,"type")!="subjective"||Math.Abs(Api.Number(questionDoc.RootElement,"score")*100-question.FullCentipoints)>0.000001)return null;
            if(!await db.RecordItems.AsNoTracking().AnyAsync(i=>i.RecordGid==recordGid&&i.QuestionGid==questionGid&&
                i.Position==snap.Position&&i.ContentFingerprint==snap.ContentFingerprint,ct))return null;
            if(!doc.RootElement.TryGetProperty("questions",out var source)||source.ValueKind!=JsonValueKind.Array)return null;
            var matches=source.EnumerateArray().Where(q=>q.ValueKind==JsonValueKind.Object&&Api.Text(q,"gid")==questionGid).ToArray();
            if(matches.Length!=1||Api.Int(matches[0],"rev")!=question.Revision||
                Api.Text(matches[0],"stem")!=Api.Text(questionDoc.RootElement,"stem")||
                Math.Abs(Api.Number(matches[0],"score")*100-question.FullCentipoints)>0.000001)return null;
            string stem=Api.Text(questionDoc.RootElement,"stem");
            if(string.IsNullOrWhiteSpace(stem))return null;
            var gids=requestedMaterials??EssayTrainingContract.DefaultGradeMaterials(spec,question);
            if(gids.Length<1||gids.Length>spec.Materials.Length||gids.Distinct(StringComparer.Ordinal).Count()!=gids.Length)return null;
            var byId=spec.Materials.ToDictionary(m=>m.Gid,StringComparer.Ordinal);
            if(gids.Any(g=>!byId.ContainsKey(g)||byId[g].Paragraphs is not {Length:>0}))return null;
            var ordered=gids.Select(g=>byId[g]).ToArray();
            var binding=new EssayGradingBinding(saved.SnapshotHash,saved.Revision,question.Kind,gids,ordered.Select(m=>m.Title).ToArray(),spec.Materials.Select(m=>m.Gid).ToArray(),spec.Materials.Select(m=>m.Title).ToArray());
            // Keep paragraph IDs and input order. No live paper content or mutable rubric is used.
            var material=JsonSerializer.Serialize(ordered,JsonSerializerOptions.Web);
            var rubric=JsonSerializer.Serialize(question.Rubric??[],JsonSerializerOptions.Web);
            var reference=string.Join("\n",question.ReferenceAnswers??[]);
            var responseRules=JsonSerializer.Serialize(new{question.Kind,question.MinWords,question.MaxWords},JsonSerializerOptions.Web);
            return new AiGradingRequest("subjective",stem,reference,"",rubric,userAnswer,question.FullCentipoints/100d,
                "",responseRules,material,reportMode,manifest,EssayBinding:binding);
        }
        catch(Exception e)when(e is JsonException or KeyNotFoundException or InvalidOperationException){return null;}
    }
}
