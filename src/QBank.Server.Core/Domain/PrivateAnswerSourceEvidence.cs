using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>Opt-in P2 producer v2. New online private-paper items bind a downloaded revision to the actual owned
/// question and exact submitted semantic content. Legacy snapshot behavior is unchanged, and historical rows
/// are never rewritten or upgraded from missing evidence.</summary>
public static class PrivateAnswerSourceEvidence
{
    public const int Version=2;
    public static IReadOnlyList<string> SupportedQuestionTypes { get; }=Array.AsReadOnly(new[]{"subjective","single","multi","judge","truefalse"});
    private static PrivatePageException Conflict()=>new(409,"PRIVATE_SNAPSHOT_CONFLICT","下载题目、真实版本或私有纸卷会话已变动；未冻结原稿");
    private static bool EqualJson(string left,string right,string fallback)
    {
        try
        {
            using var l=JsonDocument.Parse(string.IsNullOrWhiteSpace(left)?fallback:left);
            using var r=JsonDocument.Parse(string.IsNullOrWhiteSpace(right)?fallback:right);
            return JsonElement.DeepEquals(l.RootElement,r.RootElement);
        }
        catch(JsonException){return false;}
    }
    private static bool Matches(Question q,JsonElement content)
    {
        if(content.ValueKind!=JsonValueKind.Object||!content.TryGetProperty("stem",out var stem)||stem.ValueKind!=JsonValueKind.String||
           !content.TryGetProperty("type",out var type)||type.ValueKind!=JsonValueKind.String||
           !content.TryGetProperty("score",out var score)||score.ValueKind!=JsonValueKind.Number||
           !content.TryGetProperty("options",out var options)||options.ValueKind!=JsonValueKind.Array)return false;
        var posted=new Question();
        ContentStore.FillQuestion(posted,content,0);
        return posted.Type==q.Type&&posted.Stem==q.Stem&&posted.Material==q.Material&&EqualJson(posted.OptionsJson,q.OptionsJson,"[]")&&
            posted.Answer==q.Answer&&posted.Analysis==q.Analysis&&posted.Subject==q.Subject&&posted.Knowledge==q.Knowledge&&
            double.IsFinite(posted.Score)&&Math.Abs(posted.Score-q.Score)<1e-9&&posted.Keywords==q.Keywords&&posted.OptionLayout==q.OptionLayout&&
            EqualJson(posted.ResponseJson,q.ResponseJson,"null")&&EqualJson(posted.GradingJson,q.GradingJson,"null")&&
            (!content.TryGetProperty("gid",out var gid)||gid.ValueKind==JsonValueKind.String&&gid.GetString()==q.Gid)&&
            (!content.TryGetProperty("paperGid",out var paper)||paper.ValueKind==JsonValueKind.String&&paper.GetString()==q.PaperGid);
    }

