import type {
  ClassroomParticipantStatus,
  PublicClassroomQuestion,
  PublicClassroomSessionPayload,
} from "./types";

export type SequentialSaveStatus = "idle" | "saving" | "saved" | "error";

export interface SequentialAdvanceResponse {
  status: ClassroomParticipantStatus;
  currentQuestionIndex: number;
  totalQuestions: number;
  answeredCount: number;
  questionDurationSeconds: number;
  questionStartedAt: string | null;
  questionExpiresAt: string | null;
  submittedAt: string | null;
  serverNow: string;
  isSubmitted: boolean;
  isExpired: boolean;
  questions: PublicClassroomQuestion[];
  answers: Record<string, string | unknown>;
}

export interface SequentialSessionState {
  assessmentTitle: string;
  participantName: string;
  status: ClassroomParticipantStatus;
  currentQuestionIndex: number;
  totalQuestions: number;
  answeredCount: number;
  questionDurationSeconds: number;
  questionStartedAt: string | null;
  questionExpiresAt: string | null;
  submittedAt: string | null;
  serverOffsetMs: number;
  activeQuestion: PublicClassroomQuestion | null;
  selectedOptionId: string | null;
  savedOptionId: string | null;
  saveStatus: SequentialSaveStatus;
  saveError: string | null;
  isAdvancing: boolean;
  advanceError: string | null;
  isSubmitted: boolean;
  isExpired: boolean;
}

export interface SequentialApiTransport {
  fetchSession: () => Promise<{
    ok: boolean;
    status: number;
    data: PublicClassroomSessionPayload | { error?: string } | null;
  }>;
  saveQuestionAnswer: (payload: {
    expectedIndex: number;
    questionId: string;
    answer: string;
  }) => Promise<{
    ok: boolean;
    status: number;
    data: { success?: boolean; updatedAt?: string; error?: string } | null;
  }>;
  advanceQuestion: (payload: { expectedIndex: number }) => Promise<{
    ok: boolean;
    status: number;
    data: SequentialAdvanceResponse | { error?: string } | null;
  }>;
}

/**
 * Computes the server clock offset (serverNow - localNow) in milliseconds.
 */
export function computeServerOffsetMs(
  serverNowIso: string,
  localNowMs: number = Date.now(),
): number {
  const serverMs = Date.parse(serverNowIso);
  if (Number.isNaN(serverMs)) return 0;
  return serverMs - localNowMs;
}

/**
 * Computes remaining milliseconds until questionExpiresAt using server-adjusted time.
 */
export function computeRemainingMs(
  questionExpiresAtIso: string | null,
  serverOffsetMs: number,
  localNowMs: number = Date.now(),
): number {
  if (!questionExpiresAtIso) return 0;
  const expiresMs = Date.parse(questionExpiresAtIso);
  if (Number.isNaN(expiresMs)) return 0;
  return Math.max(0, expiresMs - (localNowMs + serverOffsetMs));
}

/**
 * Computes whole remaining seconds (ceil) clamped to [0, questionDurationSeconds].
 */
export function computeRemainingSeconds(
  questionExpiresAtIso: string | null,
  serverOffsetMs: number,
  questionDurationSeconds: number = 20,
  localNowMs: number = Date.now(),
): number {
  const remainingMs = computeRemainingMs(
    questionExpiresAtIso,
    serverOffsetMs,
    localNowMs,
  );
  if (remainingMs <= 0) return 0;
  return Math.min(questionDurationSeconds, Math.ceil(remainingMs / 1000));
}

/**
 * Builds normalized sequential UI state from a session or advance payload.
 */
