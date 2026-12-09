import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(__dirname, "workspace");
await fs.mkdir(WS, { recursive: true });

// الإعدادات (من متغيرات البيئة)
const MODEL = process.env.MODEL || "claude-sonnet-5-5";
const MAX_STEPS = Number(process.env.MAX_STEPS) || 15;        // أقصى خطوات لكل وكيل
const MAX_TOKENS_TOTAL = Number(process.env.MAX_TOKENS_TOTAL) || 200000; // ميزانية كل مهمة

const client = new Anthropic(); // يقرأ ANTHROPIC_API_KEY تلقائياً
const app = express();
app.use(express.json());

function auth(req, res, next) {
  const pw = process.env.APP_PASSWORD;
  if (!pw || req.get("x-password") !== pw) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

// ---------- الأدوات ----------
const safe = (n) => path.join(WS, path.basename(String(n)));

const baseTools = [
  { type: "web_search_20250305", name: "web_search", max_uses: 5 },
  {
    name: "write_file",
    description: "Save a text file (report, notes, data, code) in the workspace.",
    input_schema: {
      type: "object",
      properties: { name: { type: "string" }, content: { type: "string" } },
      required: ["name", "content"],
    },
  },
  {
    name: "read_file",
    description: "Read a text file from the workspace.",
    input_schema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
  {
    name: "list_files",
    description: "List files in the workspace.",
    input_schema: { type: "object", properties: {} },
  },
];

const delegateTool = {
  name: "delegate",
  description:
    "Create a temporary specialist sub-agent with a role you define, give it ONE focused task, and get its result back. Use for research, writing, analysis, review, etc.",
  input_schema: {
    type: "object",
    properties: {
      role: { type: "string", description: "Who the specialist is" },
      task: { type: "string", description: "The focused task with all needed context" },
    },
    required: ["role", "task"],
  },
};

async function runTool(name, input, ctx, depth) {
  try {
    if (name === "write_file") {
      await fs.writeFile(safe(input.name), String(input.content));
      return "saved " + path.basename(input.name);
    }
    if (name === "read_file") {
      return (await fs.readFile(safe(input.name), "utf8")).slice(0, 20000);
    }
    if (name === "list_files") {
      return (await fs.readdir(WS)).join("\n") || "(empty)";
    }
    if (name === "delegate") {
      return await agent(input.task, input.role, ctx, depth + 1);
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
  const tools = depth === 0 ? [...baseTools, delegateTool] : baseTools;
  const messages = [{ role: "user", content: task }];

  for (let step = 0; step < MAX_STEPS; step++) {
    if (ctx.used > MAX_TOKENS_TOTAL) return "تم الإيقاف: تجاوزت ميزانية الرموز المسموحة.";

    const r = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system,
      tools,
      messages,
    });
    ctx.used += (r.usage?.input_tokens || 0) + (r.usage?.output_tokens || 0);
    messages.push({ role: "assistant", content: r.content });

    const text = r.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    if (r.stop_reason === "end_turn") return text;

    // أحداث العرض للمستخدم
    if (text) ctx.send({ type: "thought", depth, text });
    for (const b of r.content) {
      if (b.type === "server_tool_use") {
        ctx.send({ type: "tool", depth, name: b.name, input: b.input });
      }
    }

    if (r.stop_reason === "pause_turn") continue; // أداة الخادم تحتاج استكمالاً

    if (r.stop_reason === "tool_use") {
      const results = [];
      for (const b of r.content) {
        if (b.type !== "tool_use") continue;
        ctx.send({ type: "tool", depth, name: b.name, input: b.input });
        const out = await runTool(b.name, b.input, ctx, depth);
        results.push({ type: "tool_result", tool_use_id: b.id, content: String(out) });
      }
      messages.push({ role: "user", content: results });
      continue;
    }

    return text || "انتهى بدون نتيجة (" + r.stop_reason + ")";
  }
  return "تم الإيقاف: تجاوز الحد الأقصى للخطوات.";
}

// ---------- المسارات ----------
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
