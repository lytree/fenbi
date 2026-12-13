using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 题库组的写操作。组 / 卷 / 题的读接口由 QBank.Client 映射，这里只做删除。
///
/// 删除是不可逆的，但不再走「手机点确认」：编辑已经统一在服务端做，
/// 登录会话本身就是写权限的边界，多一道手机确认只会让网页永远卡在等待里。
/// </summary>
public static class PaperSetEndpoints
{
    public static IEndpointRouteBuilder MapPaperSetEndpoints(this IEndpointRouteBuilder app)
    {
        // 套卷次序：编辑器把拖完的整串 gid 发上来，服务端重编号成 0..n-1。
        // 只动 sort_order，不碰 rev / content_rev——顺序是列表偏好，不是内容版本，
        // 不该让 App 因此重下内容；别的设备刷新列表就按新顺序显示。
        app.MapPost("/v1/sets/order", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null || root.Value.ValueKind != System.Text.Json.JsonValueKind.Object)
            {
                return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            }
            var body = root.Value;
            var sets = await db.PaperSets
                .Where(s => db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id))
                .OrderBy(s => s.SortOrder).ThenBy(s => s.Gid)
                .ToListAsync();
            if (sets.Count == 0) return Api.Error(404, "NOT_FOUND", "还没有可排序的题库组");

            var byGid = sets.ToDictionary(s => s.Gid, StringComparer.Ordinal);
            var updated = 0;

