import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadTsModule(relativePath, replacements, globalKey, mocks) {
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

  if (globalKey) {
    globalThis[globalKey] = mocks;
  }
  const cacheBust = (globalThis.__deleteTestCounter ?? 0) + 1;
  globalThis.__deleteTestCounter = cacheBust;
  return await import(
    `data:text/javascript;base64,${Buffer.from(`${outputText}\n// instance-${cacheBust}`).toString("base64")}`
  );
}

class MockClassroomError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function makeRouteMocks(overrides = {}) {
  return {
    assessmentServer: {
      authenticateRecruiter: async () => ({ user: { id: "recruiter-1" }, error: null }),
      ...overrides.assessmentServer,
    },
    classroomServer: {
      ClassroomError: MockClassroomError,
      deleteClassroomParticipant: async ({ participantId, confirmEmail }) => ({
        id: participantId,
        assessment_key: "mustarred-classroom-mcq-v3",
        full_name: "Test Participant",
        email: confirmEmail.trim().toLowerCase(),
        previous_status: "submitted",
      }),
      getClassroomParticipantById: async () => null,
      getClassroomSubmissionByParticipantId: async () => null,
      ...overrides.classroomServer,
    },
    questions: {
      getClassroomAssessmentByKey: () => null,
      orderQuestionsByPersistedOrder: (qs) => qs,
    },
    session: {
      isValidParticipantId: (id) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
    },
  };
}

function loadDeleteRoute(mocks) {
  return loadTsModule(
    "app/api/recruiter/classroom/participants/[participantId]/route.ts",
    [
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/assessment\/server";/,
        `const { authenticateRecruiter } = globalThis.__deleteRouteMocks.assessmentServer;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
        `const { ClassroomError, deleteClassroomParticipant, getClassroomParticipantById, getClassroomSubmissionByParticipantId } = globalThis.__deleteRouteMocks.classroomServer;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
        `const { getClassroomAssessmentByKey, orderQuestionsByPersistedOrder } = globalThis.__deleteRouteMocks.questions;`,
      ],
      [
        /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/session";/,
        `const { isValidParticipantId } = globalThis.__deleteRouteMocks.session;`,
      ],
    ],
    "__deleteRouteMocks",
    mocks,
  );
}

test("DELETE /api/recruiter/classroom/participants/[participantId] supports all six participant statuses", async () => {
  const statuses = ["assigned", "in_progress", "submitted", "expired", "marked", "revoked"];
  const participantId = "11111111-1111-4111-8111-111111111111";

  for (const status of statuses) {
    let calledWith = null;
    const { DELETE } = await loadDeleteRoute(
      makeRouteMocks({
        classroomServer: {
          deleteClassroomParticipant: async (params) => {
            calledWith = params;
            return {
              id: params.participantId,
              assessment_key: "mustarred-classroom-mcq-v3",
              full_name: "Ada Lovelace",
              email: "ada@example.com",
              previous_status: status,
            };
          },
        },
      }),
    );

    const res = await DELETE(
      new Request(`http://localhost/api/recruiter/classroom/participants/${participantId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "  ADA@example.com " }),
      }),
      { params: Promise.resolve({ participantId }) },
    );

    assert.equal(res.status, 200);
    assert.deepEqual(calledWith, {
      participantId,
      confirmEmail: "ADA@example.com",
    });
    const body = await res.json();
    assert.equal(body.deletedParticipant.previousStatus, status);
  }
});

test("DELETE rejects missing or incorrect confirmation email with HTTP 400", async () => {
  const participantId = "11111111-1111-4111-8111-111111111111";
  let deleteCalls = 0;

  const { DELETE } = await loadDeleteRoute(
    makeRouteMocks({
      classroomServer: {
        deleteClassroomParticipant: async () => {
          deleteCalls += 1;
          throw new MockClassroomError(
            "Confirmation email does not match participant email",
            "22023",
            400,
          );
        },
      },
    }),
  );

  // Missing confirmEmail in payload -> rejected before RPC
  const missingRes = await DELETE(
    new Request(`http://localhost/api/recruiter/classroom/participants/${participantId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "   " }),
    }),
    { params: Promise.resolve({ participantId }) },
  );
  assert.equal(missingRes.status, 400);
  assert.equal(deleteCalls, 0);

  // Mismatched confirmEmail -> RPC rejects with 22023 -> HTTP 400
  const mismatchRes = await DELETE(
    new Request(`http://localhost/api/recruiter/classroom/participants/${participantId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "wrong@example.com" }),
    }),
    { params: Promise.resolve({ participantId }) },
  );
  assert.equal(mismatchRes.status, 400);
  assert.equal(deleteCalls, 1);
});

test("DELETE maps missing participant (P0002) to HTTP 404", async () => {
  const participantId = "22222222-2222-4222-8222-222222222222";
  const { DELETE } = await loadDeleteRoute(
    makeRouteMocks({
      classroomServer: {
        deleteClassroomParticipant: async () => {
          throw new MockClassroomError(
            `Classroom participant ${participantId} does not exist`,
            "P0002",
            404,
          );
        },
      },
    }),
  );

  const res = await DELETE(
    new Request(`http://localhost/api/recruiter/classroom/participants/${participantId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "ada@example.com" }),
    }),
    { params: Promise.resolve({ participantId }) },
  );

  assert.equal(res.status, 404);
});

