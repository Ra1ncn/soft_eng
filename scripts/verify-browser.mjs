import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), "quiz-browser-"));
const config = join(scratch, "browser.env");
const password = randomBytes(18).toString("hex");
const title = "Primary keys — browser verification";
let launcher;
let launcherExit;
let browser;
let startupLog = "";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePorts() {
  const sockets = [createServer(), createServer()];
  try {
    await Promise.all(sockets.map(socket => new Promise((resolve, reject) => {
      socket.once("error",reject); socket.listen(0,"127.0.0.1",resolve);
    })));
    return sockets.map(socket => socket.address().port);
  } finally {
    await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))));
  }
}

async function waitReady(base) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null) break;
    try {
      const response = await fetch(base + "/api/health", {signal:AbortSignal.timeout(700)});
      if (response.ok && (await response.json()).demoQuizFound) return;
    } catch { /* Startup includes migrations, seed and the browser build. */ }
    await pause(250);
  }
  throw Error("The isolated Mac launcher failed to start.\n" + startupLog.slice(-5000));
}

async function signIn(page, email) {
  const emailInput = page.getByRole("textbox", {name:"Email"});
  await emailInput.fill(email);
  await emailInput.press("Tab");
  assert.equal(await page.getByLabel("Password").evaluate(el=>el===document.activeElement),true);
  await page.keyboard.type(password);
  await page.keyboard.press("Enter");
}

async function assertFits(page) {
  const sizes = await page.evaluate(()=>({content:document.documentElement.scrollWidth, viewport:innerWidth}));
  assert.ok(sizes.content <= sizes.viewport + 1, `Horizontal overflow: ${sizes.content}px at ${sizes.viewport}px`);
}

