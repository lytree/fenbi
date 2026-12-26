using System.Text;
using System.Text.Json;

namespace QBank.Server.Contracts;

/// <summary>
/// M5 contrast_session v1 structural and semantic contract. A confirmation hash is a binding
/// fingerprint, not authority to create a human-confirmed choice: intake must additionally
/// verify the frozen choice in the owner/group/version's trusted content history.
/// </summary>
public static class StudyContrastSessionContract
{
    public const string Entity="contrast_session";
    public const int SchemaVersion=1;
    private const long MaxSafeInteger=9_007_199_254_740_991;
    private const long MaxUtcMillis=253_402_300_799_999;

    public sealed record MutationDecision(string Status,int Rev,string? Code=null);

    /// <summary>Validation errors contain only a field path, never the captured text or user answer.</summary>
    public static string? Validate(JsonElement payload)
    {
        if(payload.ValueKind!=JsonValueKind.Object ||
            Encoding.UTF8.GetByteCount(payload.GetRawText())>1_048_576 || !UniqueFields(payload)) return "payload";
        if(!Integer(payload,"schemaVersion",1,1))return "schemaVersion";
        if(payload.TryGetProperty("deletedAt",out var deleted))
            return Int(deleted,1,MaxUtcMillis)&&payload.EnumerateObject().Count()==2?null:"deletedAt";
        if(!Integer(payload,"finishedAt",1,MaxUtcMillis))return "finishedAt";
        if(!String(payload,"source",20) || Text(payload,"source") is not ("legacy" or "workspace"))return "source";
        if(!Gid(payload,"groupGid"))return "groupGid";
        if(!Integer(payload,"contentRev",0,MaxSafeInteger))return "contentRev";
        if(!Hash(payload,"contentHash"))return "contentHash";
        if(!payload.TryGetProperty("items",out var items)||items.ValueKind!=JsonValueKind.Array||
            items.GetArrayLength() is <1 or >1000)return "items";

        var ids=new HashSet<Guid>();
        foreach(var item in items.EnumerateArray())
        {
            if(item.ValueKind!=JsonValueKind.Object)return "items";
            if(!Gid(item,"itemId")||!ids.Add(Guid.ParseExact(Text(item,"itemId"),"D")))return "items.itemId";
            if(!String(item,"wordId",160))return "items.wordId";
            if(!String(item,"mode",20)||Text(item,"mode") is not ("choice" or "self-assessment"))return "items.mode";
            if(!item.TryGetProperty("durationMs",out var duration)||
                duration.ValueKind!=JsonValueKind.Null&&!Int(duration,0,MaxSafeInteger))return "items.durationMs";
            if(!item.TryGetProperty("correctId",out var correct)||!item.TryGetProperty("selectedId",out var selected))
                return "items.correctId/selectedId";
            if(!item.TryGetProperty("snapshot",out var snapshot)||snapshot.ValueKind!=JsonValueKind.Object)
                return "items.snapshot";
            if(!Hash(snapshot,"proof"))return "items.snapshot.proof";
            if(!MatchesParent(payload,item,snapshot))return "items.snapshot.scope";
            if(Text(item,"mode")=="choice")
            {
                if(Text(payload,"source")!="workspace")return "items.mode";
                if(!String(item,"correctId",160)||!String(snapshot,"correctId",160)||
                    Text(item,"correctId")!=Text(item,"wordId")||
                    Text(item,"correctId")!=Text(snapshot,"correctId"))return "items.correctId";
                if(selected.ValueKind!=JsonValueKind.Null&&!String(item,"selectedId",160))return "items.selectedId";
                if(!Gid(snapshot,"choiceId"))return "items.snapshot.choiceId";
                if(!Hash(snapshot,"confirmationHash"))return "items.snapshot.confirmationHash";
                if(!String(snapshot,"stem",4096)||!String(snapshot,"explanation",4096,true))
                    return "items.snapshot.stem/explanation";
                if(snapshot.TryGetProperty("value",out _)||snapshot.TryGetProperty("reveal",out _))
                    return "items.snapshot";
                if(!snapshot.TryGetProperty("options",out var options)||options.ValueKind!=JsonValueKind.Array||
                    options.GetArrayLength() is <2 or >8)return "items.snapshot.options";
                var words=new Dictionary<string,string>(StringComparer.Ordinal);
                var displays=new HashSet<string>(StringComparer.Ordinal);
                foreach(var option in options.EnumerateArray())
                {
                    if(option.ValueKind!=JsonValueKind.Object||!String(option,"wordId",160)||!String(option,"text",1024)||
                        !words.TryAdd(Text(option,"wordId"),Text(option,"text"))||
                        !displays.Add(Text(option,"text").Trim()))return "items.snapshot.options";
                }
                if(!words.TryGetValue(Text(item,"correctId"),out var word))return "items.correctId";
                if(Text(snapshot,"stem").Contains(word.Trim(),StringComparison.Ordinal))return "items.snapshot.stem";
                if(selected.ValueKind!=JsonValueKind.Null&&!words.ContainsKey(Text(item,"selectedId")))return "items.selectedId";
            }
            else
            {
                if(correct.ValueKind!=JsonValueKind.Null||selected.ValueKind!=JsonValueKind.Null)
                    return "items.correctId/selectedId";
                if(!String(snapshot,"word",1024))return "items.snapshot.word";
                // Mere reveal/skipping self-assessment is not a recorded item. Only an active known/unsure counts.
                if(!String(snapshot,"value",20)||Text(snapshot,"value") is not ("known" or "unsure"))return "items.snapshot.value";
                if(snapshot.TryGetProperty("options",out _)||snapshot.TryGetProperty("correctId",out _)||
                    snapshot.TryGetProperty("confirmationHash",out _)||snapshot.TryGetProperty("choiceId",out _)||
                    snapshot.TryGetProperty("stem",out _))return "items.snapshot";
                if(!snapshot.TryGetProperty("reveal",out var reveal)||reveal.ValueKind!=JsonValueKind.Object||
                    !String(reveal,"wordId",160)||Text(reveal,"wordId")!=Text(item,"wordId")||
                    !String(reveal,"sourceItemId",160)||!String(reveal,"word",1024)||
                    Text(reveal,"word")!=Text(snapshot,"word")||
                    !String(reveal,"meaning",16000)||!String(reveal,"comparison",16000,true)||
                    !String(reveal,"collocation",16000,true)||
                    reveal.TryGetProperty("example",out var example)&&example.ValueKind!=JsonValueKind.Null&&
                    !String(reveal,"example",16000,true))return "items.snapshot.reveal";
            }
        }
        return null;
    }

