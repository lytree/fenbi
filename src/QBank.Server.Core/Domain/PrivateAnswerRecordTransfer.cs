using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using QBank.Server.Data.Entities;
using QBank.Server.Grading;

namespace QBank.Server.Domain;

public sealed record PrivateRecordManualEvidence(string ActorAccountId,int AnswerRev,string Source,string Reason,string GradingVersion,string AfterJson,long CreatedAt);
public sealed record PrivateRecordAutoEvidence(string ActorAccountId,int AnswerRev,string Source,string Reason,string GradingVersion,string AfterJson,long CreatedAt);
public sealed record PrivateRecordTransferQuestion(RecordItemRow Item,RecordQuestionSnapshotRow Snapshot,RecordAnswerRow Answer,
    PrivateAnswerManifest? Frozen,PrivateRecordManualEvidence? ManualEvidence,
    [property:JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] PrivateRecordAutoEvidence? AutoEvidence=null);
public sealed record PrivateRecordTransferBundle(RecordRow Record,string PaperFingerprint,IReadOnlyList<PrivateRecordTransferQuestion> Questions);
public sealed record PrivateRecordTransferAttestation(int SchemaVersion,string ArchiveType,string SourceCenterId,string TargetCenterId,
    string TargetAccountId,string SigningKeyFingerprint,long SignedAt,PrivateRecordTransferBundle Bundle);