export function buildSequentialStateFromPayload(
  payload: PublicClassroomSessionPayload | SequentialAdvanceResponse,
  previous?: Partial<SequentialSessionState>,
  localNowMs: number = Date.now(),
): SequentialSessionState {
  const isSessionPayload = "participant" in payload;
  const status = isSessionPayload ? payload.participant.status : payload.status;
  const isSubmitted =
    Boolean(payload.isSubmitted) ||
    status === "submitted" ||
    status === "marked";
  const isExpired =
    !isSubmitted && (Boolean(payload.isExpired) || status === "expired");

  const activeQuestion =
    !isSubmitted && !isExpired && payload.questions.length > 0
      ? payload.questions[0]
      : null;

  const rawSaved = activeQuestion ? payload.answers?.[activeQuestion.id] : null;
  const savedOptionId =
    typeof rawSaved === "string" && rawSaved.trim().length > 0
      ? rawSaved
      : null;

  return {
    assessmentTitle: isSessionPayload
      ? (payload.assessmentTitle ?? previous?.assessmentTitle ?? "Classroom Assessment")
      : (previous?.assessmentTitle ?? "Classroom Assessment"),
    participantName: isSessionPayload
      ? payload.participant.fullName
      : (previous?.participantName ?? ""),
    status,
    currentQuestionIndex: payload.currentQuestionIndex ?? 0,
    totalQuestions: payload.totalQuestions ?? 10,
    answeredCount: payload.answeredCount ?? 0,
    questionDurationSeconds: payload.questionDurationSeconds ?? 20,
    questionStartedAt: payload.questionStartedAt ?? null,
    questionExpiresAt: payload.questionExpiresAt ?? null,
    submittedAt: isSessionPayload
      ? (payload.participant.submittedAt ?? null)
      : (payload.submittedAt ?? null),
    serverOffsetMs: computeServerOffsetMs(payload.serverNow, localNowMs),
    activeQuestion,
    selectedOptionId: savedOptionId,
    savedOptionId,
    saveStatus: savedOptionId ? "saved" : "idle",
    saveError: null,
    isAdvancing: false,
    advanceError: null,
    isSubmitted,
    isExpired,
  };
}

/**
 * Framework-agnostic sequential assessment controller that enforces:
 * - Server-authoritative countdown & single-flight auto-advance
 * - Immediate option saving with stale-request protection
 * - 410 / 409 session synchronization
 * - Terminal state cleanup
 */
