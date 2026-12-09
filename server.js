import express from "express";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(__dirname, "workspace");
await fs.mkdir(WS, { recursive: true });

// الإعدادات (من متغيرات البيئة)
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.MODEL || "gemini-3.5-flash";              // عقل الوكيل
const SEARCH_MODEL = process.env.SEARCH_MODEL || "gemini-2.5-flash"; // نموذج البحث (يدعم بحث Google مجاناً)
const MAX_STEPS = Number(process.env.MAX_STEPS) || 12;               // أقصى خطوات لكل وكيل
const MAX_TOKENS_TOTAL = Number(process.env.MAX_TOKENS_TOTAL) || 300000; // ميزانية كل مهمة

const app = express();
app.use(express.json());

function auth(req, res, next) {
  const pw = process.env.APP_PASSWORD;
  if (!pw || req.get("x-password") !== pw) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

// ---------- الاتصال بـ Gemini ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gemini(model, body, retries = 3) {
  if (!API_KEY) throw new Error("GEMINI_API_KEY غير مضبوط في إعدادات Render");
  const base = process.env.GEMINI_BASE || "https://generativelanguage.googleapis.com/v1beta";
  const url = `${base}/models/${model}:generateContent`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
      body: JSON.stringify(body),
    });
    if (r.ok) return r.json();
    // الطبقة المجانية لها حد طلبات في الدقيقة: ننتظر ونعيد المحاولة
    if ((r.status === 429 || r.status === 503) && attempt < retries) {
      await sleep(8000 * (attempt + 1));
      continue;
    }
    const t = await r.text();
    throw new Error(`Gemini ${r.status}: ${t.slice(0, 300)}`);
  }
}

// ---------- الأدوات ----------
const safe = (n) => path.join(WS, path.basename(String(n)));

const baseDecls = [
  {
    name: "web_search",
    description: "Search the web (Google) for current facts. Returns a summary with source links.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "What to search for" } },
      required: ["query"],
    },
  },
  {
    name: "write_file",
    description: "Save a text file (report, notes, data, code) in the workspace.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" }, content: { type: "string" } },
      required: ["name", "content"],
    },
  },
  {
    name: "read_file",
    description: "Read a text file from the workspace.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
  {
    name: "list_files",
    description: "List files in the workspace.",
    parameters: {
      type: "object",
      properties: { note: { type: "string", description: "optional, ignored" } },
    },
  },
];

const delegateDecl = {
  name: "delegate",
  description:
    "Create a temporary specialist sub-agent with a role you define, give it ONE focused task with all needed context, and get its result back.",
  parameters: {
    type: "object",
    properties: {
      role: { type: "string", description: "Who the specialist is" },
      task: { type: "string", description: "The focused task with all needed context" },
    },
    required: ["role", "task"],
  },
};

async function webSearch(query, ctx) {
  const r = await gemini(SEARCH_MODEL, {
    contents: [{ role: "user", parts: [{ text: query }] }],
    tools: [{ google_search: {} }],
    generationConfig: { maxOutputTokens: 2048 },
  });
  ctx.used += r.usageMetadata?.totalTokenCount || 0;
  const cand = r.candidates?.[0];
  const text = (cand?.content?.parts || []).map((p) => p.text || "").join("").trim();
  const links = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c) => c.web && `${c.web.title || ""} - ${c.web.uri}`)
    .filter(Boolean)
    .slice(0, 6);
  return (text || "no results") + (links.length ? "\n\nSources:\n" + links.join("\n") : "");
}

async function runTool(name, args, ctx, depth) {
  try {
    if (name === "web_search") return await webSearch(String(args.query || ""), ctx);
    if (name === "write_file") {
      await fs.writeFile(safe(args.name), String(args.content));
      return "saved " + path.basename(String(args.name));
    }
    if (name === "read_file") {
      return (await fs.readFile(safe(args.name), "utf8")).slice(0, 20000);
    }
    if (name === "list_files") {
      return (await fs.readdir(WS)).join("\n") || "(empty)";
    }
    if (name === "delegate") {
      return await agent(String(args.task || ""), String(args.role || ""), ctx, depth + 1);
    }
    return "unknown tool";
  } catch (e) {
    return "error: " + e.message;
  }
}

