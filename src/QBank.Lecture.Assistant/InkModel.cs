namespace QBank.Lecture.Assistant;

internal record InkPoint(float X,float Y,float Pressure=1);
internal sealed record InkStroke(uint Argb,float Width,List<InkPoint> Points);

/// <summary>One live presentation's ink. No filesystem reads or writes, including legacy ink.</summary>
internal sealed class InkBook
{
    readonly Dictionary<int,InkPage> pages=new();
    // Keep all currently drawn pages, but bound the retained undo/redo references across the entire book.
    readonly LinkedList<History> history=new();
    int historyPoints;
    internal const int MaxStrokes=500,MaxPoints=40000,MaxPageHistory=25,MaxHistoryEntries=256,MaxHistoryPoints=1_000_000;
    internal int PageCount=>pages.Count;
    internal int HistoryCount=>history.Count;
    internal int HistoryPoints=>historyPoints;
    internal InkPage Page(int id)
    {
        if(id<=0)throw new ArgumentOutOfRangeException(nameof(id));
        if(!pages.TryGetValue(id,out var page))pages[id]=page=new InkPage(this);
        return page;
    }
    internal void Clear()
    {
        foreach(var page in pages.Values)page.Reset();
        pages.Clear();
    }

    // Snapshots reference immutable-by-convention strokes, not additional copies of their point arrays.
    // Charging the full point count per snapshot conservatively bounds even histories with no sharing.
    internal sealed class History(List<InkStroke> snapshot,LinkedList<History> stack)
    {
        internal readonly List<InkStroke> Snapshot=snapshot;
        internal readonly LinkedList<History> Stack=stack;
        internal readonly int Points=snapshot.Sum(s=>s.Points.Count);
        internal LinkedListNode<History>? StackNode,GlobalNode;
    }
    internal void Push(LinkedList<History> stack,List<InkStroke> strokes)
    {
        var entry=new History([..strokes],stack);
        entry.StackNode=stack.AddLast(entry);
        entry.GlobalNode=history.AddLast(entry);
        historyPoints+=entry.Points;
        while(stack.Count>MaxPageHistory)Drop(stack.First!.Value);
        while(history.Count>MaxHistoryEntries||historyPoints>MaxHistoryPoints)Drop(history.First!.Value);
    }
    internal void Drop(History entry)
    {
        if(entry.GlobalNode==null)return;
        entry.Stack.Remove(entry.StackNode!);
        history.Remove(entry.GlobalNode);
        historyPoints-=entry.Points;
        entry.StackNode=entry.GlobalNode=null;
    }
    internal void DropAll(LinkedList<History> stack)
    {
        while(stack.First is { } first)Drop(first.Value);
    }
}

internal sealed class InkPage(InkBook book)
{
    readonly List<InkStroke> strokes=[];
    readonly LinkedList<InkBook.History> undo=new(),redo=new();
    int points;
    bool erasing,eraseRemembered;
    internal IReadOnlyList<InkStroke> Strokes=>strokes;
    internal bool CanUndo=>undo.Count>0;
    internal bool CanRedo=>redo.Count>0;
    internal int PointCount=>points;
    static bool Valid(InkPoint p)=>float.IsFinite(p.X)&&float.IsFinite(p.Y)&&float.IsFinite(p.Pressure)&&p.X is >=0 and <=1&&p.Y is >=0 and <=1&&p.Pressure is >=0 and <=1;
    void Remember()
    {
        book.DropAll(redo);
        book.Push(undo,strokes);
    }
    internal bool Add(InkStroke stroke)
    {
        if(!float.IsFinite(stroke.Width)||stroke.Width<=0||stroke.Width>.06f||
            stroke.Points.Count<1||stroke.Points.Count>InkBook.MaxPoints-points||strokes.Count>=InkBook.MaxStrokes||!stroke.Points.All(Valid))return false;
        EndErase();Remember();
        strokes.Add(stroke with{Points=[..stroke.Points]});points+=stroke.Points.Count;
        return true;
    }
    static float Distance(InkPoint p,InkPoint a,InkPoint b,float aspect)
    {
        float dx=(b.X-a.X)*aspect,dy=b.Y-a.Y,x=(p.X-a.X)*aspect,y=p.Y-a.Y;
        float t=Math.Clamp((x*dx+y*dy)/Math.Max(.0000001f,dx*dx+dy*dy),0,1);
        return MathF.Sqrt((x-t*dx)*(x-t*dx)+(y-t*dy)*(y-t*dy));
    }
    static bool Hit(InkStroke stroke,InkPoint p,float aspect)
    {
        float radius=.035f+stroke.Width/2;
        if(stroke.Points.Count==1)return Distance(p,stroke.Points[0],stroke.Points[0],aspect)<radius;
        for(int i=1;i<stroke.Points.Count;i++)if(Distance(p,stroke.Points[i-1],stroke.Points[i],aspect)<radius)return true;
        return false;
    }
    internal void BeginErase(){erasing=true;eraseRemembered=false;}
    internal void EndErase(){erasing=eraseRemembered=false;}
    internal bool Erase(InkPoint p,float aspect)
    {
        if(!Valid(p)||!float.IsFinite(aspect)||aspect<=0)return false;
        // The first actual hit starts one history operation. Empty gestures leave history unchanged.
        if(!strokes.Any(s=>Hit(s,p,aspect)))return false;
        if(!erasing||!eraseRemembered){Remember();eraseRemembered=erasing;}
        for(int i=strokes.Count-1;i>=0;i--)
            if(Hit(strokes[i],p,aspect)){points-=strokes[i].Points.Count;strokes.RemoveAt(i);}
        return true;
    }
    internal void Clear(){EndErase();if(strokes.Count==0)return;Remember();strokes.Clear();points=0;}
    internal void Undo()
    {
        EndErase();
        if(undo.Last is not { } last)return;
        var previous=last.Value.Snapshot;
        book.Drop(last.Value);book.Push(redo,strokes);
        Restore(previous);
    }
    internal void Redo()
    {
        EndErase();
        if(redo.Last is not { } last)return;
        var next=last.Value.Snapshot;
        book.Drop(last.Value);book.Push(undo,strokes);
        Restore(next);
    }
    void Restore(List<InkStroke> snapshot)
    {
        strokes.Clear();strokes.AddRange(snapshot);points=strokes.Sum(s=>s.Points.Count);
    }
    internal void Reset()
    {
        EndErase();book.DropAll(undo);book.DropAll(redo);strokes.Clear();points=0;
    }
}