export function createSequentialAssessmentController(
  transport: SequentialApiTransport,
  initialState: SequentialSessionState,
  onStateChange: (nextState: SequentialSessionState) => void,
  nowFn: () => number = () => Date.now(),
) {
  let state = initialState;
  let saveSeq = 0;
  let inFlightSavePromise: Promise<void> | null = null;
  let inFlightAdvanceIndex: number | null = null;
  let syncPromise: Promise<{ ok: boolean; authError?: string }> | null = null;
  let disposed = false;

  const emit = (patch: Partial<SequentialSessionState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    onStateChange(state);
  };

  const syncSession = async (): Promise<{ ok: boolean; authError?: string }> => {
    if (syncPromise) return syncPromise;

    syncPromise = (async () => {
      try {
        const res = await transport.fetchSession();
        if (disposed) return { ok: false };

        if (res.status === 401 || res.status === 403) {
          const errMsg =
            (res.data && "error" in res.data ? res.data.error : undefined) ||
            "Your assessment session could not be verified. Please sign in again.";
          return { ok: false, authError: errMsg };
        }

        if (!res.ok || !res.data || !("participant" in res.data)) {
          const errMsg =
            (res.data && "error" in res.data ? res.data.error : undefined) ||
            "Unable to synchronize your assessment session. Please try again.";
          emit({ advanceError: errMsg });
          return { ok: false };
        }

        state = buildSequentialStateFromPayload(res.data, state, nowFn());
        onStateChange(state);
        return { ok: true };
      } catch {
        if (!disposed) {
          emit({
            advanceError:
              "Network connection interrupted. Please check your connection and try again.",
          });
        }
        return { ok: false };
      } finally {
        syncPromise = null;
      }
    })();

    return syncPromise;
  };

  const selectOption = async (
    optionId: string,
  ): Promise<{ ok: boolean; authError?: string }> => {
    if (disposed || state.isSubmitted || state.isExpired || state.isAdvancing) {
      return { ok: false };
    }
    const question = state.activeQuestion;
    if (!question) return { ok: false };

    const remainingMs = computeRemainingMs(
      state.questionExpiresAt,
      state.serverOffsetMs,
      nowFn(),
    );
    if (remainingMs <= 0) {
      return { ok: false };
    }

    const requestIndex = state.currentQuestionIndex;
    const requestQuestionId = question.id;
    const requestSeq = ++saveSeq;

    emit({
      selectedOptionId: optionId,
      saveStatus: "saving",
      saveError: null,
    });

    const saveTask = (async (): Promise<{ ok: boolean; authError?: string }> => {
      try {
        const res = await transport.saveQuestionAnswer({
          expectedIndex: requestIndex,
          questionId: requestQuestionId,
          answer: optionId,
        });

        if (disposed) return { ok: false };

        // Ignore stale responses if the user moved to another question or clicked a newer option
        const isStale =
          state.currentQuestionIndex !== requestIndex ||
          state.activeQuestion?.id !== requestQuestionId ||
          saveSeq !== requestSeq;

        if (res.status === 401 || res.status === 403) {
          const errMsg =
            res.data?.error ||
            "Your assessment session is no longer valid. Please sign in again.";
          return { ok: false, authError: errMsg };
        }

        if (res.status === 410 || res.status === 409) {
          const syncResult = await syncSession();
          return { ok: false, authError: syncResult.authError };
        }

        if (!res.ok) {
          if (!isStale) {
            emit({
              saveStatus: "error",
              saveError:
                res.data?.error ||
                "Could not save your answer. Please select an option again.",
            });
          }
          return { ok: false };
        }

        if (!isStale) {
          emit({
            savedOptionId: optionId,
            saveStatus: "saved",
            saveError: null,
          });
        }
        return { ok: true };
      } catch {
        const isStale =
          disposed ||
          state.currentQuestionIndex !== requestIndex ||
          state.activeQuestion?.id !== requestQuestionId ||
          saveSeq !== requestSeq;
        if (!isStale) {
          emit({
            saveStatus: "error",
            saveError:
              "Network error while saving your answer. Please check your connection and tap again.",
          });
        }
        return { ok: false };
      }
    })();

    const trackedPromise = saveTask.then(() => undefined);
    inFlightSavePromise = trackedPromise;
    try {
      return await saveTask;
    } finally {
      if (inFlightSavePromise === trackedPromise) {
        inFlightSavePromise = null;
      }
    }
  };

  const advance = async (options?: {
    waitForPendingSave?: boolean;
  }): Promise<{ ok: boolean; authError?: string }> => {
    if (disposed || state.isSubmitted || state.isExpired) {
      return { ok: false };
    }

    const expectedIndex = state.currentQuestionIndex;
    if (inFlightAdvanceIndex === expectedIndex) {
      return { ok: false };
    }

    inFlightAdvanceIndex = expectedIndex;
    emit({ isAdvancing: true, advanceError: null });

    try {
      if (options?.waitForPendingSave && inFlightSavePromise) {
        await inFlightSavePromise;
        if (
          disposed ||
          state.isSubmitted ||
          state.isExpired ||
          state.currentQuestionIndex !== expectedIndex
        ) {
          emit({ isAdvancing: false });
          return { ok: false };
        }
      }

      const res = await transport.advanceQuestion({ expectedIndex });
      if (disposed) return { ok: false };

      if (res.status === 401 || res.status === 403) {
        const errMsg =
          (res.data && "error" in res.data ? res.data.error : undefined) ||
          "Your assessment session is no longer valid. Please sign in again.";
        emit({ isAdvancing: false });
        return { ok: false, authError: errMsg };
      }

      if (res.status === 409 || res.status === 410) {
        emit({ isAdvancing: false });
        return await syncSession();
      }

      if (!res.ok || !res.data || !("currentQuestionIndex" in res.data)) {
        const errMsg =
          (res.data && "error" in res.data ? res.data.error : undefined) ||
          "Could not advance to the next question. Please try again.";
        emit({ isAdvancing: false, advanceError: errMsg });
        return { ok: false };
      }

      state = buildSequentialStateFromPayload(res.data, state, nowFn());
      onStateChange(state);
      return { ok: true };
    } catch {
      if (!disposed) {
        emit({
          isAdvancing: false,
          advanceError:
            "Network error while advancing. Please check your connection and try again.",
        });
      }
      return { ok: false };
    } finally {
      if (inFlightAdvanceIndex === expectedIndex) {
        inFlightAdvanceIndex = null;
      }
    }
  };

  const dispose = () => {
    disposed = true;
  };

  return {
    getState: () => state,
    selectOption,
    advance,
    syncSession,
    dispose,
  };
}