public sealed record PrivateRecordTransferPage(string QuestionGid,int Order,string ContentType,long ByteLength,string Sha256,long ReceivedAt);
public sealed record PrivateRecordTransferQuestionPreview(string QuestionGid,string QuestionType,int PageCount);
public sealed record PrivateRecordTransferPreview(string PackageSha256,string CommitmentFingerprint,string SourceCenterId,string SourceAccountId,
    string TargetCenterId,string TargetAccountId,string SigningKeyFingerprint,string RecordGid,string PaperGid,int QuestionCount,int PageCount,
    long TotalBytes,double Score,double FullScore,int PendingReviewCount,bool AlreadyImported,IReadOnlyList<PrivateRecordTransferPage> Pages,
    string? PreviewToken=null,long PreviewExpiresAt=0,
    [property:JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<PrivateRecordTransferQuestionPreview>? Questions=null);

/// <summary>Strict first slice: full ordinary, untimed, text-only paper, all subjective original pages complete.
/// The target must already have the exact paper and questions. No grading jobs/events/revisions are replayed.</summary>
public static class PrivateAnswerRecordTransfer
{
    public const string ArchiveType="fenbi-private-record-transfer";
    public const int SchemaVersion=3;
    public const int MixedSchemaVersion=4;
    public const string MixedArchiveType="fenbi-private-mixed-record-transfer";
    public const string AndroidAuthoritativeGate="Training:EnablePrivateAndroidAuthoritativeRecordTransfers";
    public static bool AndroidAuthoritativeEnabled(IConfiguration config)=>
        bool.TryParse(config[AndroidAuthoritativeGate],out var enabled)&&enabled;
    public static string ArchiveTypeFor(int version)=>version==MixedSchemaVersion?MixedArchiveType:ArchiveType;
    private static bool ObjectiveType(string? type)=>type is "single" or "multi" or "judge" or "truefalse";
    private static PrivateRecordTransferQuestion[] PrivateQuestions(PrivateRecordTransferBundle b)=>b.Questions.Where(q=>q.Frozen is not null).ToArray();
    private static IEnumerable<PrivateAnswerPageMetadata> PageMetadata(PrivateRecordTransferBundle b)=>PrivateQuestions(b).SelectMany(q=>q.Frozen!.Pages);
    public const int MaxQuestions=10;
    private static readonly JsonSerializerOptions Json=new(JsonSerializerOptions.Web)
    {UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,MaxDepth=24};
    private static PrivatePageException Invalid()=>new(400,"PRIVATE_RECORD_TRANSFER_INVALID","无效的完整签名答卷交换包");
    private static PrivatePageException Trust()=>new(403,"PRIVATE_RECORD_TRANSFER_NOT_TRUSTED","源/目标中心、账号映射或签名未获信任");
    private static PrivatePageException Conflict()=>new(409,"PRIVATE_RECORD_TRANSFER_CONFLICT","只支持已核验依赖的普通、未计时、纯主观完整答卷；历史状态或目标冲突，未导入");
    public sealed record Parsed(PrivateRecordTransferAttestation Attestation,PrivateAnswerPackage.Parsed Package,
        string PayloadBase64,string SignatureBase64,string PublicKeyPem,string CommitmentFingerprint);
    private static bool Eq(double a,double b)=>double.IsFinite(a)&&double.IsFinite(b)&&Math.Abs(a-b)<1e-8;
    private static string Fingerprint<T>(T value)=>PrivateAnswerPages.Fingerprint(JsonSerializer.SerializeToUtf8Bytes(value,Json));
    private static string PaperFingerprint(Paper p)=>Fingerprint(new{Paper=ContentStore.PaperDto(p),p.Published,p.AllowDownload});

    private static bool ValidateRecord(RecordRow r,bool allowAndroidAuthoritative)
    {
        if(r is null||!PrivateAnswerTransfer.ValidIdentity(r.Gid)||!PrivateAnswerTransfer.ValidIdentity(r.PaperGid)||
           !PrivateAnswerTransfer.ValidIdentity(r.AccountId)||r.Status!=SessionContract.RecordStatusDone||
           r.SessionMode!=SessionContract.SessionModePractice||r.SourceType!="paper"||r.Scope!="paper"||r.Mode!="practice"||
           r.SourceKey!="private-paper"||r.Preset!="paper_practice"||!ValidSessionIdentity(r.ClientSessionId)||
           (!string.IsNullOrEmpty(r.SourceDeviceId)&&!PrivateAnswerTransfer.ValidIdentity(r.SourceDeviceId))||
           !SafeText(r.PaperName,300)||!SafeText(r.Name,300)||!SafeText(r.PaperKindSnapshot,40)||!SafeText(r.ProfileSnapshot,80)||
           !SafeText(r.GradingSource,80)||!SafeText(r.GradingVersion,120)||r.LastPosition<0||r.LastSavedAt<0||r.UpdatedAt<0||
           r.Rev<=0||r.StartedAt<=0||r.SubmittedAt<r.StartedAt||r.DurationSec<0||!double.IsFinite(r.Score)||
           !double.IsFinite(r.FullScore)||r.FullScore<=0||r.Score<0||r.Score>r.FullScore||!double.IsFinite(r.CorrectRate))throw Conflict();
        try
        {
            using var selection=JsonDocument.Parse(r.SelectionJson);
            var selected=selection.RootElement;
            if(selected.ValueKind!=JsonValueKind.Object)throw Conflict();
            var nativeNamespace=r.ClientSessionId.StartsWith("android-private-",StringComparison.Ordinal);
            var nativeMarkers=selected.TryGetProperty("privatePaper",out var privatePaper)||
                selected.TryGetProperty("privateSnapshotVersion",out _);
            bool native=nativeNamespace||nativeMarkers;
            // Actual v34 Android producer sends exactly four settings fields and a marked selection,
            // with no submissionId. It is not a generic exception for old Android client metadata.
            // The authoritative source snapshots are independently required for every native item.
            if(native)
            {
                if(!allowAndroidAuthoritative||!NativeClientSessionId(r.ClientSessionId)||r.SubmissionId!=""||
                   selected.EnumerateObject().Count()!=3||privatePaper.ValueKind!=JsonValueKind.True||
                   !selected.TryGetProperty("privateSnapshotVersion",out var v)||v.ValueKind!=JsonValueKind.Number||
                   !v.TryGetInt32(out var version)||version!=PrivateAnswerSourceEvidence.Version||
                   !selected.TryGetProperty("questionGids",out var qids)||qids.ValueKind!=JsonValueKind.Array)throw Conflict();
            }
            else if(!ValidSessionIdentity(r.SubmissionId))throw Conflict();
            PrivateAnswerPackage.CheckUniqueProperties(selected);
            using var settings=JsonDocument.Parse(r.SettingsJson);
            var n=settings.RootElement;
            if(n.ValueKind!=JsonValueKind.Object||!settings.RootElement.TryGetProperty("timingEnabled",out var timing)||
               timing.ValueKind!=JsonValueKind.False||!n.TryGetProperty("durationMin",out var duration)||
               duration.ValueKind!=JsonValueKind.Number||!duration.TryGetDouble(out var minutes)||minutes!=0||
               Api.Text(n,"order")!="paper")throw Conflict();
            PrivateAnswerPackage.CheckUniqueProperties(n);
            if(native)
            {
                if(n.EnumerateObject().Count()!=4||Api.Text(n,"sessionMode")!="practice")throw Conflict();
                return true;
            }
            if(!Feedback(Api.Text(n,"feedback")))throw Conflict();
            string[] allowed=["preset","mode","sourceType","timingEnabled","durationMin","order","feedback","showAnalysis","calculator",
                "materialLayout","createsRecord","writesScore","writesReview","confirmEachQuestion","canRevealBeforeSubmit","canRevealAfterConfirm","includePartialWrong"];
            foreach(var field in n.EnumerateObject())
            {
                if(!allowed.Contains(field.Name,StringComparer.Ordinal))throw Conflict();
                if(field.Name is "preset" or "mode" or "sourceType")
                {
                    var required=field.Name=="preset"?"paper_practice":field.Name=="mode"?"practice":"paper";
                    if(field.Value.ValueKind!=JsonValueKind.String||field.Value.GetString()!=required)throw Conflict();
                }
                if(field.Name=="showAnalysis"&&(field.Value.ValueKind!=JsonValueKind.String||!Feedback(field.Value.GetString())))throw Conflict();
                if(field.Name=="materialLayout"&&(field.Value.ValueKind!=JsonValueKind.String||!SafeText(field.Value.GetString(),32)))throw Conflict();
                if(field.Name is "createsRecord" or "writesScore" or "writesReview"&&field.Value.ValueKind!=JsonValueKind.True)throw Conflict();
                if(field.Name is "calculator" or "confirmEachQuestion" or "canRevealBeforeSubmit" or "canRevealAfterConfirm" or "includePartialWrong"&&
                    field.Value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))throw Conflict();
            }
            return false;
        }
        catch(JsonException){throw Conflict();}
        catch(ArgumentException){throw Conflict();}
    }

    private static bool NativeClientSessionId(string? value)=>value is not null&&
        value.StartsWith("android-private-",StringComparison.Ordinal)&&
        Guid.TryParseExact(value["android-private-".Length..],"D",out var id)&&
        value["android-private-".Length..]==id.ToString("D");

    // Existing ordinary identifiers remain valid; additionally the Web producer uses exactly web:<canonical GUID>.
    private static bool ValidSessionIdentity(string? value)=>PrivateAnswerTransfer.ValidIdentity(value)||
        (value is not null&&value.StartsWith("web:",StringComparison.Ordinal)&&Guid.TryParseExact(value[4..],"D",out var guid)&&
         value[4..]==guid.ToString("D"));
    private static bool Feedback(string? value)=>value is "immediate" or "after_confirm" or "after_submit" or "none";
    private static bool SafeText(string? value,int max)=>value is not null&&value.Length<=max&&NoResource(value)&&
        !value.Any(c=>char.IsControl(c)&&c is not ('\r' or '\n' or '\t'));
    private static bool NoResource(string? text)
    {
        if(text is null)return false;
        string[] denied=["http:","https:","data:","file:","asset:","/v1/files","/media/","/files/","![","<img","<svg","<iframe",
            "<audio","<video","url(","\\includegraphics","base64,","://","\\\\", "@import","src=","href=","ftp:","blob:","<object","<embed","<link"];
        return !denied.Any(x=>text.Contains(x,StringComparison.OrdinalIgnoreCase));
    }

    private static bool ValidTextAnswerState(RecordAnswerRow a)
    {
        if(a.AnswerStateJson is null or "" or "{}" or "null")return true;
        if(!SafeText(a.AnswerStateJson,12_000))return false;
        try
        {
            using var doc=JsonDocument.Parse(a.AnswerStateJson);
            var n=doc.RootElement;
            if(n.ValueKind!=JsonValueKind.Object||n.EnumerateObject().Count()!=4||
               !n.TryGetProperty("text",out var text)||text.ValueKind!=JsonValueKind.String||!SafeText(text.GetString(),8192)||
               text.GetString()!.Trim()!=a.UserAnswer||
               !n.TryGetProperty("blanks",out var blanks)||blanks.ValueKind!=JsonValueKind.Array||blanks.GetArrayLength()!=0||
               !n.TryGetProperty("pairs",out var pairs)||pairs.ValueKind!=JsonValueKind.Object||pairs.EnumerateObject().Any()||
               !n.TryGetProperty("order",out var order)||order.ValueKind!=JsonValueKind.Array||order.GetArrayLength()!=0)return false;
            PrivateAnswerPackage.CheckUniqueProperties(n);
            return true;
        }
        catch(JsonException){return false;}
        catch(PrivatePageException){return false;}
    }
    // The only additional structured-answer form in v4 is the existing Android schema-1 string envelope.
    // Local numeric questionId is retained as opaque source metadata, never used to resolve a target question.
    private static bool ValidAndroidTextState(RecordAnswerRow a,string type,long signedAt)
    {
        if(!SafeText(a.AnswerStateJson,12_000))return false;
        try
        {
            using var doc=JsonDocument.Parse(a.AnswerStateJson!);var n=doc.RootElement;
            if(n.ValueKind!=JsonValueKind.Object||n.EnumerateObject().Count()!=7||Api.Int(n,"version",-1)!=1||
               Api.Int(n,"clientVersion",-1)!=1||!n.TryGetProperty("questionId",out var id)||!id.TryGetInt64(out var localId)||localId<=0||
               !n.TryGetProperty("updatedAt",out var stamp)||!stamp.TryGetInt64(out var updated)||updated<0||updated>signedAt||
               !n.TryGetProperty("kind",out var kind)||kind.ValueKind!=JsonValueKind.String||
               !(kind.GetString()==type||type=="truefalse"&&kind.GetString()=="judge"||type=="subjective"&&kind.GetString()=="text")||
               !n.TryGetProperty("payload",out var payload)||payload.ValueKind!=JsonValueKind.String||
               !n.TryGetProperty("summary",out var summary)||summary.ValueKind!=JsonValueKind.String||
               !SafeText(payload.GetString(),8192)||!SafeText(summary.GetString(),8192)||
               payload.GetString()!.Trim()!=a.UserAnswer.Trim()||summary.GetString()!.Trim()!=a.UserAnswer.Trim())return false;
            PrivateAnswerPackage.CheckUniqueProperties(n);return true;
        }
        catch(JsonException){return false;}
        catch(PrivatePageException){return false;}
    }

    private static void ValidateAutoProof(RecordRow record,PrivateRecordTransferQuestion q,long signedAt,long frozenAt)
    {
        var a=q.Answer;var m=q.AutoEvidence;
        if(m is null||q.ManualEvidence is not null||m.ActorAccountId!=record.AccountId||m.AnswerRev!=a.Rev||
           m.Source!="server_auto"||m.Reason!="automatic_grading"||m.GradingVersion!=ServerGradingEngine.GraderVersion||
           a.GradingSource!="server_auto"||a.GradingVersion!=m.GradingVersion||
           m.CreatedAt!=a.GradedAt||m.CreatedAt!=a.UpdatedAt||m.CreatedAt<Math.Max(frozenAt,record.SubmittedAt)||
           m.CreatedAt>signedAt||!SafeText(m.AfterJson,4096))throw Conflict();
        using var doc=JsonDocument.Parse(m.AfterJson);var n=doc.RootElement;
        string[] fields=["earned","correct","partial","pending","pendingReview","reviewStatus"];
        if(n.ValueKind!=JsonValueKind.Object||n.EnumerateObject().Count()!=fields.Length||
            n.EnumerateObject().Any(x=>!fields.Contains(x.Name,StringComparer.Ordinal)))throw Conflict();
        PrivateAnswerPackage.CheckUniqueProperties(n);
        bool BoolField(string field,int expected)=>n.TryGetProperty(field,out var value)&&
            value.ValueKind==(expected==1?JsonValueKind.True:JsonValueKind.False)&&expected is 0 or 1;
        if(!Eq(Api.Number(n,"earned",-1),a.Earned)||!BoolField("correct",a.Correct)||!BoolField("partial",a.Partial)||
           !BoolField("pending",a.Pending)||!BoolField("pendingReview",a.PendingReview)||Api.Text(n,"reviewStatus")!=a.ReviewStatus)
            throw Conflict();
    }

    private static void ValidateObjectiveManualProof(RecordRow record,PrivateRecordTransferQuestion q,long signedAt)
    {
        var a=q.Answer;var m=q.ManualEvidence;
        if(m is null||q.AutoEvidence is not null||a.GradingSource!="human"||a.PendingReview!=0||!a.SelfEarned.HasValue||
           !Eq(a.SelfEarned.Value,a.Earned)||string.IsNullOrWhiteSpace(a.UserAnswer)||
           a.Correct!=(Eq(a.Earned,a.Full)?1:0)||a.Partial!=(a.Earned>0&&!Eq(a.Earned,a.Full)?1:0)||
           m.ActorAccountId!=record.AccountId||m.AnswerRev!=a.Rev||m.Source!="human"||m.Reason!="manual_confirm"||
           m.GradingVersion!=ServerGradingEngine.GraderVersion||a.GradingVersion!=m.GradingVersion||
           m.CreatedAt!=a.GradedAt||m.CreatedAt!=a.UpdatedAt||m.CreatedAt<Math.Max(q.Snapshot.FrozenAt,record.SubmittedAt)||
           m.CreatedAt>signedAt||!SafeText(m.AfterJson,4096))throw Conflict();
        using var proof=JsonDocument.Parse(m.AfterJson);var n=proof.RootElement;
        string[] fields=["earned","selfEarned","correct","partial","pendingReview","reviewStatus","comment"];
        if(n.ValueKind!=JsonValueKind.Object||n.EnumerateObject().Count()!=fields.Length||
           n.EnumerateObject().Any(x=>!fields.Contains(x.Name,StringComparer.Ordinal)))throw Conflict();
        PrivateAnswerPackage.CheckUniqueProperties(n);
        if(!Eq(Api.Number(n,"earned",-1),a.Earned)||!Eq(Api.Number(n,"selfEarned",-1),a.Earned)||
          Api.Text(n,"reviewStatus")!=a.ReviewStatus||Api.Text(n,"comment")!=a.Comment||
          Api.Int(n,"correct",-1)!=a.Correct||Api.Int(n,"partial",-1)!=a.Partial||Api.Int(n,"pendingReview",-1)!=0)throw Conflict();
    }

    // Strict consistency check for the already-official simple objective score; this neither creates nor
    // updates a grade, and never calls the grading engine at the target. Ambiguous answer keys fail closed.
    private static HashSet<string> StrictKeys(string text,bool judge)
    {
        if(string.IsNullOrWhiteSpace(text))return new(StringComparer.Ordinal);
        var raw=text.Split([',',' ','，','、',';','；','|'],StringSplitOptions.RemoveEmptyEntries)
            .Select(x=>x.Trim().ToUpperInvariant()).Where(x=>x.Length>0).ToArray();
        var keys=AnswerText.ChoiceKeys(text);
        if(raw.Length!=keys.Count)throw Conflict();
        if(judge)
        {
            var normalized=AnswerText.NormalizeJudge(keys,true);
            if(normalized.Count!=keys.Count||normalized.Any(x=>x is not ("T" or "F")))throw Conflict();
            return normalized;
        }
        if(keys.Any(x=>x.Length!=1||x[0]<'A'||x[0]>'Z'))throw Conflict();
        return keys;
    }
    private static void ValidateObjective(RecordRow record,PrivateRecordTransferQuestion q,long signedAt,int pos)
    {
        var i=q.Item;var s=q.Snapshot;var a=q.Answer;
        if(!PrivateAnswerTransfer.ValidIdentity(i.QuestionGid)||i.RecordGid!=record.Gid||s.RecordGid!=record.Gid||
            a.RecordGid!=record.Gid||s.QuestionGid!=i.QuestionGid||a.QuestionGid!=i.QuestionGid||
            i.Position!=pos||s.Position!=pos||a.Position!=pos||i.Rev<=0||a.Rev<=0||
            s.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||s.SourceQuestionRev<=0||s.FrozenAt<=0||s.FrozenAt>record.SubmittedAt||
            i.SourcePaperGid!=record.PaperGid||i.SourceScopeKey!="private-paper"||
            !SafeText(i.SourcePaperNameSnapshot,300)||!SafeText(i.SourceSubjectSnapshot,120)||!SafeText(i.SourceProfileSnapshot,80)||
            !SafeText(i.SourcePaperKindSnapshot,40)||!PrivateAnswerPackage.ValidHash(s.ContentFingerprint)||i.ContentFingerprint!=s.ContentFingerprint||
            !SafeText(s.ContentJson,16000)||!SafeText(a.UserAnswer,8192)||!SafeText(a.Comment,1024)||
            !SafeText(a.GradingVersion,120)||!SafeText(a.GradingSource,80)||a.UpdatedAt<0||a.GradedAt<0||
            !string.IsNullOrWhiteSpace(a.AiSuggestionJson)||!string.IsNullOrWhiteSpace(a.RubricScoresJson)||
            !double.IsFinite(a.Full)||a.Full<=0||!double.IsFinite(a.Earned)||a.Earned<0||a.Earned>a.Full||
            a.Pending!=0||a.PendingReview!=0)throw Conflict();
        try
        {
            using var doc=JsonDocument.Parse(s.ContentJson);var n=doc.RootElement;var type=Api.Text(n,"type");
            if(n.ValueKind!=JsonValueKind.Object||!ObjectiveType(type)||Api.Text(n,"gid")!=i.QuestionGid||
               Api.Text(n,"paperGid")!=record.PaperGid||!Eq(Api.Number(n,"score"),a.Full)||
               !(ValidTextAnswerState(a)||ValidAndroidTextState(a,type,signedAt))||
               !n.TryGetProperty("options",out var options)||options.ValueKind!=JsonValueKind.Array||
               options.GetArrayLength()>10||
               (n.TryGetProperty("response",out var response)&&response.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("grading",out var grading)&&grading.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("responseJson",out var rj)&&rj.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("gradingJson",out var gj)&&gj.ValueKind!=JsonValueKind.Null))throw Conflict();
            bool judge=ServerGradingEngine.NormalizeQuestionType(type)=="judge";
            var optionKeys=new HashSet<string>(StringComparer.Ordinal);
            foreach(var option in options.EnumerateArray())
            {
                if(option.ValueKind!=JsonValueKind.Object||option.EnumerateObject().Count()!=2||
                    !option.TryGetProperty("key",out var key)||key.ValueKind!=JsonValueKind.String||
                    !option.TryGetProperty("text",out var text)||text.ValueKind!=JsonValueKind.String||
                    !SafeText(text.GetString(),4096))throw Conflict();
                var itemKey=StrictKeys(key.GetString()!,judge);
                if(itemKey.Count!=1||!optionKeys.Add(itemKey.Single()))throw Conflict();
            }
            if(judge&&optionKeys.Count==0){optionKeys.Add("T");optionKeys.Add("F");}
            if(optionKeys.Count<2||judge&&(!optionKeys.SetEquals(new[]{"T","F"})))throw Conflict();
            var expected=StrictKeys(Api.Text(n,"answer"),judge);
            var actual=StrictKeys(a.UserAnswer,judge);
            if(expected.Count==0||!optionKeys.IsSupersetOf(expected)||!optionKeys.IsSupersetOf(actual)||
                type=="multi"&&expected.Count<2||type!="multi"&&(expected.Count!=1||actual.Count>1))throw Conflict();
            if(a.ReviewStatus==GradingReviewStatus.Confirmed)ValidateObjectiveManualProof(record,q,signedAt);
            else
            {
                if(a.ReviewStatus!=""||a.SelfEarned is not null||a.Partial!=0||q.ManualEvidence is not null)throw Conflict();
                var match=actual.Count>0&&actual.SetEquals(expected);
                if(a.Correct!=(match?1:0)||!Eq(a.Earned,match?a.Full:0))throw Conflict();
                ValidateAutoProof(record,q,signedAt,s.FrozenAt);
            }
        }
        catch(JsonException){throw Conflict();}
        catch(ArgumentException){throw Conflict();}
    }

    private static void ValidateQuestion(RecordRow record,PrivateRecordTransferQuestion q,long signedAt,int pos,bool mixed,bool native)
    {
        if(q is null||q.Item is null||q.Snapshot is null||q.Answer is null)throw Invalid();
        if(native&&!PrivateAnswerSourceEvidence.IsAuthoritative(q.Item,q.Snapshot))throw Conflict();
        if(q.Frozen is null)
        {
            if(!mixed)throw Conflict();
            ValidateObjective(record,q,signedAt,pos);return;
        }
        if(!mixed&&q.AutoEvidence is not null)throw Conflict();
        var i=q.Item;var s=q.Snapshot;var a=q.Answer;var f=q.Frozen;
        if(!PrivateAnswerTransfer.ValidIdentity(i.QuestionGid)||i.RecordGid!=record.Gid||s.RecordGid!=record.Gid||a.RecordGid!=record.Gid||
           s.QuestionGid!=i.QuestionGid||a.QuestionGid!=i.QuestionGid||i.Position!=pos||s.Position!=pos||a.Position!=pos||
           i.Rev<=0||a.Rev<=0||s.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||s.SourceQuestionRev<=0||
           i.SourcePaperGid!=record.PaperGid||i.SourceScopeKey!="private-paper"||
           !SafeText(i.SourcePaperNameSnapshot,300)||!SafeText(i.SourceSubjectSnapshot,120)||!SafeText(i.SourceProfileSnapshot,80)||
           !SafeText(i.SourcePaperKindSnapshot,40)||!PrivateAnswerPackage.ValidHash(s.ContentFingerprint)||i.ContentFingerprint!=s.ContentFingerprint||
           i.SourceScopeKey is null||new[]{"exclude:","hidden:","unscored:","duplicate:"}.Any(i.SourceScopeKey.StartsWith)||
           !PrivateAnswerPackage.ValidHash(f.QuestionFingerprint)||!PrivateAnswerPackage.ValidHash(f.AnswerFingerprint)||
           !SafeText(s.ContentJson,16000)||!SafeText(a.UserAnswer,8192)||!SafeText(a.Comment,1024)||
           !SafeText(a.GradingVersion,120)||!SafeText(a.GradingSource,80)||a.UpdatedAt<0||a.GradedAt<0||a.UpdatedAt>signedAt||a.GradedAt>signedAt||
           !string.IsNullOrWhiteSpace(a.AiSuggestionJson)||!string.IsNullOrWhiteSpace(a.RubricScoresJson)||
           !(ValidTextAnswerState(a)||(mixed||native)&&ValidAndroidTextState(a,"subjective",signedAt))||
           f.FrozenAt<=0||f.FrozenAt>signedAt||s.FrozenAt<=0||s.FrozenAt>f.FrozenAt||
           f.FrozenAnswerRev<=0||a.Rev<f.FrozenAnswerRev||f.Revision<=0||f.ExpectedPages is <1 or >PrivateAnswerPages.MaxPagesPerAttempt||
           f.Pages is null||f.Pages.Count!=f.ExpectedPages||f.MissingPages is null||f.MissingPages.Length!=0||
           f.Pages.Any(p=>p is null||!PrivateAnswerPages.IsPageId(p.PageId)||!PrivateAnswerPackage.ValidHash(p.Sha256)||
               p.ByteLength is <1 or >PrivateAnswerImage.MaximumBytes||p.ContentType is not ("image/png" or "image/jpeg")||
               p.ReceivedAt<=0||p.ReceivedAt>f.FrozenAt)||
           !f.Pages.Select(p=>p.Order).SequenceEqual(Enumerable.Range(1,f.ExpectedPages))||
           f.Pages.Select(p=>p.PageId).Distinct(StringComparer.Ordinal).Count()!=f.ExpectedPages||
           f.QuestionFingerprint!=PrivateAnswerPages.SnapshotFingerprint(s)||f.AnswerFingerprint!=PrivateAnswerPages.AnswerFingerprint(a)||
           !double.IsFinite(a.Full)||a.Full<=0||!double.IsFinite(a.Earned)||a.Earned<0||a.Earned>a.Full||a.Pending!=0)throw Conflict();
        try
        {
            using var doc=JsonDocument.Parse(s.ContentJson);
            var n=doc.RootElement;
            if(n.ValueKind!=JsonValueKind.Object||Api.Text(n,"gid")!=i.QuestionGid||Api.Text(n,"paperGid")!=record.PaperGid||
               Api.Text(n,"type")!="subjective"||!Eq(Api.Number(n,"score"),a.Full)||
               !n.TryGetProperty("options",out var options)||options.ValueKind!=JsonValueKind.Array||options.GetArrayLength()!=0||
               (n.TryGetProperty("response",out var response)&&response.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("grading",out var grading)&&grading.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("responseJson",out var rj)&&rj.ValueKind!=JsonValueKind.Null)||
               (n.TryGetProperty("gradingJson",out var gj)&&gj.ValueKind!=JsonValueKind.Null))throw Conflict();
            if(a.ReviewStatus==GradingReviewStatus.Confirmed)
            {
                var m=q.ManualEvidence;
                if(a.GradingSource!="human"||a.PendingReview!=0||!a.SelfEarned.HasValue||!Eq(a.SelfEarned.Value,a.Earned)||
                   a.Correct!=(Eq(a.Earned,a.Full)?1:0)||a.Partial!=(a.Earned>0&&!Eq(a.Earned,a.Full)?1:0)||
                   q.AutoEvidence is not null||m is null||m.ActorAccountId!=record.AccountId||m.AnswerRev!=a.Rev||m.Source!="human"||m.Reason!="manual_confirm"||
                   m.GradingVersion!=ServerGradingEngine.GraderVersion||a.GradingVersion!=m.GradingVersion||
                   m.CreatedAt!=a.GradedAt||m.CreatedAt!=a.UpdatedAt||m.CreatedAt<f.FrozenAt||m.CreatedAt>signedAt||!SafeText(m.AfterJson,4096))throw Conflict();
                using var proof=JsonDocument.Parse(m.AfterJson);
                var p=proof.RootElement;
                string[] proofFields=["earned","selfEarned","correct","partial","pendingReview","reviewStatus","comment"];
                if(p.ValueKind!=JsonValueKind.Object||p.EnumerateObject().Count()!=proofFields.Length||
                   p.EnumerateObject().Any(x=>!proofFields.Contains(x.Name,StringComparer.Ordinal)))throw Conflict();
                PrivateAnswerPackage.CheckUniqueProperties(p);
                if(!Eq(Api.Number(p,"earned",-1),a.Earned)||!Eq(Api.Number(p,"selfEarned",-1),a.Earned)||
                   Api.Text(p,"reviewStatus")!=a.ReviewStatus||Api.Text(p,"comment")!=a.Comment||
                   Api.Int(p,"correct",-1)!=a.Correct||Api.Int(p,"partial",-1)!=a.Partial||Api.Int(p,"pendingReview",-1)!=0)throw Conflict();
            }
            else
            {
                if(a.ReviewStatus!=GradingReviewStatus.PendingReview||a.GradingSource!="server_auto"||
                    a.PendingReview!=1||a.Earned!=0||a.SelfEarned is not null||a.Correct!=0||a.Partial!=0||q.ManualEvidence is not null)throw Conflict();
                if(a.GradingVersion=="private-pages-review-v1")
                {if(q.AutoEvidence is not null)throw Conflict();}
                else if(mixed&&a.GradingVersion==ServerGradingEngine.GraderVersion)
                    ValidateAutoProof(record,q,signedAt,f.FrozenAt);
                else throw Conflict();
            }
        }
        catch(JsonException){throw Conflict();}
        catch(ArgumentException){throw Conflict();}
    }

    private static void ValidateBundle(PrivateRecordTransferBundle b,long signedAt,bool mixed,bool allowAndroidAuthoritative)
    {
        if(b is null||b.Record is null||b.Questions is null||b.Questions.Count is <1 or >MaxQuestions||
           !PrivateAnswerPackage.ValidHash(b.PaperFingerprint))throw Invalid();
        bool native=ValidateRecord(b.Record,allowAndroidAuthoritative);
        for(int i=0;i<b.Questions.Count;i++)ValidateQuestion(b.Record,b.Questions[i],signedAt,i,mixed,native);
        var ids=b.Questions.Select(q=>q.Item.QuestionGid).ToArray();
        if(b.Record.LastPosition>=ids.Length||b.Record.LastSavedAt>signedAt||b.Record.UpdatedAt>signedAt||
           b.Record.ContentFingerprint!=b.Record.PaperGid+":private-paper:"+string.Join(",",ids)||
           b.Record.GradedAt>signedAt||b.Record.GradedAt<0)throw Conflict();
        try
        {
            using var selection=JsonDocument.Parse(b.Record.SelectionJson);
            var n=selection.RootElement;
            if(n.ValueKind!=JsonValueKind.Object||n.EnumerateObject().Count()!=(native?3:1)||!n.TryGetProperty("questionGids",out var qids)||
                qids.ValueKind!=JsonValueKind.Array||qids.GetArrayLength()!=ids.Length||qids.EnumerateArray().Any(x=>x.ValueKind!=JsonValueKind.String)||
                !qids.EnumerateArray().Select(x=>x.GetString()).SequenceEqual(ids))throw Conflict();
            if(b.Record.MarkedJson!="")
            {
                using var marked=JsonDocument.Parse(b.Record.MarkedJson);
                var mark=marked.RootElement;
                bool ValidGids(JsonElement list)=>list.ValueKind==JsonValueKind.Array&&list.GetArrayLength()<=ids.Length&&
                    list.EnumerateArray().All(x=>x.ValueKind==JsonValueKind.String&&ids.Contains(x.GetString(),StringComparer.Ordinal))&&
                    list.EnumerateArray().Select(x=>x.GetString()).Distinct(StringComparer.Ordinal).Count()==list.GetArrayLength();
                if(mark.ValueKind==JsonValueKind.Array)
                {
                    if(!ValidGids(mark))throw Conflict();
                }
                else
                {
                    // Actual Web record format: only display UIDs and corresponding stable GIDs. No new fields,
                    // no duplicate or out-of-bundle question, no resource-bearing or unbounded display identifier.
                    if(native||mark.ValueKind!=JsonValueKind.Object||mark.EnumerateObject().Count()!=2||
                       !mark.TryGetProperty("uids",out var uids)||!mark.TryGetProperty("gids",out var gids)||
                       !ValidGids(gids)||uids.ValueKind!=JsonValueKind.Array||uids.GetArrayLength()!=gids.GetArrayLength()||
                       uids.EnumerateArray().Any(x=>x.ValueKind!=JsonValueKind.String||string.IsNullOrEmpty(x.GetString())||
                           !SafeText(x.GetString(),160)||x.GetString()!.Any(char.IsControl))||
                       uids.EnumerateArray().Select(x=>x.GetString()).Distinct(StringComparer.Ordinal).Count()!=uids.GetArrayLength())throw Conflict();
                    PrivateAnswerPackage.CheckUniqueProperties(mark);
                }
            }
        }
        catch(JsonException){throw Conflict();}
        catch(ArgumentException){throw Conflict();}
        if(b.Questions.Select(q=>q.Item.QuestionGid).Distinct(StringComparer.Ordinal).Count()!=b.Questions.Count||
           PageMetadata(b).Count()>PrivateAnswerPages.MaxPagesPerAttempt||
           PageMetadata(b).Sum(p=>p.ByteLength)>PrivateAnswerPages.MaxBytesPerAttempt||
           !Eq(b.Record.FullScore,b.Questions.Sum(q=>q.Answer.Full))||!Eq(b.Record.Score,b.Questions.Sum(q=>q.Answer.Earned)))throw Conflict();
        int pending=b.Questions.Count(q=>q.Answer.PendingReview!=0);
        if(!mixed)
        {
            var confirmed=b.Questions.Count-pending;
            var rate=confirmed==0?0:(double)b.Questions.Count(q=>q.Answer.Correct!=0)/confirmed;
            if(!Eq(b.Record.CorrectRate,rate)||b.Record.GradingStatus!=(pending>0?SessionContract.GradingStatusPendingReview:SessionContract.GradingStatusComplete)||
               (confirmed>0&&(b.Record.GradingSource!="human"||b.Record.GradingVersion!=ServerGradingEngine.GraderVersion||
                   b.Record.GradedAt!=b.Questions.Where(q=>q.ManualEvidence is not null).Max(q=>q.ManualEvidence!.CreatedAt))))throw Conflict();
        }
        else
        {
            // Complete mixed transfer must include both genuinely frozen private pages and ordinary objective answers.
            if(PrivateQuestions(b).Length==0||PrivateQuestions(b).Length==b.Questions.Count)throw Conflict();
            int scored=b.Questions.Count(q=>q.Answer.PendingReview==0&&(q.Frozen is not null||!string.IsNullOrWhiteSpace(q.Answer.UserAnswer)));
            int correct=b.Questions.Count(q=>q.Answer.Correct!=0&&q.Answer.PendingReview==0);
            var rate=scored==0?0:(double)correct/scored;
            var proofTimes=b.Questions.Select(q=>q.ManualEvidence?.CreatedAt??q.AutoEvidence?.CreatedAt??0L);
            var source=b.Questions.Any(q=>q.ManualEvidence is not null)?"human":"server_auto";
            if(!Eq(b.Record.CorrectRate,rate)||b.Record.GradingStatus!=(pending>0?SessionContract.GradingStatusPendingReview:SessionContract.GradingStatusComplete)||
               b.Record.GradingSource!=source||b.Record.GradingVersion!=ServerGradingEngine.GraderVersion||b.Record.GradedAt!=proofTimes.Max())
                throw Conflict();
        }
    }

    private static async Task VerifyDependencies(QBankDbContext db,string owner,PrivateRecordTransferBundle b,CancellationToken ct,bool mixed)
    {
        var paper=await (from p in db.Papers.AsNoTracking() join s in db.PaperSets.AsNoTracking() on p.SetGid equals s.Gid
            join l in db.Libraries.AsNoTracking() on s.LibraryGid equals l.Gid where p.Gid==b.Record.PaperGid&&l.AccountId==owner&&
            p.DeletedAt==0&&s.DeletedAt==0&&l.DeletedAt==0&&s.Archived==0&&p.Published&&p.AllowDownload&&p.Disabled==0 select p)
            .SingleOrDefaultAsync(ct)??throw Conflict();
        if(PaperFingerprint(paper)!=b.PaperFingerprint||!Eq(paper.TotalScore,b.Record.FullScore)||
           !NoResource(paper.Description)||!NoResource(paper.ConfigJson))throw Conflict();
        var questions=await db.Questions.AsNoTracking().Where(q=>q.PaperGid==paper.Gid&&q.DeletedAt==0&&q.Disabled==0)
            .OrderBy(q=>q.Position).ThenBy(q=>q.Gid).Take(MaxQuestions+1).ToListAsync(ct);
        if(questions.Count!=b.Questions.Count||questions.Select(q=>q.Position).Distinct().Count()!=questions.Count)throw Conflict();
        for(int j=0;j<questions.Count;j++)
        {
            var q=questions[j];var item=b.Questions[j].Item;var s=b.Questions[j].Snapshot;
            if((item.SourcePaperNameSnapshot!=""&&item.SourcePaperNameSnapshot!=paper.Name)||
               (item.SourceSubjectSnapshot!=""&&item.SourceSubjectSnapshot!=q.Subject)||
               (item.SourceProfileSnapshot!=""&&item.SourceProfileSnapshot!=paper.Profile)||
               (item.SourcePaperKindSnapshot!=""&&item.SourcePaperKindSnapshot!=paper.SourceKind))throw Conflict();
            // Exact *existing* snapshot-compatible dependency, never construct a historical snapshot from this current row.
            if(q.Gid!=s.QuestionGid||(q.Type!="subjective"&&(!mixed||!ObjectiveType(q.Type)))||q.Rev!=s.SourceQuestionRev||
                !string.IsNullOrWhiteSpace(q.ResponseJson)||!string.IsNullOrWhiteSpace(q.GradingJson)||
                LessonScripts.QuestionFingerprint(q)!=s.ContentFingerprint||
                JsonSerializer.Serialize(ContentStore.QuestionDto(q),JsonSerializerOptions.Web)!=s.ContentJson)throw Conflict();
        }
    }

    private static PrivateAnswerArchive Flattened(PrivateRecordTransferAttestation a)
    {
        var b=a.Bundle;
        var pages=PageMetadata(b).Select((p,i)=>p with {PageId="bundle-page-"+(i+1),Order=i+1}).ToArray();
        return new(PrivateAnswerPackage.SchemaVersion,PrivateAnswerPackage.ArchiveType,b.Record.AccountId,b.Record.Gid,b.Questions[0].Item.QuestionGid,
            new(1,pages.Length,[],a.SignedAt,1,Fingerprint(b),b.PaperFingerprint,pages));
    }

    private static ECDsa ReadKey(string? pem,bool privateKey)
    {
        if(pem is not {Length:>0 and <=4096}||(!privateKey&&(!pem.Contains("-----BEGIN PUBLIC KEY-----",StringComparison.Ordinal)||
           pem.Contains("PRIVATE KEY",StringComparison.Ordinal))))throw Trust();
        var key=ECDsa.Create();
        try{key.ImportFromPem(pem);PrivateAnswerTransfer.RequireP256(key);return key;}
        catch(CryptographicException){key.Dispose();throw Trust();}
        catch(ArgumentException){key.Dispose();throw Trust();}
        catch(PrivatePageException){key.Dispose();throw Trust();}
    }

    public static async Task<byte[]> ExportAsync(QBankDbContext db,IConfiguration config,string owner,string recordGid,string targetCenter,string targetAccount,long now,CancellationToken ct,int version=SchemaVersion)
    {
        bool mixed=version==MixedSchemaVersion;if(!mixed&&version!=SchemaVersion)throw Invalid();
        var center=PrivateAnswerTransfer.Center(config);
        if(center==targetCenter)throw Trust();
        PrivateAnswerTransfer.ExactOutgoing(config,owner,targetCenter,targetAccount);
        var record=await db.Records.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==recordGid,ct)??throw Conflict();
        ValidateRecord(record,AndroidAuthoritativeEnabled(config));
        if(await db.MathTimedAttempts.AsNoTracking().AnyAsync(x=>x.RecordGid==recordGid,ct)||await db.EssayAttempts.AsNoTracking().AnyAsync(x=>x.RecordGid==recordGid,ct)||
           await db.PrivateAnswerTransferReceipts.AsNoTracking().AnyAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0,ct))throw Conflict();
        var paper=await ContentStore.LoadPaperAsync(db,owner,record.PaperGid)??throw Conflict();
        var items=await db.RecordItems.AsNoTracking().Where(x=>x.RecordGid==recordGid).OrderBy(x=>x.Position).Take(MaxQuestions+1).ToListAsync(ct);
        if(items.Count is <1 or >MaxQuestions||
           await db.RecordAnswers.AsNoTracking().CountAsync(x=>x.RecordGid==recordGid,ct)!=items.Count||
           await db.RecordQuestionSnapshots.AsNoTracking().CountAsync(x=>x.RecordGid==recordGid,ct)!=items.Count||
           (!mixed&&await db.PrivateAnswerPageSets.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid,ct)!=items.Count))throw Conflict();
        var questions=new List<PrivateRecordTransferQuestion>();var raw=new List<PrivateAnswerPageContent>();
        foreach(var item in items)
        {
            var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==item.QuestionGid,ct);
            var answer=await db.RecordAnswers.AsNoTracking().SingleAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==item.QuestionGid,ct);
            using var questionDoc=JsonDocument.Parse(snapshot.ContentJson);
            bool subjective=Api.Text(questionDoc.RootElement,"type")=="subjective";
            PrivateAnswerManifest? frozen=null;IReadOnlyList<PrivateAnswerPageContent> pages=[];
            if(subjective||!mixed)
            {
                frozen=await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,recordGid,item.QuestionGid,ct)??throw Conflict();
                pages=await PrivateAnswerPages.LoadFrozenContentAsync(db,owner,recordGid,item.QuestionGid,frozen,ct)??throw Conflict();
            }
            else if(await db.PrivateAnswerPageSets.AsNoTracking().AnyAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid&&x.QuestionGid==item.QuestionGid,ct))throw Conflict();
            PrivateRecordManualEvidence? manual=null;PrivateRecordAutoEvidence? automatic=null;
            if(answer.ReviewStatus==GradingReviewStatus.Confirmed)
            {
                var m=await db.GradingRevisions.AsNoTracking().Where(x=>x.AccountId==owner&&x.RecordGid==recordGid&&x.QuestionGid==item.QuestionGid&&
                    x.AnswerRev==answer.Rev&&x.Source=="human"&&x.Reason=="manual_confirm").OrderByDescending(x=>x.Id).FirstOrDefaultAsync(ct)??throw Conflict();
                manual=new(m.ActorAccountId,m.AnswerRev,m.Source,m.Reason,m.GradingVersion,m.AfterJson,m.CreatedAt);
            }
            else if(mixed&&answer.GradingVersion==ServerGradingEngine.GraderVersion)
            {
                var m=await db.GradingRevisions.AsNoTracking().Where(x=>x.AccountId==owner&&x.RecordGid==recordGid&&x.QuestionGid==item.QuestionGid&&
                    x.AnswerRev==answer.Rev&&x.Source=="server_auto"&&x.Reason=="automatic_grading").OrderByDescending(x=>x.Id).FirstOrDefaultAsync(ct)??throw Conflict();
                automatic=new(m.ActorAccountId,m.AnswerRev,m.Source,m.Reason,m.GradingVersion,m.AfterJson,m.CreatedAt);
            }
            questions.Add(new(item,snapshot,answer,frozen,manual,automatic));
            if(raw.Count+pages.Count>PrivateAnswerPages.MaxPagesPerAttempt||
               raw.Sum(x=>x.Metadata.ByteLength)+pages.Sum(x=>x.Metadata.ByteLength)>PrivateAnswerPages.MaxBytesPerAttempt)throw Conflict();
            foreach(var page in pages)raw.Add(new(page.Metadata with {Order=raw.Count+1},page.Bytes));
        }
        var bundle=new PrivateRecordTransferBundle(record,PaperFingerprint(paper),questions);
        ValidateBundle(bundle,now,mixed,AndroidAuthoritativeEnabled(config));await VerifyDependencies(db,owner,bundle,ct,mixed);
        if(await db.PrivateAnswerPageSets.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid,ct)!=PrivateQuestions(bundle).Length)throw Conflict();
        using var key=ReadKey(config[$"{PrivateAnswerTransfer.ConfigRoot}:SigningPrivateKeyPem"],true);
        try
        {
            var a=new PrivateRecordTransferAttestation(version,ArchiveTypeFor(version),center,targetCenter,targetAccount,
                PrivateAnswerTransfer.KeyFingerprint(key),now,bundle);
            var payload=JsonSerializer.SerializeToUtf8Bytes(a,Json);
            var sig=key.SignData(payload,HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
            var env=JsonSerializer.SerializeToUtf8Bytes(new PrivateAnswerSignedEnvelope(version,ArchiveTypeFor(version),
                Convert.ToBase64String(payload),Convert.ToBase64String(sig)),Json);
            return await PrivateAnswerPackage.CreateAsync(env,raw,ct);
        }
        catch(CryptographicException){throw Trust();}
    }

    public static async Task<Parsed> ParseAsync(byte[] bytes,IConfiguration config,string owner,long now,CancellationToken ct,int version=SchemaVersion)
    {
        bool mixed=version==MixedSchemaVersion;if(!mixed&&version!=SchemaVersion)throw Invalid();
        PrivateRecordTransferAttestation? attestation=null;PrivateAnswerSignedEnvelope? envelope=null;string? publicPem=null;
        var package=await PrivateAnswerPackage.ParseAsync(bytes,manifest=>
        {
            try
            {
                envelope=JsonSerializer.Deserialize<PrivateAnswerSignedEnvelope>(manifest,Json)??throw Invalid();
                if(envelope.SchemaVersion!=version||envelope.ArchiveType!=ArchiveTypeFor(version)||
                    envelope.PayloadBase64 is not {Length:>0 and <=60000}||envelope.SignatureBase64 is not {Length:88})throw Invalid();
                var payload=Convert.FromBase64String(envelope.PayloadBase64);var sig=Convert.FromBase64String(envelope.SignatureBase64);
                using(var doc=JsonDocument.Parse(payload,new(){MaxDepth=24}))PrivateAnswerPackage.CheckUniqueProperties(doc.RootElement);
                var a=JsonSerializer.Deserialize<PrivateRecordTransferAttestation>(payload,Json)??throw Invalid();
                if(a.SchemaVersion!=version||a.ArchiveType!=ArchiveTypeFor(version)||a.Bundle?.Record is null||sig.Length!=64||
                   !PrivateAnswerPackage.ValidHash(a.SigningKeyFingerprint)||a.SignedAt<=0||a.SignedAt>now+300_000)throw Invalid();
                var trust=PrivateAnswerTransfer.ExactIncoming(config,a.SourceCenterId,a.Bundle.Record.AccountId,a.TargetCenterId,a.TargetAccountId,owner);
                using var key=ReadKey(trust["SourcePublicKeyPem"],false);
                if(PrivateAnswerTransfer.KeyFingerprint(key)!=a.SigningKeyFingerprint||
                   !key.VerifyData(payload,sig,HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation))throw Trust();
                ValidateBundle(a.Bundle,a.SignedAt,mixed,AndroidAuthoritativeEnabled(config));
                attestation=a;publicPem=key.ExportSubjectPublicKeyInfoPem();
                return Flattened(a);
            }
            catch(FormatException){throw Invalid();}
            catch(CryptographicException){throw Trust();}
        },ct);
        var a=attestation??throw Invalid();
        return new(a,package,envelope!.PayloadBase64,envelope.SignatureBase64,publicPem!,Fingerprint(a with {SignedAt=0}));
    }

    private static async Task<bool> VerifyExisting(QBankDbContext db,string owner,Parsed parsed,CancellationToken ct)
    {
        var b=parsed.Attestation.Bundle;var source=b.Record;var gid=source.Gid;
        var existing=await db.Records.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(r=>r.Gid==gid,ct);
        if(existing is null)return false;
        if(existing.AccountId!=owner)throw Conflict();
        // Only an exact previously imported complete bundle can be replayed. Even a newer human score is not overwritten.
        source.AccountId=owner;
        try
        {
            if(Fingerprint(existing)!=Fingerprint(source)||
                await db.RecordItems.AsNoTracking().CountAsync(x=>x.RecordGid==gid,ct)!=b.Questions.Count||
                await db.RecordAnswers.AsNoTracking().CountAsync(x=>x.RecordGid==gid,ct)!=b.Questions.Count||
                await db.RecordQuestionSnapshots.AsNoTracking().CountAsync(x=>x.RecordGid==gid,ct)!=b.Questions.Count||
                await db.PrivateAnswerTransferReceipts.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==gid&&
                    x.CommitmentFingerprint==parsed.CommitmentFingerprint&&x.IntroducedCommitment!=0,ct)!=PrivateQuestions(b).Length||
                await db.PrivateAnswerTransferReceipts.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==gid,ct)!=PrivateQuestions(b).Length||
                await db.PrivateAnswerPageSets.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==gid,ct)!=PrivateQuestions(b).Length||
                await db.PrivateAnswerPages.AsNoTracking().CountAsync(x=>x.AccountId==owner&&x.RecordGid==gid,ct)!=PageMetadata(b).Count())
                throw Conflict();
            foreach(var q in b.Questions)
            {
                var id=q.Item.QuestionGid;
                var item=await db.RecordItems.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==gid&&x.QuestionGid==id,ct);
                var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==gid&&x.QuestionGid==id,ct);
                var answer=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==gid&&x.QuestionGid==id,ct);
                if(item is null||snapshot is null||answer is null||Fingerprint(item)!=Fingerprint(q.Item)||Fingerprint(snapshot)!=Fingerprint(q.Snapshot)||
                   Fingerprint(answer)!=Fingerprint(q.Answer)||
                   (q.Frozen is not null&&await PrivateAnswerPages.LoadFrozenContentAsync(db,owner,gid,id,q.Frozen,ct) is null))throw Conflict();
            }
        }
        finally{source.AccountId=parsed.Package.Manifest.AccountId;}
        return true;
    }

    /// <summary>Caller holds owner lock and transaction; complete new record or exact no-write replay only.</summary>
    public static async Task<PrivateRecordTransferPreview> ImportAsync(QBankDbContext db,IConfiguration config,string owner,Parsed parsed,bool commit,long now,CancellationToken ct)
    {
        var a=parsed.Attestation;var b=a.Bundle;var r=b.Record;var gid=r.Gid;var sourceAccount=r.AccountId;
        // Re-check opt-in after parsing; a revoked native-format gate cannot be bypassed via a preview ticket.
        ValidateRecord(r,AndroidAuthoritativeEnabled(config));
        var trust=PrivateAnswerTransfer.ExactIncoming(config,a.SourceCenterId,sourceAccount,a.TargetCenterId,a.TargetAccountId,owner);
        using(var key=ReadKey(trust["SourcePublicKeyPem"],false))if(PrivateAnswerTransfer.KeyFingerprint(key)!=a.SigningKeyFingerprint)throw Trust();
        if(await db.RecordTombstones.AsNoTracking().AnyAsync(x=>x.RecordGid==gid||
            (x.AccountId==owner&&r.ClientSessionId!=""&&x.ClientSessionId==r.ClientSessionId),ct))throw Conflict();
        await VerifyDependencies(db,owner,b,ct,a.SchemaVersion==MixedSchemaVersion);
        var existing=await VerifyExisting(db,owner,parsed,ct);
        if(!existing)
        {
            if(await db.Records.IgnoreQueryFilters().AsNoTracking().AnyAsync(x=>x.AccountId==owner&&r.ClientSessionId!=""&&x.ClientSessionId==r.ClientSessionId,ct)||
               await db.RecordItems.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.RecordAnswers.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.RecordQuestionSnapshots.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.DraftAnswers.IgnoreQueryFilters().AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.GradingRevisions.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.ReviewEvents.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.MathTimedAttempts.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||await db.EssayAttempts.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.PrivateAnswerPageSets.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct)||
               await db.AiGradingJobItems.AsNoTracking().AnyAsync(x=>x.RecordGid==gid,ct))throw Conflict();
            var ownerRows=db.PrivateAnswerPages.AsNoTracking().Where(x=>x.AccountId==owner);
            if(await ownerRows.CountAsync(ct)+parsed.Package.Pages.Count>PrivateAnswerPages.MaxReceiptRowsPerOwner||
               (await ownerRows.Where(x=>x.RemovedAt==0).SumAsync(x=>(long?)x.ByteLength,ct)??0)+parsed.Package.Pages.Sum(x=>x.Metadata.ByteLength)>PrivateAnswerPages.MaxBytesPerOwner)
                throw new PrivatePageException(413,"PRIVATE_RECORD_TRANSFER_QUOTA","目标账号原稿配额不足");
            if(commit)
            {
                // Clone signed rows verbatim except explicit owner mapping. No grade engine/review event calls.
                var record=JsonSerializer.Deserialize<RecordRow>(JsonSerializer.SerializeToUtf8Bytes(r,Json),Json)!;record.AccountId=owner;
                db.Records.Add(record);
                Accounts.RecordChange(db,owner,"record",gid,"upsert",record.Rev,now);
                SyncPush.RecordRevision(db,owner,"record",gid,record.Rev,RecordStore.ToDto(record),"private-record-transfer",now);
                int pageIndex=0;
                foreach(var q in b.Questions)
                {
                    var id=q.Item.QuestionGid;var f=q.Frozen;
                    db.RecordItems.Add(q.Item);db.RecordQuestionSnapshots.Add(q.Snapshot);db.RecordAnswers.Add(q.Answer);
                    Accounts.RecordChange(db,owner,"record_item",$"{gid}:{id}","upsert",q.Item.Rev,now);
                    SyncPush.RecordRevision(db,owner,"record_item",$"{gid}:{id}",q.Item.Rev,RecordStore.ToDto(q.Item),"private-record-transfer",now);
                    Accounts.RecordChange(db,owner,"record_answer",$"{gid}:{id}","upsert",q.Answer.Rev,now);
                    SyncPush.RecordRevision(db,owner,"record_answer",$"{gid}:{id}",q.Answer.Rev,RecordStore.ToDto(q.Answer),"private-record-transfer",now);
                    if(f is null)continue;
                    db.PrivateAnswerPageSets.Add(new(){AccountId=owner,RecordGid=gid,QuestionGid=id,Revision=f.Revision,ExpectedPages=f.ExpectedPages,
                        FrozenAt=f.FrozenAt,FrozenAnswerRev=f.FrozenAnswerRev,AnswerFingerprint=f.AnswerFingerprint,QuestionFingerprint=f.QuestionFingerprint,UpdatedAt=now});
                    foreach(var m in f.Pages)
                    {
                        var bytes=parsed.Package.Pages[pageIndex++].Bytes;
                        db.PrivateAnswerPages.Add(new(){AccountId=owner,RecordGid=gid,QuestionGid=id,PageId=m.PageId,Order=m.Order,
                            ContentType=m.ContentType,ByteLength=m.ByteLength,Sha256=m.Sha256,ReceivedAt=m.ReceivedAt,Original=bytes});
                    }
                    db.PrivateAnswerTransferReceipts.Add(new(){AccountId=owner,RecordGid=gid,QuestionGid=id,SourceCenterId=a.SourceCenterId,
                        SourceAccountId=sourceAccount,SourceKeyFingerprint=a.SigningKeyFingerprint,TargetCenterId=a.TargetCenterId,
                        CommitmentFingerprint=parsed.CommitmentFingerprint,PackageSha256=parsed.Package.Sha256,SignedPayloadBase64=parsed.PayloadBase64,
                        SignatureBase64=parsed.SignatureBase64,PublicKeyPem=parsed.PublicKeyPem,IntroducedCommitment=1,ImportedAt=now});
                }
                await db.SaveChangesAsync(ct);
            }
        }
        var pages=PrivateQuestions(b).SelectMany(q=>q.Frozen!.Pages.Select(p=>new PrivateRecordTransferPage(q.Item.QuestionGid,p.Order,p.ContentType,p.ByteLength,p.Sha256,p.ReceivedAt))).ToArray();
        IReadOnlyList<PrivateRecordTransferQuestionPreview>? questionPreview=null;
        if(a.SchemaVersion==MixedSchemaVersion)questionPreview=b.Questions.Select(q=>
        {
            using var doc=JsonDocument.Parse(q.Snapshot.ContentJson);
            return new PrivateRecordTransferQuestionPreview(q.Item.QuestionGid,Api.Text(doc.RootElement,"type"),q.Frozen?.Pages.Count??0);
        }).ToArray();
        return new(parsed.Package.Sha256,parsed.CommitmentFingerprint,a.SourceCenterId,sourceAccount,a.TargetCenterId,owner,a.SigningKeyFingerprint,
            gid,r.PaperGid,b.Questions.Count,pages.Length,pages.Sum(p=>p.ByteLength),r.Score,r.FullScore,b.Questions.Count(q=>q.Answer.PendingReview!=0),existing,pages,Questions:questionPreview);
    }
}
