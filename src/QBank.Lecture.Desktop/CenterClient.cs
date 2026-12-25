using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text;
using System.Text.RegularExpressions;

namespace QBank.Lecture;

public sealed class ServerException(int status, string message):Exception(message) { public int Status {get;}=status; }
public sealed class CenterClient : IDisposable
{
    private readonly HttpClient http;
    public Uri Origin {get;}
    public LoginResult? Session {get;private set;}
    public CenterClient(Uri origin, HttpMessageHandler? handler=null)
    {
        Origin=LaunchTicket.NormalizeOrigin(origin.ToString());
        http = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false }) { Timeout=TimeSpan.FromSeconds(12) };
    }
    public async Task LoginAsync(string identifier, string password, CancellationToken ct=default)
    {
        var data = await Send<LoginResult>(HttpMethod.Post,"/v1/auth/login",new {identifier=identifier.Trim(),password},false,ct).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(data.AccountId)||string.IsNullOrWhiteSpace(data.AccessToken))throw new InvalidDataException("中心登录响应缺少身份");
        Session=data;
    }
    internal void UseSession(LoginResult session){if(string.IsNullOrWhiteSpace(session.AccountId)||string.IsNullOrWhiteSpace(session.AccessToken))throw new InvalidDataException("缺少身份");Session=session;}
    public Task<PaperList> Papers(CancellationToken ct=default) => Send<PaperList>(HttpMethod.Get,"/v1/editor/papers",null,true,ct);
    public Task<Paper> Paper(string paper,CancellationToken ct=default) => Send<Paper>(HttpMethod.Get,"/v1/editor/papers/"+Contract.Encode(paper)+"?includeDisabled=false",null,true,ct);
    public Task<AnnotationContext> Context(string paper,string question="",CancellationToken ct=default) =>
        Send<AnnotationContext>(HttpMethod.Get,"/v1/editor/annotation-context?paperGid="+Contract.Encode(paper)+(question.Length>0?"&questionGid="+Contract.Encode(question):""),null,true,ct);
    public Task<LessonResponse> Lesson(string question,CancellationToken ct=default) =>
        Send<LessonResponse>(HttpMethod.Get,"/v1/lessons/"+Contract.Encode(question),null,true,ct);
    public Task<RecordList> Records(int offset=0,CancellationToken ct=default) =>
        Send<RecordList>(HttpMethod.Get,"/v1/records?limit=100&offset="+Math.Max(0,offset),null,true,ct);
    public Task<RecordDetail> Record(string record,CancellationToken ct=default) =>
        Send<RecordDetail>(HttpMethod.Get,"/v1/records/"+Contract.Encode(record)+"?snapshotOnly=true",null,true,ct);
    public Task<AnnotationContext> HistoryContext(string record,CancellationToken ct=default) =>
        Send<AnnotationContext>(HttpMethod.Get,"/v1/editor/annotation-context?recordGid="+Contract.Encode(record),null,true,ct);
    public Task<LaunchTarget> Redeem(LaunchTicket ticket,CancellationToken ct=default)
    {
        if (ticket.Profile!=LaunchTicket.ProfileFor(Origin))throw new InvalidOperationException("启动票据不属于当前可信中心");
        return Send<LaunchTarget>(HttpMethod.Post,"/v1/editor/lecture-launches/redeem",new {ticket=ticket.Ticket},true,ct);
    }
    public Task<AnnotationRead> Read(Scope scope,CancellationToken ct=default) => Send<AnnotationRead>(HttpMethod.Get,"/v1/editor/annotations?"+scope.Query(),null,true,ct);
    public Task<AnnotationWrite> Write(Scope scope,int rev,AnnotationDoc payload,CancellationToken ct=default) =>
        Send<AnnotationWrite>(HttpMethod.Put,"/v1/editor/annotations",new {scope,baseRev=rev,payload},true,ct);
    public Task<QBank.Rendering.FormulaBatchResult> Formulas(IEnumerable<QBank.Rendering.FormulaRequest> items,CancellationToken ct=default) =>
        Send<QBank.Rendering.FormulaBatchResult>(HttpMethod.Post,"/v1/rendering/formulas",new {items},true,ct);
    public async Task<string> FormulaSvg(string key,CancellationToken ct=default) => Encoding.UTF8.GetString(await Bytes("/v1/rendering/formulas/"+key,2_000_000,ct).ConfigureAwait(false));
    public async Task<byte[]> Media(string src,CancellationToken ct=default)
    {
        if (Uri.TryCreate(src,UriKind.Absolute,out var u) && u.Scheme is "http" or "https")
        {
            if (u.GetLeftPart(UriPartial.Authority).ToLowerInvariant()!=Origin.GetLeftPart(UriPartial.Authority).ToLowerInvariant() || u.UserInfo.Length!=0)
                throw new InvalidDataException("外部图片未加载");
            src=u.AbsolutePath;
        }
        if (!src.StartsWith('/') && Regex.IsMatch(src,@"^v1/files/[A-Za-z0-9_-]{1,128}$"))src="/"+src;
        if (!Regex.IsMatch(src,@"^/v1/files/[A-Za-z0-9_-]{1,128}$"))throw new InvalidDataException("只允许中心媒体资源");
        return await Bytes(src,16_000_000,ct).ConfigureAwait(false);
    }
    private HttpRequestMessage Request(HttpMethod method,string path,bool auth,object? data)
    {
        if (!path.StartsWith("/v1/",StringComparison.Ordinal) || path.Contains("\\") || path.Contains('#'))throw new ArgumentException("不允许的请求地址");
        var uri=new Uri(Origin,path);
        if(uri.GetLeftPart(UriPartial.Authority)!=Origin.GetLeftPart(UriPartial.Authority))throw new InvalidOperationException("跨服务器请求");
        var req=new HttpRequestMessage(method,uri);
        if(auth)
        {
            if(Session is null)throw new InvalidOperationException("请先登录中心");
            req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",Session.AccessToken);
        }
        if(data is not null)req.Content=JsonContent.Create(data,options:Contract.Json);
        return req;
    }
    private async Task<T> Send<T>(HttpMethod method,string path,object? data,bool auth,CancellationToken ct)
    {
        using var req=Request(method,path,auth,data);
        using var rsp=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,ct).ConfigureAwait(false);
        if(!rsp.IsSuccessStatusCode)throw new ServerException((int)rsp.StatusCode,$"中心请求失败（{(int)rsp.StatusCode}）");
        var bytes=await ReadLimited(rsp,24_000_000,ct).ConfigureAwait(false);
        return JsonSerializer.Deserialize<T>(bytes,Contract.Json)??throw new InvalidDataException("中心响应为空");
    }
    private async Task<byte[]> Bytes(string path,int limit,CancellationToken ct)
    {
        using var req=Request(HttpMethod.Get,path,true,null);
        using var rsp=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,ct).ConfigureAwait(false);
        if(!rsp.IsSuccessStatusCode)throw new ServerException((int)rsp.StatusCode,$"资源读取失败（{(int)rsp.StatusCode}）");
        return await ReadLimited(rsp,limit,ct).ConfigureAwait(false);
    }
    private static async Task<byte[]> ReadLimited(HttpResponseMessage rsp,int limit,CancellationToken ct)
    {
        if(rsp.Content.Headers.ContentLength>limit)throw new InvalidDataException("响应过大");
        using var ms=new MemoryStream(); using var stream=await rsp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        var buf=new byte[16384]; int n;
        while((n=await stream.ReadAsync(buf,ct).ConfigureAwait(false))!=0)
        { if(ms.Length+n>limit)throw new InvalidDataException("响应过大"); ms.Write(buf,0,n); }
        return ms.ToArray();
    }
    public void Dispose()=>http.Dispose();
}
