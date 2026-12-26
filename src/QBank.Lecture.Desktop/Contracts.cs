using System.Text.Json;
using System.Text.Json.Serialization;
namespace QBank.Lecture;

public static class Contract
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public const double Width = 1000, BoardHeight = 480;
    public const int BoardPages = 12;
    public const int MaxStrokes = 400, MaxPoints = 30000, MaxPerStroke = 4000, MaxNotes = 100, MaxNoteChars = 2000;
    public static T Clone<T>(T value) => JsonSerializer.Deserialize<T>(JsonSerializer.Serialize(value, Json), Json)!;
    public static string Encode(string s) => Uri.EscapeDataString(s);
}
public record LoginResult(string AccountId, string Identifier, string AccessToken, long ExpiresAt);
public record LaunchTarget(string PaperGid, string QuestionGid, int LessonStep);
public record PaperList(PaperSummary[] Papers);
public record PaperSummary(string Gid, string Name, bool Published, bool Disabled);
public record Paper(string Gid, string Name, bool Published, Question[] Questions);
public record Question(string Gid, string PaperGid, int Position, string Type, string Stem, string Material,
    JsonElement Options, string Answer, string Analysis, string Knowledge, bool Disabled)
{
    public string Keywords {get;init;}="";
    public HistoryReview? History {get;init;}
    public IEnumerable<(string Key, string Text)> Choices()
    {
        if (Options.ValueKind != JsonValueKind.Array) yield break;
        int i = 0;
        foreach (var el in Options.EnumerateArray())
        {
            var key = ((char)('A' + i++)).ToString();
            if (el.ValueKind == JsonValueKind.String) yield return (key, el.GetString() ?? "");
            else if (el.ValueKind == JsonValueKind.Object)
            {
                string Get(string name) => el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
                var k = Get("key"); if (k.Length == 0) k = Get("k");
                var t = Get("text"); if (t.Length == 0) t = Get("t");
                yield return (k.Length == 0 ? key : k, t);
            }
        }
    }
}
public record AnnotationContext(string PaperGid, string QuestionGid, string QuestionPaperGid,
    Dictionary<string,string> Fingerprints)
{
    public string RecordGid {get;init;}="";
    public string RecordContentFingerprint {get;init;}="";
    public Dictionary<string,string> SnapshotFingerprints {get;init;}=new(StringComparer.Ordinal);
    public Dictionary<string,string> ItemFingerprints {get;init;}=new(StringComparer.Ordinal);
}
public record Scope(string PaperGid, string RecordGid, string QuestionGid, string PageKey, int LessonStep, string ContentFingerprint)
{
    public static Scope Board(string paper, int page)
    {
        if (string.IsNullOrWhiteSpace(paper) || page < 1 || page > Contract.BoardPages) throw new ArgumentOutOfRangeException(nameof(page));
        return new(paper, "", "", page == 1 ? "paper-whiteboard:v1" : "paper-whiteboard:v1:" + page, -1, "paper-whiteboard-v1");
    }
    public static Scope Native(string paper, string question, string view, string fingerprint, string geometry)
    {
        if (view is not ("question" or "answer" or "analysis" or "material")) throw new ArgumentException("未知题面模式");
        if (fingerprint.Length > 100 || geometry.Length > 24) throw new ArgumentException("版本指纹超限");
        return new(paper, "", question, $"native:{view}:layout-v1", -1, fingerprint + ":" + geometry);
    }
    public static Scope HistoryBoard(string paper,string record,int page)
    {
        if(string.IsNullOrWhiteSpace(record)||page<1||page>Contract.BoardPages)throw new ArgumentException("历史白板范围无效");
        return new(paper,record,"",page==1?"record-whiteboard:v1":"record-whiteboard:v1:"+page,-1,"record-whiteboard-v1");
    }
    public static Scope NativeHistory(string paper,string record,string question,string view,string fingerprint,string geometry)
    {
        if(string.IsNullOrWhiteSpace(record)||string.IsNullOrWhiteSpace(question))throw new ArgumentException("历史题面缺少记录或题目");
        return Native(paper,question,view,fingerprint,geometry) with {RecordGid=record};
    }
    public static Scope NativeLesson(string paper,string record,string question,LessonStep step,string fingerprint,string geometry)
    {
        if(string.IsNullOrWhiteSpace(question)||!LessonPlayback.ValidStepId(step.StepId)||fingerprint.Length!=64||geometry.Length>24)
            throw new ArgumentException("讲稿批注范围无效");
        // A stable stepId is the primary identity. Index is display/navigation only.
        // The step-content digest and measured layout prevent old ink appearing on changed material.
        return new(paper,record,question,"native:lesson:layout-v1:"+step.StepId,-1,
            fingerprint+":"+LessonPlayback.StepDigest(step)+":"+geometry);
    }
    public string Query() => string.Join("&", new[] {
        ("paperGid", PaperGid), ("recordGid", RecordGid), ("questionGid", QuestionGid),
        ("pageKey", PageKey), ("lessonStep", LessonStep.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        ("contentFingerprint", ContentFingerprint)
    }.Where(p => p.Item2.Length > 0).Select(p => Contract.Encode(p.Item1) + "=" + Contract.Encode(p.Item2)));
}
public sealed class AnnotationDoc
{
    public int Version {get;set;} = 1;
    public CanvasInfo Canvas {get;set;} = new();
    public List<InkStroke> Strokes {get;set;} = [];
    public List<InkNote> TextNotes {get;set;} = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string? BoardBackground {get;set;}
    [JsonExtensionData] public Dictionary<string,JsonElement>? Extra {get;set;}
    public static AnnotationDoc Empty(double height, bool board=false) => new() { Canvas = new() { Height = height }, BoardBackground = board ? "white" : null };
    public void Validate(double expectedHeight)
    {
        if (Canvas is null || Canvas.Version != 1 || Canvas.Transform != "normalized-v1" || Math.Abs(Canvas.Width - Contract.Width) > .01 || Math.Abs(Canvas.Height - expectedHeight) > .01)
            throw new InvalidDataException("批注版面尺寸或版本不一致，禁止覆盖。");
        if (Strokes is null || TextNotes is null || Strokes.Count > Contract.MaxStrokes || TextNotes.Count > Contract.MaxNotes)
            throw new InvalidDataException("批注超过上限。");
        int pts=0, chars=0;
        foreach (var s in Strokes)
        {
            if (s is null || s.Points is null || s.Points.Count is 0 or > Contract.MaxPerStroke || s.Tool is not ("pen" or "highlighter" or "eraser") || !ValidColor(s.Color) || !double.IsFinite(s.Width) || s.Width is < .5 or > 128)
                throw new InvalidDataException("无效笔迹。");
            pts += s.Points.Count;
            if (s.Points.Any(p => p is null || p.Length!=2 || p.Any(x => !double.IsFinite(x) || x is <0 or >1))) throw new InvalidDataException("无效笔迹坐标。");
        }
        foreach (var n in TextNotes)
        {
            if (n is null || !double.IsFinite(n.X) || !double.IsFinite(n.Y) || n.X is <0 or >1 || n.Y is <0 or >1 || !ValidColor(n.Color) || !double.IsFinite(n.FontSize) || n.FontSize is <8 or >160 || string.IsNullOrWhiteSpace(n.Text) || n.Text.Length>Contract.MaxNoteChars)
                throw new InvalidDataException("无效文字批注。");
            chars += n.Text.Length;
        }
        if (pts > Contract.MaxPoints || chars > 20000) throw new InvalidDataException("批注超过上限。");
    }
    private static bool ValidColor(string? s) => s is {Length:7} && s[0]=='#' && s.Skip(1).All(Uri.IsHexDigit);
}
public sealed class CanvasInfo { public int Version {get;set;}=1; public double Width {get;set;}=1000; public double Height {get;set;}=480; public string Transform {get;set;}="normalized-v1"; }
public sealed class InkStroke
{
    public string Id {get;set;}=Guid.NewGuid().ToString("N");
    public string Tool {get;set;}="pen";
    public string Color {get;set;}="#7C3AED";
    public double Width {get;set;}=3;
    public List<double[]> Points {get;set;}=[];
    [JsonExtensionData] public Dictionary<string,JsonElement>? Extra {get;set;}
}
public sealed class InkNote
{
    public string Id {get;set;}=Guid.NewGuid().ToString("N");
    public double X {get;set;} public double Y {get;set;}
    public string Text {get;set;}="";
    public string Color {get;set;}="#111827"; public double FontSize {get;set;}=22;
    [JsonExtensionData] public Dictionary<string,JsonElement>? Extra {get;set;}
}
public record AnnotationRow(string Id, int Rev, AnnotationDoc Payload);
public record AnnotationRead(AnnotationRow? Annotation, int Rev);
public record AnnotationWrite(bool Ok, AnnotationRow Annotation, int Rev);
