(function () {
  'use strict';

  var toastTimer = null;
  var pairSelection = { left: null, right: null };
  var pairs = {};
  var order = [];
  var pairLabels = {
    left1: '李白', left2: '杜甫', left3: '苏轼',
    right1: '《赤壁赋》', right2: '《蜀道难》', right3: '《春望》'
  };

  function showToast(message) {
    var toast = document.getElementById('toast');
    if (!toast || !message) return;
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove('show');
    }, 1800);
  }

  function navigate(pageId) {
    var root = document.querySelector('.phone');
    if (!root) return;
    var target = root.querySelector('#screen-' + pageId);
    if (!target) return;
    root.querySelectorAll('.screen').forEach(function (screen) {
      screen.classList.toggle('active', screen === target);
    });
    document.querySelectorAll('.scene-tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.getAttribute('data-go') === pageId);
    });
    var panel = document.querySelector('.prototype-panel');
    if (panel && window.innerWidth <= 860) {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (pageId === 'lecture') renderLecture();
    if (pageId === 'lecture-catalog') renderCatalog();
    if (pageId === 'lesson-edit') renderLessonEditList();
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('.tab-pane').forEach(function (pane) {
      pane.classList.toggle('active', pane.id === 'pane-' + tabId);
    });
    var content = document.getElementById('tabContent');
    if (content) content.scrollTop = 0;
  }

  function updateWordCount(input) {
    if (!input) return;
    var counter = input.closest('.card') ? input.closest('.card').querySelector('#wordCount') : null;
    if (!counter) return;
    var count = input.value.replace(/^\s+|\s+$/g, '').length;
    counter.textContent = String(count);
    counter.classList.toggle('over', count > 500);
  }

  function renderPairs() {
    var list = document.getElementById('mappingList');
    if (!list) return;
    list.innerHTML = '';
    var keys = Object.keys(pairs);
    if (!keys.length) {
      var empty = document.createElement('p');
      empty.className = 'tiny';
      empty.textContent = '尚未配对。无需拖拽，已配项可点“取消”。';
      list.appendChild(empty);
    } else {
      keys.forEach(function (left) {
        var row = document.createElement('div');
        row.className = 'mapping';
        var text = document.createElement('span');
        text.textContent = pairLabels[left] + ' → ' + pairLabels[pairs[left]];
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '取消';
        remove.setAttribute('data-unpair', left);
        remove.setAttribute('aria-label', '取消' + pairLabels[left] + '的配对');
        row.appendChild(text);
        row.appendChild(remove);
        list.appendChild(row);
      });
    }
    document.querySelectorAll('[data-pair-left]').forEach(function (btn) {
      var left = btn.getAttribute('data-pair-left');
      btn.classList.toggle('selected', pairSelection.left === left);
      btn.classList.toggle('matched', Object.prototype.hasOwnProperty.call(pairs, left));
    });
    document.querySelectorAll('[data-pair-right]').forEach(function (btn) {
      var right = btn.getAttribute('data-pair-right');
      var matched = Object.keys(pairs).some(function (key) { return pairs[key] === right; });
      btn.classList.toggle('selected', pairSelection.right === right);
      btn.classList.toggle('matched', matched);
    });
  }

  function choosePair(side, id) {
    if (side === 'left') {
      pairSelection.left = pairSelection.left === id ? null : id;
    } else {
      pairSelection.right = pairSelection.right === id ? null : id;
    }
    if (pairSelection.left && pairSelection.right) {
      Object.keys(pairs).forEach(function (left) {
        if (pairs[left] === pairSelection.right) delete pairs[left];
      });
      pairs[pairSelection.left] = pairSelection.right;
      pairSelection = { left: null, right: null };
      showToast('已配对，可随时取消');
    }
    renderPairs();
  }

  var orderLabels = {
    a: 'A. 因此需要进一步实践',
    b: 'B. 理论来源于实践',
    c: 'C. 实践又检验理论'
  };

  function renderOrder() {
    var selected = document.getElementById('orderSelected');
    var pool = document.getElementById('orderPool');
    if (!selected || !pool) return;
    selected.innerHTML = '';
    pool.innerHTML = '';
    if (!order.length) {
      var empty = document.createElement('span');
      empty.className = 'empty-slot';
      empty.textContent = '正确顺序将显示在这里';
      selected.appendChild(empty);
    }
    order.forEach(function (id, index) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'order-chip';
      btn.setAttribute('data-order-remove', id);
      btn.setAttribute('aria-label', '移除第' + (index + 1) + '项 ' + orderLabels[id]);
      var idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = (index + 1) + '.';
      btn.appendChild(idx);
      btn.appendChild(document.createTextNode(orderLabels[id]));
      selected.appendChild(btn);
    });
    Object.keys(orderLabels).forEach(function (id) {
      if (order.indexOf(id) >= 0) return;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'order-chip';
      btn.setAttribute('data-order', id);
      btn.textContent = orderLabels[id];
      pool.appendChild(btn);
    });
  }

  function setScore(value) {
    var input = document.getElementById('scoreInput');
    var display = document.getElementById('selfScore');
    if (!input || !display) return;
    var numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    numeric = Math.max(0, Math.min(20, numeric));
    input.value = String(numeric);
    display.textContent = numeric.toFixed(1);
  }

  function createDefaultLectureSteps() {
    return [
      {
        id: 'stem', kind: 'STEM', title: '题干与共享材料', key: false, hidden: false, answer: false,
        body: '<p>2025 年一季度，该市规模以上工业增加值同比增长约多少？</p><p>材料入口保留在原文栏；手机上可点“查看材料”，不会丢失当前步骤。</p>',
        script: '先读问题，明确统计时间、对象和所求指标。'
      },
      {
        id: 'options', kind: 'OPTION', title: '选项辨析', key: false, hidden: false, answer: false,
        body: '<p>A. 4.8%　　B. 6.2%</p><p>C. 7.5%　　D. 9.1%</p><p>本步只比较选项差异，不提前展示答案。</p>',
        script: '提醒学生注意选项的数量级和百分号，避免把增长量当成增长率。'
      },
      {
        id: 'condition', kind: 'CONDITION', title: '关键条件：同比增长', key: true, hidden: false, answer: false,
        body: '<p>2025 年一季度，该市规模以上工业增加值<span class="ink-circle">同比增长</span>约多少？</p><p>先锁定问题中的时间与统计对象，再在材料中找到对应基期和现期。<span class="ink-highlight">“同比”不能误读为环比。</span></p>',
        script: '先让学生圈出“同比”，确认求的是增长率而不是增长量；随后再回到材料定位现期量与基期量。'
      },
      {
        id: 'answer', kind: 'ANSWER', title: '答案与我的作答对照', key: false, hidden: false, answer: true,
        body: '<p><strong>正确答案：C. 7.5%</strong></p><p>我的答案：B. 6.2%（答错）。本步只用于复盘，不会改写原作答或成绩。</p>',
        script: '对比正确选项与自己的选择，找出是数据定位错误还是计算错误。'
      },
      {
        id: 'calculation', kind: 'ANALYSIS', title: '解析：列式与计算', key: true, hidden: false, answer: true,
        body: '<p>增长率 =（现期量 − 基期量）÷ 基期量 × 100%。</p><p>先截取材料中的有效数据，再按选项差距决定估算精度。</p>',
        script: '板书列式时先写公式，再代数据；不要跳过“除以基期量”这一步。'
      },
      {
        id: 'pitfall', kind: 'ANALYSIS', title: '易错点：同比与环比', key: false, hidden: false, answer: true,
        body: '<p>同比与上年同期比较，环比与上一个统计周期比较。</p><p>题干问“同比”时，不要误用相邻月份或上一季度数据。</p>',
        script: '让学生用自己的话复述两个概念，再回到题干确认关键词。'
      },
      {
        id: 'summary', kind: 'KEY_POINT', title: '方法总结：三步定位', key: false, hidden: false, answer: false,
        body: '<p><strong>一看时间，二找对象，三定公式。</strong></p><p>资料分析先确认统计口径，再计算；估算后仍要核对选项单位。</p>',
        script: '总结为可复用的三步，不要求学生背诵本题的具体数值。'
      },
      {
        id: 'transfer', kind: 'FREE', title: '迁移练习与补充', key: false, hidden: false, answer: false,
        body: '<p>如果问题改为“环比增长”，应该更换哪一组数据？</p><p>本页可由讲解者补充，也可隐藏。</p>',
        script: '留一个追问，检查学生是否真正理解比较口径。'
      }
    ];
  }

  var lectureSteps = createDefaultLectureSteps();
  var lectureCurrentId = 'condition';
  var lectureViewed = { stem: true, options: true, condition: true };
  var lectureBookmarks = { condition: '同比定位', answer: '易错选项', summary: '回顾方法' };
  var lectureFilter = 'all';
  var lectureScriptVisible = true;
  var lectureFavorite = false;
  var lectureEditingId = 'condition';
  var lectureStepSeq = 0;
  var restoreArmed = false;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function visibleLectureSteps() {
    return lectureSteps.filter(function (step) { return !step.hidden; });
  }

  function ensureLectureCurrentVisible() {
    var visible = visibleLectureSteps();
    if (!visible.length) return null;
    var current = visible.filter(function (step) { return step.id === lectureCurrentId; })[0];
    if (!current) {
      current = visible[0];
      lectureCurrentId = current.id;
    }
    return current;
  }

  function renderLecture() {
    var step = ensureLectureCurrentVisible();
    if (!step) return;
    var visible = visibleLectureSteps();
    var index = visible.findIndex(function (item) { return item.id === step.id; });
    var position = index + 1;
    var page = document.getElementById('lecturePage');
    var bar = document.getElementById('lectureProgressBar');
    var kind = document.getElementById('lectureKind');
    var title = document.getElementById('lectureStepTitle');
    var content = document.getElementById('lectureStepContent');
    var scriptText = document.getElementById('lectureScriptText');
    var scriptBox = document.getElementById('lectureScriptBox');
    var scriptToggle = document.getElementById('lectureScriptToggle');
    var bookmark = document.getElementById('lectureBookmarkBtn');
    var prev = document.getElementById('lecturePrev');
    var next = document.getElementById('lectureNext');
    var favorite = document.getElementById('lectureFavoriteBtn');
    if (page) page.textContent = position + '/' + visible.length;
    if (bar) bar.style.width = (position / visible.length * 100) + '%';
    if (kind) kind.textContent = step.kind === 'CONDITION' ? '关键条件' : step.kind === 'ANSWER' ? '答案对照' : step.kind === 'ANALYSIS' ? '解析步骤' : step.kind === 'KEY_POINT' ? '重点总结' : step.kind === 'OPTION' ? '选项辨析' : step.kind === 'FREE' ? '补充讲解' : '题干';
    if (title) title.textContent = step.title;
    if (content) content.innerHTML = step.body;
    if (scriptText) scriptText.textContent = step.script || '本步暂无讲稿，可在“编辑讲解”中补充。';
    if (scriptBox) scriptBox.classList.toggle('is-hidden', !lectureScriptVisible);
    if (scriptToggle) scriptToggle.textContent = lectureScriptVisible ? '隐藏讲稿' : '显示讲稿';
    if (bookmark) {
      var marked = Object.prototype.hasOwnProperty.call(lectureBookmarks, step.id);
      bookmark.classList.toggle('active', marked);
      bookmark.setAttribute('aria-pressed', marked ? 'true' : 'false');
      bookmark.textContent = marked ? '★ 已加书签' : '☆ 我的书签';
    }
    if (prev) prev.disabled = index === 0;
    if (next) next.textContent = index === visible.length - 1 ? '完成并返回' : '下一步';
    if (favorite) favorite.textContent = lectureFavorite ? '★ 已收藏本题' : '☆ 收藏本题';
    lectureViewed[step.id] = true;
  }

  function renderCatalog() {
    var list = document.getElementById('lectureCatalogList');
    if (!list) return;
    var visible = visibleLectureSteps();
    var keyCount = visible.filter(function (step) { return step.key; }).length;
    var bookmarkCount = visible.filter(function (step) { return lectureBookmarks[step.id]; }).length;
    var total = document.getElementById('catalogTotal');
    var keys = document.getElementById('catalogKeyCount');
    var marks = document.getElementById('catalogBookmarkCount');
    if (total) total.textContent = String(visible.length);
    if (keys) keys.textContent = String(keyCount);
    if (marks) marks.textContent = String(bookmarkCount);
    document.querySelectorAll('[data-lecture-filter]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-lecture-filter') === lectureFilter);
    });
    var filtered = visible.filter(function (step) {
      if (lectureFilter === 'key') return step.key;
      if (lectureFilter === 'bookmark') return !!lectureBookmarks[step.id];
      return true;
    });
    if (!filtered.length) {
      list.innerHTML = '<p class="card muted">当前筛选下没有步骤。可切换“全部步骤”，或在播放页添加个人书签。</p>';
      return;
    }
    list.innerHTML = filtered.map(function (step) {
      var position = visible.findIndex(function (item) { return item.id === step.id; }) + 1;
      var flags = '';
      if (step.key) flags += '<span class="tag">共用重点</span>';
      if (lectureBookmarks[step.id]) flags += '<span class="tag orange">我的书签</span>';
      if (!flags) flags = '<span class="tiny">' + (lectureViewed[step.id] ? '已看' : '未看') + '</span>';
      return '<button class="catalog-item' + (step.id === lectureCurrentId ? ' current' : '') + '" data-lecture-jump="' + escapeHtml(step.id) + '">' +
        '<span class="catalog-num">' + position + '</span>' +
        '<span class="catalog-main"><strong>' + escapeHtml(step.title) + '</strong><span>' + escapeHtml(step.kind) + ' · ' + (lectureViewed[step.id] ? '已看' : '未看') + '</span></span>' +
        '<span class="catalog-flags">' + flags + '</span></button>';
    }).join('');
  }

  function syncLectureEditor() {
    var step = lectureSteps.filter(function (item) { return item.id === lectureEditingId; })[0];
    if (!step) step = lectureSteps[0];
    if (!step) return;
    lectureEditingId = step.id;
    var editor = document.querySelector('[data-lesson-editor]');
    var title = editor ? editor.querySelector('[data-lesson-title]') : null;
    var script = editor ? editor.querySelector('[data-lesson-script]') : null;
    var answer = editor ? editor.querySelector('[data-lesson-answer]') : null;
    var position = editor ? editor.querySelector('[data-lesson-position]') : null;
    if (title) title.value = step.title;
    if (script) script.value = step.script;
    if (answer) answer.checked = !!step.answer;
    if (position) {
      var index = lectureSteps.findIndex(function (item) { return item.id === step.id; });
      position.textContent = (index + 1) + ' / ' + lectureSteps.length;
    }
  }

  function renderLessonEditList() {
    var list = document.getElementById('lessonEditList');
    if (!list) return;
    list.innerHTML = lectureSteps.map(function (step, index) {
      return '<div class="lesson-edit-item' + (step.hidden ? ' hidden-step' : '') + '">' +
        '<div class="lesson-edit-title"><span class="catalog-num">' + (index + 1) + '</span>' +
        '<button class="text-btn" data-edit-select="' + escapeHtml(step.id) + '" style="flex:1;text-align:left;white-space:normal;min-height:44px">' + escapeHtml(step.title) + '</button>' +
        (step.hidden ? '<span class="tag orange">已隐藏</span>' : '') + '</div>' +
        '<div class="lesson-edit-actions">' +
        '<button data-edit-action="up" data-edit-id="' + escapeHtml(step.id) + '"' + (index === 0 ? ' disabled' : '') + '>上移</button>' +
        '<button data-edit-action="down" data-edit-id="' + escapeHtml(step.id) + '"' + (index === lectureSteps.length - 1 ? ' disabled' : '') + '>下移</button>' +
        '<button data-edit-action="duplicate" data-edit-id="' + escapeHtml(step.id) + '">复制</button>' +
        '<button data-edit-action="hide" data-edit-id="' + escapeHtml(step.id) + '">' + (step.hidden ? '显示' : '隐藏') + '</button>' +
        '<button class="' + (step.key ? 'key-on' : '') + '" data-edit-action="key" data-edit-id="' + escapeHtml(step.id) + '">' + (step.key ? '★ 共用重点' : '☆ 设为重点') + '</button>' +
        '<button class="danger-text" data-edit-action="delete" data-edit-id="' + escapeHtml(step.id) + '">删除</button>' +
        '</div></div>';
    }).join('');
    syncLectureEditor();
  }

  function selectLectureStep(id) {
    var step = lectureSteps.filter(function (item) { return item.id === id; })[0];
    if (!step) return;
    lectureEditingId = id;
    syncLectureEditor();
    document.querySelectorAll('.lesson-edit-item').forEach(function (item) {
      item.style.borderColor = item.querySelector('[data-edit-select="' + id + '"]') ? 'var(--accent)' : '';
    });
  }

  function moveLectureStep(id, direction) {
    var index = lectureSteps.findIndex(function (step) { return step.id === id; });
    var target = index + direction;
    if (index < 0 || target < 0 || target >= lectureSteps.length) return;
    var moved = lectureSteps.splice(index, 1)[0];
    lectureSteps.splice(target, 0, moved);
    lectureEditingId = id;
    renderLessonEditList();
    renderLecture();
  }

  function duplicateLectureStep(id) {
    var index = lectureSteps.findIndex(function (step) { return step.id === id; });
    if (index < 0) return;
    lectureStepSeq += 1;
    var copy = JSON.parse(JSON.stringify(lectureSteps[index]));
    copy.id = 'custom-' + lectureStepSeq;
    copy.title += ' · 副本';
    lectureSteps.splice(index + 1, 0, copy);
    lectureEditingId = copy.id;
    renderLessonEditList();
    renderLecture();
    showToast('已复制步骤，stepId 为演示用临时值');
  }

  function deleteLectureStep(id) {
    if (lectureSteps.length <= 1) {
      showToast('至少保留一个步骤，可改为隐藏');
      return;
    }
    var deleting = lectureSteps.filter(function (step) { return step.id === id; })[0];
    if (deleting && !deleting.hidden && visibleLectureSteps().length <= 1) {
      showToast('请先保留另一个可见步骤');
      return;
    }
    lectureSteps = lectureSteps.filter(function (step) { return step.id !== id; });
    if (lectureEditingId === id) lectureEditingId = lectureSteps[0].id;
    if (lectureCurrentId === id) lectureCurrentId = lectureSteps[0].id;
    renderLessonEditList();
    renderLecture();
    showToast('已删除；正式版提供撤销或二次确认');
  }

  function handleLectureEditAction(action, id) {
    var step = lectureSteps.filter(function (item) { return item.id === id; })[0];
    if (!step) return;
    if (action === 'up') moveLectureStep(id, -1);
    if (action === 'down') moveLectureStep(id, 1);
    if (action === 'duplicate') duplicateLectureStep(id);
    if (action === 'delete') deleteLectureStep(id);
    if (action === 'hide') {
      if (!step.hidden && visibleLectureSteps().length <= 1) {
        showToast('至少保留一个可见步骤');
        return;
      }
      step.hidden = !step.hidden;
      renderLessonEditList();
      renderLecture();
      showToast(step.hidden ? '步骤已隐藏，不会出现在播放目录' : '步骤已恢复显示');
    }
    if (action === 'key') {
      step.key = !step.key;
      renderLessonEditList();
      showToast(step.key ? '已设为本题共用重点' : '已取消共用重点');
    }
  }

  function buildTextMode() {
    var doc = document.getElementById('textModeDoc');
    if (!doc) return;
    doc.innerHTML = '';
    var title = document.createElement('h1');
    title.textContent = '学科试卷类型与触屏作答体系 · 总体设计';
    var meta = document.createElement('p');
    meta.className = 'muted';
    meta.textContent = '总体方案 v1.2 · 2026-12-04 · 待评审 · 暂不实施业务代码';
    doc.appendChild(title);
    doc.appendChild(meta);

    document.querySelectorAll('.tab-pane').forEach(function (pane) {
      var section = document.createElement('section');
      section.className = 'tab-pane';
      section.id = 'text-' + pane.id;
      section.innerHTML = pane.innerHTML;
      doc.appendChild(section);
    });

    doc.querySelectorAll('[id]').forEach(function (el) {
      el.removeAttribute('id');
    });
  }

  function switchMode(mode) {
    var isText = mode === 'text';
    if (isText) buildTextMode();
    document.body.classList.toggle('text-mode', isText);
    document.querySelectorAll('.mode-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    });
    window.scrollTo(0, 0);
  }

  document.addEventListener('click', function (event) {
    var target = event.target.closest('button');
    if (!target) return;

    if (target.hasAttribute('data-mode')) {
      switchMode(target.getAttribute('data-mode'));
      return;
    }
    if (target.hasAttribute('data-tab')) {
      switchTab(target.getAttribute('data-tab'));
      return;
    }
    if (target.hasAttribute('data-ai-adopt')) {
      setScore(target.getAttribute('data-ai-adopt'));
      showToast('已填入 AI 建议分，仍需确认得分');
    }
    if (target.hasAttribute('data-go')) {
      navigate(target.getAttribute('data-go'));
      return;
    }
    if (target.hasAttribute('data-toast')) {
      showToast(target.getAttribute('data-toast'));
      return;
    }
    if (target.hasAttribute('data-choice')) {
      var option = target;
      var card = option.closest('.card');
      if (card) {
        card.querySelectorAll('.option').forEach(function (item) {
          item.classList.remove('selected');
          item.setAttribute('aria-pressed', 'false');
        });
      }
      option.classList.add('selected');
      option.setAttribute('aria-pressed', 'true');
      return;
    }
    if (target.hasAttribute('data-pair-left')) {
      choosePair('left', target.getAttribute('data-pair-left'));
      return;
    }
    if (target.hasAttribute('data-pair-right')) {
      choosePair('right', target.getAttribute('data-pair-right'));
      return;
    }
    if (target.hasAttribute('data-unpair')) {
      delete pairs[target.getAttribute('data-unpair')];
      renderPairs();
      return;
    }
    if (target.hasAttribute('data-order')) {
      var addId = target.getAttribute('data-order');
      if (order.indexOf(addId) < 0) order.push(addId);
      renderOrder();
      return;
    }
    if (target.hasAttribute('data-order-remove')) {
      var removeId = target.getAttribute('data-order-remove');
      order = order.filter(function (id) { return id !== removeId; });
      renderOrder();
      return;
    }
    if (target.id === 'undoOrder') {
      order.pop();
      renderOrder();
      return;
    }
    if (target.hasAttribute('data-score')) {
      setScore(target.getAttribute('data-score'));
      return;
    }
    if (target.hasAttribute('data-lecture-prev')) {
      var prevVisible = visibleLectureSteps();
      var prevIndex = prevVisible.findIndex(function (step) { return step.id === lectureCurrentId; });
      if (prevIndex > 0) lectureCurrentId = prevVisible[prevIndex - 1].id;
      renderLecture();
      return;
    }
    if (target.hasAttribute('data-lecture-next')) {
      var nextVisible = visibleLectureSteps();
      var nextIndex = nextVisible.findIndex(function (step) { return step.id === lectureCurrentId; });
      if (nextIndex >= 0 && nextIndex < nextVisible.length - 1) {
        lectureCurrentId = nextVisible[nextIndex + 1].id;
        renderLecture();
      } else {
        showToast('完成讲解，返回题目详情');
        navigate('report');
      }
      return;
    }
    if (target.hasAttribute('data-lecture-script-toggle')) {
      lectureScriptVisible = !lectureScriptVisible;
      renderLecture();
      return;
    }
    if (target.hasAttribute('data-lecture-bookmark')) {
      var current = ensureLectureCurrentVisible();
      if (!current) return;
      if (lectureBookmarks[current.id]) {
        delete lectureBookmarks[current.id];
        showToast('已移除当前会话的个人书签');
      } else {
        lectureBookmarks[current.id] = current.title;
        showToast('已加入“我的书签”，不影响共用脚本');
      }
      renderLecture();
      return;
    }
    if (target.id === 'lectureFavoriteBtn') {
      lectureFavorite = !lectureFavorite;
      renderLecture();
      showToast(lectureFavorite ? '已收藏到全局题目收藏' : '已取消全局收藏');
      return;
    }
    if (target.hasAttribute('data-lecture-ink')) {
      document.querySelectorAll('[data-lecture-ink]').forEach(function (btn) {
        btn.classList.toggle('active', btn === target);
      });
      showToast(target.getAttribute('data-lecture-ink') === 'pen' ? '画笔已选：仅批注当前步骤' : '荧光笔已选：仅标记当前步骤');
      return;
    }
    if (target.hasAttribute('data-lecture-filter')) {
      lectureFilter = target.getAttribute('data-lecture-filter');
      renderCatalog();
      return;
    }
    if (target.hasAttribute('data-lecture-jump')) {
      lectureCurrentId = target.getAttribute('data-lecture-jump');
      renderLecture();
      navigate('lecture');
      return;
    }
    if (target.hasAttribute('data-edit-select')) {
      selectLectureStep(target.getAttribute('data-edit-select'));
      return;
    }
    if (target.hasAttribute('data-edit-action')) {
      handleLectureEditAction(target.getAttribute('data-edit-action'), target.getAttribute('data-edit-id'));
      return;
    }
    if (target.id === 'addLessonStep') {
      lectureStepSeq += 1;
      var newStep = {
        id: 'custom-' + lectureStepSeq, kind: 'FREE', title: '新增讲解步骤', key: false, hidden: false, answer: false,
        body: '<p>在此补充本步讲解内容；正式版支持纯文本/Markdown。</p>', script: '',
        isNew: true
      };
      var addIndex = lectureSteps.findIndex(function (step) { return step.id === lectureEditingId; });
      lectureSteps.splice(addIndex < 0 ? lectureSteps.length : addIndex + 1, 0, newStep);
      lectureEditingId = newStep.id;
      renderLessonEditList();
      renderLecture();
      showToast('已新增步骤，可在上方编辑标题和讲稿');
      return;
    }
    if (target.id === 'restoreDefaultOutline') {
      if (!restoreArmed) {
        restoreArmed = true;
        target.textContent = '再次点击确认恢复';
        showToast('仅重置共用脚本，不删除作答和个人书签');
        window.setTimeout(function () {
          restoreArmed = false;
          target.textContent = '恢复默认大纲';
        }, 3500);
        return;
      }
      lectureSteps = createDefaultLectureSteps();
      lectureCurrentId = 'condition';
      lectureEditingId = 'condition';
      restoreArmed = false;
      target.textContent = '恢复默认大纲';
      renderLessonEditList();
      renderLecture();
      showToast('已恢复默认大纲（原型演示）');
      return;
    }
    if (target.id === 'saveLessonScript' || target.id === 'saveLessonScriptBottom') {
      showToast('脚本已保存；个人书签和会话批注保持独立');
      renderLecture();
      renderCatalog();
      return;
    }
    if (target.id === 'saveReview') {
      var input = document.getElementById('scoreInput');
      var value = input ? Number(input.value) : NaN;
      if (!Number.isFinite(value) || value < 0 || value > 20) {
        showToast('请输入 0–20 之间的分数');
        return;
      }
      showToast('自评已保存，进入下一题');
    }
  });

  document.addEventListener('input', function (event) {
    if (event.target.id === 'essayInput' || event.target.hasAttribute('data-essay')) {
      updateWordCount(event.target);
    }
    if (event.target.id === 'scoreInput') setScore(event.target.value);
    if (event.target.id === 'lessonTitleInput') {
      var editingTitle = lectureSteps.filter(function (step) { return step.id === lectureEditingId; })[0];
      if (editingTitle) {
        editingTitle.title = event.target.value;
        renderLecture();
      }
    }
    if (event.target.id === 'lessonScriptInput') {
      var editingScript = lectureSteps.filter(function (step) { return step.id === lectureEditingId; })[0];
      if (editingScript) {
        editingScript.script = event.target.value;
        renderLecture();
      }
    }
  });

  document.addEventListener('change', function (event) {
    if (event.target.id === 'lessonAnswerVisible') {
      var editingAnswer = lectureSteps.filter(function (step) { return step.id === lectureEditingId; })[0];
      if (editingAnswer) editingAnswer.answer = event.target.checked;
    }
  });

  document.querySelectorAll('.option').forEach(function (option) {
    option.setAttribute('aria-pressed', option.classList.contains('selected') ? 'true' : 'false');
  });
  updateWordCount(document.getElementById('essayInput'));
  renderPairs();
  renderOrder();
  renderLecture();
  renderCatalog();
  renderLessonEditList();
})();
