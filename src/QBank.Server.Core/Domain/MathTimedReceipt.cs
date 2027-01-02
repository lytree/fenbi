using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Grading;

namespace QBank.Server.Domain;

public static class MathTimedReceipt
{
    public const string Scope="math-timed-v1";
    public static bool Enabled(IConfiguration configuration)=>configuration.GetValue<bool>("Training:EnableMathTimedReceipt")&&configuration.GetValue<bool>("Training:EnablePrivateAnswerPages");
    public static Task<bool> IsManagedAsync(QBankDbContext db,string owner,string record)=>db.MathTimedAttempts.AsNoTracking().AnyAsync(a=>a.AccountId==owner&&a.RecordGid==record);
    public static async Task<bool?> CanReceiveAsync(QBankDbContext db,string owner,string record,long now)
    {
        var a=await db.MathTimedAttempts.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner&&x.RecordGid==record);
        return a is null?null:CanReceive(a,now);
    }
    public static bool CanReceive(MathTimedAttemptRow a,long now)=>a.SubmittedAt==0&&a.StartedAt<=now&&now<a.DeadlineAt;
    public static bool Supported(Question q)=>double.IsFinite(q.Score)&&q.Score>0&&ServerGradingEngine.NormalizeQuestionType(q.Type) is "subjective" or "fill";

    // Caller holds owner lock and Serializable transaction. Deadline equality rejects new receipts.
    public static async Task FinalizeAsync(QBankDbContext db,MathTimedAttemptRow a,long now,bool manual)
    {
        if(a.SubmittedAt>0)return;
        if(now<a.StartedAt||(!manual&&now<a.DeadlineAt))return;
        var cutoff=Math.Min(now,a.DeadlineAt);
        var record=await db.Records.SingleOrDefaultAsync(r=>r.AccountId==a.AccountId&&r.Gid==a.RecordGid)
            ??throw Conflict("记录不存在");
        if(record.Status!=SessionContract.RecordStatusOngoing||record.Scope!=Scope||record.ContentFingerprint!=a.PaperHash||await db.RecordAnswers.AnyAsync(x=>x.RecordGid==a.RecordGid))throw Conflict("原作答记录变化");
        var items=await db.RecordItems.AsNoTracking().Where(i=>i.RecordGid==a.RecordGid).OrderBy(i=>i.Position).ToListAsync();
        if(!items.Select(i=>i.QuestionGid).SequenceEqual(JsonSerializer.Deserialize<string[]>(a.SelectionJson)??[])||items.Count==0)throw Conflict("冻结题集变化");
        var drafts=await db.EssayAnswerDrafts.AsNoTracking().Where(d=>d.AccountId==a.AccountId&&d.RecordGid==a.RecordGid).ToDictionaryAsync(d=>d.QuestionGid);
        var answers=new List<(RecordAnswerRow Row,bool Pages)>();
        var scored=new List<GradingResult>();
        foreach(var item in items)
        {
            var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==a.RecordGid&&x.QuestionGid==item.QuestionGid);
            if(snapshot is null||snapshot.Position!=item.Position||snapshot.ContentFingerprint!=item.ContentFingerprint)throw Conflict("冻结题面变化");
            using var doc=JsonDocument.Parse(snapshot.ContentJson);var q=doc.RootElement;
            var type=ServerGradingEngine.NormalizeQuestionType(Api.Text(q,"type"));var full=Api.Number(q,"score");
            if(type is not ("subjective" or "fill")||!double.IsFinite(full)||full<=0)throw Conflict("冻结题型或分值无效");
            var draft=drafts.GetValueOrDefault(item.QuestionGid);
            bool Valid(long at)=>at>=a.StartedAt&&at<a.DeadlineAt&&at<=cutoff;
            if(draft is not null&&!Valid(draft.ReceivedAt))throw Conflict("文字收件时间不符");
            var text=draft?.Text??"";
            var pages=type=="subjective"?await PrivateAnswerPages.GetManifestAsync(db,a.AccountId,a.RecordGid,item.QuestionGid):null;
            if(pages!=null&&pages.Pages.Any(p=>!Valid(p.ReceivedAt)))throw Conflict("原稿收件时间不符");
            bool hasPages=pages?.Pages.Count>0;
            GradingResult grade;
            if(type=="subjective")
                grade=new GradingResult{QuestionGid=item.QuestionGid,Position=item.Position,QuestionType=type,Full=full,UserAnswer=text,EffectiveAnswerText=text,HasStructuredAnswer=hasPages,PendingReview=hasPages||!string.IsNullOrWhiteSpace(text),ReviewStatus=hasPages||!string.IsNullOrWhiteSpace(text)?GradingReviewStatus.PendingReview:null};
            else grade=ServerGradingEngine.Grade(new GradingInput{QuestionGid=item.QuestionGid,Position=item.Position,QuestionType=type,Score=full,Answer=Api.Text(q,"answer"),ResponseJson=Api.JsonText(q,"responseJson","responseSpec"),UserAnswer=text});
            scored.Add(grade);
            answers.Add((new RecordAnswerRow{RecordGid=a.RecordGid,QuestionGid=item.QuestionGid,Position=item.Position,UserAnswer=text,Full=full,Earned=grade.PendingReview?0:grade.Earned,Correct=grade.Correct?1:0,Partial=grade.Partial?1:0,Pending=grade.Pending?1:0,PendingReview=grade.PendingReview?1:0,ReviewStatus=grade.ReviewStatus??"",GradingSource=type=="subjective"?"":"server_auto",GradingVersion=type=="subjective"?Scope:ServerGradingEngine.GraderVersion,UpdatedAt=now},hasPages));
        }
        var summary=ServerGradingEngine.Summarize(scored);
        record.Status=SessionContract.RecordStatusDone;record.SubmissionId=a.RecordGid;record.SubmittedAt=cutoff;record.DurationSec=(int)((cutoff-a.StartedAt)/1000);record.Score=summary.Score;record.CorrectRate=summary.CorrectRate;
        record.GradingStatus=summary.PendingReview>0||summary.Pending>0?SessionContract.GradingStatusPendingReview:SessionContract.GradingStatusComplete;
        record.GradingVersion=Scope;record.UpdatedAt=now;record.Rev++;
        await PrivateAnswerPages.FreezeRecordAsync(db,a.AccountId,record,cutoff,"");await db.SaveChangesAsync();
        foreach(var (answer,pages) in answers){db.RecordAnswers.Add(answer);if(pages&&!await PrivateAnswerPages.BindAnswerAsync(db,a.AccountId,record,answer,now))throw Conflict("无法绑定正式原稿");}
        a.SubmittedAt=cutoff;a.Revision++;await db.SaveChangesAsync();
    }
    public static PrivatePageException Conflict(string message)=>new(409,"MATH_RECEIPT_CONFLICT",message);
}
