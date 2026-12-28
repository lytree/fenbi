namespace QBank.Server.Contracts;

/// <summary>S3 user-selected paragraphs and outline only. No automatic material inference or scoring.</summary>
public static class EssayStudyContract
{
    public const int SchemaVersion=1;
    public sealed record ParagraphRef(string MaterialGid,string ParagraphId);
    public sealed record Selection(ParagraphRef Reference,string Tag,string Note);
    public sealed record OutlineNode(string Id,string Title,string Text,ParagraphRef[] References);
    public sealed record Document(Selection[] Selections,OutlineNode[] Outline);

    public static string? Validate(Document document,EssayTrainingContract.Paper paper)
    {
        if(document.Selections is null||document.Outline is null||document.Selections.Length>1000||document.Outline.Length>100)
            return "document";
        var allowed=paper.Materials.SelectMany(m=>m.ParagraphIds.Select(id=>(m.Gid,Id:id))).ToHashSet();
        bool Ref(ParagraphRef? r)=>r is not null&&allowed.Contains((r.MaterialGid,r.ParagraphId));
        if(document.Selections.Any(s=>s is null||!Ref(s.Reference)||s.Tag is null||s.Tag.Length>64||s.Note is null||s.Note.Length>20000))
            return "selections";
        if(document.Selections.Select(s=>(s.Reference.MaterialGid,s.Reference.ParagraphId)).Distinct().Count()!=document.Selections.Length)
            return "selections";
        if(document.Outline.Any(n=>n is null||string.IsNullOrWhiteSpace(n.Id)||n.Id.Length>160||
            n.Id.Any(c=>!char.IsAsciiLetterOrDigit(c)&&c is not ('-' or '_'))||
            n.Title is null||n.Title.Length>200||n.Text is null||n.Text.Length>20000||
            n.References is null||n.References.Length>100||n.References.Any(r=>!Ref(r))||
            n.References.Select(r=>(r.MaterialGid,r.ParagraphId)).Distinct().Count()!=n.References.Length))
            return "outline";
        if(document.Outline.Select(n=>n.Id).Distinct(StringComparer.Ordinal).Count()!=document.Outline.Length)return "outline";
        return null;
    }
}