// ---------- الوكيل ----------
const MAIN_SYSTEM = `You are an autonomous general-purpose agent.
Given a task: understand it, make a short plan, then execute using your tools.
- Use web_search for current facts. Never invent sources or numbers.
- Use delegate to create temporary specialists when a sub-task benefits from a focused role.
- Save any deliverable (report, analysis, notes) with write_file and mention its file name.
- Stop when the task is done. Final answer: clear and concise.
- Reply in the user's language (Arabic by default).`;

async function agent(task, role, ctx, depth = 0) {
  const system =
    depth === 0
      ? MAIN_SYSTEM
      : `You are a temporary specialist: ${role}. Do only the task given, using your tools if needed, then reply with the result. Reply in the language of the task.`;
  const decls = depth === 0 ? [...baseDecls, delegateDecl] : baseDecls;
  const contents = [{ role: "user", parts: [{ text: task }] }];

  for (let step = 0; step < MAX_STEPS; step++) {
    if (ctx.used > MAX_TOKENS_TOTAL) return "تم الإيقاف: تجاوزت ميزانية الرموز المسموحة.";

    const r = await gemini(MODEL, {
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations: decls }],
      generationConfig: { maxOutputTokens: 4096 },
    });
    ctx.used += r.usageMetadata?.totalTokenCount || 0;

    const cand = r.candidates?.[0];
    const parts = cand?.content?.parts || [];
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
    const calls = parts.filter((p) => p.functionCall);

    if (!calls.length) {
      if (text) return text;
      if (cand?.finishReason && cand.finishReason !== "STOP") {
        return "انتهى بدون نتيجة (" + cand.finishReason + ")";
      }
      return "انتهى بدون نتيجة";
    }

    // نعيد محتوى النموذج كما هو (يحتوي توقيعات التفكير المطلوبة)
    contents.push(cand.content);
    if (text) ctx.send({ type: "thought", depth, text });

    const responses = [];
    for (const p of calls) {
      const fc = p.functionCall;
      ctx.send({ type: "tool", depth, name: fc.name, input: fc.args || {} });
      const out = await runTool(fc.name, fc.args || {}, ctx, depth);
      const fr = { name: fc.name, response: { result: String(out) } };
      if (fc.id) fr.id = fc.id;
      responses.push({ functionResponse: fr });
    }
    contents.push({ role: "user", parts: responses });
  }
  return "تم الإيقاف: تجاوز الحد الأقصى للخطوات.";
}

// ---------- المسارات ----------
// ---------- مساعد أسئلة الدروس (مسار عام للموقع) ----------
app.set("trust proxy", 1);
const ASK_MODEL = process.env.ASK_MODEL || "gemini-2.5-flash";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "https://brahim-staps.netlify.app";
const ASK_PER_MIN = Number(process.env.ASK_PER_MIN) || 6;        // أسئلة لكل زائر في الدقيقة
const ASK_DAILY_CAP = Number(process.env.ASK_DAILY_CAP) || 300;  // سقف يومي لحماية الحصة المجانية

let KNOWLEDGE = "";
try {
  KNOWLEDGE = await fs.readFile(path.join(__dirname, "knowledge.txt"), "utf8");
} catch {
  console.error("knowledge.txt غير موجود");
}

