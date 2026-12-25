using QBank.Lecture;
namespace QBank.Lecture.Assistant;
internal record InkPoint(float X,float Y,float Pressure=1);
internal sealed record InkStroke(uint Argb,float Width, List<InkPoint> Points);

/// <summary>New versioned native strokes. Old .isf.enc and server annotations are never opened or replaced.</summary>
internal sealed class InkBook(string root,string fingerprint)
{
    readonly Dictionary<int,InkPage> pages=new();
    readonly LinkedList<int> recency=new();
    readonly string folder=Path.Combine(root,fingerprint.Length==64&&fingerprint.All(Uri.IsHexDigit)?fingerprint:throw new ArgumentException("Invalid fingerprint"));
    internal const int MaxStrokes=500,MaxPoints=40000;
    internal InkPage Page(int id)
    {
        if(id<=0)throw new ArgumentOutOfRangeException(nameof(id));
        recency.Remove(id);recency.AddFirst(id);
        if(pages.TryGetValue(id,out var page))return page;
        page=new InkPage(Path.Combine(folder,id+".native-ink-v2.enc"));pages[id]=page;
        foreach(int old in recency.Reverse().ToArray()){if(pages.Count<=8)break;if(old!=id&&pages[old] is {Dirty:false,Failed:false}){pages.Remove(old);recency.Remove(old);}}
        return page;
    }
    internal void Flush(){foreach(var p in pages.Values)p.Save();}
    internal bool Failed=>pages.Values.Any(p=>p.Failed);
}
internal sealed class InkPage
{
    readonly string file;
    internal readonly List<InkStroke> Strokes=[];
    readonly Stack<List<InkStroke>> undo=new(),redo=new();
    internal bool Failed {get;private set;}
    internal bool Dirty {get;private set;}
    readonly bool corrupt;
    internal InkPage(string path)
    {
        file=path;
        if(!File.Exists(path))return;
        try
        {
            if(new FileInfo(path).Length>8_000_000)throw new InvalidDataException();
            using var r=new BinaryReader(new MemoryStream(Dpapi.Unprotect(File.ReadAllBytes(path))));
            if(r.ReadInt32()!=0x324B4E49)throw new InvalidDataException();
            int n=r.ReadInt32(),total=0;
            if(n<0||n>InkBook.MaxStrokes)throw new InvalidDataException();
            for(int i=0;i<n;i++)
            {
                uint color=r.ReadUInt32();float width=r.ReadSingle();int count=r.ReadInt32();
                if(!float.IsFinite(width)||width<=0||width>.06f||count<1||count>InkBook.MaxPoints-total)throw new InvalidDataException();
                var points=new List<InkPoint>(count);
                for(int j=0;j<count;j++){var p=new InkPoint(r.ReadSingle(),r.ReadSingle(),r.ReadSingle());if(!Valid(p))throw new InvalidDataException();points.Add(p);}
                total+=count;Strokes.Add(new(color,width,points));
            }
            if(r.BaseStream.Position!=r.BaseStream.Length)throw new InvalidDataException();
        }
        catch{Strokes.Clear();corrupt=true;Failed=true;}
    }
    static bool Valid(InkPoint p)=>float.IsFinite(p.X)&&float.IsFinite(p.Y)&&float.IsFinite(p.Pressure)&&p.X is >=0 and <=1&&p.Y is >=0 and <=1&&p.Pressure is >=0 and <=1;
    void Remember()
    {
        undo.Push([..Strokes]);redo.Clear();
        if(undo.Count>25){var keep=undo.Take(25).Reverse().ToArray();undo.Clear();foreach(var x in keep)undo.Push(x);}
    }
    internal bool Add(InkStroke stroke)
    {
        if(stroke.Points.Count<1||!stroke.Points.All(Valid)||Strokes.Count>=InkBook.MaxStrokes||Strokes.Sum(s=>s.Points.Count)+stroke.Points.Count>InkBook.MaxPoints)return false;
        Remember();Strokes.Add(stroke with{Points=[..stroke.Points]});Dirty=true;Save();return true;
    }
    static float Distance(InkPoint p,InkPoint a,InkPoint b,float aspect)
    {
        float dx=(b.X-a.X)*aspect,dy=b.Y-a.Y,x=(p.X-a.X)*aspect,y=p.Y-a.Y;
        float t=Math.Clamp((x*dx+y*dy)/Math.Max(.0000001f,dx*dx+dy*dy),0,1);
        return MathF.Sqrt((x-t*dx)*(x-t*dx)+(y-t*dy)*(y-t*dy));
    }
    internal bool Erase(InkPoint p,float aspect)
    {
        var hit=Strokes.LastOrDefault(s=>s.Points.Count==1?Distance(p,s.Points[0],s.Points[0],aspect)<.035f:s.Points.Zip(s.Points.Skip(1),(a,b)=>Distance(p,a,b,aspect)).Any(d=>d<.035f+s.Width/2));
        if(hit is null)return false;Remember();Strokes.Remove(hit);Dirty=true;Save();return true;
    }
    internal void Clear(){if(Strokes.Count==0)return;Remember();Strokes.Clear();Dirty=true;Save();}
    internal void Undo(){if(undo.TryPop(out var prev)){redo.Push([..Strokes]);Strokes.Clear();Strokes.AddRange(prev);Dirty=true;Save();}}
    internal void Redo(){if(redo.TryPop(out var next)){undo.Push([..Strokes]);Strokes.Clear();Strokes.AddRange(next);Dirty=true;Save();}}
    internal void Save()
    {
        if(!Dirty||corrupt)return;
        string temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            using var ms=new MemoryStream();using(var w=new BinaryWriter(ms,System.Text.Encoding.UTF8,true))
            {w.Write(0x324B4E49);w.Write(Strokes.Count);foreach(var s in Strokes){w.Write(s.Argb);w.Write(s.Width);w.Write(s.Points.Count);foreach(var p in s.Points){w.Write(p.X);w.Write(p.Y);w.Write(p.Pressure);}}}
            File.WriteAllBytes(temp,Dpapi.Protect(ms.ToArray()));File.Move(temp,file,true);Dirty=false;Failed=false;
        }
        catch{Failed=true;}
        finally{try{if(File.Exists(temp))File.Delete(temp);}catch{}}
    }
}