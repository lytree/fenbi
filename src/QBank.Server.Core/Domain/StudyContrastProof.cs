using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QBank.Server.Contracts;
using static QBank.Server.Domain.StudyContrastContent;
using static QBank.Server.Domain.StudyContrastGroups;

namespace QBank.Server.Domain;

/// <summary>Server-issued, durable proof of the exact frozen material served to this account.
/// The 32-byte service key is never returned by an API; it must survive full host backups.
/// Proofs are not credentials or transferable between study spaces. They deliberately do not
/// sign a later user's selected option, self-assessment value, finish time or duration.</summary>
public static class StudyContrastProof
{
    private static readonly JsonSerializerOptions Json=JsonSerializerOptions.Web;
    private sealed record Scope(string Owner,string SpaceId,string Source,string GroupGid,long ContentRev,string ContentHash);
    private sealed record Choice(string ChoiceId,string ConfirmationHash,string Stem,ChoiceOption[] Options,
        string CorrectId,string Explanation);
    private sealed record Self(string Word,Member Reveal);
    private sealed record Material(string Version,Scope Scope,string Mode,string WordId,Choice? Choice,Self? Self);

    public static string SpaceId(byte[] key)
    {
        RequireKey(key);
        return Convert.ToHexStringLower(HMACSHA256.HashData(key,Encoding.UTF8.GetBytes("fenbi/contrast/space/v1")));
    }
    private static void RequireKey(byte[] key)
    {
        if(key is not { Length:32 })throw new ArgumentException("Contrast proof requires a durable 32-byte host key");
    }
    private static Scope For(byte[] key,string owner,Group group)=>new(owner,SpaceId(key),group.Source,
        group.GroupGid.ToLowerInvariant(),group.ContentRev,group.ContentHash);
    private static byte[] Digest(byte[] key,Material material)=>HMACSHA256.HashData(key,
        JsonSerializer.SerializeToUtf8Bytes(material,Json));
    private static string Sign(byte[] key,Material material)=>Convert.ToHexStringLower(Digest(key,material));
    private static string Text(JsonElement value,string field)=>value.GetProperty(field).GetString()!;
    private static string? OptionalText(JsonElement value,string field)=>
        value.TryGetProperty(field,out var text)&&text.ValueKind==JsonValueKind.String?text.GetString():null;

    /// <summary>Only call on a catalog projected from the current authenticated server database.
    /// No client-supplied definitions enter this signing surface.</summary>
    public static LearningCatalog AttachProofs(byte[] key,string owner,LearningCatalog catalog)
    {
        RequireKey(key);ArgumentException.ThrowIfNullOrWhiteSpace(owner);
        var groups=catalog.Groups.Select(row=>{
            var scope=For(key,owner,row.Group);
            var members=row.Group.Members.ToDictionary(m=>m.WordId,m=>Sign(key,new Material("contrast-proof-v1",
                scope,"self-assessment",m.WordId,null,new(m.Word,m))),StringComparer.Ordinal);
            var questions=row.Questions.Select(q=>{
                var s=q.Snapshot;
                var choice=new Choice(q.ChoiceId.ToLowerInvariant(),q.ConfirmationHash,s.Stem,s.Options.ToArray(),s.CorrectId,s.Explanation);
                return q with {Proof=Sign(key,new Material("contrast-proof-v1",scope,"choice",s.WordId,choice,null))};
            }).ToArray();
            return row with { Questions=Array.AsReadOnly(questions),
                MemberProofs=new System.Collections.ObjectModel.ReadOnlyDictionary<string,string>(members) };
        }).ToArray();
        return catalog with { Groups=Array.AsReadOnly(groups) };
    }

    /// <summary>Check all item proofs against this account and this host. No current catalog
    /// lookup: a previously served v3 snapshot stays valid after v4 edits or deletion.
    /// Tombstone authorization is separate (existing account-owned row + base revision).</summary>
    public static bool VerifySession(byte[] key,string owner,JsonElement payload)
    {
        RequireKey(key);
        if(string.IsNullOrWhiteSpace(owner)||StudyContrastSessionContract.Validate(payload)!=null)return false;
        if(payload.TryGetProperty("deletedAt",out _))return true;
        var scope=new Scope(owner,SpaceId(key),Text(payload,"source"),Text(payload,"groupGid").ToLowerInvariant(),
            (long)payload.GetProperty("contentRev").GetDecimal(),Text(payload,"contentHash"));
        foreach(var item in payload.GetProperty("items").EnumerateArray())
        {
            var snapshot=item.GetProperty("snapshot");
            var mode=Text(item,"mode");
            var word=Text(item,"wordId");
            Material material;
            if(mode=="choice")
            {
                var options=snapshot.GetProperty("options").EnumerateArray()
                    .Select(o=>new ChoiceOption(Text(o,"wordId"),Text(o,"text"))).ToArray();
                var choice=new Choice(Text(snapshot,"choiceId").ToLowerInvariant(),Text(snapshot,"confirmationHash"),
                    Text(snapshot,"stem"),options,Text(snapshot,"correctId"),Text(snapshot,"explanation"));
                material=new("contrast-proof-v1",scope,mode,word,choice,null);
            }
            else
            {
                var reveal=snapshot.GetProperty("reveal");
                var member=new Member(Text(reveal,"wordId"),Text(reveal,"sourceItemId"),Text(reveal,"word"),
                    Text(reveal,"meaning"),Text(reveal,"comparison"),Text(reveal,"collocation"),OptionalText(reveal,"example"));
                material=new("contrast-proof-v1",scope,mode,word,null,new(Text(snapshot,"word"),member));
            }
            var submitted=Convert.FromHexString(Text(snapshot,"proof"));
            if(!CryptographicOperations.FixedTimeEquals(Digest(key,material),submitted))return false;
        }
        return true;
    }
}
