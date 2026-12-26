using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace QBank.Lecture;

public sealed record LessonStep(string StepId,string Type,string Title="",string Text="",string OptionKey="",
    bool ShowAnswer=false,bool ShowMaterial=false,bool IsKeyPoint=false,bool Hidden=false,string Script="");
public sealed record LessonResponse(JsonElement Script,string CurrentContentVersion,string[]? InvalidOptionRefs=null);
public sealed record LessonPlan(LessonStep[] Steps,string Notice,bool Saved);
public static partial class LessonPlayback
{
    private static readonly HashSet<string> Types=new(StringComparer.Ordinal)
        {"STEM","CONDITION","OPTION","ANSWER","ANALYSIS","KEY_POINT","FREE"};
    [GeneratedRegex("^[A-Za-z0-9_.-]{1,64}$")]
    private static partial Regex IdPattern();
    [GeneratedRegex("^[a-f0-9]{64}$")]
    private static partial Regex FingerprintPattern();
    public static bool ValidStepId(string? value)=>value is not null&&IdPattern().IsMatch(value);
    public static bool ValidFingerprint(string? value)=>value is not null&&FingerprintPattern().IsMatch(value);
    public static string StepDigest(LessonStep step)=>Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(step,Contract.Json)))[..20];
    public static LessonStep[] Defaults(Question q)
    {
        if(q.History is {Verified:false})return [];
        var result=new List<LessonStep>{new("stem","STEM","题目",q.Stem,ShowMaterial:true)};
        foreach(var choice in q.Choices())
        {
            // Real standard keys remain readable; unusual keys are hashed, never embedded as unvalidated scope keys.
            string id="option_"+choice.Key;
            if(!ValidStepId(id)||result.Any(x=>x.StepId==id))
                id="option_"+Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(choice.Key+":"+result.Count)))[..24];
            result.Add(new(id,"OPTION","选项 "+choice.Key,OptionKey:choice.Key));
        }
        if(!string.IsNullOrWhiteSpace(q.Answer))result.Add(new("answer","ANSWER","参考答案",q.Answer,ShowAnswer:true));
        if(!string.IsNullOrWhiteSpace(q.Analysis))result.Add(new("analysis","ANALYSIS","解析",q.Analysis,ShowAnswer:true));
        if(!string.IsNullOrWhiteSpace(q.Keywords))result.Add(new("keypoint","KEY_POINT","考点与关键词",q.Keywords,IsKeyPoint:true));
        return result.ToArray();
    }
    public static LessonPlan Resolve(Question q,string expectedFingerprint,LessonResponse? response)
    {
        if(q.History is not null)
            return new(Defaults(q),q.History.Verified?"历史快照默认逐步讲解（不读取现在的讲稿）":"快照未验证，不能播放讲稿",false);
        if(response is null)return new(Defaults(q),"讲稿读取失败，使用默认步骤",false);
        if(response.Script.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return new(Defaults(q),"未保存讲稿，使用默认步骤",false);
        try
        {
            var raw=response.Script;
            if(raw.ValueKind!=JsonValueKind.Object||Encoding.UTF8.GetByteCount(raw.GetRawText())>100*1024||
                !raw.TryGetProperty("version",out var version)||version.ValueKind!=JsonValueKind.Number||!version.TryGetInt32(out var v)||v!=1||
                !raw.TryGetProperty("contentVersion",out var content)||content.ValueKind!=JsonValueKind.String||
                !ValidFingerprint(expectedFingerprint)||content.GetString()!=expectedFingerprint||
                response.CurrentContentVersion!=expectedFingerprint||response.InvalidOptionRefs is {Length:>0}||
                !raw.TryGetProperty("questionId",out var qid)||
                (qid.ValueKind==JsonValueKind.String?qid.GetString()!=q.Gid:qid.ValueKind!=JsonValueKind.Number||!qid.TryGetInt64(out long n)||n<=0)||
                !raw.TryGetProperty("steps",out var stepNodes)||stepNodes.ValueKind!=JsonValueKind.Array||stepNodes.GetArrayLength() is <1 or >100)
                return new(Defaults(q),"已保存讲稿与当前题面版本不一致或格式无效，使用默认步骤",false);
            var steps=stepNodes.Deserialize<LessonStep[]>(Contract.Json);
            var choices=q.Choices().Select(c=>c.Key).ToHashSet(StringComparer.Ordinal);
            if(steps is null||steps.Any(s=>s is null||!ValidStepId(s.StepId)||!Types.Contains(s.Type)||
                s.Title is null||s.Text is null||s.Script is null||s.OptionKey is null||
                s.Type=="OPTION"&&(s.OptionKey.Length==0||!choices.Contains(s.OptionKey)))||
                steps.Select(s=>s.StepId).Distinct(StringComparer.Ordinal).Count()!=steps.Length||
                steps.Sum(s=>s.Title.Length+s.Text.Length+s.Script.Length)>20000)
                return new(Defaults(q),"讲稿步骤存在无效字段，使用默认步骤",false);
            var visible=steps.Where(s=>!s.Hidden).ToArray();
            return new(visible,visible.Length==0?"已保存讲稿没有可见步骤":"已保存讲稿",true);
        }
        catch(JsonException){return new(Defaults(q),"讲稿格式无法读取，使用默认步骤",false);}
        catch(InvalidOperationException){return new(Defaults(q),"讲稿格式无法读取，使用默认步骤",false);}
    }
}