try {
  const [webPort, databasePort] = await freePorts();
  const base = "http://127.0.0.1:" + webPort;
  const connection = `postgresql://quiz:${randomBytes(24).toString("hex")}@127.0.0.1:${databasePort}/quiz?schema=public`;
  await writeFile(config, ["SERVER_PORT="+webPort,"DATABASE_URL="+connection,"QUIZ_DEMO_PASSWORD="+password,"AI_MODE=fixture",""].join("\n"), {mode:0o600});
  launcher = spawn(process.execPath, ["scripts/local-mac.mjs","--no-open"], {
    cwd:root, env:{...process.env, QUIZ_LOCAL_DIR:join(scratch,"app"), QUIZ_SETTINGS_FILE:config},
    stdio:["ignore","pipe","pipe"],
  });
  launcherExit = once(launcher,"exit");
  for (const stream of [launcher.stdout, launcher.stderr]) stream.on("data", chunk=>{startupLog=(startupLog+chunk).slice(-10_000);});
  await waitReady(base);

  const executablePath = [
    process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", chromium.executablePath(),
  ].find(path=>path && existsSync(path));
  assert.ok(executablePath, "Install Google Chrome or set CHROME_PATH to your Chromium executable.");
  browser = await chromium.launch({executablePath, headless:true});
  const desktop = await browser.newContext({viewport:{width:1280,height:900}});
  const phone = await browser.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:1});
  const [teacher, student] = await Promise.all([desktop.newPage(),phone.newPage()]);
  const browserErrors = [];
  for (const page of [teacher, student]) {
    page.setDefaultTimeout(10_000);
    page.on("pageerror", error=>browserErrors.push(error.message));
  }

  await teacher.goto(base);
  await signIn(teacher,"teacher@example.test");
  await teacher.getByRole("link",{name:"Create a quiz"}).click();
  await teacher.getByRole("textbox",{name:"Quiz title"}).fill(title);
  await teacher.getByRole("button",{name:"Save draft"}).click();
  await teacher.getByText("Draft saved.",{exact:false}).waitFor();
  await teacher.waitForURL(/\/teacher\/quizzes\/[^/]+$/);
  await teacher.reload();
  assert.equal(await teacher.getByRole("textbox",{name:"Quiz title"}).inputValue(),title);
  await teacher.getByRole("link",{name:"Back to workspace"}).click();
  await teacher.getByRole("link",{name:"Edit draft"}).click();
  await teacher.getByLabel("Deadline",{exact:true}).fill("2020-01-01T12:00");

  const q1 = teacher.getByRole("textbox",{name:"Question text"}).first();
  await q1.fill("Which item uniquely identifies a row in a database table?");
  const firstOptions = teacher.getByRole("group",{name:"Options",exact:true}).first();
  await firstOptions.getByRole("textbox",{name:"Option 1",exact:true}).fill("Primary key");
  await firstOptions.getByRole("textbox",{name:"Option 2",exact:true}).fill("Regular index");
  await firstOptions.getByRole("radio",{name:/option 1/i}).press("Space");
  await teacher.getByRole("button",{name:"Add question"}).click();
  await teacher.getByRole("textbox",{name:"Question text"}).nth(1).fill("Which properties must a primary key have?");
  const secondOptions = teacher.getByRole("group",{name:"Options",exact:true}).nth(1);
  const chooseType = secondOptions.getByRole("combobox");
  await chooseType.press("End");
  await chooseType.press("Enter");
  await secondOptions.getByRole("button",{name:"Add option"}).click();
  const options = ["Values are unique","Values cannot be NULL","Values may repeat"];
  for (const [index, text] of options.entries())
    await secondOptions.getByRole("textbox",{name:"Option "+(index+1),exact:true}).fill(text);
  for (const number of [1,2]) await secondOptions.getByRole("checkbox",{name:new RegExp("option "+number,"i")}).press("Space");
  await teacher.getByRole("button",{name:"Publish quiz"}).click();
  const link = await teacher.getByRole("textbox",{name:"Share link"}).inputValue();
  await teacher.getByRole("link",{name:"View results"}).click();
  await teacher.getByText("No submissions yet.").waitFor();
  await assertFits(teacher);

  // Open the actual shared URL while logged out. Sign-in must return the student to this quiz.
  await student.goto(link);
  await signIn(student,"student@example.test");
  await student.getByRole("heading",{name:title}).waitFor();
  await student.getByText("The deadline has passed.",{exact:false}).waitFor();
  const primary = student.getByRole("radio",{name:"Primary key",exact:true});
  await primary.press("Space");
  for (const text of [options[0],options[2]]) await student.getByRole("checkbox",{name:text,exact:true}).press("Space");
  await student.reload();
  await primary.waitFor();
  assert.equal(await primary.isChecked(),true);
  assert.equal(await student.getByRole("checkbox",{name:options[2],exact:true}).isChecked(),true);
  await assertFits(student);
  const submit = student.getByRole("button",{name:"Submit answers",exact:true});
  await submit.press("Enter");
  const dialog = student.getByRole("dialog");
  await dialog.waitFor();
  await student.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await submit.press("Enter");
  await dialog.getByRole("button",{name:"Submit answers",exact:true}).press("Enter");
  await student.getByRole("heading",{name:"1 / 2"}).waitFor();
  await student.getByText("Late",{exact:true}).waitFor();
  const resultUrl = student.url();
  let explanationPosts = 0;
  student.on("request", req => { if (req.method()==="POST" && new URL(req.url()).pathname.endsWith("/explanation")) explanationPosts++; });
  await student.getByRole("button",{name:"Explain my mistake",exact:true}).press("Enter");
  const feedback = student.getByRole("region",{name:"Explanation"});
  await feedback.getByText("Sample explanation").waitFor();
  assert.match(await feedback.innerText(),/Values cannot be NULL/i);
  assert.match(await feedback.innerText(),/Values may repeat/i);
  await assertFits(student);
  const firstExplanation = await feedback.innerText();
  await student.reload();
  await feedback.waitFor();
  assert.equal(await feedback.innerText(),firstExplanation);
  assert.equal(explanationPosts,1);
  await student.getByRole("link",{name:"Back to my quizzes"}).click();
  await student.getByRole("textbox",{name:"Join with a quiz code"}).fill(new URL(link).pathname.split("/").at(-1));
  await student.getByRole("button",{name:"Join quiz"}).press("Enter");
  await student.waitForURL(resultUrl);
  await student.getByRole("heading",{name:"1 / 2"}).waitFor();

  await teacher.reload();
  const row = teacher.getByRole("row",{name:/Demo Student/});
  await row.getByRole("cell",{name:"1 / 2"}).waitFor();
  await row.getByRole("cell",{name:"Late"}).waitFor();
  assert.deepEqual(browserErrors,[]);
  console.log(`PASS: Chrome ${browser.version()}, desktop 1280×900 and mobile 390×844. Draft save/reopen, publish/share, keyboard selection, student sign-in from join link, draft recovery, confirmation, 1/2 late score, fixture feedback, cache reuse, rejoin and teacher results.`);
} catch (error) {
  for (const page of browser?.contexts().flatMap(context=>context.pages()) ?? []) {
    console.error("Browser state:", page.url(), (await page.locator("body").innerText()).slice(-1300));
  }
  throw error;
} finally {
  await browser?.close();
  if (launcher && launcher.exitCode===null && launcher.signalCode===null) {
    launcher.kill("SIGTERM");
    await launcherExit;
  }
  await rm(scratch,{recursive:true,force:true});
}
