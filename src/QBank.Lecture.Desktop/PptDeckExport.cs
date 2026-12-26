using System.IO;
using System.Windows;
using System.Windows.Controls;

namespace QBank.Lecture;

/// <summary>Uses the existing qtext painter offscreen only, never displays the old native player.</summary>
internal static class PptDeckExport
{
    internal const int MaxSlides=400;
    internal record Page(string File,double Width,double Height,string Label);
    internal static IReadOnlyList<Rect> Slices(NativePage page)
    {
        var panel=(StackPanel)page.Content;
        var cuts=new SortedSet<double>{0,page.Height};
        foreach(var child in panel.Children.OfType<FrameworkElement>())
        {
            var end=child.TransformToAncestor(panel).Transform(new Point(0,child.ActualHeight)).Y;
            if(end>0&&end<page.Height)cuts.Add(Math.Ceiling(end));
        }
        var result=new List<Rect>();double start=0;
        while(start<page.Height)
        {
            var next=cuts.Where(x=>x>start&&x<=start+600).DefaultIfEmpty(-1).Max();
            if(next<0)next=cuts.First(x=>x>start);
            result.Add(new Rect(0,start,Contract.Width,next-start));
            if(result.Count>MaxSlides)throw new InvalidDataException("课件过长，请分卷导出。");
            start=next;
        }
        return result;
    }
    internal static async Task<IReadOnlyList<Page>> Render(CenterClient center,Question[] questions,string directory,bool answers,bool steps,AnnotationContext context,IProgress<string>? progress=null,CancellationToken ct=default)
    {
        var renderer=new NativeQuestionRenderer(center);
        var pages=new List<Page>();
        void Add(NativePage page,string label)
        {
            if(page.HasMissingResources)throw new InvalidDataException("题面含缺失图片或公式，无法生成完整课件。");
            var slices=Slices(page);
            for(int i=0;i<slices.Count;i++)
            {
                ct.ThrowIfCancellationRequested();
                if(pages.Count>=MaxSlides)throw new InvalidDataException("课件超过 400 页，请分卷导出。");
                var bitmap=NativePngExport.RenderRegion(page.Content,slices[i]);
                var path=Path.Combine(directory,$"slide-{pages.Count+1:D4}.png");
                NativePngExport.SaveBitmap(bitmap,path);
                pages.Add(new(path,bitmap.PixelWidth,bitmap.PixelHeight,slices.Count>1?$"{label} · {i+1}/{slices.Count}":label));
            }
        }
        for(int i=0;i<questions.Length;i++)
        {
            ct.ThrowIfCancellationRequested();var q=questions[i];int number=q.Position>=0?q.Position+1:i+1;
            progress?.Report($"正在排版 {i+1}/{questions.Length} 题");
            if(steps)
            {
                if(!context.Fingerprints.TryGetValue(q.Gid,out var fingerprint)||!LessonPlayback.ValidFingerprint(fingerprint))throw new InvalidDataException("题面版本不可验证");
                var plan=LessonPlayback.Resolve(q,fingerprint,await center.Lesson(q.Gid,ct));
                foreach(var step in plan.Steps.Where(s=>!s.Hidden&&(answers||!s.ShowAnswer&&s.Type is not ("ANSWER" or "ANALYSIS"))))
                    Add(await renderer.Build(q,"question",number,ct,step),$"第 {number} 题 · {step.Title}");
            }
            else
            {
                Add(await renderer.Build(q,"question",number,ct),$"第 {number} 题 · 题面");
                if(answers)
                {
                    if(!string.IsNullOrEmpty(q.Answer))Add(await renderer.Build(q,"answer",number,ct),$"第 {number} 题 · 参考答案");
                    if(!string.IsNullOrEmpty(q.Analysis))Add(await renderer.Build(q,"analysis",number,ct),$"第 {number} 题 · 解析");
                }
            }
        }
        if(pages.Count==0)throw new InvalidDataException("当前没有可导出的可见内容");
        return pages;
    }
}
