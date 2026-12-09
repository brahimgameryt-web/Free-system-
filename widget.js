/* مساعد الدروس: زر عائم يجيب عن أسئلة الطالب من محاضرات الموقع */
(function () {
  if (window.__askWidget) return;
  window.__askWidget = true;

  var src = (document.currentScript && document.currentScript.src) || "";
  var API = (src ? new URL(src).origin : "") + "/api/ask";

  var css = document.createElement("style");
  css.textContent =
    ".aw-fab{position:fixed;bottom:16px;left:16px;z-index:9999;background:var(--accent,#0f6b4f);color:var(--accent-ink,#fff);border:0;border-radius:999px;padding:12px 18px;font:700 15px var(--font,system-ui,sans-serif);box-shadow:0 4px 16px rgba(0,0,0,.25);cursor:pointer}" +
    ".aw-panel{position:fixed;bottom:72px;left:12px;right:12px;max-width:420px;z-index:9999;background:var(--surface,#fff);color:var(--ink,#16241c);border:1px solid var(--line,#d8e0d9);border-radius:16px;box-shadow:0 8px 32px rgba(0,0,0,.28);display:none;flex-direction:column;max-height:72vh;font:15px/1.7 var(--font,system-ui,sans-serif);direction:rtl}" +
    ".aw-panel.open{display:flex}" +
    ".aw-head{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid var(--line,#d8e0d9);font-weight:800}" +
    ".aw-x{background:none;border:0;color:inherit;font-size:20px;cursor:pointer;padding:0 4px}" +
    ".aw-msgs{overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px;flex:1}" +
    ".aw-m{padding:9px 12px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}" +
    ".aw-u{background:var(--accent,#0f6b4f);color:var(--accent-ink,#fff);align-self:flex-start;border-bottom-right-radius:4px}" +
    ".aw-a{background:var(--bg,#f3f6f2);border:1px solid var(--line,#d8e0d9);align-self:stretch}" +
    ".aw-err{color:var(--bad,#b3261e)}" +
    ".aw-chips{display:flex;flex-wrap:wrap;gap:6px}" +
    ".aw-chip{background:none;border:1px solid var(--line,#d8e0d9);color:inherit;border-radius:999px;padding:5px 10px;font:inherit;font-size:13px;cursor:pointer}" +
    ".aw-row{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line,#d8e0d9)}" +
    ".aw-in{flex:1;min-width:0;background:var(--bg,#f3f6f2);color:inherit;border:1px solid var(--line,#d8e0d9);border-radius:10px;padding:9px 10px;font:inherit}" +
    ".aw-go{background:var(--accent,#0f6b4f);color:var(--accent-ink,#fff);border:0;border-radius:10px;padding:0 16px;font:700 15px var(--font,inherit);cursor:pointer}" +
    ".aw-go:disabled{opacity:.5}";
  document.head.appendChild(css);

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  var fab = el("button", "aw-fab", "💬 اسأل المساعد");
  var panel = el("div", "aw-panel");
  var head = el("div", "aw-head");
  head.appendChild(el("span", "", "اسأل من الدروس"));
  var close = el("button", "aw-x", "×");
  close.setAttribute("aria-label", "إغلاق");
  head.appendChild(close);

  var msgs = el("div", "aw-msgs");
  msgs.appendChild(el("div", "aw-m aw-a", "اكتب سؤالك وسأجيبك من محاضرات الموقع مباشرة، دون الحاجة لقراءة الدرس كاملاً."));
  var chips = el("div", "aw-chips");
  ["ما هو علم النفس الرياضي؟", "ما هي وظائف الكربوهيدرات؟", "ما هي مراحل البحث العلمي؟"].forEach(function (q) {
    var c = el("button", "aw-chip", q);
    c.onclick = function () { ask(q); };
    chips.appendChild(c);
  });
  msgs.appendChild(chips);

  var row = el("div", "aw-row");
  var inp = el("input", "aw-in");
  inp.type = "text";
  inp.placeholder = "اكتب سؤالك هنا...";
  inp.maxLength = 500;
  var go = el("button", "aw-go", "إرسال");
  row.appendChild(inp);
  row.appendChild(go);

  panel.appendChild(head);
  panel.appendChild(msgs);
  panel.appendChild(row);
  document.body.appendChild(panel);
  document.body.appendChild(fab);

  fab.onclick = function () {
    panel.classList.toggle("open");
    if (panel.classList.contains("open")) inp.focus();
  };
  close.onclick = function () { panel.classList.remove("open"); };

  function add(cls, text) {
    var m = el("div", "aw-m " + cls, text);
    msgs.appendChild(m);
    msgs.scrollTop = msgs.scrollHeight;
    return m;
  }

  var busy = false;
  function ask(q) {
    q = (q || inp.value).trim();
    if (!q || busy) return;
    busy = true;
    go.disabled = true;
    inp.value = "";
    chips.style.display = "none";
    add("aw-u", q);
    var wait = add("aw-a", "جارٍ البحث في الدروس...");

    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 45000);
    fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: q }),
      signal: ctl.signal
    })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        if (d.answer) wait.textContent = d.answer;
        else { wait.textContent = d.error || "حدث خطأ، حاول مجدداً."; wait.classList.add("aw-err"); }
      })
      .catch(function () {
        wait.textContent = "تعذّر الاتصال بالمساعد. قد يكون يستيقظ الآن، أعد المحاولة بعد دقيقة.";
        wait.classList.add("aw-err");
      })
      .finally(function () {
        clearTimeout(timer);
        busy = false;
        go.disabled = false;
        msgs.scrollTop = msgs.scrollHeight;
      });
  }

  go.onclick = function () { ask(); };
  inp.addEventListener("keydown", function (e) { if (e.key === "Enter") ask(); });

  /* ===== التواصل مع صاحب الموقع ===== */
  var LINKS = [
    { name: "فيسبوك", url: "https://www.facebook.com/share/1JQ9JgMiBZ/", cls: "aw-fb" },
    { name: "إنستغرام", url: "https://www.instagram.com/x_.brahim_bn._x", cls: "aw-ig" }
  ];

  css.textContent +=
    ".aw-contact{position:fixed;bottom:68px;left:16px;z-index:9999;background:var(--surface,#fff);color:var(--ink,#16241c);border:1px solid var(--line,#d8e0d9);border-radius:999px;padding:9px 14px;font:700 14px var(--font,system-ui,sans-serif);box-shadow:0 4px 14px rgba(0,0,0,.18);cursor:pointer}" +
    ".aw-cpanel{position:fixed;bottom:112px;left:16px;z-index:9999;width:230px;background:var(--surface,#fff);color:var(--ink,#16241c);border:1px solid var(--line,#d8e0d9);border-radius:16px;box-shadow:0 8px 32px rgba(0,0,0,.28);padding:12px;display:none;flex-direction:column;gap:10px;font:15px/1.6 var(--font,system-ui,sans-serif);direction:rtl}" +
    ".aw-cpanel.open{display:flex}" +
    ".aw-ctitle{font-weight:800;text-align:center}" +
    ".aw-link{display:block;text-align:center;text-decoration:none;color:#fff;border-radius:10px;padding:10px;font-weight:700}" +
    ".aw-fb{background:#1877f2}" +
    ".aw-ig{background:linear-gradient(45deg,#f09433,#dc2743 55%,#bc1888)}";

  var cbtn = el("button", "aw-contact", "👤 تواصل مع صاحب الموقع");
  var cpanel = el("div", "aw-cpanel");
  cpanel.appendChild(el("div", "aw-ctitle", "تواصل مع صاحب الموقع"));
  LINKS.forEach(function (l) {
    var a = el("a", "aw-link " + l.cls, l.name);
    a.href = l.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    cpanel.appendChild(a);
  });
  document.body.appendChild(cpanel);
  document.body.appendChild(cbtn);

  function syncContact() {
    var assistantOpen = panel.classList.contains("open");
    cbtn.style.display = assistantOpen ? "none" : "";
    if (assistantOpen) cpanel.classList.remove("open");
  }
  cbtn.onclick = function () { cpanel.classList.toggle("open"); };
  document.addEventListener("click", function (e) {
    if (!cpanel.contains(e.target) && e.target !== cbtn) cpanel.classList.remove("open");
    setTimeout(syncContact, 0);
  });
})();
