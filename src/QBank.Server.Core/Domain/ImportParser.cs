using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace QBank.Server.Domain;

/// <summary>
/// 导入解析（docs/21 §8、docs/19 §3.5）：把上传的表格 / 文档解析成候选题目与异常清单。
///
/// 只做只读解析，不写题库；字段别名与异常码对齐 Web 导入预览与 Android 导入器。
/// 支持 .csv / .tsv / .txt / .xlsx / .docx；无第三方依赖（xlsx/docx 用 ZipArchive + XML 读取）。
/// </summary>
public static class ImportParser
{
    public sealed record ImportOption(string Key, string Text);

    public sealed record ImportQuestion(
        string TempId, string Type, string Stem, string Material, List<ImportOption> Options,
        string Answer, string Analysis, string Knowledge, string Difficulty, string Region,
        string Subject, string Source, string Year, string Score, string Keywords, bool Cloze = false);

    public sealed record ImportIssue(string TempId, string Level, string Code, string Message);

    public sealed record ImportCandidate(
        string Strategy, double Score, int QuestionCount, int Issues, List<ImportQuestion> Questions);

    public sealed record ParseResult(List<ImportCandidate> Candidates, List<ImportIssue> Issues);

    private sealed record Row(int Line, List<string> Cells);

    private sealed class RawQuestion
    {
        public string Stem = "";
        public string Material = "";
        public string Type = "";
        public bool Cloze;
        public List<ImportOption> Options = [];
        public string Answer = "";
        public string Analysis = "";
        public string Knowledge = "";
        public string Difficulty = "";
        public string Region = "";
        public string Subject = "";
        public string Source = "";
        public string Year = "";
        public string Score = "";
        public string Keywords = "";
    }

    private static readonly string[] OptionLetters = "ABCDEFGH".ToCharArray().Select(c => c.ToString()).ToArray();

    private static readonly string[] ClaimOrder =
    [
        "stem", "type", "no", "material", "images", "options",
        .. OptionLetters.Select(l => $"option_{l.ToLowerInvariant()}"),
        "answer", "analysis", "knowledge", "difficulty", "region",
        "subject", "source", "year", "score", "keywords", "paper",
    ];

    private static readonly Dictionary<string, string[]> FieldAliases = new()
    {
        ["type"] = ["题型", "类型", "题目类型", "type", "questionType", "qtype", "category"],
        ["no"] = ["题号", "题序", "序号", "顺序", "编号", "题目编号", "第几题", "no", "number", "num", "index", "idx", "seq", "questionNo", "qNo"],
        ["stem"] = ["题干", "题目", "试题", "问题", "题目内容", "stem", "question", "title", "content", "questionContent", "problem", "q"],
        ["material"] = ["材料", "材料内容", "背景", "背景材料", "资料", "material", "passage", "context", "stem2"],
        ["images"] = ["图片", "图片地址", "配图", "插图", "题图", "image", "images", "img", "pic", "picture", "figure", "photo"],
        ["options"] = ["选项", "选项列表", "options", "choices", "optionList"],
        ["answer"] = ["答案", "正确答案", "标准答案", "参考答案", "answer", "correctAnswer", "rightAnswer", "key", "ans"],
        ["analysis"] = ["解析", "答案解析", "试题解析", "说明", "备注", "analysis", "explanation", "explain", "remark", "note", "solution"],
        ["knowledge"] = ["知识点", "考点", "知识点标签", "标签", "knowledge", "point", "tag", "knowledgePoint"],
        ["difficulty"] = ["难度", "难度等级", "difficulty", "level", "hard", "stars"],
        ["region"] = ["地区", "省份", "城市", "地域", "region", "area", "province"],
        ["subject"] = ["科目", "学科", "分类", "模块", "subject", "category", "module", "section"],
        ["source"] = ["来源", "出处", "试卷来源", "source", "from", "origin"],
        ["year"] = ["年份", "年度", "year", "date", "yr"],
        ["score"] = ["分值", "分", "分数", "每题分值", "score", "points", "value", "mark"],
        ["keywords"] = ["得分点", "关键词", "采分点", "keywords", "keyPoints", "scoringPoints"],
        ["paper"] = ["试卷", "试卷名", "试卷名称", "卷名", "卷子", "套卷", "题卷", "卷号", "paper", "examName", "testName"],
    };

