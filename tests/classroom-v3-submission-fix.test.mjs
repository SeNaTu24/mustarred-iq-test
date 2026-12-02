import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadTsRouteWithMocks(relativePath, replacements, mocks) {
  const source = await readFile(resolve(projectRoot, relativePath), "utf8");
  let replaced = source;
  for (const [pattern, replacement] of replacements) {
    replaced = replaced.replace(pattern, replacement);
  }

  const { outputText, diagnostics = [] } = ts.transpileModule(replaced, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    reportDiagnostics: true,
  });

  assert.equal(
    diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error),
    false,
  );

  globalThis.__v3SubFixMocks = mocks;
  const cacheBustId = (globalThis.__v3SubFixCounter ?? 0) + 1;
  globalThis.__v3SubFixCounter = cacheBustId;
  return await import(
    `data:text/javascript;base64,${Buffer.from(`${outputText}\n// instance-${cacheBustId}`).toString("base64")}`
  );
}

function makeV3Questions() {
  return Array.from({ length: 10 }, (_, idx) => ({
    id: `CQ-${String(idx + 1).padStart(2, "0")}`,
    section: "Sequential MCQ",
    title: `Question ${idx + 1}`,
    prompt: `Prompt ${idx + 1}`,
    type: "multiple_choice",
    options: [
      { id: "A", label: "A" },
      { id: "B", label: "B" },
      { id: "C", label: "C" },
      { id: "D", label: "D" },
    ],
    maxScore: 1,
    answerKey: "A",
  }));
}

function makeV2Questions() {
  return Array.from({ length: 5 }, (_, idx) => ({
    id: `CQ-0${idx + 1}`,
    section: "Section A",
    title: `V2 Q${idx + 1}`,
    prompt: `V2 Prompt ${idx + 1}`,
    type: "multiple_choice",
    options: [
      { id: "A", label: "A" },
      { id: "B", label: "B" },
    ],
    maxScore: 2,
    answerKey: "A",
  }));
}

test("additive migration replaces all three pg_catalog.least expressions with unqualified LEAST", async () => {
  const fixSql = await readFile(
    resolve(
      projectRoot,
      "supabase",
      "migrations",
      "20261202095500_fix_classroom_v3_least_expression.sql",
    ),
    "utf8",
  );

  assert.doesNotMatch(fixSql, /pg_catalog\.least/i);

  const leastMatches = fixSql.match(/LEAST\(v_now,\s*v_participant\.expires_at\)/g) ?? [];
  assert.equal(leastMatches.length, 3);

  assert.match(fixSql, /create or replace function public\.sync_classroom_question_state\(/);
  assert.match(fixSql, /create or replace function public\.advance_classroom_question\(/);
  assert.match(fixSql, /security definer/);
  assert.match(fixSql, /set search_path = ''/);
  assert.match(fixSql, /for update;/);
  assert.match(
    fixSql,
    /revoke all on function public\.sync_classroom_question_state\(uuid, text, integer, integer\) from public, anon, authenticated;/,
  );
  assert.match(
    fixSql,
    /revoke all on function public\.advance_classroom_question\(uuid, text, integer, integer, integer\) from public, anon, authenticated;/,
  );
  assert.match(
    fixSql,
    /grant execute on function public\.sync_classroom_question_state\(uuid, text, integer, integer\) to service_role;/,
  );
  assert.match(
    fixSql,
    /grant execute on function public\.advance_classroom_question\(uuid, text, integer, integer, integer\) to service_role;/,
  );
});

test("normal submission after Question 10 via POST /advance returns submitted terminal state", async () => {
  const v3Questions = makeV3Questions();
  const questionOrder = v3Questions.map((q) => q.id);
  let advanceParams = null;

  const { POST } = await loadTsRouteWithMocks(
    "app/api/classroom/session/[participantId]/advance/route.ts",
    [
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/app\/api\/classroom\/auth";/,
        `const { authenticateClassroomRequest, CLASSROOM_SECURITY_HEADERS } = globalThis.__v3SubFixMocks.auth;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
        `const { getClassroomAssessmentByKey, orderQuestionsByPersistedOrder, sanitizePublicQuestion } = globalThis.__v3SubFixMocks.questions;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
        `const { advanceClassroomQuestion, ClassroomError, getClassroomSubmissionByParticipantId } = globalThis.__v3SubFixMocks.server;`,
      ],
    ],
    {
      auth: {
        CLASSROOM_SECURITY_HEADERS: { "Cache-Control": "no-store" },
        authenticateClassroomRequest: async (participantId) => ({
          session: {
            participant: {
              id: participantId,
              assessment_key: "mustarred-classroom-mcq-v3",
              status: "in_progress",
            },
            tokenHash: "a".repeat(64),
          },
        }),
      },
      questions: {
        getClassroomAssessmentByKey: () => ({
          key: "mustarred-classroom-mcq-v3",
          navigationMode: "sequential_irreversible",
          questionDurationSeconds: 20,
          questions: v3Questions,
        }),
        orderQuestionsByPersistedOrder: (qs, order) =>
          order.map((id) => qs.find((q) => q.id === id)).filter(Boolean),
        sanitizePublicQuestion: (q) => ({ id: q.id, prompt: q.prompt, options: q.options }),
      },
      server: {
        ClassroomError: class extends Error {},
        advanceClassroomQuestion: async (params) => {
          advanceParams = params;
          return {
            status: "submitted",
            current_question_index: 10,
            question_started_at: "2026-12-02T09:03:00.000Z",
            question_expires_at: "2026-12-02T09:03:20.000Z",
            submitted_at: "2026-12-02T09:03:12.000Z",
            question_order: questionOrder,
          };
        },
        getClassroomSubmissionByParticipantId: async () => ({
          answers: { "CQ-10": "A" },
        }),
      },
    },
  );

  const res = await POST(
    new Request("http://localhost/api/classroom/session/p1/advance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedIndex: 9 }),
    }),
    { params: Promise.resolve({ participantId: "p1" }) },
  );

  assert.equal(res.status, 200);
  assert.equal(advanceParams.expectedIndex, 9);
  assert.equal(advanceParams.totalQuestions, 10);
  const body = await res.json();
  assert.equal(body.status, "submitted");
  assert.equal(body.isSubmitted, true);
  assert.equal(body.submittedAt, "2026-12-02T09:03:12.000Z");
  assert.deepEqual(body.questions, []);
});

