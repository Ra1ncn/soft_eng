/** Real PostgreSQL/API verification. All records created by this run are private to this test and removed on exit. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import request from "supertest";
import { QuizDetailResponse, SubmitResponse } from "@quiz/shared";
import { app } from "../src/app.ts";
import { hashPassword } from "../src/auth/password.ts";
import { prisma } from "../src/lib/prisma.ts";

const runId = randomUUID();
const password = randomUUID();
const accounts = Array.from({ length: 22 }, (_, index) => ({
  id: `check-${runId}-${index}`, email: `check-${runId}-${index}@example.test`,
  name: `Verification user ${index}`, role: index < 2 ? "TEACHER" as const : "STUDENT" as const,
}));
const quizIds: string[] = [];
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
async function login(email: string) {
  const agent = request.agent(server);
  const bootstrap = await agent.get("/api/auth/session").expect(200);
  const session = await agent.post("/api/auth/login").set("X-CSRF-Token", bootstrap.body.csrfToken)
    .send({ email, password }).expect(200);
  return {
    get: (path: string) => agent.get(path),
    post: (path: string, body: object) => agent.post(path).set("X-CSRF-Token", session.body.csrfToken).send(body),
    put: (path: string, body: object) => agent.put(path).set("X-CSRF-Token", session.body.csrfToken).send(body),
  };
}
const content = {
  title: "Database verification",
  deadlineAt: new Date(Date.now()-60_000).toISOString(),
  questions: [
    { prompt:"Primary key?", type:"SINGLE_CHOICE", options:[{text:"Unique key",isCorrect:true}, {text:"Regular index",isCorrect:false}] },
    { prompt:"Primary key properties?", type:"MULTIPLE_SELECT", options:[
      {text:"Unique",isCorrect:true}, {text:"Non-null",isCorrect:true}, {text:"Duplicates allowed",isCorrect:false},
    ] },
  ],
};

try {
  const passwordHash = await hashPassword(password);
  await prisma.user.createMany({ data:accounts.map(account => ({...account,passwordHash})) });
  const clients = await Promise.all(accounts.map(account => login(account.email)));
  const [teacher, otherTeacher] = clients;
  const students = clients.slice(2);
  const [student, otherStudent] = students;

  // Exercise private draft visibility and the optimistic publish/edit boundary.
  const created = await teacher!.post("/api/quizzes",{title:"Draft",questions:[]}).expect(201);
  const id = created.body.id as string;
  quizIds.push(id);
  const teacherPath = `/api/teacher/quizzes/${id}`;
  const studentPath = `/api/quizzes/${id}`;
  await student!.get(studentPath).expect(404);
  await otherTeacher!.get(teacherPath).expect(404);
  const invalidPublish = await teacher!.post(teacherPath+"/publish",{revision:created.body.revision}).expect(400);
  assert.ok(invalidPublish.body.error.fields.deadlineAt);
  const edited = await teacher!.put(teacherPath,{...content,revision:created.body.revision}).expect(200);
  const race = await Promise.all([
    teacher!.put(teacherPath,{...content,title:"Revised title",revision:edited.body.revision}),
    teacher!.post(teacherPath+"/publish",{revision:edited.body.revision}),
  ]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const current = await teacher!.get(teacherPath).expect(200);
  const published = await teacher!.post(teacherPath+"/publish",{revision:current.body.revision}).expect(200);
  await teacher!.put(teacherPath,{...content,revision:published.body.revision}).expect(409);
  await student!.get(studentPath).expect(404);
  await student!.post("/api/quizzes/join",{code: published.body.accessCode.toLowerCase()}).expect(200);
  await student!.post("/api/quizzes/join",{code:published.body.accessCode}).expect(200);
  assert.equal(await prisma.quizParticipation.count({where:{quizId:id}}),1);
  const detail = await student!.get(studentPath).expect(200);
  assert.ok(!detail.text.includes("isCorrect"));
  const [single,multi] = QuizDetailResponse.parse(detail.body).questions;
  const invalid = {answers:[{questionId:single!.id,optionIds:[multi!.options[0]!.id]}]};
  await student!.post(studentPath+"/submissions",invalid).expect(400);
  assert.equal(await prisma.submission.count({where:{quizId:id}}),0);

  const selections = {answers:[
    {questionId:single!.id,optionIds:[single!.options[0]!.id]},
    {questionId:multi!.id,optionIds:[multi!.options[0]!.id,multi!.options[2]!.id]},
  ]};
  const concurrent = await Promise.all(Array.from({length:8},()=>student!.post(studentPath+"/submissions",selections)));
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,200,200,200,200,200,200,201]);
  const receipt = SubmitResponse.parse(concurrent[0]!.body);
  concurrent.forEach(r=>assert.deepEqual(r.body,receipt));
  await student!.post(studentPath+"/submissions",invalid).expect(400);
  await student!.post(studentPath+"/submissions",{answers:[]}).expect(200,receipt);
  const resultPath = `/api/submissions/${receipt.submissionId}/result`;
  const result = await student!.get(resultPath).expect(200);
  assert.equal(result.body.earnedPoints,1);
  assert.equal(result.body.possiblePoints,2);
  assert.equal(result.body.lateness,"LATE");
  assert.equal(result.body.submittedAt,receipt.submittedAt);
  assert.deepEqual(result.body.questions.map((q:{outcome:string})=>q.outcome),["CORRECT","INCORRECT"]);
  assert.deepEqual(result.body.questions.map((q:{explanationEligible:boolean})=>q.explanationEligible),[false,true]);
  const roster = await teacher!.get(teacherPath+"/results").expect(200);
  assert.equal(roster.body.submissions.length,1);
  assert.equal(roster.body.submissions[0].earnedPoints,1);
  assert.equal(roster.body.submissions[0].lateness,"LATE");
  await otherTeacher!.get(teacherPath+"/results").expect(404);
  await otherStudent!.get(resultPath).expect(404);
  const fresh = await login(accounts[2]!.email);
  await fresh.get(resultPath).expect(200,result.body);
  const recovered = await fresh.get(studentPath).expect(200);
  assert.equal(recovered.body.submissionId,receipt.submissionId);

  // Each of twenty separately authenticated students joins, reads, submits and retrieves one result.
  const loadDraft = await teacher!.post("/api/quizzes",{...content,title:"20-user verification"}).expect(201);
  const loadId = loadDraft.body.id as string;
  quizIds.push(loadId);
  const loadQuiz = await teacher!.post(`/api/teacher/quizzes/${loadId}/publish`,{revision:loadDraft.body.revision}).expect(200);
  const durations: number[] = [];
  async function timed<T>(call:()=>PromiseLike<T>):Promise<T> {
    const start = performance.now();
    const value = await call();
    durations.push(performance.now()-start);
    return value;
  }
  const loadStart = performance.now();
  await Promise.all(students.map(async client=>{
    await timed(()=>client.post("/api/quizzes/join",{code:loadQuiz.body.accessCode}).expect(200));
    await timed(()=>client.get(`/api/quizzes/${loadId}`).expect(200));
    const submitted = await timed(()=>client.post(`/api/quizzes/${loadId}/submissions`,{answers:[]}).expect(201));
    const res = await timed(()=>client.get(`/api/submissions/${submitted.body.submissionId}/result`).expect(200));
    assert.equal(res.body.earnedPoints,0);
    assert.ok(res.body.questions.every((q:{outcome:string})=>q.outcome==="UNANSWERED"));
  }));
  assert.equal(await prisma.submission.count({where:{quizId:loadId}}),20);
  assert.equal(durations.length,80);
  durations.sort((a,b)=>a-b);
  const p95 = durations[Math.ceil(0.95*durations.length)-1]!;
  console.log(`PASS: real sessions, draft/publish race, joined reads, ownership, atomic scoring, late status and 8 simultaneous submissions.`);
  console.log(`20 concurrent users × 4 API calls, 2 questions, 80 requests, 0 errors; p95 ${p95.toFixed(0)} ms; elapsed ${((performance.now()-loadStart)/1000).toFixed(2)} s. Node ${process.version}, ${process.platform}/${process.arch}.`);
  assert.ok(p95 <= 2000, "20-user provisional latency target is p95 <= 2 seconds");
} finally {
  try {
    await prisma.$transaction(async tx=>{
      await tx.submission.deleteMany({where:{quizId:{in:quizIds}}});
      await tx.quiz.deleteMany({where:{id:{in:quizIds}}});
      await tx.user.deleteMany({where:{id:{in:accounts.map(account=>account.id)}}});
    });
  } finally {
    await prisma.$disconnect();
    await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
  }
}
