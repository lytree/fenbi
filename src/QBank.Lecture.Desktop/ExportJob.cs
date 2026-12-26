namespace QBank.Lecture;
internal static class ExportJob
{
    internal static async Task<int> Run(ExportRequest request,CancellationToken ct=default)
    {
        if(request.Host is not ("PowerPoint.Application" or "KWPP.Application")||string.IsNullOrWhiteSpace(request.PaperGid)||string.IsNullOrWhiteSpace(request.AccessToken))throw new InvalidDataException("无效请求");
        if(!Path.IsPathFullyQualified(request.Output)||!request.Output.EndsWith(".pptx",StringComparison.OrdinalIgnoreCase)||File.Exists(request.Output)&&!request.Overwrite)throw new InvalidDataException("无效输出路径");
        using var client=new CenterClient(LaunchTicket.NormalizeOrigin(request.Origin));
        client.UseSession(new(request.AccountId,request.Identifier,request.AccessToken,request.ExpiresAt));
        var ctx=await client.Context(request.PaperGid,request.QuestionGid,ct);
        var paper=await client.Paper(request.PaperGid,ct);
        if(ctx.PaperGid!=request.PaperGid||paper.Gid!=request.PaperGid||!paper.Published||request.QuestionGid.Length>0&&ctx.QuestionPaperGid!=request.PaperGid)throw new InvalidDataException("题卷权限与定位不一致");
        var questions=paper.Questions.Where(q=>!q.Disabled&&q.PaperGid==paper.Gid&&(request.QuestionGid.Length==0||request.QuestionGid==q.Gid)).OrderBy(q=>q.Position).ToArray();
        if(questions.Length is <1 or >400)throw new InvalidDataException("请选择 1–400 道题");
        string temp=Path.Combine(Path.GetTempPath(),"fenbi-ppt-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try
        {
            var pages=await PptDeckExport.Render(client,questions,temp,request.Answers,request.Steps,ctx,ct:ct);
            using var office=new OfficePptSession(request.Host);
            office.Export(pages,request.Output,request.Overwrite,ct);
            return pages.Count;
        }
        finally
        {
            foreach(var file in Directory.EnumerateFiles(temp))try{File.Delete(file);}catch{}
            try{Directory.Delete(temp);}catch{}
        }
    }
}