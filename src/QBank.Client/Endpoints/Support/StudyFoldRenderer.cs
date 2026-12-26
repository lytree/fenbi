using System.Security.Cryptography;
using System.Text.Json;

using QBank.Rendering;

namespace QBank.Server.Endpoints.Support;

internal static class StudyFoldRenderer
{
    private static readonly JsonSerializerOptions Json=JsonSerializerOptions.Web;
    public static async Task<PaperArtifact> RenderAsync(RenderingOptions options,IRendererProcess process,
        byte[] source,IReadOnlyDictionary<string,string> images,CancellationToken ct)
    {
        var work=options.CacheDirectory;
        Directory.CreateDirectory(work);
        var assets=Path.Combine(work,"assets");Directory.CreateDirectory(assets);
        var document=JsonSerializer.Deserialize<StudyFoldDocument>(source,Json)??throw new IOException("Invalid fold document");
        var paths=new HashSet<string>(StringComparer.Ordinal);
        foreach(var file in images.Values)
        {
            using var stream=File.OpenRead(file);
            var hash=Convert.ToHexStringLower(SHA256.HashData(stream));var ext=Path.GetExtension(file);
            if(ext is not (".svg" or ".png" or ".jpg" or ".webp"))throw new IOException("Invalid fold resource");
            var name=hash+ext;var dest=Path.Combine(assets,name);
            if(paths.Add("assets/"+name))File.Copy(file,dest);
        }
        var requested=document.Rows.SelectMany(r=>r.Left.Concat(r.Right)).Where(b=>b.Type=="image")
            .Select(b=>b.Path).ToHashSet(StringComparer.Ordinal);
        if(!paths.SetEquals(requested!))throw new IOException("Unresolved fold image");
        var templates=options.TemplatesDirectory??RendererPaths.FindTemplatesDirectory();
        var template=templates is null?null:Path.Combine(templates,"study-fold.typ");
        var fonts=RendererPaths.FindFontsDirectory(options);
        if(template is null||!File.Exists(template)||fonts is null)throw new RenderingUnavailableException("Fold rendering assets unavailable");
        File.Copy(template,Path.Combine(work,"study-fold.typ"));
        await File.WriteAllBytesAsync(Path.Combine(work,"fold.json"),source,ct);
        var entry=Path.Combine(work,"fold.typ");
        await File.WriteAllTextAsync(entry,"#import \"study-fold.typ\": study-fold-document\n#study-fold-document(json(\"fold.json\"))\n",ct);
        var exe=RendererPaths.Resolve("typst",options.TypstPath,"typst"+RendererPaths.ExeSuffix);
        var pdf=Path.Combine(work,"fold.pdf");
        var run=await process.RunAsync(exe,["compile","--root",work,"--font-path",fonts,entry,pdf],
            work,null,options.TypstTimeoutSeconds,ct);
        if(run.ExitCode!=0||!File.Exists(pdf))throw new RenderingException("Fold PDF rendering failed",run.StandardError);
        var svg=await process.RunAsync(exe,["compile","--format","svg","--root",work,"--font-path",fonts,entry,Path.Combine(work,"page-{p}.svg")],
            work,null,options.TypstTimeoutSeconds,ct);
        if(svg.ExitCode!=0)throw new RenderingException("Fold page rendering failed",svg.StandardError);
        var pages=Directory.GetFiles(work,"page-*.svg").OrderBy(f=>int.Parse(Path.GetFileNameWithoutExtension(f)[5..])).ToArray();
        return new PaperArtifact(Convert.ToHexStringLower(SHA256.HashData(source)),"fold",work,pdf,pages,pages.Length);
    }
}