            if (body.TryGetProperty("items", out var itemArray)
                && itemArray.ValueKind == System.Text.Json.JsonValueKind.Array)
            {
                // 层级排序：items 的数组次序就是「同级里的次序」，parentGid 决定挂到哪个父套卷下面。
                // 空 parentGid = 顶层；父套卷必须属于当前账号，否则拒绝，避免把组挂到看不清的地方。
                var placements = new List<(string Gid, string ParentGid)>();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (var item in itemArray.EnumerateArray())
                {
                    if (item.ValueKind != System.Text.Json.JsonValueKind.Object) continue;
                    var gid = item.TryGetProperty("gid", out var gidNode)
                        && gidNode.ValueKind == System.Text.Json.JsonValueKind.String
                        ? gidNode.GetString()?.Trim() ?? ""
                        : "";
                    if (gid.Length == 0 || !seen.Add(gid)) continue;
                    if (!byGid.ContainsKey(gid)) continue;
                    var parentGid = item.TryGetProperty("parentGid", out var parentNode)
                        && parentNode.ValueKind == System.Text.Json.JsonValueKind.String
                        ? parentNode.GetString()?.Trim() ?? ""
                        : "";
                    if (parentGid.Length > 0)
                    {
                        if (parentGid == gid)
                        {
                            return Api.Error(400, "VALIDATION_FAILED", "套卷不能挂在自己下面",
                                new { field = "parentGid", gid });
                        }
                        if (!byGid.ContainsKey(parentGid))
                        {
                            return Api.Error(400, "VALIDATION_FAILED", "父套卷不存在或不属于当前账号",
                                new { field = "parentGid", gid, parentGid });
                        }
                    }
                    placements.Add((gid, parentGid));
                }
                if (placements.Count == 0)
                {
                    return Api.Error(400, "VALIDATION_FAILED", "items 不能为空", new { field = "items" });
                }
                if (placements.Count > 5000)
                {
                    return Api.Error(400, "VALIDATION_FAILED", "一次最多排 5000 组", new { field = "items" });
                }

                // 环校验：沿「提议的父链 + 未改动的原父链」往上走，撞回自己就说明这次移动会成环。
                var proposedParent = placements.ToDictionary(p => p.Gid, p => p.ParentGid, StringComparer.Ordinal);
                string ParentOf(string node) => proposedParent.TryGetValue(node, out var proposed)
                    ? proposed
                    : byGid.TryGetValue(node, out var existingSet) ? existingSet.ParentGid : "";
                foreach (var gid in proposedParent.Keys)
                {
                    var visited = new HashSet<string>(StringComparer.Ordinal) { gid };
                    var parent = ParentOf(gid);
                    while (parent.Length > 0)
                    {
                        if (!visited.Add(parent))
                        {
                            return Api.Error(400, "VALIDATION_FAILED", "套卷层级不能成环",
                                new { field = "parentGid", gid });
                        }
                        parent = ParentOf(parent);
                    }
                }

                foreach (var (gid, parentGid) in placements)
                {
                    byGid[gid].ParentGid = parentGid;
                }

                // 每个父级单独重编号：先按 items 里的出现次序，再补没传到的同父级组（保持原次序）。
                var listedByParent = placements
                    .GroupBy(p => p.ParentGid, StringComparer.Ordinal)
                    .ToDictionary(g => g.Key, g => g.Select(p => p.Gid).ToList(), StringComparer.Ordinal);
                var parents = sets.Select(s => s.ParentGid).Distinct(StringComparer.Ordinal);
                foreach (var parent in parents)
                {
                    var listed = listedByParent.TryGetValue(parent, out var list) ? list : [];
                    var members = new List<PaperSet>(listed.Count + 4);
                    var placed = new HashSet<string>(listed, StringComparer.Ordinal);
                    foreach (var gid in listed)
                    {
                        if (byGid.TryGetValue(gid, out var set) && set.ParentGid == parent) members.Add(set);
                    }
                    // 没传到的组排在后面，保持它们原来的相对次序（归档组、别处刚建的组都走这条）
                    members.AddRange(sets.Where(s => s.ParentGid == parent && !placed.Contains(s.Gid)));
                    for (var i = 0; i < members.Count; i++)
                    {
                        if (members[i].SortOrder == i) continue;
                        members[i].SortOrder = i;
                        updated++;
                    }
                }
                // 移动后旧父级可能空出来，父级集合以上面 distinct 为准，旧父级也在 sets 里，已一并重排。
            }
            else if (body.TryGetProperty("setGids", out var gidArray)
                && gidArray.ValueKind == System.Text.Json.JsonValueKind.Array)
            {
                // 旧格式：只排顶层次序、不改层级。给还没刷新的旧版编辑器留一条路。
                var ids = new List<string>();
                foreach (var item in gidArray.EnumerateArray())
                {
                    if (item.ValueKind != System.Text.Json.JsonValueKind.String) continue;
                    var gid = item.GetString();
                    if (!string.IsNullOrWhiteSpace(gid)) ids.Add(gid);
                }
                if (ids.Count == 0) return Api.Error(400, "VALIDATION_FAILED", "setGids 不能为空", new { field = "setGids" });
                if (ids.Count > 5000) return Api.Error(400, "VALIDATION_FAILED", "一次最多排 5000 组", new { field = "setGids" });

                var seen = new HashSet<string>(StringComparer.Ordinal);
                var ordered = new List<PaperSet>(sets.Count);
                foreach (var gid in ids)
                {
                    // 不认识的 gid（别的账号的、刚被删掉的）忽略；重复的只认第一次
                    if (!seen.Add(gid) || !byGid.TryGetValue(gid, out var set)) continue;
                    ordered.Add(set);
                }
                ordered.AddRange(sets.Where(s => !seen.Contains(s.Gid)));

                for (var i = 0; i < ordered.Count; i++)
                {
                    if (ordered[i].SortOrder == i) continue;
                    ordered[i].SortOrder = i;
                    updated++;
                }
            }
            else
            {
                return Api.Error(400, "VALIDATION_FAILED", "items 必须是数组", new { field = "items" });
            }

            if (updated > 0) await db.SaveChangesAsync();