test("automatic submission when Question 10 expires clamps submittedAt to outer 5-minute deadline", async () => {
  const v3Questions = makeV3Questions();
  const questionOrder = v3Questions.map((q) => q.id);
  const outerExpiresAt = "2026-12-02T09:05:00.000Z";

  const { POST } = await loadTsRouteWithMocks(
    "app/api/classroom/session/[participantId]/advance/route.ts",
    [
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/app\/api\/classroom\/auth";/,
        `const { authenticateClassroomRequest, CLASSROOM_SECURITY_HEADERS } = globalThis.__v3SubFixMocks.auth;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
        `const { getClassroomAssessmentByKey, orderQuestionsByPersistedOrder, sanitizePublicQuestion } = globalThis.__v3SubFixMocks.questions;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
        `const { advanceClassroomQuestion, ClassroomError, getClassroomSubmissionByParticipantId } = globalThis.__v3SubFixMocks.server;`,
      ],
    ],
    {
      auth: {
        CLASSROOM_SECURITY_HEADERS: { "Cache-Control": "no-store" },
        authenticateClassroomRequest: async (participantId) => ({
          session: {
            participant: {
              id: participantId,
              assessment_key: "mustarred-classroom-mcq-v3",
              status: "in_progress",
              expires_at: outerExpiresAt,
            },
            tokenHash: "b".repeat(64),
          },
        }),
      },
      questions: {
        getClassroomAssessmentByKey: () => ({
          key: "mustarred-classroom-mcq-v3",
          navigationMode: "sequential_irreversible",
          questionDurationSeconds: 20,
          questions: v3Questions,
        }),
        orderQuestionsByPersistedOrder: (qs, order) =>
          order.map((id) => qs.find((q) => q.id === id)).filter(Boolean),
        sanitizePublicQuestion: (q) => ({ id: q.id, prompt: q.prompt, options: q.options }),
      },
      server: {
        ClassroomError: class extends Error {},
        advanceClassroomQuestion: async () => ({
          status: "submitted",
          current_question_index: 10,
          question_started_at: "2026-12-02T09:04:45.000Z",
          question_expires_at: "2026-12-02T09:05:05.000Z",
          submitted_at: outerExpiresAt,
          question_order: questionOrder,
        }),
        getClassroomSubmissionByParticipantId: async () => ({ answers: {} }),
      },
    },
  );

  const res = await POST(
    new Request("http://localhost/api/classroom/session/p1/advance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedIndex: 9 }),
    }),
    { params: Promise.resolve({ participantId: "p1" }) },
  );

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "submitted");
  assert.equal(body.isSubmitted, true);
  assert.equal(body.submittedAt, outerExpiresAt);
});

