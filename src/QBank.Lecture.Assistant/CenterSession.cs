using System.Net.Http.Headers;
using System.Text.Json;
using QBank.Lecture;
namespace QBank.Lecture.Assistant;

internal record PaperRow(string Gid,string Name);
internal record Target(string Paper,string Question,int Step);
internal sealed class CenterSession : IDisposable
{
    readonly HttpClient http=new(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false}){Timeout=TimeSpan.FromSeconds(15)};
    internal Uri Origin {get;}
    internal string AccountId {get;private set;}="";
    internal string Identifier {get;private set;}="";
    internal string Token {get;private set;}="";
    internal long ExpiresAt {get;private set;}
    internal CenterSession(Uri origin)=>Origin=LaunchTicket.NormalizeOrigin(origin.ToString());
    async Task<JsonDocument> Send(string path,Action<Utf8JsonWriter>? payload=null,bool auth=true)
    {
        using var request=new HttpRequestMessage(payload==null?HttpMethod.Get:HttpMethod.Post,new Uri(Origin,path));
        if(auth)
        {
            if(Token.Length==0)throw new InvalidOperationException("请先登录中心");
            request.Headers.Authorization=new AuthenticationHeaderValue("Bearer",Token);
        }
        if(payload!=null){using var ms=new MemoryStream();using(var w=new Utf8JsonWriter(ms)){w.WriteStartObject();payload(w);w.WriteEndObject();}request.Content=new ByteArrayContent(ms.ToArray());request.Content.Headers.ContentType=new("application/json");}
        using var rsp=await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false);
        if(!rsp.IsSuccessStatusCode)throw new InvalidOperationException($"中心请求失败（{(int)rsp.StatusCode}）");
        if(rsp.Content.Headers.ContentLength>24_000_000)throw new InvalidDataException("中心响应过大");
        await using var src=await rsp.Content.ReadAsStreamAsync().ConfigureAwait(false);using var body=new MemoryStream();
        byte[] block=new byte[16384];int n;while((n=await src.ReadAsync(block).ConfigureAwait(false))>0){if(body.Length+n>24_000_000)throw new InvalidDataException("中心响应过大");body.Write(block,0,n);}
        return JsonDocument.Parse(body.ToArray());
    }
    static string S(JsonElement e,string name)=>e.TryGetProperty(name,out var v)&&v.ValueKind==JsonValueKind.String?v.GetString()??"":"";
    internal async Task Login(string user,string password)
    {
        using var doc=await Send("/v1/auth/login",w=>{w.WriteString("identifier",user.Trim());w.WriteString("password",password);},false);
        var r=doc.RootElement;AccountId=S(r,"accountId");Token=S(r,"accessToken");Identifier=S(r,"identifier");ExpiresAt=r.TryGetProperty("expiresAt",out var t)&&t.TryGetInt64(out long exp)?exp:0;
        if(AccountId.Length==0||Token.Length==0)throw new InvalidDataException("中心登录响应缺少身份");
    }
    internal async Task<PaperRow[]> Papers()
    {
        using var doc=await Send("/v1/editor/papers");var list=new List<PaperRow>();
        foreach(var p in doc.RootElement.GetProperty("papers").EnumerateArray())
        {
            if(!p.TryGetProperty("published",out var pub)||pub.ValueKind!=JsonValueKind.True||p.TryGetProperty("disabled",out var disabled)&&disabled.ValueKind==JsonValueKind.True)continue;
            var gid=S(p,"gid");if(gid.Length>0)list.Add(new(gid,S(p,"name")));
        }
        return list.ToArray();
    }
    internal async Task<Target> Redeem(LaunchTicket ticket)
    {
        if(ticket.Profile!=LaunchTicket.ProfileFor(Origin))throw new InvalidOperationException("票据不属于当前可信中心");
        using var doc=await Send("/v1/editor/lecture-launches/redeem",w=>w.WriteString("ticket",ticket.Ticket));
        var r=doc.RootElement;var paper=S(r,"paperGid");if(paper.Length==0)throw new InvalidDataException("定位无效");
        return new(paper,S(r,"questionGid"),r.TryGetProperty("lessonStep",out var step)&&step.TryGetInt32(out int n)?n:-1);
    }
    internal async Task<string> RedeemPptx(LaunchTicket ticket)
    {
        if(ticket.Profile!=LaunchTicket.ProfileFor(Origin)||Token.Length==0)throw new InvalidOperationException("票据不属于当前可信中心");
        using var request=new HttpRequestMessage(HttpMethod.Post,new Uri(Origin,"/v1/editor/lecture-launches/redeem-pptx"));
        request.Headers.Authorization=new AuthenticationHeaderValue("Bearer",Token);
        using(var ms=new MemoryStream())
        {
            using(var w=new Utf8JsonWriter(ms)){w.WriteStartObject();w.WriteString("ticket",ticket.Ticket);w.WriteEndObject();}
            request.Content=new ByteArrayContent(ms.ToArray());request.Content.Headers.ContentType=new("application/json");
        }
        using var rsp=await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false);
        const int max=24*1024*1024;
        if(!rsp.IsSuccessStatusCode)throw new InvalidOperationException($"课件票据兑换失败（{(int)rsp.StatusCode}），请从网页重新打开");
        if(rsp.Content.Headers.ContentType?.MediaType!="application/vnd.openxmlformats-officedocument.presentationml.presentation"||
            rsp.Content.Headers.ContentLength is <=0 or >max)throw new InvalidDataException("课件响应格式不符或过大");
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var src=await rsp.Content.ReadAsStreamAsync(deadline.Token).ConfigureAwait(false);
        using var body=new MemoryStream();var buffer=new byte[65536];int n;
        while((n=await src.ReadAsync(buffer.AsMemory(),deadline.Token).ConfigureAwait(false))>0){
            if(body.Length+n>max)throw new InvalidDataException("课件过大");body.Write(buffer,0,n);
        }
        body.Position=0;
        using(var zip=new System.IO.Compression.ZipArchive(body,System.IO.Compression.ZipArchiveMode.Read,true)){
            if(zip.GetEntry("[Content_Types].xml")==null||zip.GetEntry("ppt/presentation.xml")==null||zip.GetEntry("ppt/slides/slide1.xml")==null)
                throw new InvalidDataException("课件格式无效");
        }
        string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"QBank.Lecture","web-pptx");
        Directory.CreateDirectory(dir);
        string file=Path.Combine(dir,"Fenbi-"+Guid.NewGuid().ToString("N")+".pptx");
        using(var output=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None)){body.Position=0;body.CopyTo(output);}
        return file;
    }
    public void Dispose(){Token="";http.Dispose();}
}