            return Results.Json(new
            {
                ok = true,
                updated,
                order = sets.OrderBy(s => s.SortOrder).ThenBy(s => s.Gid, StringComparer.Ordinal)
                    .Select(s => new { gid = s.Gid, parentGid = s.ParentGid, sortOrder = s.SortOrder }),
            });
        });

        // 删一整组：组里的卷、题一起走；练习记录保留（记录里存了题面快照，删题不影响回看成绩）。
        app.MapDelete("/v1/sets/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var ownedSets = await db.PaperSets.AsNoTracking()
                .Where(s => db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id))
                .Select(s => new { s.Gid, s.Title, s.ParentGid, s.Rev })
                .ToListAsync();
            var set = ownedSets.FirstOrDefault(s => s.Gid == gid);
            if (set is null) return Api.Error(404, "NOT_FOUND", "找不到这个题库组");

            // 删父套卷 = 删整棵子树：子套卷、卷、题一起走，不能留下点不开的孤儿组。
            var setGids = new List<string> { gid };
            var pending = new Queue<string>();
            pending.Enqueue(gid);
            var known = new HashSet<string>(setGids, StringComparer.Ordinal);
            while (pending.Count > 0)
            {
                var parent = pending.Dequeue();
                foreach (var child in ownedSets.Where(s => s.ParentGid == parent))
                {
                    if (!known.Add(child.Gid)) continue;
                    setGids.Add(child.Gid);
                    pending.Enqueue(child.Gid);
                }
            }

            var paperGids = await db.Papers.Where(p => setGids.Contains(p.SetGid))
                .Select(p => p.Gid).ToListAsync();
            var questionGids = paperGids.Count == 0
                ? []
                : await db.Questions.Where(q => paperGids.Contains(q.PaperGid))
                    .Select(q => q.Gid).ToListAsync();

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            var rev = set.Rev + 1;
            var revOf = ownedSets.ToDictionary(s => s.Gid, s => s.Rev + 1, StringComparer.Ordinal);
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                if (questionGids.Count > 0)
                {
                    // 挂在题上的笔记 / 收藏 / 讲解脚本 / 批注随题一起走，避免留下点不开的孤儿数据。
                    await db.Notes.Where(n => n.AccountId == account.Id && questionGids.Contains(n.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.Favorites.Where(f => f.AccountId == account.Id && questionGids.Contains(f.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.LessonScripts.Where(l => l.AccountId == account.Id && questionGids.Contains(l.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.LessonAnnotations.Where(a => a.AccountId == account.Id
                        && questionGids.Contains(a.QuestionGid)).ExecuteDeleteAsync();
                    await db.Questions.Where(q => questionGids.Contains(q.Gid)).ExecuteDeleteAsync();
                }
                if (paperGids.Count > 0)
                {
                    await db.Papers.Where(p => paperGids.Contains(p.Gid)).ExecuteDeleteAsync();
                    await PaperVersioning.DeletePaperVersionsAsync(db, paperGids);
                }
                await db.PaperSets.Where(s => setGids.Contains(s.Gid)).ExecuteDeleteAsync();

                // 变更流：客户端下次同步就知道组和卷没了（题随卷走，不必逐题记一条）。
                foreach (var deletedSetGid in setGids)
                {
                    var setRev = revOf.TryGetValue(deletedSetGid, out var childRev) ? childRev : rev;
                    Accounts.RecordChange(db, account.Id, "set", deletedSetGid, "delete", setRev, now);
                }
                foreach (var paperGid in paperGids)
                {
                    Accounts.RecordChange(db, account.Id, "paper", paperGid, "delete", rev, now);
                }
                Audit.Write(db, account.Id, deviceId, "set.delete", "set", gid, "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }

            return Results.Json(new
            {
                ok = true,
                gid,
                title = set.Title,
                deletedSets = setGids.Count,
                deletedPapers = paperGids.Count,
                deletedQuestions = questionGids.Count,
                deletedAt = now,
            });
        });

        return app;
    }
}