test("synchronisation after final question deadline via GET /session returns submitted state", async () => {
  const v3Questions = makeV3Questions();
  const questionOrder = v3Questions.map((q) => q.id);
  let syncCalls = 0;

  const { GET } = await loadTsRouteWithMocks(
    "app/api/classroom/session/[participantId]/route.ts",
    [
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/app\/api\/classroom\/auth";/,
        `const { authenticateClassroomRequest, CLASSROOM_SECURITY_HEADERS } = globalThis.__v3SubFixMocks.auth;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
        `const { expireClassroomSession, getClassroomSubmissionByParticipantId, syncClassroomQuestionState } = globalThis.__v3SubFixMocks.server;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
        `const { getClassroomAssessmentByKey, getPublicClassroomQuestions, orderQuestionsByPersistedOrder, sanitizePublicQuestion } = globalThis.__v3SubFixMocks.questions;`,
      ],
    ],
    {
      auth: {
        CLASSROOM_SECURITY_HEADERS: { "Cache-Control": "no-store" },
        authenticateClassroomRequest: async (participantId) => ({
          session: {
            participant: {
              id: participantId,
              full_name: "Ada Lovelace",
              assessment_key: "mustarred-classroom-mcq-v3",
              status: "in_progress",
              started_at: "2026-12-02T09:00:00.000Z",
              expires_at: "2026-12-02T09:05:00.000Z",
              submitted_at: null,
            },
            tokenHash: "c".repeat(64),
          },
        }),
      },
      questions: {
        getClassroomAssessmentByKey: () => ({
          key: "mustarred-classroom-mcq-v3",
          title: "Mustarred Classroom Timed Assessment",
          durationMinutes: 5,
          navigationMode: "sequential_irreversible",
          questionDurationSeconds: 20,
          questions: v3Questions,
        }),
        getPublicClassroomQuestions: () => [],
        orderQuestionsByPersistedOrder: (qs, order) =>
          order.map((id) => qs.find((q) => q.id === id)).filter(Boolean),
        sanitizePublicQuestion: (q) => ({ id: q.id, prompt: q.prompt, options: q.options }),
      },
      server: {
        expireClassroomSession: async () => {
          throw new Error("Should not call v1/v2 expireClassroomSession for v3");
        },
        syncClassroomQuestionState: async () => {
          syncCalls += 1;
          return {
            status: "submitted",
            current_question_index: 10,
            question_started_at: "2026-12-02T09:03:00.000Z",
            question_expires_at: "2026-12-02T09:03:20.000Z",
            submitted_at: "2026-12-02T09:03:20.000Z",
            question_order: questionOrder,
          };
        },
        getClassroomSubmissionByParticipantId: async () => ({
          answers: { "CQ-01": "A", "CQ-02": "B" },
        }),
      },
    },
  );

  const res = await GET(
    new Request("http://localhost/api/classroom/session/p1"),
    { params: Promise.resolve({ participantId: "p1" }) },
  );

  assert.equal(res.status, 200);
  assert.equal(syncCalls, 1);
  const body = await res.json();
  assert.equal(body.participant.status, "submitted");
  assert.equal(body.isSubmitted, true);
  assert.equal(body.answeredCount, 2);
  assert.deepEqual(body.questions, []);
});

test("v2 free-navigation compatibility is preserved in GET /session", async () => {
  const v2Questions = makeV2Questions();
  let syncCalls = 0;

  const { GET } = await loadTsRouteWithMocks(
    "app/api/classroom/session/[participantId]/route.ts",
    [
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/app\/api\/classroom\/auth";/,
        `const { authenticateClassroomRequest, CLASSROOM_SECURITY_HEADERS } = globalThis.__v3SubFixMocks.auth;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
        `const { expireClassroomSession, getClassroomSubmissionByParticipantId, syncClassroomQuestionState } = globalThis.__v3SubFixMocks.server;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
        `const { getClassroomAssessmentByKey, getPublicClassroomQuestions, orderQuestionsByPersistedOrder, sanitizePublicQuestion } = globalThis.__v3SubFixMocks.questions;`,
      ],
    ],
    {
      auth: {
        CLASSROOM_SECURITY_HEADERS: { "Cache-Control": "no-store" },
        authenticateClassroomRequest: async (participantId) => ({
          session: {
            participant: {
              id: participantId,
              full_name: "Grace Hopper",
              assessment_key: "mustarred-classroom-demo-v2",
              status: "in_progress",
              started_at: "2026-12-02T09:00:00.000Z",
              expires_at: "2099-12-02T09:20:00.000Z",
              submitted_at: null,
            },
            tokenHash: "d".repeat(64),
          },
        }),
      },
      questions: {
        getClassroomAssessmentByKey: () => ({
          key: "mustarred-classroom-demo-v2",
          title: "Mustarred Classroom Professional Assessment",
          durationMinutes: 20,
          navigationMode: "free",
          questions: v2Questions,
        }),
        getPublicClassroomQuestions: (qs) => qs.map((q) => ({ id: q.id, prompt: q.prompt })),
        orderQuestionsByPersistedOrder: (qs) => qs,
        sanitizePublicQuestion: (q) => q,
      },
      server: {
        expireClassroomSession: async () => ({ status: "expired" }),
        syncClassroomQuestionState: async () => {
          syncCalls += 1;
          return {};
        },
        getClassroomSubmissionByParticipantId: async () => ({
          answers: { "CQ-01": "A" },
        }),
      },
    },
  );

  const res = await GET(
    new Request("http://localhost/api/classroom/session/p2"),
    { params: Promise.resolve({ participantId: "p2" }) },
  );

  assert.equal(res.status, 200);
  assert.equal(syncCalls, 0);
  const body = await res.json();
  assert.equal(body.navigationMode, "free");
  assert.equal(body.questions.length, 5);
  assert.equal(body.isSubmitted, false);
});