    public static bool IsAuthoritative(RecordItemRow item,RecordQuestionSnapshotRow? snapshot)
    {
        if(snapshot is null||item.SourceScopeKey!="private-paper"||item.RecordGid!=snapshot.RecordGid||item.QuestionGid!=snapshot.QuestionGid||
           item.Position!=snapshot.Position||snapshot.SourceQuestionRev<=0||snapshot.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||
           item.ContentFingerprint!=snapshot.ContentFingerprint||!PrivateAnswerPackage.ValidHash(item.ContentFingerprint))return false;
        try
        {
            using var doc=JsonDocument.Parse(snapshot.ContentJson);
            return Api.Text(doc.RootElement,"gid")==item.QuestionGid&&Api.Text(doc.RootElement,"paperGid")==item.SourcePaperGid&&
                Api.Int(doc.RootElement,"rev")==snapshot.SourceQuestionRev;
        }
        catch(JsonException){return false;}
    }
    public static object ItemDto(RecordItemRow i,RecordQuestionSnapshotRow? snapshot)=>new
    {
        i.RecordGid,i.QuestionGid,i.Position,i.SourcePaperGid,i.SourcePaperNameSnapshot,i.SourceSubjectSnapshot,i.SourceProfileSnapshot,
        i.SourcePaperKindSnapshot,i.SourceScopeKey,i.ContentFingerprint,i.Rev,i.UpdatedAt,
        privateSnapshotVersion=IsAuthoritative(i,snapshot)?Version:0,
        sourceQuestionRev=IsAuthoritative(i,snapshot)?snapshot!.SourceQuestionRev:0
    };
    public static async Task<string> FreezeAsync(QBankDbContext db,string owner,string recordGid,string questionGid,int position,
        JsonElement payload,RecordItemRow? existing,long now)
    {
        var record=await db.Records.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==recordGid)??throw Conflict();
        if(record.Status!=SessionContract.RecordStatusOngoing&&!(existing is not null&&record.Status==SessionContract.RecordStatusDone))throw Conflict();
        if(record.SessionMode!=SessionContract.SessionModePractice||record.Mode!="practice"||record.Scope!="paper"||record.SourceType!="paper"||
           record.SourceKey!="private-paper"||record.Preset!="paper_practice"||
           Api.Text(payload,"sourcePaperGid")!=record.PaperGid||Api.Text(payload,"sourceScopeKey")!="private-paper"||
           Api.Int(payload,"privateSnapshotVersion")!=Version||!payload.TryGetProperty("questionSnapshot",out var content)||
           content.ValueKind!=JsonValueKind.Object||position<0||!PrivateAnswerPages.AllowsImageReceipt(record)||
           await EssayAttemptClock.IsManagedAsync(db,owner,recordGid))throw Conflict();
        int rev=Api.Int(payload,"sourceQuestionRev",-1);
        if(rev<=0)throw Conflict();
        try
        {
            using var settings=JsonDocument.Parse(record.SettingsJson);
            using var selection=JsonDocument.Parse(record.SelectionJson);
            if(!settings.RootElement.TryGetProperty("timingEnabled",out var timing)||timing.ValueKind!=JsonValueKind.False||
               !selection.RootElement.TryGetProperty("questionGids",out var ids)||ids.ValueKind!=JsonValueKind.Array||
               position>=ids.GetArrayLength()||ids[position].ValueKind!=JsonValueKind.String||ids[position].GetString()!=questionGid||
               ids.EnumerateArray().Any(x=>x.ValueKind!=JsonValueKind.String)||
               ids.EnumerateArray().Select(x=>x.GetString()).Distinct(StringComparer.Ordinal).Count()!=ids.GetArrayLength()||
               record.ContentFingerprint!=record.PaperGid+":private-paper:"+string.Join(",",ids.EnumerateArray().Select(x=>x.GetString())))throw Conflict();
            PrivateAnswerPackage.CheckUniqueProperties(content);
        }
        catch(JsonException){throw Conflict();}
        catch(InvalidOperationException){throw Conflict();}
        var postedHash=PrivateAnswerPages.Fingerprint(Encoding.UTF8.GetBytes(content.GetRawText()));
        var claimed=Api.Text(payload,"contentFingerprint");
        var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==questionGid);
        if(existing is not null)
        {
            // An exact retry can acknowledge already-canonical frozen evidence even after a later paper edit.
            if(!IsAuthoritative(existing,snapshot)||existing.Position!=position||snapshot is null||snapshot.Position!=position||snapshot.SourceQuestionRev!=rev||
               snapshot.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||existing.ContentFingerprint!=snapshot.ContentFingerprint||
               snapshot.ContentFingerprint.Length!=64||(claimed!=postedHash&&claimed!=snapshot.ContentFingerprint))throw Conflict();
            using var doc=JsonDocument.Parse(snapshot.ContentJson);
            if(Api.Text(doc.RootElement,"gid")!=questionGid||Api.Text(doc.RootElement,"paperGid")!=record.PaperGid||Api.Int(doc.RootElement,"rev")!=rev)
                throw Conflict();
            var historical=new Question{Gid=questionGid,PaperGid=record.PaperGid,Rev=rev};
            ContentStore.FillQuestion(historical,doc.RootElement,0);
            if(!Matches(historical,content))throw Conflict();
            return snapshot.ContentFingerprint;
        }
        var paper=await ContentStore.LoadPaperAsync(db,owner,record.PaperGid)??throw Conflict();
        var q=await ContentStore.LoadQuestionAsync(db,owner,questionGid)??throw Conflict();
        if(paper.DeletedAt!=0||!paper.Published||!paper.AllowDownload||paper.Disabled!=0||q.PaperGid!=paper.Gid||
           q.DeletedAt!=0||q.Disabled!=0||q.Rev!=rev||!SupportedQuestionTypes.Contains(q.Type,StringComparer.Ordinal)||!double.IsFinite(q.Score)||q.Score<=0||!Matches(q,content))throw Conflict();
        var canonical=LessonScripts.QuestionFingerprint(q);
        if(claimed!=postedHash&&claimed!=canonical)throw Conflict();
        if(snapshot is not null)
        {
            if(snapshot.SourceQuestionRev!=rev||snapshot.Position!=position||snapshot.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||
               snapshot.ContentFingerprint!=canonical||snapshot.ContentJson!=JsonSerializer.Serialize(ContentStore.QuestionDto(q),JsonSerializerOptions.Web))
                throw Conflict();
        }
        else await RecordEvidence.FreezeQuestionAsync(db,recordGid,q,position,now);
        return canonical;
    }
}