    static ImportParser()
    {
        for (var i = 0; i < OptionLetters.Length; i++)
        {
            var l = OptionLetters[i].ToLowerInvariant();
            FieldAliases[$"option_{l}"] = [l, $"选项{l}", $"{l}选项", $"option{l}", $"选{l}", $"选项{i + 1}", $"{i + 1}"];
        }
    }

    private static readonly Dictionary<string, string> TypeByCode = new()
    {
        ["single"] = "single", ["singlechoice"] = "single", ["单选"] = "single", ["单选题"] = "single", ["选择"] = "single", ["选择题"] = "single", ["1"] = "single",
        ["multi"] = "multi", ["multiple"] = "multi", ["multiplechoice"] = "multi", ["多选"] = "multi", ["多选题"] = "multi", ["多项选择"] = "multi", ["2"] = "multi",
        ["uncertain"] = "uncertain", ["partial"] = "uncertain", ["不定项"] = "uncertain", ["不定项选择"] = "uncertain", ["不定项选择题"] = "uncertain", ["3"] = "uncertain",
        ["judge"] = "judge", ["truefalse"] = "judge", ["tf"] = "judge", ["bool"] = "judge", ["判断"] = "judge", ["判断题"] = "judge", ["4"] = "judge",
        ["fill"] = "fill", ["blank"] = "fill", ["cloze"] = "fill", ["完形"] = "fill", ["完形填空"] = "fill", ["完形填空题"] = "fill", ["填空"] = "fill", ["填空题"] = "fill", ["5"] = "fill",
        ["subjective"] = "subjective", ["essay"] = "subjective", ["主观"] = "subjective", ["主观题"] = "subjective", ["简答"] = "subjective", ["申论"] = "subjective", ["材料分析"] = "subjective", ["论述"] = "subjective", ["6"] = "subjective",
        ["match"] = "match", ["matching"] = "match", ["配对"] = "match", ["配对题"] = "match", ["连线"] = "match", ["连线题"] = "match", ["7"] = "match",
        ["order"] = "order", ["ordering"] = "order", ["sort"] = "order", ["排序"] = "order", ["排序题"] = "order", ["语句排序"] = "order", ["8"] = "order",
    };

    private static readonly HashSet<string> TrueWords = ["A", "T", "TRUE", "Y", "YES", "正确", "对", "√", "1"];
    private static readonly HashSet<string> FalseWords = ["B", "F", "FALSE", "N", "NO", "错误", "错", "×", "0"];