public sealed record RecordList(RecordSummary[] Records,int Total);
public sealed record RecordSummary(string Gid,string PaperGid,string PaperName,string Name,string Status,long SubmittedAt,int Total,double Score,double FullScore)
{
    public bool Finalized => HistoryPlayback.Finalized(Status,SubmittedAt);
    public string Label => $"{(string.IsNullOrWhiteSpace(PaperName)?Name:PaperName)}  ·  {Total}题  ·  {Score:g}/{FullScore:g}分  ·  {DateLabel(SubmittedAt)}";
    private static string DateLabel(long ms){try{return ms>0?DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("yyyy-MM-dd HH:mm"):"时间未记录";}catch{return "时间无效";}}
}
public sealed record RecordDetail(string Gid,string PaperGid,string PaperName,string Name,string Status,long SubmittedAt,RecordAnswer[] Answers);
public sealed record RecordAnswer(string QuestionGid,int Position,string Type,string Stem,string Material,JsonElement Options,
    string Answer,string Analysis,string Knowledge,string Keywords,int SnapshotVersion,string SnapshotFingerprint,
    JsonElement ResponseJson,JsonElement GradingJson,string UserAnswer,double Earned,double Full,
    bool Correct,bool Partial,bool Pending,bool PendingReview,string ReviewStatus)
{
    public bool? SnapshotAvailable {get;init;}
    public string SnapshotContentDigest {get;init;}="";
}
public sealed record HistoryReview(string Fingerprint,bool Verified,string UserAnswer,double Earned,double Full,bool Correct,bool Partial,bool Pending,bool PendingReview,string ReviewStatus,bool ServerFrozenLegacy=false)
{
    public string ScoreText=>PendingReview||ReviewStatus=="pending"?"待人工批改":Pending?"待确认":$"{Earned:g} / {Full:g} 分";
}

