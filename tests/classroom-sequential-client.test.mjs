import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadSequentialClientModule() {
  const sourcePath = resolve(projectRoot, "lib", "classroom", "sequential-client.ts");
  const source = await readFile(sourcePath, "utf8");
  const { outputText, diagnostics = [] } = ts.transpileModule(source, {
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

  return await import(
    `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
  );
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeQuestion(index, id = `CQ-0${index + 1}`) {
  return {
    id,
    section: "Sequential MCQ",
    title: `Question ${index + 1}`,
    prompt: `Prompt for ${id}`,
    type: "multiple_choice",
    options: [
      { id: "A", label: "Option A" },
      { id: "B", label: "Option B" },
      { id: "C", label: "Option C" },
      { id: "D", label: "Option D" },
    ],
    maxScore: 1,
  };
}

function makeSessionPayload({
  index = 0,
  questionId = `CQ-0${index + 1}`,
  serverNow = "2026-12-01T12:00:00.000Z",
  questionStartedAt = "2026-12-01T12:00:00.000Z",
  questionExpiresAt = "2026-12-01T12:00:20.000Z",
  savedOption = undefined,
  status = "in_progress",
  isSubmitted = false,
  isExpired = false,
} = {}) {
  return {
    participant: {
      id: "11111111-1111-4111-8111-111111111111",
      fullName: "Ada Lovelace",
      status,
      assessmentKey: "mustarred-classroom-mcq-v3",
      startedAt: "2026-12-01T12:00:00.000Z",
      expiresAt: "2026-12-01T12:05:00.000Z",
      submittedAt: isSubmitted ? "2026-12-01T12:03:20.000Z" : null,
    },
    assessmentTitle: "Mustarred Classroom Sequential MCQ",
    durationMinutes: 5,
    navigationMode: "sequential_irreversible",
    questionDurationSeconds: 20,
    currentQuestionIndex: index,
    totalQuestions: 10,
    answeredCount: savedOption ? 1 : 0,
    questionStartedAt,
    questionExpiresAt,
    serverNow,
    questions: isSubmitted || isExpired ? [] : [makeQuestion(index, questionId)],
    answers: savedOption ? { [questionId]: savedOption } : {},
    isSubmitted,
    isExpired,
  };
}

test("1. Countdown derives accurately from serverNow and questionExpiresAt regardless of skewed local clock", async () => {
  const { computeServerOffsetMs, computeRemainingSeconds } =
    await loadSequentialClientModule();

  // Server time is 12:00:05.000Z, question expires at 12:00:20.000Z (15s left).
  // Suppose the browser clock is skewed +120 seconds ahead (12:02:05.000Z).
  const serverNow = "2026-12-01T12:00:05.000Z";
  const expiresAt = "2026-12-01T12:00:20.000Z";
  const skewedLocalNowMs = Date.parse("2026-12-01T12:02:05.000Z");

  const offsetMs = computeServerOffsetMs(serverNow, skewedLocalNowMs);
  assert.equal(offsetMs, -120_000);

  const remaining = computeRemainingSeconds(expiresAt, offsetMs, 20, skewedLocalNowMs);
  assert.equal(remaining, 15);

  const remainingAfter15s = computeRemainingSeconds(
    expiresAt,
    offsetMs,
    20,
    skewedLocalNowMs + 15_000,
  );
  assert.equal(remainingAfter15s, 0);
});

test("2. Immediate answer saving persists selection and ignores stale out-of-order responses", async () => {
  const { buildSequentialStateFromPayload, createSequentialAssessmentController } =
    await loadSequentialClientModule();

  const firstSave = deferred();
  const secondSave = deferred();
  const calls = [];
  let callCount = 0;

  const localNowMs = Date.parse("2026-12-01T12:00:02.000Z");
  const initial = buildSequentialStateFromPayload(
    makeSessionPayload({ index: 0, serverNow: "2026-12-01T12:00:02.000Z" }),
    undefined,
    localNowMs,
  );

  let latestState = initial;
  const controller = createSequentialAssessmentController(
    {
      fetchSession: async () => ({ ok: true, status: 200, data: makeSessionPayload() }),
      saveQuestionAnswer: async (payload) => {
        calls.push(payload);
        callCount += 1;
        return callCount === 1 ? firstSave.promise : secondSave.promise;
      },
      advanceQuestion: async () => ({ ok: true, status: 200, data: null }),
    },
    initial,
    (next) => {
      latestState = next;
    },
    () => localNowMs,
  );

  const p1 = controller.selectOption("A");
  assert.equal(latestState.selectedOptionId, "A");
  assert.equal(latestState.saveStatus, "saving");

  const p2 = controller.selectOption("B");
  assert.equal(latestState.selectedOptionId, "B");
  assert.equal(latestState.saveStatus, "saving");

  // Second save resolves first, then stale first save fails — stale failure must NOT overwrite "saved" for B.
  secondSave.resolve({ ok: true, status: 200, data: { success: true } });
  await p2;
  assert.equal(latestState.saveStatus, "saved");
  assert.equal(latestState.savedOptionId, "B");

  firstSave.resolve({ ok: false, status: 500, data: { error: "late error" } });
  await p1;
  assert.equal(latestState.saveStatus, "saved");
  assert.equal(latestState.selectedOptionId, "B");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { expectedIndex: 0, questionId: "CQ-01", answer: "A" });
  assert.deepEqual(calls[1], { expectedIndex: 0, questionId: "CQ-01", answer: "B" });
});

test("3. Refresh restores persisted question index, active question, and saved answer", async () => {
  const { buildSequentialStateFromPayload } = await loadSequentialClientModule();

  const payload = makeSessionPayload({
    index: 4,
    questionId: "CQ-09",
    savedOption: "C",
    serverNow: "2026-12-01T12:01:25.000Z",
    questionStartedAt: "2026-12-01T12:01:20.000Z",
    questionExpiresAt: "2026-12-01T12:01:40.000Z",
  });

  const restored = buildSequentialStateFromPayload(
    payload,
    undefined,
    Date.parse("2026-12-01T12:01:25.000Z"),
  );

  assert.equal(restored.currentQuestionIndex, 4);
  assert.equal(restored.activeQuestion?.id, "CQ-09");
  assert.equal(restored.selectedOptionId, "C");
  assert.equal(restored.savedOptionId, "C");
  assert.equal(restored.saveStatus, "saved");
  assert.equal(restored.isSubmitted, false);
});

test("4 & 5. Expiry blocks late answer selection and prevents duplicate advance requests", async () => {
  const { buildSequentialStateFromPayload, createSequentialAssessmentController } =
    await loadSequentialClientModule();

  const advanceDeferred = deferred();
  const advanceCalls = [];
  let nowMs = Date.parse("2026-12-01T12:00:20.000Z"); // exactly at expiry

  const initial = buildSequentialStateFromPayload(
    makeSessionPayload({
      index: 0,
      serverNow: "2026-12-01T12:00:20.000Z",
      questionExpiresAt: "2026-12-01T12:00:20.000Z",
    }),
    undefined,
    nowMs,
  );

  let latestState = initial;
  const controller = createSequentialAssessmentController(
    {
      fetchSession: async () => ({ ok: true, status: 200, data: makeSessionPayload() }),
      saveQuestionAnswer: async () => {
        throw new Error("Should not save after expiry");
      },
      advanceQuestion: async (payload) => {
        advanceCalls.push(payload);
        return advanceDeferred.promise;
      },
    },
    initial,
    (next) => {
      latestState = next;
    },
    () => nowMs,
  );

  // Late answer selection at 0s remaining must be rejected client-side
  const selectRes = await controller.selectOption("A");
  assert.equal(selectRes.ok, false);

  // Concurrent advance calls for index 0 must only fire once
  const a1 = controller.advance();
  const a2 = controller.advance();
  assert.equal(advanceCalls.length, 1);
  assert.deepEqual(advanceCalls[0], { expectedIndex: 0 });
  assert.equal(latestState.isAdvancing, true);

  advanceDeferred.resolve({
    ok: true,
    status: 200,
    data: {
      status: "in_progress",
      currentQuestionIndex: 1,
      totalQuestions: 10,
      answeredCount: 0,
      questionDurationSeconds: 20,
      questionStartedAt: "2026-12-01T12:00:20.000Z",
      questionExpiresAt: "2026-12-01T12:00:40.000Z",
      submittedAt: null,
      serverNow: "2026-12-01T12:00:20.000Z",
      isSubmitted: false,
      isExpired: false,
      questions: [makeQuestion(1, "CQ-02")],
      answers: {},
    },
  });

  await Promise.all([a1, a2]);
  assert.equal(latestState.isAdvancing, false);
  assert.equal(latestState.currentQuestionIndex, 1);
  assert.equal(latestState.activeQuestion?.id, "CQ-02");
});

test("6 & 9. Sequential UI has no backward navigation and v1/v2 free-navigation path remains intact", async () => {
  const sequentialSource = await readFile(
    resolve(projectRoot, "app", "classroom", "[participantId]", "sequential-classroom-assessment.tsx"),
    "utf8",
  );
  const assessmentClientSource = await readFile(
    resolve(projectRoot, "app", "classroom", "[participantId]", "classroom-assessment-client.tsx"),
    "utf8",
  );

  // No Back/Previous navigation in sequential component
  assert.doesNotMatch(sequentialSource, /\bPrevious\b/);
  assert.doesNotMatch(sequentialSource, /\bGo Back\b/);

  // Conditional routing preserves v1/v2 free-navigation path
  assert.match(
    assessmentClientSource,
    /sessionData\.navigationMode === "sequential_irreversible"/,
  );
  assert.match(assessmentClientSource, /\/api\/classroom\/session\/.*\/answers/);
  assert.match(assessmentClientSource, /\/api\/classroom\/session\/.*\/submit/);
});

test("7. Final-question advance transitions cleanly to submitted state and clears active question", async () => {
  const { buildSequentialStateFromPayload, createSequentialAssessmentController } =
    await loadSequentialClientModule();

  const nowMs = Date.parse("2026-12-01T12:03:10.000Z");
  const initial = buildSequentialStateFromPayload(
    makeSessionPayload({
      index: 9,
      questionId: "CQ-10",
      savedOption: "D",
      serverNow: "2026-12-01T12:03:10.000Z",
      questionStartedAt: "2026-12-01T12:03:00.000Z",
      questionExpiresAt: "2026-12-01T12:03:20.000Z",
    }),
    undefined,
    nowMs,
  );

  let latestState = initial;
  const controller = createSequentialAssessmentController(
    {
      fetchSession: async () => ({ ok: true, status: 200, data: null }),
      saveQuestionAnswer: async () => ({ ok: true, status: 200, data: { success: true } }),
      advanceQuestion: async () => ({
        ok: true,
        status: 200,
        data: {
          status: "submitted",
          currentQuestionIndex: 9,
          totalQuestions: 10,
          answeredCount: 10,
          questionDurationSeconds: 20,
          questionStartedAt: "2026-12-01T12:03:00.000Z",
          questionExpiresAt: "2026-12-01T12:03:20.000Z",
          submittedAt: "2026-12-01T12:03:10.000Z",
          serverNow: "2026-12-01T12:03:10.000Z",
          isSubmitted: true,
          isExpired: false,
          questions: [],
          answers: {},
        },
      }),
    },
    initial,
    (next) => {
      latestState = next;
    },
    () => nowMs,
  );

  const res = await controller.advance();
  assert.equal(res.ok, true);
  assert.equal(latestState.isSubmitted, true);
  assert.equal(latestState.activeQuestion, null);
  assert.equal(latestState.selectedOptionId, null);
  assert.equal(latestState.submittedAt, "2026-12-01T12:03:10.000Z");
});

test("8. 410 and 409 responses from save or advance synchronize the session via GET session", async () => {
  const { buildSequentialStateFromPayload, createSequentialAssessmentController } =
    await loadSequentialClientModule();

  let syncCount = 0;
  const nowMs = Date.parse("2026-12-01T12:00:19.000Z");
  const initial = buildSequentialStateFromPayload(
    makeSessionPayload({
      index: 0,
      serverNow: "2026-12-01T12:00:19.000Z",
      questionExpiresAt: "2026-12-01T12:00:20.000Z",
    }),
    undefined,
    nowMs,
  );

  let latestState = initial;
  const controller = createSequentialAssessmentController(
    {
      fetchSession: async () => {
        syncCount += 1;
        return {
          ok: true,
          status: 200,
          data: makeSessionPayload({
            index: syncCount === 1 ? 1 : 2,
            questionId: syncCount === 1 ? "CQ-02" : "CQ-03",
            serverNow: "2026-12-01T12:00:21.000Z",
            questionStartedAt: "2026-12-01T12:00:20.000Z",
            questionExpiresAt: "2026-12-01T12:00:40.000Z",
          }),
        };
      },
      saveQuestionAnswer: async () => ({
        ok: false,
        status: 410,
        data: { error: "Question expired" },
      }),
      advanceQuestion: async () => ({
        ok: false,
        status: 409,
        data: { error: "Index already advanced" },
      }),
    },
    initial,
    (next) => {
      latestState = next;
    },
    () => nowMs,
  );

  // 410 on saveQuestionAnswer -> syncs to index 1
  const saveRes = await controller.selectOption("A");
  assert.equal(saveRes.ok, false);
  assert.equal(syncCount, 1);
  assert.equal(latestState.currentQuestionIndex, 1);
  assert.equal(latestState.activeQuestion?.id, "CQ-02");

  // 409 on advanceQuestion -> syncs to index 2
  const advRes = await controller.advance();
  assert.equal(advRes.ok, true);
  assert.equal(syncCount, 2);
  assert.equal(latestState.currentQuestionIndex, 2);
  assert.equal(latestState.activeQuestion?.id, "CQ-03");
});
