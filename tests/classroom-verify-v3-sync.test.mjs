import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadVerifyRouteWithMocks(mocks) {
    const routePath = resolve(
        projectRoot,
        "app",
        "api",
        "classroom",
        "verify",
        "route.ts",
    );
    const source = await readFile(routePath, "utf8");

    const replaced = source
        .replace(
            /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/server";/,
            `const { findClassroomParticipantsByEmail, startOrResumeClassroomSession, syncClassroomQuestionState, ClassroomError } = globalThis.__verifyMocks.server;`,
        )
        .replace(
            /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/questions";/,
            `const { ACTIVE_CLASSROOM_ASSESSMENT_KEY, CLASSROOM_ASSESSMENTS, generateRandomQuestionOrder, getClassroomAssessmentByKey } = globalThis.__verifyMocks.questions;`,
        )
        .replace(
            /import\s*\{[\s\S]*?\}\s*from\s*"@\/lib\/classroom\/session";/,
            `const { generateSessionToken, getParticipantSessionToken, hashSessionToken, setParticipantSessionToken } = globalThis.__verifyMocks.session;`,
        )
        .replace(
            /import\s*\{[\s\S]*?\}\s*from\s*"@\/app\/api\/classroom\/auth";/,
            `const { CLASSROOM_SECURITY_HEADERS } = globalThis.__verifyMocks.auth;`,
        );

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

    globalThis.__verifyMocks = mocks;
    const cacheBustId = (globalThis.__verifyMockLoadCounter ?? 0) + 1;
    globalThis.__verifyMockLoadCounter = cacheBustId;
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(`${outputText}\n// mock-instance-${cacheBustId}`).toString("base64")}`;
    return await import(moduleUrl);
}

class MockClassroomError extends Error {
    constructor(message, code, statusCode = 400) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
    }
}

function createBaseMocks(overrides = {}) {
    const v3Config = {
        key: "mustarred-classroom-mcq-v3",
        durationMinutes: 5,
        navigationMode: "sequential_irreversible",
        questionDurationSeconds: 20,
        questions: Array.from({ length: 10 }, (_, idx) => ({
            id: `CQ-0${idx + 1}`,
        })),
    };
    const v2Config = {
        key: "mustarred-classroom-demo-v2",
        durationMinutes: 20,
        navigationMode: "free",
        questions: Array.from({ length: 5 }, (_, idx) => ({
            id: `CQ-0${idx + 1}`,
        })),
    };

    return {
        server: {
            ClassroomError: MockClassroomError,
            findClassroomParticipantsByEmail: async () => [],
            startOrResumeClassroomSession: async () => {
                throw new MockClassroomError("Session expired", "P0010", 410);
            },
            syncClassroomQuestionState: async () => ({ status: "submitted" }),
            ...overrides.server,
        },
        questions: {
            ACTIVE_CLASSROOM_ASSESSMENT_KEY: "mustarred-classroom-mcq-v3",
            CLASSROOM_ASSESSMENTS: {
                "mustarred-classroom-mcq-v3": v3Config,
                "mustarred-classroom-demo-v2": v2Config,
            },
            generateRandomQuestionOrder: (qs) => qs.map((q) => q.id),
            getClassroomAssessmentByKey: (key) =>
                key === "mustarred-classroom-mcq-v3"
                    ? v3Config
                    : key === "mustarred-classroom-demo-v2"
                      ? v2Config
                      : undefined,
        },
        session: {
            generateSessionToken: () => "f".repeat(64),
            getParticipantSessionToken: async () => "a".repeat(64),
            hashSessionToken: (t) => `hash_${t}`,
            setParticipantSessionToken: async () => {},
            ...overrides.session,
        },
        auth: {
            CLASSROOM_SECURITY_HEADERS: { "Cache-Control": "no-store" },
        },
    };
}

test("verify syncs and auto-submits expired in_progress v3 session with valid cookie instead of returning 410", async () => {
    let syncCalls = 0;
    let syncArgs = null;
    const mocks = createBaseMocks({
        server: {
            findClassroomParticipantsByEmail: async () => [
                {
                    id: "11111111-1111-4111-8111-111111111111",
                    assessment_key: "mustarred-classroom-mcq-v3",
                    status: "in_progress",
                },
            ],
            syncClassroomQuestionState: async (args) => {
                syncCalls += 1;
                syncArgs = args;
                return { status: "submitted" };
            },
        },
    });

    const { POST } = await loadVerifyRouteWithMocks(mocks);
    const res = await POST(
        new Request("http://localhost/api/classroom/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                fullName: "Ada Lovelace",
                email: "ada@example.com",
            }),
        }),
    );

    assert.equal(syncCalls, 1);
    assert.equal(
        syncArgs.participantId,
        "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(syncArgs.totalQuestions, 10);
    assert.equal(syncArgs.questionSeconds, 20);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.match(body.error, /already been completed/i);
});

test("verify preserves 410 expiry behaviour for v2 free-navigation sessions", async () => {
    let syncCalls = 0;
    const mocks = createBaseMocks({
        server: {
            findClassroomParticipantsByEmail: async () => [
                {
                    id: "22222222-2222-4222-8222-222222222222",
                    assessment_key: "mustarred-classroom-demo-v2",
                    status: "in_progress",
                },
            ],
            syncClassroomQuestionState: async () => {
                syncCalls += 1;
                return { status: "submitted" };
            },
        },
    });

    const { POST } = await loadVerifyRouteWithMocks(mocks);
    const res = await POST(
        new Request("http://localhost/api/classroom/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                fullName: "Grace Hopper",
                email: "grace@example.com",
            }),
        }),
    );

    assert.equal(syncCalls, 0);
    assert.equal(res.status, 410);
});

test("verify does not sync expired v3 session when participant has no session cookie", async () => {
    let syncCalls = 0;
    const mocks = createBaseMocks({
        server: {
            findClassroomParticipantsByEmail: async () => [
                {
                    id: "33333333-3333-4333-8333-333333333333",
                    assessment_key: "mustarred-classroom-mcq-v3",
                    status: "in_progress",
                },
            ],
            syncClassroomQuestionState: async () => {
                syncCalls += 1;
                return { status: "submitted" };
            },
        },
        session: {
            getParticipantSessionToken: async () => null,
        },
    });

    const { POST } = await loadVerifyRouteWithMocks(mocks);
    const res = await POST(
        new Request("http://localhost/api/classroom/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                fullName: "Alan Turing",
                email: "alan@example.com",
            }),
        }),
    );

    assert.equal(syncCalls, 0);
    assert.equal(res.status, 410);
});
