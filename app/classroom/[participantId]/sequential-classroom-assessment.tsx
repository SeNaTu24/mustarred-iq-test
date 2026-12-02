"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  buildSequentialStateFromPayload,
  computeRemainingMs,
  computeRemainingSeconds,
  createSequentialAssessmentController,
  type SequentialAdvanceResponse,
  type SequentialApiTransport,
  type SequentialSessionState,
} from "@/lib/classroom/sequential-client";
import type { PublicClassroomSessionPayload } from "@/lib/classroom/types";

interface SequentialClassroomAssessmentProps {
  participantId: string;
  initialSession: PublicClassroomSessionPayload;
  onAuthError: (message: string) => void;
}

export function SequentialClassroomAssessment({
  participantId,
  initialSession,
  onAuthError,
}: SequentialClassroomAssessmentProps) {
  const [state, setState] = useState<SequentialSessionState>(() =>
    buildSequentialStateFromPayload(initialSession),
  );
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    const initial = buildSequentialStateFromPayload(initialSession);
    return computeRemainingSeconds(
      initial.questionExpiresAt,
      initial.serverOffsetMs,
      initial.questionDurationSeconds,
    );
  });

  const controllerRef = useRef<ReturnType<
    typeof createSequentialAssessmentController
  > | null>(null);
  const autoAdvanceTriggeredForIndexRef = useRef<number | null>(null);
  const onAuthErrorRef = useRef(onAuthError);

  useEffect(() => {
    onAuthErrorRef.current = onAuthError;
  }, [onAuthError]);

  const transport: SequentialApiTransport = useMemo(
    () => ({
      fetchSession: async () => {
        const res = await fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}`,
          {
            method: "GET",
            headers: { "Cache-Control": "no-cache" },
          },
        );
        const data = (await res.json().catch(() => null)) as
          | PublicClassroomSessionPayload
          | { error?: string }
          | null;
        return { ok: res.ok, status: res.status, data };
      },
      saveQuestionAnswer: async (payload) => {
        const res = await fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}/question-answer`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          updatedAt?: string;
          error?: string;
        } | null;
        return { ok: res.ok, status: res.status, data };
      },
      advanceQuestion: async (payload) => {
        const res = await fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}/advance`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const data = (await res.json().catch(() => null)) as
          | SequentialAdvanceResponse
          | { error?: string }
          | null;
        return { ok: res.ok, status: res.status, data };
      },
    }),
    [participantId],
  );

  // Initialize controller once for this participantId
  useEffect(() => {
    const initial = buildSequentialStateFromPayload(initialSession);
    const controller = createSequentialAssessmentController(
      transport,
      initial,
      (next) => {
        setState(next);
        setRemainingSeconds(
          computeRemainingSeconds(
            next.questionExpiresAt,
            next.serverOffsetMs,
            next.questionDurationSeconds,
          ),
        );
      },
    );
    controllerRef.current = controller;

    // If initial payload is already past question expiry while active, sync immediately
    if (
      !initial.isSubmitted &&
      !initial.isExpired &&
      computeRemainingMs(initial.questionExpiresAt, initial.serverOffsetMs) <= 0
    ) {
      void controller.syncSession().then((res) => {
        if (res.authError) onAuthErrorRef.current(res.authError);
      });
    }

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [initialSession, transport]);

  // Smooth countdown timer derived from serverNow + questionExpiresAt
  useEffect(() => {
    if (state.isSubmitted || state.isExpired || !state.questionExpiresAt) {
      return;
    }

    const activeIndex = state.currentQuestionIndex;
    const expiresAt = state.questionExpiresAt;
    const offsetMs = state.serverOffsetMs;
    const durationSec = state.questionDurationSeconds;

    const tick = () => {
      const remMs = computeRemainingMs(expiresAt, offsetMs);
      const remSec = computeRemainingSeconds(expiresAt, offsetMs, durationSec);
      setRemainingSeconds(remSec);

      if (remMs <= 0 && autoAdvanceTriggeredForIndexRef.current !== activeIndex) {
        autoAdvanceTriggeredForIndexRef.current = activeIndex;
        const ctrl = controllerRef.current;
        if (ctrl) {
          void ctrl.advance({ waitForPendingSave: false }).then((res) => {
            if (res.authError) onAuthErrorRef.current(res.authError);
          });
        }
      }
    };

    tick();
    const intervalId = setInterval(tick, 150);

    return () => {
      clearInterval(intervalId);
    };
  }, [
    state.isSubmitted,
    state.isExpired,
    state.currentQuestionIndex,
    state.questionExpiresAt,
    state.serverOffsetMs,
    state.questionDurationSeconds,
  ]);

  // Reset auto-advance guard when moving to a new question index
  useEffect(() => {
    if (autoAdvanceTriggeredForIndexRef.current !== state.currentQuestionIndex) {
      autoAdvanceTriggeredForIndexRef.current = null;
    }
  }, [state.currentQuestionIndex]);

  const handleSelectOption = async (optionId: string) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const res = await ctrl.selectOption(optionId);
    if (res.authError) {
      onAuthErrorRef.current(res.authError);
    }
  };

  const handleContinue = async () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const res = await ctrl.advance({ waitForPendingSave: true });
    if (res.authError) {
      onAuthErrorRef.current(res.authError);
    }
  };

  const handleRetrySync = async () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const res = await ctrl.syncSession();
    if (res.authError) {
      onAuthErrorRef.current(res.authError);
    }
  };

  // ---------------------------------------------------------------------------
  // Completion / Expiry View
  // ---------------------------------------------------------------------------
  if (state.isSubmitted || state.isExpired) {
    const isSuccessSubmit = state.isSubmitted;
    return (
      <div className="classroom-shell min-h-screen flex flex-col justify-between">
        <header className="classroom-header px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Image
              src="/mustarred-logo-image.png"
              alt="Mustarred"
              width={120}
              height={32}
              className="h-8 w-auto object-contain"
            />
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="classroom-card rounded-2xl p-8 shadow-sm max-w-md w-full text-center">
            {isSuccessSubmit ? (
              <div className="w-14 h-14 bg-[#214f3c]/10 text-[#214f3c] rounded-full flex items-center justify-center mx-auto mb-5 border border-[#214f3c]/20">
                <svg
                  className="w-7 h-7"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M5 13l4 4L19 7"
                  />
                </svg>
              </div>
            ) : (
              <div className="w-14 h-14 bg-amber-50 text-amber-700 rounded-full flex items-center justify-center mx-auto mb-5 border border-amber-200">
                <svg
                  className="w-7 h-7"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
            )}

            <h1 className="text-2xl font-bold text-[#202722] mb-2">
              {isSuccessSubmit
                ? "Assessment Submitted"
                : "Assessment Window Expired"}
            </h1>
            <p className="text-sm text-[#66716a] mb-6 leading-relaxed">
              {isSuccessSubmit
                ? "Thank you for completing the assessment. Your responses have been recorded."
                : "The assessment window has closed. Any responses saved before the deadline have been recorded."}
            </p>

            <div className="bg-[#f8f7f2] border border-[#e5e4dc] rounded-xl p-4 mb-6 space-y-2 text-xs text-left">
              <div className="flex justify-between gap-4">
                <span className="text-[#66716a]">Assessment</span>
                <span className="font-medium text-[#202722] text-right">
                  {state.assessmentTitle}
                </span>
              </div>
              {state.participantName && (
                <div className="flex justify-between gap-4">
                  <span className="text-[#66716a]">Participant</span>
                  <span className="font-medium text-[#202722] text-right">
                    {state.participantName}
                  </span>
                </div>
              )}
              {state.submittedAt && (
                <div className="flex justify-between gap-4">
                  <span className="text-[#66716a]">Submitted</span>
                  <span className="font-medium text-[#202722] text-right">
                    {new Date(state.submittedAt).toLocaleString()}
                  </span>
                </div>
              )}
            </div>

            <Link
              href="/classroom"
              className="classroom-btn-primary inline-flex items-center justify-center px-5 py-2.5 font-medium text-sm rounded-xl shadow-sm"
            >
              Return to Portal
            </Link>
          </div>
        </main>

        <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-[#66716a]">
          Mustarred Classroom Assessment Platform &copy; 2026
        </footer>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Active Sequential Question View
  // ---------------------------------------------------------------------------
  const questionNumber = state.currentQuestionIndex + 1;
  const totalQuestions = state.totalQuestions || 10;
  const progressPct = Math.min(
    100,
    Math.max(0, Math.round((questionNumber / totalQuestions) * 100)),
  );
  const isFinalQuestion = questionNumber >= totalQuestions;
  const isQuestionExpired = remainingSeconds <= 0;
  const isInteractionDisabled = isQuestionExpired || state.isAdvancing;
  const isUrgent = remainingSeconds <= 5;
  const activeQuestion = state.activeQuestion;

  return (
    <div className="classroom-shell min-h-screen flex flex-col justify-between bg-[#f8f7f2] text-[#202722]">
      {/* Sticky Top Header */}
      <header className="classroom-header sticky top-0 z-20 px-4 sm:px-6 py-3">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Image
              src="/mustarred-logo-image.png"
              alt="Mustarred"
              width={105}
              height={28}
              className="h-6 sm:h-7 w-auto object-contain flex-shrink-0"
            />
            <div className="hidden sm:block h-4 w-px bg-[#e5e4dc]" />
            <span className="text-xs sm:text-sm font-semibold text-[#202722] truncate">
              {state.assessmentTitle}
            </span>
          </div>

          <div className="flex items-center gap-3 flex-shrink-0">
            {/* Subtle Save Indicator */}
            <div className="text-xs font-medium" aria-live="polite">
              {state.saveStatus === "saving" && (
                <span className="text-[#66716a]">Saving…</span>
              )}
              {state.saveStatus === "saved" && (
                <span className="text-[#214f3c]">Saved</span>
              )}
              {state.saveStatus === "error" && (
                <span className="text-red-700">Save failed</span>
              )}
            </div>

            {/* 20-Second Question Countdown */}
            <div
              role="timer"
              aria-live="off"
              aria-label={`Time remaining: ${remainingSeconds} seconds`}
              className={`px-3 py-1.5 rounded-xl border text-sm font-mono font-bold tabular-nums transition-colors ${
                isUrgent
                  ? "bg-red-50 border-red-200 text-red-700"
                  : "bg-[#f8f7f2] border-[#d6d4ca] text-[#202722]"
              }`}
            >
              {String(remainingSeconds).padStart(2, "0")}s
            </div>
          </div>
        </div>
      </header>

      {/* Main Question Card */}
      <main className="flex-1 flex items-center justify-center px-4 py-6 sm:p-8">
        <div className="w-full max-w-2xl">
          {/* Progress Header */}
          <div className="mb-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#66716a] mb-2">
              <span>
                Question {questionNumber} of {totalQuestions}
              </span>
              <span>{progressPct}%</span>
            </div>
            <div
              className="w-full h-2 bg-[#e5e4dc] rounded-full overflow-hidden"
              role="progressbar"
              aria-valuenow={questionNumber}
              aria-valuemin={1}
              aria-valuemax={totalQuestions}
            >
              <div
                className="h-full bg-[#214f3c] transition-all duration-300 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {/* Error Banner */}
          {(state.saveError || state.advanceError) && (
            <div
              role="alert"
              className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between gap-3"
            >
              <span>{state.advanceError || state.saveError}</span>
              {state.advanceError && (
                <button
                  type="button"
                  onClick={handleRetrySync}
                  className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-800 font-semibold hover:bg-red-100 transition flex-shrink-0"
                >
                  Sync
                </button>
              )}
            </div>
          )}

          {/* Question Card */}
          <div className="classroom-card rounded-2xl p-6 sm:p-8 shadow-sm">
            {activeQuestion ? (
              <>
                <h2 className="text-lg sm:text-xl font-semibold text-[#202722] leading-snug mb-6">
                  {activeQuestion.prompt}
                </h2>

                <div
                  role="radiogroup"
                  aria-label={`Options for Question ${questionNumber}`}
                  className="space-y-3"
                >
                  {(activeQuestion.options ?? []).map((option, idx) => {
                    const isSelected = state.selectedOptionId === option.id;
                    const optionLetter = String.fromCharCode(65 + idx);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        disabled={isInteractionDisabled}
                        onClick={() => handleSelectOption(option.id)}
                        className={`w-full text-left px-4 py-3.5 rounded-xl border transition flex items-start gap-3.5 min-h-[52px] ${
                          isSelected
                            ? "bg-[#214f3c]/10 border-[#214f3c] text-[#202722] ring-1 ring-[#214f3c]"
                            : "bg-white border-[#d6d4ca] text-[#202722] hover:border-[#214f3c]/60 hover:bg-[#f8f7f2]"
                        } disabled:opacity-60 disabled:cursor-not-allowed`}
                      >
                        <span
                          className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold flex-shrink-0 mt-0.5 transition ${
                            isSelected
                              ? "bg-[#214f3c] text-white"
                              : "bg-[#f8f7f2] border border-[#d6d4ca] text-[#202722]"
                          }`}
                        >
                          {optionLetter}
                        </span>
                        <span className="text-sm sm:text-base leading-relaxed flex-1">
                          {option.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Forward-only Navigation Footer */}
                <div className="mt-8 pt-5 border-t border-[#e5e4dc] flex items-center justify-between gap-4">
                  <p className="text-xs text-[#66716a]">
                    {isQuestionExpired
                      ? "Time expired. Moving forward…"
                      : "You cannot return to previous questions."}
                  </p>

                  <button
                    type="button"
                    disabled={state.isAdvancing || isQuestionExpired}
                    onClick={handleContinue}
                    className="classroom-btn-primary px-6 py-2.5 rounded-xl text-sm font-semibold shadow-sm inline-flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed flex-shrink-0"
                  >
                    {state.isAdvancing ? (
                      <span>
                        {isFinalQuestion ? "Submitting…" : "Loading…"}
                      </span>
                    ) : (
                      <span>
                        {isFinalQuestion ? "Submit Assessment" : "Continue"}
                      </span>
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="py-8 text-center text-sm text-[#66716a]">
                Synchronizing your next question…
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-[#66716a]">
        Mustarred Classroom Assessment Platform &copy; 2026
      </footer>
    </div>
  );
}