/// <summary>Only display a frozen record question if its independent record fingerprint verifies against the actual returned content.
/// Old records with missing/corrupt snapshots retain the student's recorded response, but never display the endpoint's live-content fallback.</summary>
public static class HistoryPlayback
{
    public static bool Finalized(string? status,long submittedAt)=>
        status is not ("draft" or "in_progress" or "ongoing" or "paused" or "active") &&
        (submittedAt>0||status is "submitted" or "graded" or "completed" or "finished" or "closed");
    public static Question[] Questions(RecordDetail record,AnnotationContext context)
    {
        if(record.Gid!=context.RecordGid||!Finalized(record.Status,record.SubmittedAt)||
            (!string.IsNullOrEmpty(context.PaperGid)&&context.PaperGid!=record.PaperGid))
            throw new InvalidDataException("历史作答记录范围不一致或尚未提交");
        if(record.Answers is null||record.Answers.Length==0||record.Answers.Length>10000||
            record.Answers.Any(a=>a is null||string.IsNullOrWhiteSpace(a.QuestionGid))||
            record.Answers.Select(a=>a.QuestionGid).Distinct(StringComparer.Ordinal).Count()!=record.Answers.Length)
            throw new InvalidDataException("历史记录缺少有效作答清单");
        return record.Answers.OrderBy(a=>a.Position).Select(a=>
        {
            bool evidence=a.SnapshotAvailable!=false&&a.SnapshotVersion==1&&LessonPlayback.ValidFingerprint(a.SnapshotFingerprint)&&
                context.SnapshotFingerprints.TryGetValue(a.QuestionGid,out var stored)&&stored==a.SnapshotFingerprint;
            bool exact=evidence&&Verify(a);
            bool serverFrozen=evidence&&a.SnapshotAvailable==true&&LessonPlayback.ValidFingerprint(a.SnapshotContentDigest);
            bool verified=exact||serverFrozen;
            string renderFingerprint=exact?a.SnapshotFingerprint:serverFrozen?a.SnapshotContentDigest:"";
            var review=new HistoryReview(renderFingerprint,verified,a.UserAnswer??"",a.Earned,a.Full,a.Correct,a.Partial,a.Pending,a.PendingReview,a.ReviewStatus??"",serverFrozen&&!exact);
            return verified
                ? new Question(a.QuestionGid,record.PaperGid??"",a.Position,a.Type,a.Stem,a.Material,a.Options,a.Answer,a.Analysis,a.Knowledge,false){Keywords=a.Keywords??"",History=review}
                : new Question(a.QuestionGid,record.PaperGid??"",a.Position,"","历史题面快照缺失或校验失败。本页不会读取当前题库内容。","",JsonSerializer.SerializeToElement(Array.Empty<string>()),"","","",false){History=review};
        }).ToArray();
    }
    public static bool Verify(RecordAnswer a)
    {
        if(!LessonPlayback.ValidFingerprint(a.SnapshotFingerprint)||a.Options.ValueKind!=JsonValueKind.Array||
            a.Type is null||a.Stem is null||a.Material is null||a.Answer is null||a.Analysis is null||a.Keywords is null)return false;
        var prefix=new StringBuilder();
        prefix.Append("type=").Append(TypeName(a.Type)).Append('\n').Append("stem=").Append(a.Stem).Append('\n').Append("material=").Append(a.Material).Append('\n');
        int i=0;
        foreach(var option in a.Options.EnumerateArray())
        {
            // Freeze fingerprints must actually cover the displayed option texts, not fallback aliases.
            if(option.ValueKind!=JsonValueKind.Object||!option.TryGetProperty("text",out var text)||text.ValueKind!=JsonValueKind.String)return false;
            var key=option.TryGetProperty("key",out var k)&&k.ValueKind==JsonValueKind.String&&!string.IsNullOrEmpty(k.GetString())?k.GetString():((char)('A'+i)).ToString();
            prefix.Append("option=").Append(key).Append(':').Append(text.GetString()).Append('\n');i++;
        }
        prefix.Append("answer=").Append(a.Answer).Append('\n').Append("analysis=").Append(a.Analysis).Append('\n').Append("keywords=").Append(a.Keywords).Append('\n');
        foreach(var response in JsonCandidates(a.ResponseJson))
            foreach(var grading in JsonCandidates(a.GradingJson))
            {
                var raw=prefix.ToString()+"response="+response+"\ngrading="+grading+"\n";
                if(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(raw)))==a.SnapshotFingerprint)return true;
            }
        return false;
    }
    private static IEnumerable<string> JsonCandidates(JsonElement value)
    {
        if(value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)return ["","null"];
        var raw=value.GetRawText();
        var values=new HashSet<string>(StringComparer.Ordinal){raw,JsonSerializer.Serialize(value,Contract.Json)};
        if(value.ValueKind==JsonValueKind.String)values.Add(value.GetString()??"");
        return values;
    }
    private static string TypeName(string type)=>type.ToLowerInvariant() switch
    {
        "single"=>"SINGLE","multi"=>"MULTI","uncertain"=>"UNCERTAIN","judge" or "truefalse"=>"TRUE_FALSE",
        "fill"=>"FILL","subjective"=>"SUBJECTIVE","match"=>"MATCH","order"=>"ORDER",_=>type.ToUpperInvariant()
    };
}