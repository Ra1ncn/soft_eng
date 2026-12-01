import net from "node:net";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseEnv } from "node:util";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const root = process.cwd();
const localDir = process.env.QUIZ_LOCAL_DIR || path.join(root, ".quiz-local");
const configPath =
  process.env.QUIZ_SETTINGS_FILE || path.join(root, ".env.mac");
const dbDir = path.join(localDir, "postgres");
const shouldOpen = !process.argv.includes("--no-open");
const relativeSocket = path.relative(root, path.join(localDir, "launcher.sock"));
const control = Buffer.byteLength(relativeSocket) < 96 ? relativeSocket : path.join(tmpdir(), "quiz-" + createHash("sha256").update(path.resolve(localDir)).digest("hex").slice(0, 16) + ".sock");
function sendStop() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(control);
    socket.setEncoding("utf8");
    socket.setTimeout(15000);
    let reply = "";
    socket.once("connect", () => socket.write("stop\n"));
    socket.on("data", (chunk) => {
      reply += chunk;
    });
    socket.once("end", () => resolve(reply.trim() === "stopped"));
    socket.once("timeout", () =>
      socket.destroy(new Error("Timed out waiting for the launcher to stop.")),
    );
    socket.once("error", (e) => {
      if (["ENOENT", "ECONNREFUSED"].includes(e.code)) resolve(false);
      else reject(e);
    });
  });
}
if (process.argv.includes("--stop")) {
  console.log(
    (await sendStop())
      ? "Quiz Studio stopped. Your quizzes and results are saved."
      : "Quiz Studio has no active launcher in this folder.",
  );
  process.exit(0);
}
await mkdir(localDir, { recursive: true, mode: 0o700 });
if (!existsSync(configPath)) {
  const config = [
    "# Quiz Studio local Mac settings. Restart the launcher after editing.",
    "SERVER_PORT=5670",
    "DATABASE_URL=postgresql://quiz:" +
      randomBytes(24).toString("hex") +
      "@127.0.0.1:55467/quiz?schema=public",
    "AI_MODE=fixture",
    "AI_ADAPTER=",
    "AI_ENDPOINT_URL=",
    "AI_MODEL=",
    "AI_API_KEY=",
    "AI_PROMPT_VERSION=quiz-feedback-v1",
    "AI_OUTPUT_SCHEMA_VERSION=1",
    "AI_TIMEOUT_MS=30000",
    "AI_MAX_OUTPUT_TOKENS=1200",
    "AI_MAX_CALLS_PER_STUDENT_PER_HOUR=",
    "AI_DAILY_TOKEN_BUDGET=",
    "",
  ].join("\n");
  await writeFile(configPath, config, { mode: 0o600, flag: "wx" });
}
const settings = parseEnv(await readFile(configPath, "utf8"));
const dbUrl = new URL(settings.DATABASE_URL);
if (dbUrl.hostname !== "127.0.0.1" || dbUrl.pathname !== "/quiz")
  throw new Error(
    "The Mac launcher expects a local quiz database. Check DATABASE_URL in " +
      configPath,
  );