    private static readonly Regex HeaderNoise = new(@"[\s_\-–—()（）:：、，,.\/\\'""「」【】\[\]]+", RegexOptions.Compiled);
    private static readonly Regex OptionCellLine = new(@"^(?:[（(]?\s*([A-Ha-h])\s*[.、．)）])\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex QuestionStart = new(@"^(?:第\s*)?(\d+)\s*[.、．)）]\s*(.+)$", RegexOptions.Compiled);
    private static readonly Regex QuestionStartAlt = new(@"^[（(]\s*(\d+)\s*[)）]\s*(.+)$", RegexOptions.Compiled);
    private static readonly Regex OptionLine = new(@"^([A-Ha-h])\s*[.、．)）]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex AnalysisLine = new(@"^(?:答案解析|解析|说明)\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex AnswerLine = new(@"^(?:参考)?答案\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex TypeLine = new(@"^题型\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex MaterialLine = new(@"^材料\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex ScoreLine = new(@"^(?:分值|分数)\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex KeywordsLine = new(@"^(?:得分点|评分要点|采分点|关键词)\s*[:：]\s*(.*)$", RegexOptions.Compiled);
    private static readonly Regex AnswerMarkInStem = new(@"[（(]?\s*(?:参考)?答案\s*[:：]", RegexOptions.Compiled);
    private static readonly Regex OptionsStuck = new(@"(?:^|\s)A\s*[.、．]\s*\S.*\s+B\s*[.、．]", RegexOptions.Compiled);

    // ---------------------------------------------------------------- 入口

    public static ParseResult Parse(string fileName, byte[] bytes)
    {
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        var issues = new List<ImportIssue>();
        var candidates = new List<ImportCandidate>();

        switch (ext)
        {
            case ".xlsx":
                foreach (var (name, rows) in ReadXlsx(bytes))
                {
                    AddTableCandidate(name, rows, issues, candidates);
                }
                break;
            case ".csv":
            case ".tsv":
            {
                var text = DecodeText(bytes);
                var delimiter = ext == ".tsv" ? '\t' : DetectDelimiter(text);
                var name = Path.GetFileNameWithoutExtension(fileName);
                AddTableCandidate(name, ParseDelimited(text, delimiter), issues, candidates);
                break;
            }
            case ".txt":
            {
                var text = DecodeText(bytes);
                var name = Path.GetFileNameWithoutExtension(fileName);
                if (LooksLikeTable(text))
                {
                    AddTableCandidate(name, ParseDelimited(text, DetectDelimiter(text)), issues, candidates);
                }
                else
                {
                    var (questions, blockIssues) = ParseBlocks(text.Split('\n').Select(l => l.TrimEnd('\r')).ToList());
                    issues.AddRange(blockIssues);
                    if (questions.Count > 0)
                    {
                        candidates.Add(BuildCandidate("doc_blocks", questions, issues));
                    }
                }
                break;
            }
            case ".docx":
            {
                var name = Path.GetFileNameWithoutExtension(fileName);
                var (questions, blockIssues) = ParseBlocks(ReadDocxLines(bytes));
                issues.AddRange(blockIssues);
                if (questions.Count > 0)
                {
                    candidates.Add(BuildCandidate("doc_blocks", questions, issues));
                }
                break;
            }
            default:
                throw new InvalidOperationException($"不支持的文件类型「{ext}」，请上传 csv / tsv / txt / xlsx / docx");
        }

        if (candidates.Count == 0 && issues.Count == 0)
        {
            throw new InvalidOperationException("没有解析到任何题目，请检查文件内容或表头");
        }
        return new ParseResult(candidates, issues);
    }

    // ---------------------------------------------------------------- 表格

    private static void AddTableCandidate(string sheetName, List<Row> rows, List<ImportIssue> issues,
        List<ImportCandidate> candidates)
    {
        var nonEmpty = rows.Where(r => r.Cells.Any(c => !string.IsNullOrWhiteSpace(c))).ToList();
        if (nonEmpty.Count == 0) return;

        var headerRow = -1;
        Dictionary<string, int>? map = null;
        for (var i = 0; i < Math.Min(5, nonEmpty.Count); i++)
        {
            var candidate = MapHeader(nonEmpty[i].Cells);
            if (IsHeaderish(candidate))
            {
                headerRow = i;
                map = candidate;
                break;
            }
        }

        var hasHeader = map is not null;
        if (map is null)
        {
            map = InferColumns(nonEmpty);
            if (map is null)
            {
                issues.Add(new ImportIssue($"t0", "error", "MISSING_STEM",
                    $"{sheetName}：未找到「题干/题目/stem」列，无法识别表头"));
                return;
            }
            issues.Add(new ImportIssue($"t0", "warn", "MISSING_HEADER",
                $"{sheetName}：没有表头，已按内容推断列含义"));
        }

        var dataRows = hasHeader ? nonEmpty.Skip(headerRow + 1).ToList() : nonEmpty;
        var questions = new List<ImportQuestion>();
        var seenStems = new HashSet<string>(StringComparer.Ordinal);
        var index = 0;

        foreach (var row in dataRows)
        {
            if (!row.Cells.Any(c => !string.IsNullOrWhiteSpace(c))) continue;
            index++;
            var tempId = $"t{index}";

            string Get(string field) => map.TryGetValue(field, out var col) && col < row.Cells.Count
                ? row.Cells[col].Trim()
                : "";

            var stem = Get("stem");
            if (string.IsNullOrWhiteSpace(stem))
            {
                issues.Add(new ImportIssue(tempId, "error", "MISSING_STEM",
                    $"第 {row.Line} 行 · 题干为空，已跳过"));
                continue;
            }

            var raw = new RawQuestion
            {
                Stem = stem,
                Material = ImagesToMaterial(Get("images"), Get("material")),
                Type = ParseType(Get("type")) ?? (Get("type").Length > 0 ? "single" : ""),
                Cloze = IsClozeType(Get("type")),
                Answer = Get("answer"),
                Analysis = Get("analysis"),
                Knowledge = Get("knowledge"),
                Difficulty = Get("difficulty"),
                Region = Get("region"),
                Subject = Get("subject"),
                Source = Get("source"),
                Year = Get("year"),
                Score = Get("score"),
                Keywords = Get("keywords"),
            };

            if (Get("type").Length > 0 && ParseType(Get("type")) is null)
            {
                issues.Add(new ImportIssue(tempId, "warn", "UNKNOWN_TYPE",
                    $"第 {row.Line} 行 · 无法识别的题型「{Get("type")}」，按单选题处理"));
            }

            var optFromLetters = OptionLetters
                .Select(l => new ImportOption(l, Get($"option_{l.ToLowerInvariant()}")))
                .Where(o => o.Text.Length > 0)
                .ToList();
            if (optFromLetters.Count > 0)
            {
                raw.Options = optFromLetters;
            }
            else if (map.ContainsKey("options"))
            {
                raw.Options = ParseOptionsCell(Get("options"));
            }

            if (seenStems.Contains(stem))
            {
                issues.Add(new ImportIssue(tempId, "warn", "DUPLICATE_STEM",
                    $"第 {row.Line} 行 · 题干与前面的题目重复，已跳过"));
                continue;
            }
            seenStems.Add(stem);

            questions.Add(Finalize(raw, tempId, issues, row.Line));
        }

        if (questions.Count > 0)
        {
            candidates.Add(BuildCandidate(hasHeader ? "standard_blocks" : "inferred_columns", questions, issues));
        }
    }

    private static bool IsHeaderish(Dictionary<string, int> map) =>
        map.ContainsKey("stem") || map.ContainsKey("answer") || map.ContainsKey("analysis");

    private static Dictionary<string, int> MapHeader(List<string> cells)
    {
        var map = new Dictionary<string, int>();
        for (var i = 0; i < cells.Count; i++)
        {
            var key = NormHeader(cells[i]);
            if (key.Length == 0) continue;
            foreach (var field in ClaimOrder)
            {
                if (map.ContainsKey(field)) continue;
                if (FieldAliases[field].Any(alias => NormHeader(alias) == key))
                {
                    map[field] = i;
                    break;
                }
            }
        }
        return map;
    }

    /// <summary>没有表头时按内容形状推断：题干取平均长度最长的一列，答案取全是字母/对错的一列。</summary>
    private static Dictionary<string, int>? InferColumns(List<Row> rows)
    {
        if (rows.Count == 0) return null;
        var columns = rows.Max(r => r.Cells.Count);
        if (columns == 0) return null;

        var stemCol = -1;
        var stemScore = 0.0;
        for (var c = 0; c < columns; c++)
        {
            var values = rows.Select(r => c < r.Cells.Count ? r.Cells[c].Trim() : "")
                .Where(v => v.Length > 0).ToList();
            if (values.Count == 0) continue;
            var avg = values.Average(v => v.Length);
            if (avg > stemScore)
            {
                stemScore = avg;
                stemCol = c;
            }
        }
        if (stemCol < 0) return null;

        var answerCol = -1;
        for (var c = 0; c < columns; c++)
        {
            if (c == stemCol) continue;
            var values = rows.Select(r => c < r.Cells.Count ? r.Cells[c].Trim() : "")
                .Where(v => v.Length > 0).ToList();
            if (values.Count == 0) continue;
            var ok = values.Count(v =>
                Regex.IsMatch(v, "^[A-Ha-h]{1,4}$") || TrueWords.Contains(v.ToUpperInvariant()) ||
                FalseWords.Contains(v.ToUpperInvariant()));
            if (ok >= Math.Ceiling(values.Count * 0.8) && ok > 0)
            {
                answerCol = c;
                break;
            }
        }

        var map = new Dictionary<string, int> { ["stem"] = stemCol };
        if (answerCol >= 0) map["answer"] = answerCol;
        return map;
    }

    private static List<ImportOption> ParseOptionsCell(string cell)
    {
        var options = new List<ImportOption>();
        foreach (var line in cell.Split('\n'))
        {
            var text = line.Trim();
            if (text.Length == 0) continue;
            var match = OptionCellLine.Match(text);
            if (match.Success)
            {
                options.Add(new ImportOption(match.Groups[1].Value.ToUpperInvariant(), match.Groups[2].Value.Trim()));
            }
            else
            {
                var key = options.Count < OptionLetters.Length ? OptionLetters[options.Count] : $"?{options.Count + 1}";
                options.Add(new ImportOption(key, text));
            }
        }
        return options;
    }

    private static string ImagesToMaterial(string images, string material)
    {
        var paths = images.Split(['\n', '|'], StringSplitOptions.RemoveEmptyEntries)
            .Select(p => p.Trim()).Where(p => p.Length > 0).ToList();
        if (paths.Count == 0) return material;
        var lines = paths.Select(p => Regex.IsMatch(p, @"^!\[.*\]\(.*\)$") ? p : $"![图]({p})");
        var prefix = string.Join("\n", lines);
        return material.Length > 0 ? $"{prefix}\n{material}" : prefix;
    }

    // ---------------------------------------------------------------- 文档块

    private static (List<ImportQuestion>, List<ImportIssue>) ParseBlocks(List<string> lines)
    {
        var questions = new List<ImportQuestion>();
        var issues = new List<ImportIssue>();
        RawQuestion? current = null;
        var index = 0;

        void Flush()
        {
            if (current is null) return;
            index++;
            questions.Add(Finalize(current, $"t{index}", issues, 0));
            current = null;
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var text = lines[i].Trim();
            if (text.Length == 0) continue;

            var start = QuestionStart.Match(text);
            if (!start.Success) start = QuestionStartAlt.Match(text);
            if (start.Success)
            {
                Flush();
                current = new RawQuestion { Stem = start.Groups[2].Value.Trim() };
                continue;
            }
            if (current is null) continue;

            var option = OptionLine.Match(text);
            if (option.Success)
            {
                current.Options.Add(new ImportOption(option.Groups[1].Value.ToUpperInvariant(),
                    option.Groups[2].Value.Trim()));
                continue;
            }
            // “答案解析”必须先于“答案”匹配，且元信息行必须带冒号，避免把普通说明误当字段。
            var analysis = AnalysisLine.Match(text);
            if (analysis.Success)
            {
                current.Analysis = AppendBlockText(current.Analysis, analysis.Groups[1].Value.Trim());
                continue;
            }
            var answer = AnswerLine.Match(text);
            if (answer.Success)
            {
                current.Answer = answer.Groups[1].Value.Trim();
                continue;
            }
            var type = TypeLine.Match(text);
            if (type.Success)
            {
                current.Type = ParseType(type.Groups[1].Value.Trim()) ?? "";
                current.Cloze = IsClozeType(type.Groups[1].Value);
                continue;
            }
            var material = MaterialLine.Match(text);
            if (material.Success)
            {
                current.Material = AppendBlockText(current.Material, material.Groups[1].Value.Trim());
                continue;
            }
            var score = ScoreLine.Match(text);
            if (score.Success)
            {
                current.Score = score.Groups[1].Value.Trim();
                continue;
            }
            var keywords = KeywordsLine.Match(text);
            if (keywords.Success)
            {
                current.Keywords = keywords.Groups[1].Value.Trim();
                continue;
            }

            if (current.Options.Count == 0 && current.Answer.Length == 0)
            {
                current.Stem = current.Stem.Length > 0 ? $"{current.Stem}\n{text}" : text;
            }
            else
            {
                current.Analysis = current.Analysis.Length > 0 ? $"{current.Analysis}\n{text}" : text;
            }
        }
        Flush();
        return (questions, issues);
    }

    private static string AppendBlockText(string current, string addition) =>
        current.Length > 0 ? $"{current}\n{addition}" : addition;

    // ---------------------------------------------------------------- 归一与校验

    private static ImportQuestion Finalize(RawQuestion raw, string tempId, List<ImportIssue> issues, int line)
    {
        var where = line > 0 ? $"第 {line} 行 · " : "";
        var stem = raw.Stem.Trim();
        var answer = raw.Answer.Trim();
        var options = raw.Options.Where(o => o.Text.Length > 0).ToList();
        var type = raw.Type.Length > 0 ? raw.Type : "";

        // 题型推导：有选项 → 单选；答案像对错且无选项 → 判断；都认不出 → 填空
        if (type.Length == 0)
        {
            if (options.Count >= 2) type = "single";
            else if (answer.Length > 0 && (TrueWords.Contains(answer.ToUpperInvariant()) ||
                                           FalseWords.Contains(answer.ToUpperInvariant()))) type = "judge";
            else type = "fill";
        }

        if (type == "judge" && options.Count == 0)
        {
            options = [new ImportOption("A", "正确"), new ImportOption("B", "错误")];
            issues.Add(new ImportIssue(tempId, "warn", "MISSING_OPTIONS",
                $"{where}判断题未给选项，已补 A.正确 / B.错误"));
        }

        answer = NormalizeAnswer(type, answer);

        if (type == "judge" && answer.Length > 0 && answer is not ("正确" or "错误"))
        {
            issues.Add(new ImportIssue(tempId, "warn", "JUDGE_UNMAPPABLE",
                $"{where}判断题答案「{raw.Answer.Trim()}」认不出，按待补答案处理"));
            answer = "";
        }

        var letters = answer.Split(',', StringSplitOptions.RemoveEmptyEntries).ToList();
        var isChoice = type is "single" or "multi" or "uncertain" or "judge";

        if (isChoice && options.Count == 0)
        {
            issues.Add(new ImportIssue(tempId, "error", "MISSING_OPTIONS",
                $"{where}选择题没有选项，发布前需要补齐"));
        }
        if (isChoice && letters.Count > 0 && options.Count > 0)
        {
            var keys = options.Select(o => o.Key).ToHashSet();
            var bad = letters.Where(l => !keys.Contains(l)).ToList();
            if (bad.Count > 0)
            {
                issues.Add(new ImportIssue(tempId, "error", "ANSWER_OUT_OF_RANGE",
                    $"{where}答案 {string.Join(",", bad)} 超出选项范围"));
            }
        }

        if (type == "single" && letters.Count > 1)
        {
            issues.Add(new ImportIssue(tempId, "warn", "SINGLE_WITH_MULTI_ANSWER",
                $"{where}单选题出现多个答案，已按多选题处理"));
            type = "multi";
        }
        if (type is ("multi" or "uncertain") && letters.Count == 1)
        {
            issues.Add(new ImportIssue(tempId, "warn", "MULTI_WITH_SINGLE_ANSWER",
                $"{where}多选题只有一个答案，请确认"));
        }
        if (answer.Length == 0 && type != "subjective")
        {
            issues.Add(new ImportIssue(tempId, "warn", "MISSING_ANSWER",
                $"{where}缺答案，导入后标为待补答案"));
        }
        if (AnswerMarkInStem.IsMatch(stem))
        {
            issues.Add(new ImportIssue(tempId, "warn", "ANSWER_MARK_IN_STEM",
                $"{where}题干里残留答案标记，建议清理"));
        }
        if (OptionsStuck.IsMatch(stem))
        {
            issues.Add(new ImportIssue(tempId, "warn", "OPTIONS_STUCK",
                $"{where}题干里疑似粘连了选项，建议拆到选项列"));
        }

        return new ImportQuestion(
            tempId, type, stem, raw.Material, options, answer, raw.Analysis,
            raw.Knowledge, raw.Difficulty, raw.Region, raw.Subject, raw.Source,
            raw.Year, raw.Score, raw.Keywords, raw.Cloze && type == "fill");
    }

    private static string NormalizeAnswer(string type, string raw)
    {
        var text = raw.Trim();
        if (text.Length == 0) return "";
        if (type == "judge")
        {
            var upper = text.ToUpperInvariant();
            if (TrueWords.Contains(upper)) return "正确";
            if (FalseWords.Contains(upper)) return "错误";
            return text;
        }
        if (type is "single" or "multi" or "uncertain")
        {
            var letters = Regex.Matches(text.ToUpperInvariant(), "[A-H]")
                .Select(m => m.Value).Distinct().OrderBy(v => v, StringComparer.Ordinal);
            return string.Join(",", letters);
        }
        return text;
    }

    private static bool IsClozeType(string raw) => NormHeader(raw) is "cloze" or "完形" or "完形填空" or "完形填空题";

    private static string? ParseType(string raw)
    {
        var key = NormHeader(raw);
        return key.Length > 0 && TypeByCode.TryGetValue(key, out var type) ? type : null;
    }

    private static string NormHeader(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var normalized = raw.Normalize(NormalizationForm.FormKC).ToLowerInvariant();
        return HeaderNoise.Replace(normalized, "");
    }

    private static ImportCandidate BuildCandidate(string strategy, List<ImportQuestion> questions,
        List<ImportIssue> issues)
    {
        var ids = questions.Select(q => q.TempId).ToHashSet();
        var related = issues.Where(i => ids.Contains(i.TempId)).ToList();
        var errors = related.Count(i => i.Level == "error");
        var warns = related.Count - errors;
        var score = Math.Clamp(1.0 - errors * 0.2 - warns * 0.05, 0.1, 1.0);
        return new ImportCandidate(strategy, Math.Round(score, 3), questions.Count, related.Count, questions);
    }

    // ---------------------------------------------------------------- 文件读取

    private static string DecodeText(byte[] bytes)
    {
        using var reader = new StreamReader(new MemoryStream(bytes), Encoding.UTF8, true);
        return reader.ReadToEnd();
    }

    private static bool LooksLikeTable(string text)
    {
        var first = text.Split('\n').FirstOrDefault(l => l.Trim().Length > 0) ?? "";
        if (first.Contains('\t')) return true;
        if (!first.Contains(',')) return false;
        var cells = first.Split(',');
        return cells.Any(c => IsKnownHeader(c.Trim()));
    }

    private static bool IsKnownHeader(string cell)
    {
        var key = NormHeader(cell);
        return key.Length > 0 && ClaimOrder.Any(f => FieldAliases[f].Any(a => NormHeader(a) == key));
    }

    private static char DetectDelimiter(string text)
    {
        var first = text.Split('\n').FirstOrDefault(l => l.Trim().Length > 0) ?? "";
        return first.Count(c => c == '\t') > first.Count(c => c == ',') ? '\t' : ',';
    }

    private static List<Row> ParseDelimited(string text, char delimiter)
    {
        var rows = new List<Row>();
        var cells = new List<string>();
        var buffer = new StringBuilder();
        var quoted = false;
        var lines = 1;

        void FlushCell()
        {
            cells.Add(buffer.ToString());
            buffer.Clear();
        }

        void FlushRow()
        {
            FlushCell();
            rows.Add(new Row(lines, [.. cells]));
            cells.Clear();
        }

        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quoted)
            {
                if (c == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"')
                    {
                        buffer.Append('"');
                        i++;
                    }
                    else
                    {
                        quoted = false;
                    }
                }
                else
                {
                    if (c == '\n') lines++;
                    buffer.Append(c);
                }
                continue;
            }

            if (c == '"')
            {
                quoted = true;
            }
            else if (c == delimiter)
            {
                FlushCell();
            }
            else if (c == '\n')
            {
                FlushRow();
                lines++;
            }
            else if (c != '\r')
            {
                buffer.Append(c);
            }
        }
        if (buffer.Length > 0 || cells.Count > 0) FlushRow();
        return rows;
    }

    private static List<(string Name, List<Row> Rows)> ReadXlsx(byte[] bytes)
    {
        using var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
        var shared = ReadSharedStrings(zip);
        var rels = ReadRelationships(zip);
        var sheets = ReadWorkbookSheets(zip, rels);
        var result = new List<(string, List<Row>)>();
        foreach (var (name, target) in sheets)
        {
            var entry = zip.GetEntry(target);
            if (entry is null) continue;
            using var stream = entry.Open();
            var document = XDocument.Load(stream);
            var rows = new List<Row>();
            foreach (var rowElement in document.Descendants().Where(e => e.Name.LocalName == "row"))
            {
                var rowNumber = int.TryParse(rowElement.Attribute("r")?.Value, out var n) ? n : rows.Count + 1;
                var cells = new List<string>();
                foreach (var cell in rowElement.Elements().Where(e => e.Name.LocalName == "c"))
                {
                    var reference = cell.Attribute("r")?.Value ?? "";
                    var column = ColumnIndex(reference);
                    while (cells.Count <= column) cells.Add("");
                    cells[column] = ReadCellValue(cell, shared);
                }
                rows.Add(new Row(rowNumber, cells));
            }
            result.Add((name, rows));
        }
        return result;
    }

    private static List<string> ReadSharedStrings(ZipArchive zip)
    {
        var list = new List<string>();
        var entry = zip.GetEntry("xl/sharedStrings.xml");
        if (entry is null) return list;
        using var stream = entry.Open();
        var document = XDocument.Load(stream);
        foreach (var si in document.Descendants().Where(e => e.Name.LocalName == "si"))
        {
            list.Add(string.Concat(si.Descendants().Where(e => e.Name.LocalName == "t").Select(e => e.Value)));
        }
        return list;
    }

    private static Dictionary<string, string> ReadRelationships(ZipArchive zip)
    {
        var map = new Dictionary<string, string>();
        var entry = zip.GetEntry("xl/_rels/workbook.xml.rels");
        if (entry is null) return map;
        using var stream = entry.Open();
        var document = XDocument.Load(stream);
        foreach (var rel in document.Descendants().Where(e => e.Name.LocalName == "Relationship"))
        {
            var id = rel.Attribute("Id")?.Value;
            var target = rel.Attribute("Target")?.Value;
            if (id is null || target is null) continue;
            map[id] = NormalizeTarget(target);
        }
        return map;
    }

    private static List<(string Name, string Target)> ReadWorkbookSheets(ZipArchive zip,
        Dictionary<string, string> rels)
    {
        var list = new List<(string, string)>();
        var entry = zip.GetEntry("xl/workbook.xml");
        if (entry is null) return list;
        using var stream = entry.Open();
        var document = XDocument.Load(stream);
        foreach (var sheet in document.Descendants().Where(e => e.Name.LocalName == "sheet"))
        {
            var name = sheet.Attribute("name")?.Value ?? "Sheet";
            var rid = sheet.Attributes().FirstOrDefault(a => a.Name.LocalName == "id")?.Value ?? "";
            if (rels.TryGetValue(rid, out var target)) list.Add((name, target));
        }
        return list;
    }

    private static string NormalizeTarget(string target)
    {
        if (target.StartsWith('/')) return target.TrimStart('/');
        return target.StartsWith("xl/") ? target : $"xl/{target}";
    }

    private static int ColumnIndex(string reference)
    {
        var index = 0;
        foreach (var c in reference)
        {
            if (c < 'A' || c > 'Z') break;
            index = index * 26 + (c - 'A' + 1);
        }
        return Math.Max(0, index - 1);
    }

    private static string ReadCellValue(XElement cell, List<string> shared)
    {
        var type = cell.Attribute("t")?.Value ?? "";
        if (type == "s")
        {
            var raw = cell.Elements().FirstOrDefault(e => e.Name.LocalName == "v")?.Value;
            return int.TryParse(raw, out var idx) && idx >= 0 && idx < shared.Count ? shared[idx] : "";
        }
        if (type == "inlineStr")
        {
            return string.Concat(cell.Descendants().Where(e => e.Name.LocalName == "t").Select(e => e.Value));
        }
        return cell.Elements().FirstOrDefault(e => e.Name.LocalName == "v")?.Value ?? "";
    }

    private static List<string> ReadDocxLines(byte[] bytes)
    {
        using var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
        var entry = zip.GetEntry("word/document.xml")
            ?? throw new InvalidOperationException("docx 里找不到 word/document.xml");
        using var stream = entry.Open();
        var document = XDocument.Load(stream);
        var lines = new List<string>();
        foreach (var paragraph in document.Descendants().Where(e => e.Name.LocalName == "p"))
        {
            var text = string.Concat(paragraph.Descendants()
                .Where(e => e.Name.LocalName == "t")
                .Select(e => e.Value));
            lines.Add(text);
        }
        return lines;
    }
}
