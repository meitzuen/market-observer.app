// 選股日誌頁：「日誌」分頁照日期列出紀錄，「回顧」分頁看加入後的整體結果。
(function () {
  "use strict";

  const J = window.Journal;
  const A = window.JournalAdd;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const api = J.client(window.UIAuth);
  const DAYS_SHOWN = 10;

  let rows = []; // {e: 後端紀錄, t: Journal.track 的結果}
  let bars = new Map(); // 代號 → 還原後的 K 棒；null＝查無
  let dates = [];
  let paths = {};
  let priced = false; // 股價都讀完了
  let tab = location.hash === "#review" ? "review" : "log";
  let tag = null;
  let showArchived = false;
  let shown = DAYS_SHOWN;
  let H = 20;

  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + "%");
  const share = (v) => (v == null ? "—" : v.toFixed(0) + "%");
  const md = (d) => d.slice(5).replace("-", "/");
  const week = (d) => "日一二三四五六"[new Date(d + "T00:00").getDay()];
  const name = (e) => `<a class="stock-link jl-name" href="stock?id=${encodeURIComponent(e.stock_id)}">${esc(e.stock_name || e.stock_id)}</a><span class="jl-id">${esc(e.stock_id)}</span>`;
  const tags = (e) => e.tags.map((t) => `<span class="jl-tag">${esc(t)}</span>`).join("");
  const sample = (n) => (n < J.FEW ? `<span class="jl-few">樣本 ${n} 筆，不足 ${J.FEW}，僅供參考</span>` : `<span class="jl-muted">樣本 ${n} 筆</span>`);

  function line(t) {
    if (t.path.length < 2) return '<span class="jl-muted">走勢從第 2 個交易日開始畫</span>';
    const w = 150, h = 44, mine = [0, ...t.path], mk = t.market.length ? [0, ...t.market] : [];
    const lo = Math.min(...mine, ...mk), hi = Math.max(...mine, ...mk);
    const y = (v) => 3 + (h - 6) * (1 - (v - lo) / (hi - lo || 1));
    const d = (s) => s.map((v, i) => (i ? "L" : "M") + ((i * w) / (s.length - 1)).toFixed(1) + "," + y(v).toFixed(1)).join("");
    const path = (s, color, width) => (s.length ? `<path d="${d(s)}" fill="none" stroke="var(--${color})" stroke-width="${width}" vector-effect="non-scaling-stroke"/>` : "");
    return `<svg class="jl-line" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="加入後走勢"><path d="M0,${y(0)}H${w}" stroke="var(--border-strong)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>${path(mk, "series-2", 1.5)}${path(mine, "accent", 2)}</svg>`;
  }

  const STATE = { nodata: "查無股價", waiting: "等下一個開盤", locked: "開盤鎖漲停，不計入統計" };

  function card({ e, t }) {
    const now = J.result({ e, t });
    const open = J.isOpen(e, Date.now());
    const head = t.state === "ok" ? `<b class="${cls(now.ret)}">${pct(now.ret)}</b>` : `<span>${priced ? STATE[t.state] : "計算中…"}</span>`;
    const close = e.snapshot && e.snapshot.close != null ? e.snapshot.close.toLocaleString("en-US") : "—";
    const notes = e.notes.map((n) => `<p class="jl-note"><span class="jl-muted">${md(J.taipeiDay(n.at))} ${n.day ? `滿 ${n.day} 日回顧` : "追記"}</span>${n.verdict ? `　理由${n.verdict === "holds" ? "成立" : "不成立"}` : ""}${n.text ? "　" + esc(n.text) : ""}</p>`).join("");
    const act = (k, label) => `<button type="button" class="chip" data-act="${k}">${label}</button>`;
    return (
      `<article class="card jl-card${e.archived ? " is-archived" : ""}" data-entry="${esc(e.id)}"><div class="jl-top"><div>${name(e)}${tags(e)}</div>${head}</div>` +
      `<p class="jl-why">${esc(e.reason)}</p>` +
      (t.state === "ok"
        ? `<div class="jl-body">${line(t)}<dl><div><dt>加入時收盤</dt><dd>${close}</dd></div><div><dt>已過</dt><dd>${t.path.length} 日</dd></div><div><dt>贏大盤</dt><dd class="${cls(now.excess)}">${pct(now.excess)}</dd></div></dl></div>`
        : `<p class="jl-muted">加入時收盤 ${close}</p>`) +
      (J.isEtf(e.stock_id) ? '<p class="jl-muted">ETF 沒有配息還原資料，報酬未計入配息。</p>' : "") +
      `<details><summary>加入當下的狀況</summary>${A.snapshotHtml(e.snapshot, "加入時沒有股價資料。")}</details>${notes}` +
      `<div class="jl-acts">${act("note", "追記")}${open ? act("edit", "修改") + act("remove", "刪除") : ""}${act("archive", e.archived ? "放回" : "收起")}</div></article>`
    );
  }

  function dueHtml(list) {
    return list.map(({ row: { e, t }, day }) => {
      const v = J.result({ e, t }, day).ret;
      const b = (k, label) => `<button type="button" class="chip" data-review="${day}" data-verdict="${k}">${label}</button>`;
      return `<div class="jl-due" data-entry="${esc(e.id)}"><div><strong>滿 ${day} 日</strong> ${name(e)}<p>${md(J.taipeiDay(e.created_at))} 寫的理由：${esc(e.reason)}</p></div><b class="${cls(v)}">${pct(v)}</b><div class="jl-ask"><span>理由還成立嗎？</span>${b("holds", "成立")}${b("broken", "不成立")}${b("", "寫補充")}</div></div>`;
    }).join("");
  }

  const KEY = '<p class="jl-key"><i></i><span>個股</span><i></i><span>全市場等權</span></p>';

  function drawLog() {
    const all = [...new Set(rows.flatMap((r) => r.e.tags))];
    if (tag && !all.includes(tag)) tag = null;
    const archived = rows.filter((r) => r.e.archived).length;
    const list = rows.filter((r) => (showArchived || !r.e.archived) && (!tag || r.e.tags.includes(tag)));
    const days = new Map();
    for (const r of list) {
      const d = J.taipeiDay(r.e.created_at);
      if (!days.has(d)) days.set(d, []);
      days.get(d).push(r);
    }
    const chip = (k, label, on) => `<button type="button" class="chip${on ? " active" : ""}" aria-pressed="${on}" ${k}>${label}</button>`;
    const filters = (all.length ? chip('data-tag=""', "全部", !tag) + all.map((t) => chip(`data-tag="${esc(t)}"`, esc(t), t === tag)).join("") : "") + (archived ? chip("data-archived", `顯示已收起 ${archived}`, showArchived) : "");
    const feed = [...days].slice(0, shown).map(([d, a]) => `<section class="jl-day"><h2>${d.slice(0, 4) === String(new Date().getFullYear()) ? md(d) : d.replace(/-/g, "/")}<span>週${week(d)}，${a.length} 檔</span></h2>${a.map(card).join("")}</section>`).join("");
    const due = J.due(rows);
    const s = J.stats(rows, 20);
    $("journal-log").innerHTML =
      (filters ? `<div class="jl-filters">${filters}</div>` : "") +
      `<div class="jl"><div>${feed || '<p class="jl-muted">沒有符合的紀錄。</p>'}${days.size > shown ? '<button type="button" class="btn" data-more>載入更早的紀錄</button>' : ""}</div>` +
      `<aside class="jl-side"><section class="card"><h2 class="card-title">該回顧的 ${due.length} 檔</h2>${due.length ? dueHtml(due.slice(0, 3)) : `<p class="jl-muted">${priced ? "滿 5、20、60、120 個交易日時會列在這裡。" : "計算中…"}</p>`}${due.length > 1 ? '<button type="button" class="btn" data-goto-review>看全部</button>' : ""}</section>` +
      `<section class="card"><h2 class="card-title">加入 20 日後</h2>${s.n ? `<div class="jl-mini"><div><span>平均</span><b class="${cls(s.avg)}">${pct(s.avg)}</b></div><div><span>中位數</span><b class="${cls(s.median)}">${pct(s.median)}</b></div><div><span>上漲比例</span><b>${share(s.win)}</b></div><div><span>贏過大盤</span><b>${share(s.beat)}</b></div></div><p>${sample(s.n)}</p>` : `<p class="jl-muted">${priced ? "還沒有紀錄滿 20 個交易日。" : "計算中…"}</p>`}${KEY}</section></aside></div>`;
  }

  // ---- 回顧 ----

  const narrow = () => innerWidth <= 760;
  function geometry(p) {
    const W = narrow() ? 320 : 640, T = narrow() ? 220 : 330, L = 40, R = 72;
    const all = [...p.mine, ...p.market];
    const lo = Math.floor(Math.min(...all) - 0.5), hi = Math.ceil(Math.max(...all) + 0.5);
    return { W, T, L, R, lo, hi, x: (i) => L + (i * (W - L - R)) / H, y: (v) => 10 + (T - 34) * (1 - (v - lo) / (hi - lo)) };
  }

  function chart(p) {
    const { W, T, L, R, lo, hi, x, y } = geometry(p);
    const step = Math.max(1, Math.ceil((hi - lo) / 5));
    let grid = "";
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) grid += `<path d="M${L},${y(v)}H${W - R}" stroke="var(--grid-h)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`;
    const d = (s) => s.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1)).join("");
    let ya = y(p.mine[H]), yb = y(p.market[H]);
    if (Math.abs(ya - yb) < 32) {
      const mid = Math.min(T - 60, Math.max(30, (ya + yb) / 2)), s = ya < yb ? -16 : 16;
      ya = mid + s;
      yb = mid - s;
    }
    return `<div class="jl-chart"><svg id="jl-avg" viewBox="0 0 ${W} ${T}" role="img" aria-label="加入後 ${H} 日的平均走勢，我的選股 ${pct(p.mine[H])}，全市場 ${pct(p.market[H])}">${grid}<text x="${L}" y="${T - 4}">加入</text><text x="${W - R}" y="${T - 4}" text-anchor="end">第 ${H} 日</text><path d="${d(p.market)}" fill="none" stroke="var(--series-2)" stroke-width="2"/><path d="${d(p.mine)}" fill="none" stroke="var(--accent)" stroke-width="2.5"/><g class="lb"><text x="${W - R + 8}" y="${ya}">我的選股</text><text x="${W - R + 8}" y="${ya + 14}">${pct(p.mine[H])}</text><text x="${W - R + 8}" y="${yb}">全市場</text><text x="${W - R + 8}" y="${yb + 14}">${pct(p.market[H])}</text></g><path id="jl-cross" stroke="var(--text-muted)" d=""/></svg><output id="jl-tip"></output></div>`;
  }

  function drawReview() {
    const s = J.stats(rows, H);
    const by = J.byTag(rows, H);
    const p = J.averagePath(rows, H);
    const each = rows.map((r) => ({ e: r.e, v: J.result(r, H).ret })).filter((o) => o.v != null);
    const lim = Math.max(...each.map((o) => Math.abs(o.v)), 1);
    const mx = Math.max(...by.map((o) => Math.abs(o.excess)), 0.1);
    const due = J.due(rows);
    const locked = rows.filter((r) => r.t.state === "locked").length;
    const dots = each.map((o, i) => `<i title="${esc(o.e.stock_name)} ${J.taipeiDay(o.e.created_at)}　${pct(o.v)}" style="left:${50 + (48 * o.v) / lim}%;top:${8 + ((i * 37) % 58)}px;background:var(--${o.v > 0 ? "up" : "down"})"></i>`).join("");
    const bars = by.map((o) => `<div class="jl-bar"><span>${esc(o.tag)}<em>${o.compared} 筆</em></span><div><i style="${o.excess >= 0 ? "left:50%" : "right:50%"};width:${(49 * Math.abs(o.excess)) / mx}%;background:var(--${o.excess >= 0 ? "up" : "down"})"></i></div><b title="中位數 ${pct(o.excessMedian)}">${pct(o.excess)}</b></div>`).join("");
    const result = !s.n
      ? `<p class="jl-muted">${priced ? `還沒有紀錄滿 ${H} 個交易日。` : "計算中…"}</p>`
      : `<h2 class="jl-say">記下的股票 ${H} 日後平均 ${pct(s.avg)}，中位數 ${pct(s.median)}</h2><p class="jl-muted">${sample(s.n)}　上漲 ${share(s.win)}　贏過大盤 ${share(s.beat)}　同期全市場 ${pct(s.market)}${locked ? `　開盤鎖漲停未計入 ${locked} 筆` : ""}</p>` +
        `<div class="jl-two">${p ? chart(p) : '<p class="jl-muted">全市場基準還沒有資料，暫時不能比較。</p>'}<div><h3>每一筆的結果</h3><div class="jl-strip"><u></u>${dots}</div><p class="jl-ends"><span>−${lim.toFixed(0)}%</span><span>0</span><span>+${lim.toFixed(0)}%</span></p>${bars ? `<h3>各種理由平均比大盤多漲多少${by.some((o) => o.compared < J.FEW) ? `　<span class="jl-few">有分類不足 ${J.FEW} 筆</span>` : ""}</h3>${bars}` : ""}</div></div><p class="jl-muted">走勢圖未扣成本，其他數字已扣。</p>`;
    $("journal-review").innerHTML =
      `<div class="jl-days">${J.HORIZONS.map((h) => `<button type="button" class="chip${h === H ? " active" : ""}" aria-pressed="${h === H}" data-h="${h}">${h} 日後</button>`).join("")}</div>` +
      `<section class="card">${result}</section><section class="card"><h2 class="card-title">該回顧的 ${due.length} 檔</h2>${due.length ? `<div class="jl-duegrid">${dueHtml(due)}</div>` : '<p class="jl-muted">目前沒有。滿 5、20、60、120 個交易日時會列在這裡。</p>'}</section>`;
  }

  function draw() {
    const has = rows.length > 0;
    for (const k of ["log", "review"]) {
      $("tab-" + k).classList.toggle("active", k === tab);
      $("tab-" + k).setAttribute("aria-selected", k === tab);
      $("journal-" + k).hidden = !has || k !== tab;
    }
    $("journal-foot").hidden = !has;
    if (!has) {
      UIData.renderState($("journal-state"), "empty", { title: "還沒有紀錄", hint: "在個股頁或選股、策略列表按「＋」，或直接按右上角「記一檔」。" });
      return;
    }
    $("journal-state").textContent = "";
    if (tab === "log") drawLog();
    else drawReview();
    $("journal-foot").textContent = `${A.failures() ? "有股價資料讀取失敗，下面的數字不完整，請重新整理再試。" : ""}${dates.length ? `資料日期 ${dates[dates.length - 1]}。` : ""}報酬從記下之後的第一個開盤價算起，用收盤價計算，還原除權息並扣買賣成本 0.585%（ETF 較低）。全市場等權＝同一天開盤買進所有上市櫃普通股。每筆最多追蹤 250 個交易日，收起的紀錄仍算進統計。股價來源：證交所、櫃買中心。過去表現不代表未來。`;
  }

  // ---- 資料 ----

  async function pool(items, size, work) {
    const queue = items.slice();
    await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await work(queue.shift()); }));
  }

  const retrack = () => { rows = rows.map(({ e }) => ({ e, t: J.track(e, bars.get(e.stock_id), dates, paths) })); };

  async function price() {
    const info = await A.data("stock_info.json");
    const need = [...new Set(rows.map((r) => r.e.stock_id))].filter((id) => !bars.has(id));
    await pool(need, 8, async (id) => {
      const { market, rows: raw } = await A.history(id, A.own(info, id));
      const adj = raw.length ? await A.data(`${market}/adj_factor.json`) : null;
      bars.set(id, raw.length ? J.prepare(raw, A.own(adj && adj.events, id)) : null);
    });
    // 基準檔照進場月份分開存；進場日可能因假日晚於 entry_from，所以看實際的 K 棒
    const months = new Set();
    for (const { e } of rows) {
      const first = (bars.get(e.stock_id) || []).find((b) => b.date >= e.entry_from);
      if (first) months.add(first.date.slice(0, 7));
    }
    if (months.size && !dates.length) dates = ((await A.data("journal/calendar.json")) || {}).dates || [];
    const files = await Promise.all([...months].map((m) => A.data(`journal/market/${m}.json`)));
    paths = Object.assign({}, ...files.map((f) => f && f.paths));
    retrack();
    priced = true;
  }

  async function load() {
    UIData.renderState($("journal-state"), "loading");
    let items;
    try {
      // 沒登入過就不必問後端
      if ((await window.UIAuth.me()) === null) throw Object.assign(new Error(), { status: 401 });
      items = await api.list();
    } catch (e) {
      if (e.status === 401) {
        $("journal-state").innerHTML = '<div class="card"></div>';
        window.Account.gate($("journal-state").firstChild, 401, { name: "選股日誌", desc: "紀錄存在你的帳號，只有你看得到。" });
      } else {
        UIData.renderState($("journal-state"), "error", { message: "紀錄讀取失敗", onRetry: load });
      }
      return;
    }
    rows = items.map((e) => ({ e, t: { state: "waiting", path: [], market: [] } }));
    draw();
    if (!rows.length) return;
    await price().catch(() => { priced = true; });
    draw();
  }

  // 存檔後把後端回傳的那一筆換上去；新的放最前面
  async function put(saved) {
    const i = rows.findIndex((r) => r.e.id === saved.id);
    const row = { e: saved, t: i >= 0 ? rows[i].t : { state: "waiting", path: [], market: [] } };
    if (i >= 0) rows[i] = row;
    else rows.unshift(row);
    draw();
    if (i < 0) {
      await price().catch(() => {});
      draw();
    }
  }
  A.onChange(put);

  async function act(kind, e) {
    if (kind === "note") return A.note(e);
    if (kind === "edit") return A.open({ entry: e });
    try {
      if (kind === "archive") return await put(await api.archive(e.id, !e.archived));
      if (!confirm(`刪除 ${e.stock_name || e.stock_id} 這筆紀錄？`)) return;
      await api.remove(e.id);
      rows = rows.filter((r) => r.e !== e);
      draw();
    } catch (x) {
      A.toast(esc(x.message));
      if (x.code === "journal_locked") draw(); // 按鈕是開盤前畫的
    }
  }

  document.querySelector("main").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const box = b.closest("[data-entry]");
    const row = box && rows.find((r) => r.e.id === box.dataset.entry);
    const d = b.dataset;
    if (row && d.act) act(d.act, row.e);
    else if (row && d.review) A.note(row.e, { day: Number(d.review), verdict: d.verdict || null });
    else if (b.role === "tab" || "gotoReview" in d) {
      tab = b.id === "tab-log" ? "log" : "review";
      history.replaceState(null, "", tab === "review" ? "#review" : location.pathname);
      if (rows.length) draw();
      else for (const k of ["log", "review"]) { $("tab-" + k).classList.toggle("active", k === tab); $("tab-" + k).setAttribute("aria-selected", k === tab); }
      if ("gotoReview" in d) scrollTo(0, 0);
    } else if ("tag" in d) { tag = d.tag || null; shown = DAYS_SHOWN; draw(); }
    else if ("archived" in d) { showArchived = !showArchived; draw(); }
    else if ("more" in d) { shown += DAYS_SHOWN; draw(); }
    else if (d.h) { H = Number(d.h); draw(); }
  });

  document.addEventListener("pointermove", (ev) => {
    const tip = $("jl-tip");
    if (!tip) return;
    const svg = ev.target.closest && ev.target.closest("#jl-avg");
    const p = svg && J.averagePath(rows, H);
    if (!p) {
      tip.textContent = "";
      $("jl-cross").setAttribute("d", "");
      return;
    }
    const g = geometry(p);
    const box = svg.getBoundingClientRect();
    const i = Math.min(H, Math.max(0, Math.round(((((ev.clientX - box.left) * g.W) / box.width - g.L) * H) / (g.W - g.L - g.R))));
    $("jl-cross").setAttribute("d", `M${g.x(i)},10V${g.T - 24}`);
    tip.textContent = `第 ${i} 日　我的選股 ${pct(p.mine[i])}　全市場 ${pct(p.market[i])}`;
  });
  matchMedia("(max-width: 760px)").addEventListener("change", () => { if (rows.length && tab === "review") draw(); });

  load();
})();