const address = "http://127.0.0.1:" + Number(settings.SERVER_PORT || 5670);
const env = {
  ...process.env,
  ...settings,
  APP_ORIGIN: address,
  PATH:
    path.dirname(process.execPath) +
    ":" +
    path.join(root, "node_modules/.bin") +
    ":" +
    process.env.PATH,
};
async function healthy() {
  try {
    const r = await fetch(address + "/api/health", {
      signal: AbortSignal.timeout(900),
    });
    const body = await r.json();
    return r.ok && body.status === "ok" && body.demoQuizFound === true;
  } catch {
    return false;
  }
}
function showAddress() {
  console.log(
    "\nQuiz Studio is ready at " +
      address +
      "\nTeacher: teacher@example.test   Student: student@example.test\nLocal starter password: " +
      (settings.QUIZ_DEMO_PASSWORD
        ? "(your configured password)"
        : "QuizStudio2026!") +
      "   Sample quiz code: QUIZDEMO\n",
  );
  if (shouldOpen && process.platform === "darwin")
    spawn("/usr/bin/open", [address], { stdio: "ignore" }).unref();
}
if (await healthy()) {
  showAddress();
  process.exit(0);
}
const { default: EmbeddedPostgres } = await import("embedded-postgres");
const db = new EmbeddedPostgres({
  databaseDir: dbDir,
  user: decodeURIComponent(dbUrl.username),
  password: decodeURIComponent(dbUrl.password),
  port: Number(dbUrl.port),
  persistent: true,
  authMethod: "scram-sha-256",
  autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: [
    "-c",
    "listen_addresses=127.0.0.1",
    "-c",
    "unix_socket_directories=",
  ],
  onLog: (msg) => {
    if (/FATAL|PANIC/.test(msg)) console.error(msg);
  },
});
let child;
let dbRunning = false;
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  }
  if (dbRunning) {
    dbRunning = false;
    await db.stop();
  }
}
let stopping = false;
const controlServer = net.createServer((socket) => {
  socket.setTimeout(15000, () => socket.destroy());
  socket.once("data", async (data) => {
    if (data.toString() !== "stop\n" || stopping) {
      socket.end();
      return;
    }
    stopping = true;
    try {
      await stop();
      socket.end("stopped\n");
      controlServer.close();
    } catch {
      socket.end("failed\n");
      process.exitCode = 1;
      controlServer.close();
    }
  });
});
async function bindControl() {
  try {
    const entry = await lstat(control);
    if (!entry.isSocket())
      throw new Error("Unexpected file at the local launcher socket.");
    const active = await new Promise((resolve) => {
      const probe = net.createConnection(control);
      probe.once("connect", () => {
        probe.end();
        resolve(true);
      });
      probe.once("error", (err) => resolve(err.code !== "ECONNREFUSED"));
    });
    if (active)
      throw new Error("Quiz Studio is already starting in another window.");
    await unlink(control);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  controlServer.listen(control);
  await once(controlServer, "listening");
  await chmod(control, 0o600);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    stop().finally(() => process.exit(0));
  });
async function run(args) {
  child = spawn(process.execPath, args, { stdio: "inherit", env });
  const [code, signal] = await once(child, "exit");
  child = undefined;
  if (code !== 0)
    throw new Error(
      "Setup step failed: " + args[0] + " (" + (code ?? signal) + ")",
    );
}
try {
  await bindControl();
  console.log("Opening the local PostgreSQL database…");
  if (!existsSync(path.join(dbDir, "PG_VERSION"))) await db.initialise();
  await db.start();
  dbRunning = true;
  const admin = db.getPgClient("postgres", "127.0.0.1");
  await admin.connect();
  try {
    const result = await admin.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      ["quiz"],
    );
    if (!result.rowCount) await admin.query("CREATE DATABASE quiz");
  } finally {
    await admin.end();
  }
  await run(["node_modules/prisma/build/index.js", "generate"]);
  await run(["node_modules/prisma/build/index.js", "migrate", "deploy"]);
  await run(["--import", "tsx", "server/prisma/seed.ts"]);
  await run([
    "node_modules/vite/bin/vite.js",
    "build",
    "client",
    "--config",
    "client/vite.config.ts",
  ]);
  child = spawn(process.execPath, ["--import", "tsx", "server/src/index.ts"], {
    stdio: "inherit",
    env,
  });
  const ended = once(child, "exit");
  let ready = false;
  for (
    let i = 0;
    i < 80 && child.exitCode === null && child.signalCode === null;
    i++
  ) {
    if (await healthy()) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!ready)
    throw new Error(
      "The quiz app did not become ready. Check the server port and startup messages.",
    );
  showAddress();
  console.log("Keep this window open. Press Control-C to stop Quiz Studio.");
  const [code] = await ended;
  child = undefined;
  if (!stopping) {
    await stop();
    process.exitCode = code ?? 1;
  }
} catch (e) {
  await stop();
  console.error(
    e?.message ?? e ?? "Could not start PostgreSQL. Check the configured port.",
  );
  process.exit(1);
}
