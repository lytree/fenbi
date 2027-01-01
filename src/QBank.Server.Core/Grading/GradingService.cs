using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;

namespace QBank.Server.Grading;

public sealed record GradeRecordResult(RecordRow Record, RecordSummary Summary, int GradedAnswers, int PendingReviews);

/// <summary>记录级批改编排；不负责 HTTP/AI，调用方可在上传确认后调用。</summary>
public static class GradingService
{
    public static async Task<GradeRecordResult> GradeRecordAsync(
        QBankDbContext db, string accountId, string recordGid, string actorAccountId, long now,
        bool preserveHuman = true, CancellationToken ct = default)
    {
        var record = await db.Records.FirstOrDefaultAsync(r => r.AccountId == accountId && r.Gid == recordGid, ct)
            ?? throw new InvalidOperationException("RECORD_NOT_FOUND");
        if(await MathTimedReceipt.IsManagedAsync(db,accountId,recordGid))throw new InvalidOperationException("MATH_ALREADY_FROZEN");
        if(await EssayAttemptClock.IsManagedAsync(db,accountId,recordGid))throw new InvalidOperationException("ESSAY_SPECIALIZED_REQUIRED");
        var answers = await db.RecordAnswers.Where(a => a.RecordGid == recordGid).ToListAsync(ct);
        var imageAnswered = await FrozenImageAnswersAsync(db,accountId,recordGid,ct);
        var items = await db.RecordItems.Where(i => i.RecordGid == recordGid).ToListAsync(ct);
        var snapshots = await db.RecordQuestionSnapshots.Where(s => s.RecordGid == recordGid).ToListAsync(ct);
        var snapshotByQid = snapshots.ToDictionary(s => s.QuestionGid, StringComparer.Ordinal);
        var questionIds = answers.Select(a => a.QuestionGid).Distinct().ToList();
        var currentQuestions = await db.Questions.Where(q => questionIds.Contains(q.Gid))
            .ToDictionaryAsync(q => q.Gid, ct);
        var itemByQid = items.GroupBy(i => i.QuestionGid).ToDictionary(g => g.Key, g => g.First().Position);
        var excluded = items.Where(i =>
            i.SourceScopeKey.StartsWith("exclude:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("hidden:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("unscored:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("duplicate:", StringComparison.Ordinal))
            .Select(i => i.QuestionGid).ToHashSet(StringComparer.Ordinal);
        var results = new List<GradingResult>();
        var graded = 0;
        var changed = false;

        foreach (var answer in answers.OrderBy(a => a.Position))
        {
            // 已人工确认的题默认不被自动重跑覆盖；新答案必须走显式重评。
            if (preserveHuman && answer.ReviewStatus == GradingReviewStatus.Confirmed
                && answer.GradingSource == "human")
            {
                var confirmedData = snapshotByQid.TryGetValue(answer.QuestionGid, out var confirmedSnapshot)
                    ? QuestionData.FromSnapshot(confirmedSnapshot.ContentJson)
                    : currentQuestions.TryGetValue(answer.QuestionGid, out var confirmedQuestion)
                        ? QuestionData.FromQuestion(confirmedQuestion)
                        : QuestionData.Missing(answer.QuestionGid);
                var confirmed = FromAnswer(answer, answer.Position) with
                {
                    QuestionType = confirmedData.Type,
                    Full = confirmedData.Score,
                    HasStructuredAnswer = FromAnswer(answer,answer.Position).HasStructuredAnswer || imageAnswered.Contains(answer.QuestionGid),
                };
                results.Add(confirmed);
                continue;
            }

            // 优先按作答时的题面判分，避免后续改题影响历史记录。缺少快照时才回查题库。
            QuestionData data;
            if (snapshotByQid.TryGetValue(answer.QuestionGid, out var snapshot))
                data = QuestionData.FromSnapshot(snapshot.ContentJson);
            else if (currentQuestions.TryGetValue(answer.QuestionGid, out var question))
                data = QuestionData.FromQuestion(question);
            else
                data = QuestionData.Missing(answer.QuestionGid);

            var input = new GradingInput
            {
                QuestionGid = answer.QuestionGid,
                Position = answer.Position,
                QuestionType = data.Type,
                Answer = data.Answer,
                Score = data.Score,
                ResponseJson = data.ResponseJson,
                GradingJson = data.GradingJson,
                Keywords = data.Keywords,
                UserAnswer = answer.UserAnswer,
                AnswerStateJson = answer.AnswerStateJson,
                RubricScoresJson = answer.RubricScoresJson,
                AiSuggestionJson = answer.AiSuggestionJson,
            };
            var result = ServerGradingEngine.Grade(input);
            if (ServerGradingEngine.NormalizeQuestionType(data.Type)=="subjective" && imageAnswered.Contains(answer.QuestionGid))
                result=result with{Pending=false,PendingReview=true,ReviewStatus=GradingReviewStatus.PendingReview,HasStructuredAnswer=true,Earned=0,Correct=false,Partial=false};
            if (answer.ReviewStatus == GradingReviewStatus.Confirmed && answer.SelfEarned is { } humanScore)
                result = ServerGradingEngine.ConfirmReview(result, humanScore, answer.RubricScoresJson);

            var unchanged = answer.GradingSource == "server_auto"
                && answer.GradingVersion == ServerGradingEngine.GraderVersion
                && SameGrade(answer, result);
            results.Add(result);
            if (unchanged) continue;
            var before = GradeSnapshot(answer);
            ApplyResult(answer, result, "server_auto", now);
            answer.Rev += 1;
            graded++;
            changed = true;
            RecordEvidence.AppendRevision(db, accountId, recordGid, answer.QuestionGid, answer.Rev,
                "server_auto", before, new
                {
                    result.Earned, result.Correct, result.Partial, result.Pending,
                    result.PendingReview, result.ReviewStatus,
                }, actorAccountId, now, gradingVersion: ServerGradingEngine.GraderVersion,
                reason: "automatic_grading");
            SyncPush.RecordRevision(db, accountId, "record_answer", $"{recordGid}:{answer.QuestionGid}", answer.Rev,
                RecordStore.ToDto(answer), "", now);
        }

        var summary = ServerGradingEngine.Summarize(results, new RecordSummaryOptions
        {
            ExcludedQuestionGids = excluded.ToList(),
        });
        var summaryChanged = !SameSummary(record, summary);
        if (!changed && !summaryChanged && record.GradingVersion == ServerGradingEngine.GraderVersion)
            return new GradeRecordResult(record, summary, 0, summary.PendingReview);
        ApplySummary(record, summary, now);
        record.GradingVersion = ServerGradingEngine.GraderVersion;
        if (record.GradingSource != "human") record.GradingSource = "server_auto";
        record.GradedAt = now;
        record.Rev += 1;
        Accounts.RecordChange(db, accountId, "record", record.Gid, "upsert", record.Rev, now);
        SyncPush.RecordRevision(db, accountId, "record", record.Gid, record.Rev,
            RecordStore.ToDto(record), "", now);
        await db.SaveChangesAsync(ct);
        return new GradeRecordResult(record, summary, graded, summary.PendingReview);
    }

    public static async Task<(RecordAnswerRow? Answer, string? Error)> ConfirmManualAsync(
        QBankDbContext db, string accountId, string recordGid, string questionGid,
        double score, string comment, string? rubricScoresJson, int expectedRev,
        string actorAccountId, long now, CancellationToken ct = default,bool specializedEssay=false)
    {
        var answer = await db.RecordAnswers.FirstOrDefaultAsync(a =>
            a.RecordGid == recordGid && a.QuestionGid == questionGid, ct);
        if (answer is null) return (null, "找不到这道题的作答");
        var record = await db.Records.FirstOrDefaultAsync(r => r.AccountId == accountId && r.Gid == recordGid, ct);
        if (record is null) return (null, "找不到记录");
        bool managedEssay=await EssayAttemptClock.IsManagedAsync(db,accountId,recordGid);
        if(managedEssay!=specializedEssay)return(null,"ESSAY_SPECIALIZED_REQUIRED");
        if(managedEssay&&await EssayGradingPreparation.BuildAsync(db,accountId,recordGid,questionGid,answer.UserAnswer,
            AiHolisticReport.DefaultMode,null,null,ct) is null)return(null,"ESSAY_CONFIG_CONFLICT");
        if(record.Status!="done")return (null,"交卷后方可人工确认");
        if (expectedRev > 0 && answer.Rev != expectedRev)
            return (null, "REV_CONFLICT");

        var data = await LoadQuestionDataAsync(db, recordGid, questionGid, ct);
        var input = new GradingInput
        {
            QuestionGid = questionGid, Position = answer.Position, QuestionType = data.Type,
            Answer = data.Answer, Score = data.Score, ResponseJson = data.ResponseJson,
            GradingJson = data.GradingJson, Keywords = data.Keywords,
            UserAnswer = answer.UserAnswer, AnswerStateJson = answer.AnswerStateJson,
            RubricScoresJson = answer.RubricScoresJson, AiSuggestionJson = answer.AiSuggestionJson,
        };
        var auto = ServerGradingEngine.Grade(input);
        if (ServerGradingEngine.NormalizeQuestionType(data.Type)=="subjective" &&
            await PrivateAnswerPages.GetFrozenManifestAsync(db,accountId,recordGid,questionGid,ct) is {Pages.Count:>0})
            auto=auto with{HasStructuredAnswer=true,Pending=false};
        if (auto.Pending && auto.Full <= 0)
        {
            // 缺标准答案的题仍可由教师根据考生答案人工评分；使用题目配置满分，而非判分结果的 0。
            auto = auto with { Full = data.Score, Pending = false };
        }
        if (!double.IsFinite(score) || score < 0 || score > auto.Full + 1e-9)
            return (null, "分数必须在 0 与本题满分之间");
        if (rubricScoresJson is { Length: > 0 })
        {
            try
            {
                using var doc = JsonDocument.Parse(rubricScoresJson);
                if (doc.RootElement.ValueKind == JsonValueKind.Array &&
                    doc.RootElement.EnumerateArray().Any(row => row.ValueKind == JsonValueKind.Object && row.TryGetProperty("id", out _)))
                {
                    using var spec = JsonDocument.Parse(data.GradingJson);
                    if (spec.RootElement.ValueKind != JsonValueKind.Object ||
                        !spec.RootElement.TryGetProperty("rubric", out var rubric) || rubric.ValueKind != JsonValueKind.Array)
                        return (null, "题目缺少评分量表");
                    var limits = new Dictionary<string, double>();
                    foreach (var entry in rubric.EnumerateArray())
                    {
                        if (entry.ValueKind != JsonValueKind.Object ||
                            !entry.TryGetProperty("id", out var key) || key.ValueKind != JsonValueKind.String ||
                            !entry.TryGetProperty("maxScore", out var max) || max.ValueKind != JsonValueKind.Number ||
                            !max.TryGetDouble(out var cap) || !double.IsFinite(cap) || cap <= 0 ||
                            !limits.TryAdd(key.GetString()!, cap)) return (null, "评分量表无效");
                    }
                    double sum = 0;
                    foreach (var row in doc.RootElement.EnumerateArray())
                    {
                        if (row.ValueKind != JsonValueKind.Object ||
                            !row.TryGetProperty("id", out var key) || key.ValueKind != JsonValueKind.String ||
                            !limits.Remove(key.GetString()!, out var cap) ||
                            !row.TryGetProperty("score", out var mark) || mark.ValueKind != JsonValueKind.Number ||
                            !mark.TryGetDouble(out var points) || !double.IsFinite(points) || points < 0 || points > cap)
                            return (null, "评分要点重复、未知或得分越界");
                        sum += points;
                    }
                    if (limits.Count != 0 || Math.Abs(sum - score) > 1e-8)
                        return (null, "评分要点未填全或合计与总分不一致");
                }
                if (doc.RootElement.ValueKind != JsonValueKind.Object && doc.RootElement.ValueKind != JsonValueKind.Array)
                    return (null, "评分要点结果必须是 JSON 对象或数组");
            }
            catch (JsonException) { return (null, "评分要点结果不是合法 JSON"); }
        }

        var trimmedComment = comment?.Trim() ?? "";
        var effectiveRubric = rubricScoresJson ?? answer.RubricScoresJson;
        if (answer.GradingSource == "human" && answer.ReviewStatus == GradingReviewStatus.Confirmed
            && answer.SelfEarned is { } previousScore && Math.Abs(previousScore - score) < 1e-9
            && answer.Comment == trimmedComment
            && (rubricScoresJson is null || answer.RubricScoresJson == rubricScoresJson))
        {
            return (answer, null);
        }
        var previousOutcome = OutcomeOf(answer);
        var before = new
        {
            answer.Earned, answer.SelfEarned, answer.Correct, answer.Partial, answer.PendingReview,
            answer.ReviewStatus, answer.Comment,
        };
        var confirmed = ServerGradingEngine.ConfirmReview(auto, score, effectiveRubric);
        ApplyResult(answer, confirmed, "human", now);
        answer.SelfEarned = score;
        answer.Comment = trimmedComment;
        answer.GradingSource = "human";
        answer.ReviewStatus = GradingReviewStatus.Confirmed;
        answer.Rev += 1;
        answer.GradedAt = now;
        answer.UpdatedAt = now;
        RecordEvidence.AppendRevision(db, accountId, recordGid, questionGid, answer.Rev, "human", before, new
        {
            answer.Earned, answer.SelfEarned, answer.Correct, answer.Partial, answer.PendingReview,
            answer.ReviewStatus, answer.Comment,
        }, actorAccountId, now, comment: answer.Comment, gradingVersion: ServerGradingEngine.GraderVersion,
            reason: "manual_confirm");
        if(!managedEssay)SyncPush.RecordRevision(db, accountId, "record_answer", $"{recordGid}:{questionGid}", answer.Rev,
            RecordStore.ToDto(answer), "", now);

        var allAnswers = await db.RecordAnswers.Where(a => a.RecordGid == recordGid).ToListAsync(ct);
        var snapshots = await db.RecordQuestionSnapshots.Where(s => s.RecordGid == recordGid).ToListAsync(ct);
        var types = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var snapshot in snapshots)
            types[snapshot.QuestionGid] = QuestionData.FromSnapshot(snapshot.ContentJson).Type;
        var imageAnswered=await FrozenImageAnswersAsync(db,accountId,recordGid,ct);
        var results = allAnswers.Select(a => FromAnswer(a, a.Position) with
        {
            QuestionType = types.GetValueOrDefault(a.QuestionGid, "subjective"),
            HasStructuredAnswer = FromAnswer(a,a.Position).HasStructuredAnswer || imageAnswered.Contains(a.QuestionGid),
        }).ToList();
        var excluded = await db.RecordItems.AsNoTracking().Where(i => i.RecordGid == recordGid)
            .ToListAsync(ct);
        var excludedIds = excluded.Where(i =>
            i.SourceScopeKey.StartsWith("exclude:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("hidden:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("unscored:", StringComparison.Ordinal)
            || i.SourceScopeKey.StartsWith("duplicate:", StringComparison.Ordinal))
            .Select(i => i.QuestionGid).ToList();
        var summary = ServerGradingEngine.Summarize(results, new RecordSummaryOptions
        {
            ExcludedQuestionGids = excludedIds,
        });
        if(!managedEssay)AppendReviewCorrectionAsync(db, accountId, record, answer, previousOutcome, now,imageAnswered.Contains(answer.QuestionGid));
        ApplySummary(record, summary, now);
        record.GradingSource = "human";
        record.GradingVersion = ServerGradingEngine.GraderVersion;
        record.GradedAt = now;
        record.Rev += 1;
        if(!managedEssay)Accounts.RecordChange(db, accountId, "record", recordGid, "upsert", record.Rev, now);
        if(!managedEssay)SyncPush.RecordRevision(db, accountId, "record", recordGid, record.Rev,
            RecordStore.ToDto(record), "", now);
        try
        {
            await db.SaveChangesAsync(ct);
            return (answer, null);
        }
        catch (DbUpdateConcurrencyException)
        {
            // rev 是并发令牌：两个标签页同时通过预检查时，后提交者也不能覆盖先保存的成绩。
            db.ChangeTracker.Clear();
            return (null, "REV_CONFLICT");
        }
    }

    private static string OutcomeOf(RecordAnswerRow a) =>
        a.Pending != 0 || a.PendingReview != 0 ? "pending"
        : a.Correct != 0 ? "correct"
        : a.Partial != 0 || a.Earned > 0 ? "partial"
        : string.IsNullOrWhiteSpace(a.UserAnswer) ? "skipped" : "wrong";

    private static string NewOutcome(RecordAnswerRow a,bool hasImage) =>
        a.Pending != 0 || a.PendingReview != 0 ? "pending"
        : a.Correct != 0 ? "correct"
        : a.Partial != 0 || a.Earned > 0 ? "partial"
        : string.IsNullOrWhiteSpace(a.UserAnswer)&&!hasImage ? "skipped" : "wrong";

    /// <summary>追加评分修正事件，不删除原始作答事件；相同结果不制造无意义的复习推进。</summary>
    private static void AppendReviewCorrectionAsync(
        QBankDbContext db, string accountId, RecordRow record, RecordAnswerRow answer,
        string previousOutcome, long now,bool hasImage)
    {
        var outcome = NewOutcome(answer,hasImage);
        if (outcome == "pending" || outcome == previousOutcome) return;
        var eventId = $"grading:{record.Gid}:{answer.QuestionGid}:{answer.Rev}";
        if (db.ReviewEvents.Any(e => e.AccountId == accountId && e.EventId == eventId)) return;
        var seq = (db.ReviewEvents.Where(e => e.AccountId == accountId)
            .Max(e => (long?)e.AccountSeq) ?? 0) + 1;
        var payload = JsonSerializer.Serialize(new
        {
            action = "result",
            source = "server_grading",
            corrected = true,
            previousOutcome,
            gradingSource = "human",
        }, JsonSerializerOptions.Web);
        db.ReviewEvents.Add(new ReviewEventRow
        {
            AccountId = accountId,
            EventId = eventId,
            DedupeKey = eventId,
            RecordGid = record.Gid,
            QuestionGid = answer.QuestionGid,
            EventType = SessionContract.ReviewEventTypeResult,
            Outcome = outcome,
            RecordAnswerRev = answer.Rev,
            OccurredAt = now,
            AccountSeq = seq,
            DeviceId = "server-grading",
            PayloadJson = payload,
            CreatedAt = now,
        });
        Accounts.RecordChange(db, accountId, "review_event", eventId, "upsert", 1, now);
        SyncPush.RecordRevision(db, accountId, "review_event", eventId, 1, new
        {
            eventId, accountSeq = seq, dedupeKey = eventId, eventType = "result", outcome,
            recordGid = record.Gid, questionGid = answer.QuestionGid, recordAnswerRev = answer.Rev,
            occurredAt = now, deviceId = "server-grading", payload = Api.ParseJson(payload, null),
        }, "server-grading", now);
    }

    private static object GradeSnapshot(RecordAnswerRow a) => new
    {
        a.Earned, a.SelfEarned, a.Full, a.Correct, a.Partial, a.Pending, a.PendingReview,
        a.ReviewStatus, a.GradingSource, a.GradingVersion, a.Comment,
    };

    private static bool SameGrade(RecordAnswerRow a, GradingResult r) =>
        a.Earned == r.Earned && a.Full == r.Full && a.Correct == (r.Correct ? 1 : 0)
        && a.Partial == (r.Partial ? 1 : 0) && a.Pending == (r.Pending ? 1 : 0)
        && a.PendingReview == (r.PendingReview ? 1 : 0)
        && a.ReviewStatus == (r.ReviewStatus ?? "") && a.SelfEarned == r.SelfEarned;

    private static bool SameSummary(RecordRow r, RecordSummary s) =>
        r.Score == s.Score && r.FullScore == s.FullScore && r.CorrectRate == s.CorrectRate
        && r.GradingStatus == s.GradingStatus;

    private static async Task<HashSet<string>> FrozenImageAnswersAsync(QBankDbContext db,string owner,string record,CancellationToken ct)
    {
        var gids=await db.PrivateAnswerPageSets.AsNoTracking().Where(s=>s.AccountId==owner&&s.RecordGid==record&&s.FrozenAt>0&&s.ExpectedPages>0)
            .Select(s=>s.QuestionGid).ToListAsync(ct);
        var answered=new HashSet<string>(StringComparer.Ordinal);
        foreach(var gid in gids)
            if(await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,record,gid,ct) is {Pages.Count:>0})answered.Add(gid);
        return answered;
    }

    // A collection exists even if its manifest cannot be read; fail closed rather than grading only text.
    private static async Task<(PrivateAnswerManifest? Manifest,string? Error)> GradeImageManifestAsync(
        QBankDbContext db,string owner,string record,string question,CancellationToken ct)
    {
        if(!await PrivateAnswerPages.HasFrozenCollectionAsync(db,owner,record,question,ct))return (null,null);
        var m=await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,record,question,ct);
        if(m is null||m.MissingPages.Length>0||m.Pages.Count==0||m.Pages.Sum(p=>p.ByteLength)>20L*1024*1024)
            return (null,"AI_IMAGES_INCOMPLETE");
        return (m,null);
    }

    public static async Task<(AiGradingRequest? Request,string? Error)> PrepareAiRequestAsync(
        QBankDbContext db,string accountId,string recordGid,string questionGid,
        int expectedRev,bool includeMaterial,string reportMode,CancellationToken ct=default,bool specializedEssay=false,string[]? essayMaterials=null)
    {
        if(expectedRev<=0 || !AiHolisticReport.IsMode(reportMode)) return (null,"AI_INVALID_REQUEST");
        var record=await db.Records.AsNoTracking().FirstOrDefaultAsync(r=>r.AccountId==accountId && r.Gid==recordGid,ct);
        if(record is null) return (null,"AI_NOT_FOUND");
        bool managedEssay=await EssayAttemptClock.IsManagedAsync(db,accountId,recordGid);
        if(managedEssay!=specializedEssay)return (null,"AI_ESSAY_SPECIALIZED_REQUIRED");
        var answer=await db.RecordAnswers.AsNoTracking().FirstOrDefaultAsync(a=>a.RecordGid==recordGid && a.QuestionGid==questionGid,ct);
        if(answer is null) return (null,"AI_NOT_FOUND");
        if(answer.Rev!=expectedRev) return (null,"REV_CONFLICT");
        if(record.Status!="done" || answer.PendingReview==0 || answer.ReviewStatus=="confirmed") return (null,"AI_NOT_PENDING");
        var (manifest,imageError)=await GradeImageManifestAsync(db,accountId,recordGid,questionGid,ct);
        if(imageError is not null)return (null,imageError);
        if(string.IsNullOrWhiteSpace(answer.UserAnswer)&&manifest is null)return (null,"AI_EMPTY_ANSWER");
        if(AiRubricEvidence.IsCurrentSuggestion(answer.AiSuggestionJson,answer.UserAnswer,answer.Full)) return (null,"AI_ALREADY_SUGGESTED");
        var hasSnapshot=await db.RecordQuestionSnapshots.AnyAsync(s=>s.RecordGid==recordGid && s.QuestionGid==questionGid,ct);
        if(!hasSnapshot && !await ContentStore.HistoricalQuestions(db,accountId).AnyAsync(q=>q.Gid==questionGid,ct)) return (null,"AI_MISSING_SNAPSHOT");
        var data=await LoadQuestionDataAsync(db,recordGid,questionGid,ct);
        var request=new AiGradingRequest(data.Type,data.Stem,data.Answer,data.Analysis,data.Keywords,
            answer.UserAnswer,data.Score>0?data.Score:answer.Full,data.GradingJson,data.ResponseJson,
            includeMaterial?data.Material:null,reportMode,manifest);
        if(managedEssay)
        {
            var essay=await EssayGradingPreparation.BuildAsync(db,accountId,recordGid,questionGid,answer.UserAnswer,reportMode,essayMaterials,manifest,ct);
            if(essay is null)return(null,"ESSAY_CONFIG_CONFLICT");
            request=essay;
        }
        if(ServerGradingEngine.NormalizeQuestionType(data.Type)!="subjective" || !double.IsFinite(request.FullScore) || request.FullScore<=0)
            return (null,"AI_INVALID_REQUEST");
        return (request,null);
    }

    /// <summary>只保存 AI 建议与独立历史；不改变 earned/correct/reviewStatus。失败返回 false。</summary>
    public static async Task<(RecordAnswerRow? Answer, string? Error)> SuggestAiAsync(
        QBankDbContext db, string accountId, string recordGid, string questionGid,
        int expectedRev, IAiGrader grader, string actorAccountId, long now, CancellationToken ct = default, bool includeMaterial = false, string reportMode = AiHolisticReport.DefaultMode, string? authorizedFingerprint = null,bool specializedEssay=false,string[]? essayMaterials=null)
    {
        var record = await db.Records.FirstOrDefaultAsync(r => r.AccountId == accountId && r.Gid == recordGid, ct);
        if (record is null) return (null, "找不到记录");
        bool managedEssay=await EssayAttemptClock.IsManagedAsync(db,accountId,recordGid);
        if(managedEssay!=specializedEssay)return (null,"AI_ESSAY_SPECIALIZED_REQUIRED");
        var answer = await db.RecordAnswers.FirstOrDefaultAsync(a =>
            a.RecordGid == recordGid && a.QuestionGid == questionGid, ct);
        if (answer is null) return (null, "找不到这道题的作答");
        if (expectedRev > 0 && answer.Rev != expectedRev) return (null, "REV_CONFLICT");
        if (answer.ReviewStatus == GradingReviewStatus.Confirmed)
            return (null, "AI_NOT_PENDING");
        if (!grader.IsConfigured) return (null, "AI_NOT_CONFIGURED");
        var (manifest,imageError)=await GradeImageManifestAsync(db,accountId,recordGid,questionGid,ct);
        if(imageError is not null)return (null,imageError);
        if(string.IsNullOrWhiteSpace(answer.UserAnswer)&&manifest is null)return (null,"AI_EMPTY_ANSWER");
        if(manifest is not null&&!grader.SupportsImages)return (null,"AI_IMAGES_UNSUPPORTED");
        if (record.Status != "done" || answer.PendingReview == 0) return (null, "AI_NOT_PENDING");
        var sourceRev = answer.Rev;
        var sourceAnswer = answer.UserAnswer;

        var hasSnapshot = await db.RecordQuestionSnapshots.AnyAsync(s => s.RecordGid == recordGid && s.QuestionGid == questionGid, ct);
        if (!hasSnapshot && !await ContentStore.HistoricalQuestions(db, accountId).AnyAsync(q => q.Gid == questionGid, ct))
            return (null, "AI_MISSING_SNAPSHOT");
        var data = await LoadQuestionDataAsync(db, recordGid, questionGid, ct);
        var aiRequest = new AiGradingRequest(data.Type, data.Stem, data.Answer, data.Analysis, data.Keywords,
            answer.UserAnswer, data.Score > 0 ? data.Score : answer.Full,
            data.GradingJson, data.ResponseJson, includeMaterial ? data.Material : null, reportMode,manifest);
        if(managedEssay)
        {
            var essay=await EssayGradingPreparation.BuildAsync(db,accountId,recordGid,questionGid,sourceAnswer,reportMode,essayMaterials,manifest,ct);
            if(essay is null)return(null,"ESSAY_CONFIG_CONFLICT");
            aiRequest=essay;
        }
        if (ServerGradingEngine.NormalizeQuestionType(data.Type) != "subjective" || !AiHolisticReport.IsMode(reportMode)
            || !double.IsFinite(aiRequest.FullScore) || aiRequest.FullScore <= 0) return (null, "AI_INVALID_REQUEST");
        if (authorizedFingerprint is not null && AiGradingAuthorization.RequestFingerprint(accountId,recordGid,questionGid,sourceRev,aiRequest)!=authorizedFingerprint)
            return (null,"AI_AUTHORIZATION_CHANGED");
        if (AiRubricEvidence.IsCurrentSuggestion(answer.AiSuggestionJson,answer.UserAnswer,answer.Full))
            return (answer,null);
        if(manifest is not null)
        {
            // Only load original bytes after the approved request fingerprint matches.
            if(authorizedFingerprint is null)return (null,"AI_AUTHORIZATION_REQUIRED");
            var images=await PrivateAnswerPages.LoadFrozenContentAsync(db,accountId,recordGid,questionGid,manifest,ct);
            if(images is null||images.Count!=manifest.Pages.Count)return (null,"AI_IMAGES_INCOMPLETE");
            aiRequest=aiRequest with{ImageContent=images};
        }
        var suggestion = await grader.SuggestAsync(aiRequest,ct);
        if(suggestion is null)return (null,grader.FailureCode??"AI_UNAVAILABLE");
        if (suggestion.Holistic is not { } feedback || feedback.ReportMode != reportMode
            || !double.IsFinite(suggestion.Score) || suggestion.Score < 0 || suggestion.Score > aiRequest.FullScore)
            return (null, "AI_RESPONSE_INVALID");
        // 旧记录缺少历史快照时，模型请求期间当前题面可能改变。严禁把旧依据的建议写入新版本。
        if (!hasSnapshot)
        {
            var latest = await LoadQuestionDataAsync(db, recordGid, questionGid, ct);
            if (data != latest) return (null, "REV_CONFLICT");
        }
        await db.Entry(answer).ReloadAsync(ct);
        if (db.Entry(answer).State == EntityState.Detached || answer.Rev != sourceRev
            || answer.UserAnswer != sourceAnswer || answer.PendingReview == 0 || answer.ReviewStatus == GradingReviewStatus.Confirmed)
            return (null, "REV_CONFLICT");
        var json = JsonSerializer.Serialize(new
        {
            schemaVersion = 3,
            kind = "holistic",
            reportMode,
            suggestedScore = suggestion.Score,
            fullScore = aiRequest.FullScore,
            answerFingerprint = AiHolisticReport.AnswerFingerprint(sourceAnswer),
            answerRevision = sourceRev,
            imagePageOrders = manifest?.Pages.Select(p=>p.Order).ToArray()??[],
            imageManifestFingerprint = manifest is null?null:AiGradingAuthorization.Fingerprint(manifest),
            essayBinding=aiRequest.EssayBinding,
            requestedAt = now,
            respondedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            advisoryOnly = true,
            reason = suggestion.Reason,
            overallEvaluation = feedback.OverallEvaluation,
            scoringBasis = feedback.ScoringBasis,
            deductionReasons = feedback.DeductionReasons,
            improvementSuggestions = feedback.ImprovementSuggestions,
            sampleAnswer = feedback.SampleAnswer,
            evidenceReferences = feedback.EvidenceReferences,
            model = suggestion.Model,
            promptVersion = suggestion.PromptVersion,
            status = "suggested",
            createdAt = now,
        }, JsonSerializerOptions.Web);
        if (!AiHolisticReport.IsCurrentSuggestion(json, sourceAnswer, aiRequest.FullScore)) return (null, "AI_UNAVAILABLE");
        var before = new { answer.AiSuggestionJson, answer.Earned, answer.ReviewStatus };
        answer.AiSuggestionJson = json;
        answer.Rev += 1;
        answer.UpdatedAt = now;
        RecordEvidence.AppendRevision(db, accountId, recordGid, questionGid, answer.Rev, "ai_suggestion",
            before, new { suggestion.Score, suggestion.Reason, suggestion.Holistic },
            actorAccountId, now, model: $"{suggestion.Model} / {suggestion.PromptVersion}",
            gradingVersion: ServerGradingEngine.GraderVersion, reason: "ai_suggestion_only");
        if(!managedEssay)SyncPush.RecordRevision(db, accountId, "record_answer", $"{recordGid}:{questionGid}", answer.Rev,
            RecordStore.ToDto(answer), "server-ai", now);
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { db.ChangeTracker.Clear(); return (null, "REV_CONFLICT"); }
        return (answer, null);
    }

    public static void ApplySummary(RecordRow record, RecordSummary summary, long now)
    {
        record.Score = summary.Score;
        record.FullScore = summary.FullScore;
        record.CorrectRate = summary.CorrectRate;
        record.GradingStatus = summary.GradingStatus;
        record.UpdatedAt = now;
    }

    public static GradingResult FromAnswer(RecordAnswerRow a, int position) => new()
    {
        QuestionGid = a.QuestionGid,
        Position = position,
        QuestionType = "",
        UserAnswer = a.UserAnswer,
        Earned = a.Earned,
        Full = a.Full,
        Correct = a.Correct != 0,
        Partial = a.Partial != 0,
        Pending = a.Pending != 0,
        PendingReview = a.PendingReview != 0,
        ReviewStatus = a.ReviewStatus,
        SelfEarned = a.SelfEarned,
        RubricScoresJson = a.RubricScoresJson,
        AiSuggestionJson = a.AiSuggestionJson,
        HasStructuredAnswer = !string.IsNullOrWhiteSpace(a.AnswerStateJson),
    };

    private static void ApplyResult(RecordAnswerRow row, GradingResult result, string source, long now)
    {
        row.Full = result.Full;
        row.Earned = result.Earned;
        row.Correct = result.Correct ? 1 : 0;
        row.Partial = result.Partial ? 1 : 0;
        row.Pending = result.Pending ? 1 : 0;
        row.PendingReview = result.PendingReview ? 1 : 0;
        row.ReviewStatus = result.ReviewStatus ?? "";
        row.SelfEarned = result.SelfEarned;
        row.RubricScoresJson = result.RubricScoresJson;
        row.AiSuggestionJson = result.AiSuggestionJson;
        row.GradingVersion = ServerGradingEngine.GraderVersion;
        row.GradingSource = source;
        row.GradedAt = now;
        row.UpdatedAt = now;
    }

    private static async Task<QuestionData> LoadQuestionDataAsync(
        QBankDbContext db, string recordGid, string questionGid, CancellationToken ct)
    {
        var snapshot = await db.RecordQuestionSnapshots.FirstOrDefaultAsync(s =>
            s.RecordGid == recordGid && s.QuestionGid == questionGid, ct);
        if (snapshot is not null) return QuestionData.FromSnapshot(snapshot.ContentJson);
        var question = await db.Questions.AsNoTracking().FirstOrDefaultAsync(q => q.Gid == questionGid, ct);
        return question is null ? QuestionData.Missing(questionGid) : QuestionData.FromQuestion(question);
    }

    private sealed record QuestionData(
        string Type, string Answer, double Score, string ResponseJson, string GradingJson, string Keywords,
        string Stem = "", string Analysis = "", string Material = "")
    {
        public static QuestionData FromQuestion(Question q) => new(
            q.Type, q.Answer, q.Score, q.ResponseJson, q.GradingJson, q.Keywords, q.Stem, q.Analysis, q.Material);

        public static QuestionData Missing(string gid) => new("unknown", "", 0, "", "", "");

        public static QuestionData FromSnapshot(string json)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                return new QuestionData(
                    Api.Text(root, "type"), Api.Text(root, "answer"), Api.Number(root, "score"),
                    Api.JsonText(root, "responseJson"), Api.JsonText(root, "gradingJson"),
                    Api.Text(root, "keywords"), Api.Text(root, "stem"), Api.Text(root, "analysis"), Api.Text(root, "material"));
            }
            catch (JsonException)
            {
                return new QuestionData("unknown", "", 0, "", "", "");
            }
        }
    }
}
