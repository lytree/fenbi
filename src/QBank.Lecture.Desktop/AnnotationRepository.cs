using System.IO;
using System.Text.Json;
namespace QBank.Lecture;

public sealed class PageState(Scope scope,double height,AnnotationDoc doc,int rev)
{
    public Scope Scope {get;}=scope;
    public double Height {get;}=height;
    public AnnotationDoc Doc {get;private set;}=doc;
    public int Rev {get;set;}=rev;
    public long Generation {get;private set;}
    public bool Dirty {get;set;}
    public bool Conflict {get;set;}
    public string Status {get;set;}="已读取";
    public bool Durable {get;set;}=true;
    private readonly List<AnnotationDoc> undo=[],redo=[];
    public bool CanUndo=>undo.Count>0;
    public bool CanRedo=>redo.Count>0;
    public void BeforeEdit(){undo.Add(Contract.Clone(Doc));if(undo.Count>30)undo.RemoveAt(0);redo.Clear();}
    public void Change(){Dirty=true;Generation++;Status="待同步";}
    public bool Undo(){if(!CanUndo)return false;redo.Add(Doc);Doc=undo[^1];undo.RemoveAt(undo.Count-1);Change();return true;}
    public bool Redo(){if(!CanRedo)return false;undo.Add(Doc);Doc=redo[^1];redo.RemoveAt(redo.Count-1);Change();return true;}
    public void Clear(){BeforeEdit();var bg=Doc.BoardBackground;Doc=AnnotationDoc.Empty(Height,bg is not null);Doc.BoardBackground=bg;Change();}
}

public sealed class AnnotationRepository(CenterClient center,DraftStore drafts)
{
    private readonly Dictionary<Scope,PageState> pages=[];
    private readonly SemaphoreSlim serial=new(1,1);
    public IReadOnlyCollection<PageState> Pages=>pages.Values;
    public async Task<PageState> Open(Scope scope,double height,bool board=false)
    {
        if(pages.TryGetValue(scope,out var page))return page;
        var draft=drafts.Load(scope);draft?.Payload.Validate(height);
        AnnotationRead? remote=null;
        try {remote=await center.Read(scope);}
        catch when(draft is not null){}
        if(remote is null && draft is null)throw new InvalidDataException("无法读取批注，不会覆盖为新空白页。");
        var remoteDoc=remote?.Annotation?.Payload??AnnotationDoc.Empty(height,board);
        remoteDoc.Validate(height);
        page=new(scope,height,remoteDoc,remote?.Rev??0);
        if(draft is not null)
        {
            if(remote is not null && EqualDoc(remoteDoc,draft.Payload))
                drafts.Remove(scope);
            else
            {
                page=new(scope,height,draft.Payload,draft.BaseRev){Dirty=true,Conflict=remote is not null && remote.Rev!=draft.BaseRev,
                    Status=remote is null?"本机待同步":remote.Rev!=draft.BaseRev?"版本冲突：保留本机稿":"本机待同步"};
            }
        }
        pages.Add(scope,page);return page;
    }
    private static bool EqualDoc(AnnotationDoc a,AnnotationDoc b)=>JsonSerializer.Serialize(a,Contract.Json)==JsonSerializer.Serialize(b,Contract.Json);
    public void Persist(PageState state)
    {
        if(!state.Dirty)return;
        try
        {
            state.Doc.Validate(state.Height);drafts.Save(state.Scope,state.Rev,state.Doc);
            state.Durable=true;if(!state.Conflict)state.Status="本机已保存 · 待同步";
        }
        catch(Exception){state.Durable=false;state.Status="本机保存失败，请勿关闭窗口";throw;}
    }
    public async Task Flush(CancellationToken ct=default)
    {
        await serial.WaitAsync(ct);
        try
        {
            foreach(var state in pages.Values.ToArray())
            {
                if(!state.Dirty||state.Conflict)continue;
                try {Persist(state);}
                catch {continue;}
                var snapshot=Contract.Clone(state.Doc);long generation=state.Generation;
                if(JsonSerializer.SerializeToUtf8Bytes(snapshot,Contract.Json).Length>900_000)
                {state.Status="批注接近 1 MB 上限；请分板";continue;}
                try
                {
                    var result=await center.Write(state.Scope,state.Rev,snapshot,ct);
                    if(!result.Ok)throw new InvalidDataException("服务器未确认保存");
                    state.Rev=result.Rev;
                    if(state.Generation==generation)
                    {
                        drafts.Remove(state.Scope);state.Dirty=false;state.Status="已同步";
                    }
                    else {Persist(state);}
                }
                catch(ServerException e) when(e.Status==409)
                {state.Conflict=true;state.Status="版本冲突：保留本机稿（未覆盖服务器）";}
                catch(Exception) {state.Status="同步失败：本机稿已保护";}
            }
        }
        finally{serial.Release();}
    }
    public async Task<PageState> UseServer(Scope scope)
    {
        if(!pages.TryGetValue(scope,out var state)||!state.Conflict)throw new InvalidOperationException("没有版本冲突");
        var read=await center.Read(scope);var doc=read.Annotation?.Payload??AnnotationDoc.Empty(state.Height,scope.QuestionGid.Length==0);
        doc.Validate(state.Height);drafts.Remove(scope);
        var replacement=new PageState(scope,state.Height,doc,read.Rev);
        pages[scope]=replacement;return replacement;
    }
    public async Task<PageState> KeepLocal(Scope scope)
    {
        if(!pages.TryGetValue(scope,out var state)||!state.Conflict)throw new InvalidOperationException("没有版本冲突");
        // 用户明确确认后才读取最新 rev；不使用强制 overwrite，若服务器再次变化仍返回 409。
        var latest=await center.Read(scope);state.Rev=latest.Rev;state.Conflict=false;Persist(state);await Flush();return state;
    }
}