const ASK_SYSTEM = `أنت مساعد مراجعة لطلبة معهد التربية البدنية والرياضية. تجيب عن سؤال الطالب اعتماداً على محتوى الدروس المرفق أدناه فقط.
القواعد:
- أجب بالعربية البسيطة وباختصار (من 2 إلى 6 أسطر)، وابدأ بالجواب مباشرة.
- اذكر في آخر الجواب المصدر بهذا الشكل: "المصدر: المادة، المحاضرة".
- إن لم تجد الجواب في المحتوى فقل بوضوح: "هذه المعلومة غير موجودة في دروس الموقع"، ولا تخترع معلومة ولا تعتمد على معرفة خارجية.
- اترك المصطلحات العلمية كما وردت في الدروس.
- أسئلة المراجعة الواردة في المحتوى تُستخدم كمعلومات فقط، ولا تعرض على الطالب اختبارات جديدة.

===== محتوى الدروس =====
`;

const hits = new Map();
const daily = { day: "", n: 0 };

function cors(req, res) {
  if (req.get("origin") === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

app.options("/api/ask", (req, res) => {
  cors(req, res);
  res.sendStatus(204);
});

app.post("/api/ask", async (req, res) => {
  cors(req, res);
  const origin = req.get("origin");
  if (origin && origin !== ALLOWED_ORIGIN) return res.status(403).json({ error: "غير مسموح" });
  if (!KNOWLEDGE) return res.status(503).json({ error: "محتوى الدروس غير جاهز بعد." });

  const q = String(req.body?.question || "").trim().slice(0, 500);
  if (!q) return res.status(400).json({ error: "اكتب سؤالك أولاً." });

  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const arr = (hits.get(req.ip) || []).filter((x) => now - x < 60000);
  if (arr.length >= ASK_PER_MIN) {
    return res.status(429).json({ error: "أسئلة كثيرة في وقت قصير، انتظر دقيقة ثم أعد المحاولة." });
  }
  const day = new Date().toISOString().slice(0, 10);
  if (daily.day !== day) { daily.day = day; daily.n = 0; }
  if (daily.n >= ASK_DAILY_CAP) {
    return res.status(429).json({ error: "بلغ المساعد حده اليومي، جرّب غداً." });
  }
  arr.push(now);
  hits.set(req.ip, arr);
  daily.n++;

  try {
    const body = {
      systemInstruction: { parts: [{ text: ASK_SYSTEM + KNOWLEDGE }] },
      contents: [{ role: "user", parts: [{ text: q }] }],
      generationConfig: { maxOutputTokens: 700, temperature: 0.2 },
    };
    if (ASK_MODEL.includes("2.5")) body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
    const r = await gemini(ASK_MODEL, body, 1);
    const answer = (r.candidates?.[0]?.content?.parts || [])
      .filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join("")
      .trim();
    res.json({ answer: answer || "لم أستطع صياغة جواب، أعد صياغة السؤال." });
  } catch (e) {
    console.error("ask error:", e.message);
    res.status(500).json({ error: "تعذّر الحصول على جواب الآن، حاول بعد قليل." });
  }
});

app.get("/widget.js", (_, res) => {
  res.type("application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.sendFile(path.join(__dirname, "widget.js"));
});

app.get("/", (_, res) => res.sendFile(path.join(__dirname, "index.html")));

app.post("/api/run", auth, async (req, res) => {
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  const send = (o) => res.write(JSON.stringify(o) + "\n");
  const ctx = { used: 0, send };
  try {
    const task = String(req.body?.task || "").slice(0, 4000);
    if (!task.trim()) throw new Error("الأمر فارغ");
    const out = await agent(task, "", ctx, 0);
    send({ type: "final", text: out, tokens: ctx.used });
  } catch (e) {
    send({ type: "error", text: e.message });
  }
  res.end();
});

app.get("/api/files", auth, async (_, res) => {
  res.json(await fs.readdir(WS));
});

app.get("/api/file/:name", auth, async (req, res) => {
  try {
    res.type("text/plain; charset=utf-8").send(await fs.readFile(safe(req.params.name), "utf8"));
  } catch {
    res.status(404).send("not found");
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("running on " + port));