test("DELETE enforces recruiter authentication server-side and never deletes when unauthorized", async () => {
  const participantId = "11111111-1111-4111-8111-111111111111";
  let deleteCalls = 0;

  const { DELETE } = await loadDeleteRoute(
    makeRouteMocks({
      assessmentServer: {
        authenticateRecruiter: async () => ({
          user: null,
          error: Response.json({ error: "Unauthorized" }, { status: 401 }),
        }),
      },
      classroomServer: {
        deleteClassroomParticipant: async () => {
          deleteCalls += 1;
          return {};
        },
      },
    }),
  );

  const res = await DELETE(
    new Request(`http://localhost/api/recruiter/classroom/participants/${participantId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "ada@example.com" }),
    }),
    { params: Promise.resolve({ participantId }) },
  );

  assert.equal(res.status, 401);
  assert.equal(deleteCalls, 0);
});

test("deletion migration preserves direct delete block, transaction-local bypass, child-first delete, and service_role-only RPC", async () => {
  const sql = await readFile(
    resolve(
      projectRoot,
      "supabase",
      "migrations",
      "20261202101500_enable_classroom_participant_deletion.sql",
    ),
    "utf8",
  );

  // Scoped trigger bypass using transaction-local GUC
  assert.match(sql, /create or replace function public\.protect_classroom_records_from_deletion\(\)/);
  assert.match(
    sql,
    /pg_catalog\.current_setting\('classroom\.allow_participant_delete',\s*true\)\s*=\s*'on'/,
  );
  assert.match(sql, /using errcode = '23514'/);

  // Transaction-local set_config(..., true) so bypass never leaks past transaction,
  // and explicitly reset to 'off' immediately after the two DELETE statements.
  const setOnIdx = sql.indexOf("perform pg_catalog.set_config('classroom.allow_participant_delete', 'on', true);");
  const subDeleteIdx = sql.indexOf("delete from public.classroom_submissions");
  const partDeleteIdx = sql.indexOf("delete from public.classroom_participants");
  const setOffIdx = sql.indexOf("perform pg_catalog.set_config('classroom.allow_participant_delete', 'off', true);");
  assert.ok(setOnIdx > 0 && subDeleteIdx > setOnIdx && partDeleteIdx > subDeleteIdx && setOffIdx > partDeleteIdx);

  // Row lock, security definer, empty search_path, grants
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /for update;/);
  assert.match(
    sql,
    /revoke delete on table public\.classroom_participants from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql,
    /revoke delete on table public\.classroom_submissions from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql,
    /revoke all on function public\.delete_classroom_participant\(uuid, text\) from public, anon, authenticated;/,
  );
  assert.match(
    sql,
    /grant execute on function public\.delete_classroom_participant\(uuid, text\) to service_role;/,
  );
});

test("UI deletion confirmation helpers validate typed email and handle 404 refresh", async () => {
  const { doesDeleteConfirmationMatch, parseDeleteParticipantError } =
    await loadTsModule("lib/classroom/delete-ui.ts", [], null, null);

  assert.equal(doesDeleteConfirmationMatch("  Ada@Example.COM ", "ada@example.com"), true);
  assert.equal(doesDeleteConfirmationMatch("ada@example.org", "ada@example.com"), false);
  assert.equal(doesDeleteConfirmationMatch("   ", "ada@example.com"), false);

  const notFound = parseDeleteParticipantError(404, { error: "Not found" });
  assert.equal(notFound.alreadyDeleted, true);
  assert.match(notFound.message, /already been deleted/i);

  const dashboardSource = await readFile(
    resolve(projectRoot, "app", "recruiter", "classroom", "recruiter-classroom.tsx"),
    "utf8",
  );
  const modalSource = await readFile(
    resolve(projectRoot, "app", "recruiter", "classroom", "delete-participant-modal.tsx"),
    "utf8",
  );

  // Modal requires typed email match and disables button when mismatched or deleting
  assert.match(modalSource, /doesDeleteConfirmationMatch\(typedEmail,\s*target\.email\)/);
  assert.match(modalSource, /disabled=\{!isMatch \|\| isDeleting\}/);

  // Dashboard refreshes list and cohort stats after deletion or 404
  assert.match(dashboardSource, /handleConfirmDelete/);
  assert.match(dashboardSource, /await reloadClassroomData\(\)/);
});