    /// <summary>Pure owner-row decision. Caller holds the same account transaction/lock as sync,
    /// provides the authoritative current row and retains the original gid/revision/sequence.
    /// Full payload equality is intentional (unknown extensions preserved).</summary>
    public static MutationDecision ClassifyMutation(int baseRev,int? currentRev,
        JsonElement? currentPayload,JsonElement payload)
    {
        if(baseRev<0||Validate(payload)!=null)return new("rejected",currentRev??0,"VALIDATION_FAILED");
        if(currentRev is null)
        {
            if(currentPayload is not null)throw new ArgumentException("Current row/revision mismatch");
            if(payload.TryGetProperty("deletedAt",out _))return new("rejected",0,"NOT_FOUND");
            if(baseRev!=0)return new("conflict",0);
            return new("create",1);
        }
        if(currentRev<1||currentPayload is not { } existing||Validate(existing)!=null)
            throw new ArgumentException("Invalid current contrast row");
        if(JsonElement.DeepEquals(existing,payload))return new("unchanged",currentRev.Value);
        if(existing.TryGetProperty("deletedAt",out _))return new("rejected",currentRev.Value,"STUDY_SESSION_DELETED");
        if(!payload.TryGetProperty("deletedAt",out _))
            return new("rejected",currentRev.Value,"IMMUTABLE_SESSION");
        if(baseRev!=currentRev)return new("conflict",currentRev.Value);
        return new("delete",checked(currentRev.Value+1));
    }

    private static bool MatchesParent(JsonElement payload,JsonElement item,JsonElement snapshot)
    {
        // Snapshot factories may include these redundant scope fields; they must not
        // contradict the single source/group/revision and owning word of the envelope.
        foreach(var name in new[]{"source","contentHash"})
            if(snapshot.TryGetProperty(name,out var value)&&
                (value.ValueKind!=JsonValueKind.String||value.GetString()!=Text(payload,name)))return false;
        if(snapshot.TryGetProperty("groupGid",out var group)&&(!Gid(snapshot,"groupGid")||
            !Text(snapshot,"groupGid").Equals(Text(payload,"groupGid"),StringComparison.OrdinalIgnoreCase)))return false;
        if(snapshot.TryGetProperty("contentRev",out var revision)&&(!Int(revision,0,MaxSafeInteger)||
            revision.GetDecimal()!=payload.GetProperty("contentRev").GetDecimal()))return false;
        if(snapshot.TryGetProperty("wordId",out _)&&(!String(snapshot,"wordId",160)||
            Text(snapshot,"wordId")!=Text(item,"wordId")))return false;
        return true;
    }
    private static string Text(JsonElement value,string name)=>value.GetProperty(name).GetString()!;
    private static bool Gid(JsonElement value,string name)=>String(value,name,36)&&StudySessionContract.IsGid(Text(value,name));
    private static bool Hash(JsonElement value,string name)=>String(value,name,64)&&
        Text(value,name).Length==64&&Text(value,name).All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f');
    private static bool String(JsonElement element,string name,int max,bool empty=false)=>
        element.TryGetProperty(name,out var value)&&value.ValueKind==JsonValueKind.String&&
        value.GetString() is {} str&&str.Length<=max&&(empty||!string.IsNullOrWhiteSpace(str));
    private static bool Integer(JsonElement value,string name,long min,long max)=>
        value.TryGetProperty(name,out var number)&&Int(number,min,max);
    private static bool Int(JsonElement value,long min,long max)=>value.ValueKind==JsonValueKind.Number&&
        value.TryGetDecimal(out var number)&&number==decimal.Truncate(number)&&number>=min&&number<=max;
    private static bool UniqueFields(JsonElement value)
    {
        if(value.ValueKind==JsonValueKind.Object)
        {
            var fields=new HashSet<string>(StringComparer.Ordinal);
            return value.EnumerateObject().All(p=>fields.Add(p.Name)&&UniqueFields(p.Value));
        }
        return value.ValueKind!=JsonValueKind.Array||value.EnumerateArray().All(UniqueFields);
    }
}
