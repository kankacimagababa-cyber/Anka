import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { z } from "zod";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const server = new McpServer({ name: "anka-ai-connect", version: "1.1.0" });
const app = express();
app.use(express.json({ limit: "45mb" }));

const artifactsDir = path.resolve(process.env.ARTIFACTS_DIR || "./artifacts");
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
await mkdir(artifactsDir, { recursive: true });

server.registerTool("hello", {
  title: "ANKA selam",
  description: "ANKA AI Connect MCP sunucusunun çalıştığını kontrol eder.",
  inputSchema: { name: z.string().optional().describe("Selamlanacak isim") }
}, async ({ name }) => ({
  content: [{ type: "text", text: `Merhaba${name ? ` ${name}` : ""}! ANKA AI Connect çalışıyor.` }]
}));

server.registerTool("text_analyzer", {
  title: "Metin analiz et",
  description: "Metnin karakter, kelime ve satır sayılarını çıkarır.",
  inputSchema: { text: z.string().min(1).max(20000) }
}, async ({ text }) => ({
  content: [{ type: "text", text: JSON.stringify({
    characters: text.length,
    words: text.trim().split(/\s+/).filter(Boolean).length,
    lines: text.split(/\r?\n/).length,
    preview: text.slice(0, 300)
  }, null, 2) }]
}));

server.registerTool("json_validator", {
  title: "JSON doğrula",
  description: "JSON metnini doğrular ve biçimlendirir.",
  inputSchema: { json: z.string().min(1).max(50000) }
}, async ({ json }) => {
  try {
    return { content: [{ type: "text", text: JSON.stringify({
      valid: true, formatted: JSON.stringify(JSON.parse(json), null, 2)
    }, null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text", text: JSON.stringify({ valid: false, error: e.message }, null, 2) }] };
  }
});

function run(command, args, cwd, timeoutMs = 10 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const collect = chunk => { output += chunk.toString(); if (output.length > 30000) output = output.slice(-30000); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", err => { clearTimeout(timer); reject(err); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error(`Derleme başarısız (kod ${code}). Son çıktı:\n${output}`));
    });
  });
}

// A project ZIP is intentionally treated as executable, untrusted code.
// Only build projects you own or trust. The hosting environment should be isolated.
server.registerTool("build_apk", {
  title: "Android APK oluştur",
  description: "Kullanıcının kendi Android Studio/Gradle projesinin ZIP dosyasını alır, debug APK derler ve indirme bağlantısı verir. Yalnızca güvenilir projeler yükleyin.",
  inputSchema: {
    project_zip_base64: z.string().min(100).max(30_000_000).describe("Android proje ZIP dosyasının Base64 içeriği (ZIP'in kendisi, data URL değil)"),
    output_name: z.string().regex(/^[a-zA-Z0-9_-]{1,50}$/).optional().describe("İndirilecek APK dosyasının adı, uzantısız")
  }
}, async ({ project_zip_base64, output_name }) => {
  if (!publicBaseUrl) {
    return { isError: true, content: [{ type: "text", text: "PUBLIC_BASE_URL ayarlanmamış. Sunucunun HTTPS adresini ortam değişkeni olarak tanımlayın." }] };
  }
  const work = await mkdtemp(path.join(os.tmpdir(), "anka-apk-"));
  try {
    const zipPath = path.join(work, "project.zip");
    const zipBytes = Buffer.from(project_zip_base64, "base64");
    if (zipBytes.length > 20 * 1024 * 1024) throw new Error("ZIP en fazla 20 MB olabilir.");
    if (zipBytes.subarray(0, 2).toString() !== "PK") throw new Error("Geçerli bir ZIP dosyası gönderin.");
    await writeFile(zipPath, zipBytes);
    const projectDir = path.join(work, "project");
    await mkdir(projectDir);
    // unzip rejects path traversal entries when -: is used only for archive parsing;
    // additionally inspect every entry before extraction.
    const listing = await run("unzip", ["-Z1", zipPath], work, 30000);
    const entries = listing.split(/\r?\n/).filter(Boolean);
    if (entries.length > 5000) throw new Error("ZIP çok fazla dosya içeriyor.");
    for (const entry of entries) {
      const normalized = path.posix.normalize(entry.replace(/\\/g, "/"));
      if (normalized.startsWith("../") || normalized === ".." || path.posix.isAbsolute(normalized)) {
        throw new Error("Güvenlik nedeniyle ZIP içindeki geçersiz dosya yolu reddedildi.");
      }
    }
    await run("unzip", ["-q", zipPath, "-d", projectDir], work, 60000);

    // Find the actual Gradle root (root or one nested directory).
    async function findBuildRoot(dir, depth = 0) {
      const { readdir } = await import("node:fs/promises");
      if (depth > 3) return null;
      const names = await readdir(dir);
      if (names.includes("gradlew") && (names.includes("settings.gradle") || names.includes("settings.gradle.kts"))) return dir;
      for (const name of names) {
        const full = path.join(dir, name);
        try {
          const s = await stat(full);
          if (s.isDirectory() && name !== " .git" && name !== "node_modules" && name !== "build") {
            const found = await findBuildRoot(full, depth + 1);
            if (found) return found;
          }
        } catch {}
      }
      return null;
    }
    const root = await findBuildRoot(projectDir);
    if (!root) throw new Error("ZIP içinde gradlew ve settings.gradle(.kts) bulunan bir Android Gradle projesi bulunamadı.");
    await run("chmod", ["+x", path.join(root, "gradlew")], root, 10000);
    const log = await run("./gradlew", ["--no-daemon", "--stacktrace", "assembleDebug"], root, 15 * 60 * 1000);
    const { readdir } = await import("node:fs/promises");
    async function findApk(dir) {
      for (const name of await readdir(dir)) {
        const full = path.join(dir, name);
        const s = await stat(full);
        if (s.isDirectory()) { const found = await findApk(full); if (found) return found; }
        else if (name.endsWith(".apk") && full.includes(`${path.sep}outputs${path.sep}apk${path.sep}debug${path.sep}`)) return full;
      }
      return null;
    }
    const apkPath = await findApk(root);
    if (!apkPath) throw new Error("Derleme tamamlandı ancak debug APK bulunamadı.\n" + log.slice(-5000));
    const id = crypto.randomUUID();
    const filename = `${(output_name || "anka-app").replace(/[^a-zA-Z0-9_-]/g, "")}-${id.slice(0, 8)}.apk`;
    const destination = path.join(artifactsDir, filename);
    const { copyFile } = await import("node:fs/promises");
    await copyFile(apkPath, destination);
    const size = (await stat(destination)).size;
    return { content: [{ type: "text", text: JSON.stringify({
      success: true,
      filename,
      size_bytes: size,
      download_url: `${publicBaseUrl}/downloads/${encodeURIComponent(filename)}`,
      build_type: "debug",
      note: "Bu debug APK'dır; Google Play yayını için imzalı release APK/AAB gerekir."
    }, null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: `APK oluşturulamadı: ${e.message}` }] };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

app.get("/health", (_req, res) => res.json({ ok: true, name: "anka-ai-connect", version: "1.1.0" }));
app.use("/downloads", express.static(artifactsDir, {
  dotfiles: "deny",
  index: false,
  setHeaders(res) { res.setHeader("Content-Disposition", "attachment"); }
}));
app.post("/mcp", async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => transport.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.get("/mcp", (_req, res) => res.status(405).json({ error: "MCP Streamable HTTP POST endpoint." }));
app.delete("/mcp", (_req, res) => res.status(405).json({ error: "Stateless mode." }));

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => console.log(`ANKA AI Connect listening on ${port}`));
