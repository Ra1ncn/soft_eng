BEGIN;

CREATE TYPE "QuizState" AS ENUM ('DRAFT', 'PUBLISHED', 'LEGACY_CLOSED');
CREATE TYPE "AnswerOutcome" AS ENUM ('CORRECT', 'INCORRECT', 'UNANSWERED');
CREATE TYPE "GradeStatus" AS ENUM ('GRADED', 'HISTORICAL_UNAVAILABLE');
CREATE TYPE "Lateness" AS ENUM ('ON_TIME', 'LATE', 'UNKNOWN_HISTORICAL');

ALTER TABLE "User" ADD COLUMN "passwordHash" TEXT;
ALTER TABLE "Quiz"
  ADD COLUMN "state" "QuizState" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "deadlineAt" TIMESTAMP(3),
  ADD COLUMN "publishedAt" TIMESTAMP(3),
  ADD COLUMN "accessCode" TEXT;
CREATE UNIQUE INDEX "Quiz_accessCode_key" ON "Quiz" ("accessCode");

ALTER TABLE "Submission"
  ADD COLUMN "deadlineAt" TIMESTAMP(3),
  ADD COLUMN "lateness" "Lateness" NOT NULL DEFAULT 'UNKNOWN_HISTORICAL',
  ADD COLUMN "gradeStatus" "GradeStatus" NOT NULL DEFAULT 'HISTORICAL_UNAVAILABLE',
  ADD COLUMN "earnedPoints" INTEGER,
  ADD COLUMN "possiblePoints" INTEGER,
  ADD COLUMN "gradingVersion" TEXT;
ALTER TABLE "SubmissionAnswer"
  ADD COLUMN "outcome" "AnswerOutcome",
  ADD COLUMN "earnedPoints" INTEGER,
  ADD COLUMN "possiblePoints" INTEGER;

CREATE TABLE "Session" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "csrfToken" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "Session_expiresAt_idx" ON "Session" ("expiresAt");

CREATE TABLE "QuizParticipation" (
  "studentId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "quizId" TEXT NOT NULL REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("studentId", "quizId")
);

CREATE TABLE "AiExplanation" (
  "id" TEXT PRIMARY KEY,
  "submissionAnswerId" TEXT NOT NULL REFERENCES "SubmissionAnswer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "generationVersion" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "attempt" INTEGER NOT NULL,
  "attemptId" TEXT NOT NULL,
  "leaseExpiresAt" TIMESTAMP(3),
  "content" JSONB,
  "failureReason" TEXT,
  "generatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "AiExplanation_attemptId_key" ON "AiExplanation" ("attemptId");
CREATE UNIQUE INDEX "AiExplanation_submissionAnswerId_generationVersion_key" ON "AiExplanation" ("submissionAnswerId","generationVersion");

CREATE TABLE "AiUsage" (
  "id" TEXT PRIMARY KEY,
  "explanationId" TEXT NOT NULL REFERENCES "AiExplanation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "studentId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "promptVersion" TEXT NOT NULL,
  "schemaVersion" TEXT NOT NULL,
  "reservedTokens" INTEGER NOT NULL,
  "chargedTokens" INTEGER NOT NULL,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "outcome" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3)
);
CREATE INDEX "AiUsage_studentId_source_startedAt_idx" ON "AiUsage" ("studentId","source","startedAt");
CREATE INDEX "AiUsage_source_startedAt_idx" ON "AiUsage" ("source","startedAt");

UPDATE "Quiz" q SET "state" = 'LEGACY_CLOSED' WHERE EXISTS (
  SELECT 1 FROM "Submission" s WHERE s."quizId" = q.id
);
INSERT INTO "QuizParticipation" ("studentId","quizId","joinedAt")
SELECT "studentId", "quizId", "submittedAt" FROM "Submission";

-- The midterm recorded a row for every question. Grade a historical submission
-- only when its complete question, key and selection data can be reconciled.
CREATE TEMP TABLE legacy_answers ON COMMIT DROP AS
SELECT s.id AS submission_id, a.id AS answer_id, q.id AS question_id,
       q.type AS question_type,
       ARRAY(SELECT o.id FROM "Option" o WHERE o."questionId"=q.id ORDER BY o.id) AS options,
       ARRAY(SELECT o.id FROM "Option" o WHERE o."questionId"=q.id AND o."isCorrect" ORDER BY o.id) AS key,
       ARRAY(SELECT j."A" FROM "_OptionToSubmissionAnswer" j WHERE j."B"=a.id ORDER BY j."A") AS picked
FROM "Submission" s JOIN "Question" q ON q."quizId"=s."quizId"
LEFT JOIN "SubmissionAnswer" a ON a."submissionId"=s.id AND a."questionId"=q.id;

CREATE TEMP TABLE legacy_grades ON COMMIT DROP AS
SELECT submission_id, count(*)::int AS possible, count(*) FILTER (WHERE key=picked)::int AS earned
FROM legacy_answers l GROUP BY submission_id
HAVING count(*) = (SELECT count(*) FROM "SubmissionAnswer" a WHERE a."submissionId"=l.submission_id)
   AND bool_and(answer_id IS NOT NULL AND cardinality(options)>=2 AND cardinality(key)>0
                AND picked <@ options
                AND (question_type='MULTIPLE_SELECT' OR (cardinality(key)=1 AND cardinality(picked)<=1)));

UPDATE "SubmissionAnswer" a SET
  outcome=(CASE WHEN cardinality(l.picked)=0 THEN 'UNANSWERED' WHEN l.picked=l.key THEN 'CORRECT' ELSE 'INCORRECT' END)::"AnswerOutcome",
  "earnedPoints"=(l.picked=l.key)::int, "possiblePoints"=1
FROM legacy_answers l JOIN legacy_grades g ON g.submission_id=l.submission_id WHERE a.id=l.answer_id;

UPDATE "Submission" s SET "gradeStatus"='GRADED', "gradingVersion"='midterm-key-exact-v1',
  "earnedPoints"=g.earned, "possiblePoints"=g.possible
FROM legacy_grades g WHERE g.submission_id=s.id;

COMMIT;
