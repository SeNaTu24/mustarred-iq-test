"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type {
  PublicClassroomQuestion,
  PublicClassroomSessionPayload,
  ClassroomAnswers,
  ClassroomAnswerValue,
} from "@/lib/classroom/types";
import { SequentialClassroomAssessment } from "./sequential-classroom-assessment";

interface ClassroomAssessmentClientProps {
  participantId: string;
}

type AutosaveStatus = "idle" | "saving" | "saved" | "error";

function isAnswerProvided(val: ClassroomAnswerValue | undefined): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === "string") return val.trim().length > 0;
  if (typeof val === "number" || typeof val === "boolean") return true;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === "object") return Object.keys(val).length > 0;
  return false;
}

function countWords(str: string): number {
  const trimmed = str.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function ClassroomAssessmentClient({
  participantId,
}: ClassroomAssessmentClientProps) {
  // Session & UI state
  const [sessionLoading, setSessionLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionData, setSessionData] =
    useState<PublicClassroomSessionPayload | null>(null);

  // Assessment content state
  const [answers, setAnswers] = useState<ClassroomAnswers>({});
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);

  // Timer & lifecycle state
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [isExpired, setIsExpired] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [submittedAtTime, setSubmittedAtTime] = useState<string | null>(null);

  // Autosave state
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // Submit modal state
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [isSubmittingFinal, setIsSubmittingFinal] = useState(false);
  const [submitErrorMessage, setSubmitErrorMessage] = useState<string | null>(null);

  // Refs for timer synchronization and debounced autosave
  const serverOffsetRef = useRef<number>(0);
  const answersRef = useRef<ClassroomAnswers>({});
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isFinalizedRef = useRef<boolean>(false);
  const clientSequenceRef = useRef<number>(0);
  const inFlightAbortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    isFinalizedRef.current = isSubmitted || isExpired;
  }, [isSubmitted, isExpired]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isFinalizedRef.current && (debounceTimerRef.current !== null || autosaveStatus === "saving")) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [autosaveStatus]);

  // 1. Initial Session Loader
  useEffect(() => {
    let isCancelled = false;

    async function loadSession() {
      try {
        setSessionLoading(true);
        setAuthError(null);

        const response = await fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}`,
          {
            method: "GET",
            headers: {
              "Cache-Control": "no-cache",
            },
          },
        );

        if (isCancelled) return;

        if (response.status === 401 || response.status === 403) {
          const errData = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          setAuthError(
            errData?.error ||
              "Your assessment session could not be authenticated. Please log in again.",
          );
          setSessionLoading(false);
          return;
        }

        if (!response.ok) {
          const errData = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          setAuthError(
            errData?.error ||
              "An error occurred while loading your assessment session. Please refresh.",
          );
          setSessionLoading(false);
          return;
        }

        const data = (await response.json()) as PublicClassroomSessionPayload;
        if (isCancelled) return;

        setSessionData(data);
        setAnswers(data.answers || {});
        if (
          data.answers &&
          typeof (data.answers as Record<string, unknown>)._client_seq === "number"
        ) {
          clientSequenceRef.current = (data.answers as Record<string, unknown>)._client_seq as number;
        }

        // Compute server clock offset: serverTime - localTime
        const serverNowMs = Date.parse(data.serverNow);
        const localNowMs = Date.now();
        if (!isNaN(serverNowMs)) {
          serverOffsetRef.current = serverNowMs - localNowMs;
        }

        // Check finalized lifecycle states
        const isFinal =
          data.isSubmitted ||
          data.participant.status === "submitted" ||
          data.participant.status === "marked";
        const isPastDeadline =
          data.isExpired || data.participant.status === "expired";

        if (isFinal) {
          setIsSubmitted(true);
          setSubmittedAtTime(data.participant.submittedAt ?? null);
        } else if (isPastDeadline) {
          setIsExpired(true);
        } else if (data.participant.expiresAt) {
          const expiryMs = Date.parse(data.participant.expiresAt);
          const currentServerMs = Date.now() + serverOffsetRef.current;
          const diffSec = Math.max(0, Math.floor((expiryMs - currentServerMs) / 1000));
          setRemainingSeconds(diffSec);
          if (diffSec <= 0) {
            setIsExpired(true);
          }
        }

        setSessionLoading(false);
      } catch (err: unknown) {
        if (!isCancelled) {
          console.error("Failed to load classroom session:", err);
          setAuthError(
            "Network error loading assessment session. Please check your internet connection.",
          );
          setSessionLoading(false);
        }
      }
    }

    void loadSession();

    return () => {
      isCancelled = true;
    };
  }, [participantId]);

  // 2. Countdown Timer Effect
  useEffect(() => {
    if (
      sessionLoading ||
      isSubmitted ||
      isExpired ||
      !sessionData?.participant.expiresAt ||
      sessionData?.navigationMode === "sequential_irreversible"
    ) {
      return;
    }

    const expiryMs = Date.parse(sessionData.participant.expiresAt);
    if (isNaN(expiryMs)) return;

    const intervalId = setInterval(() => {
      const nowServerMs = Date.now() + serverOffsetRef.current;
      const diffSec = Math.max(0, Math.floor((expiryMs - nowServerMs) / 1000));

      setRemainingSeconds(diffSec);

      if (diffSec <= 0) {
        clearInterval(intervalId);
        setIsExpired(true);

        // Notify server of session deadline expiration
        void fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}/expire`,
          {
            method: "POST",
          },
        ).catch((err) => {
          console.error("Auto-expire notification error:", err);
        });
      }
    }, 1000);

    return () => clearInterval(intervalId);
  }, [
    sessionLoading,
    isSubmitted,
    isExpired,
    sessionData?.participant.expiresAt,
    sessionData?.navigationMode,
    participantId,
  ]);

  // 3. Server Autosave Function
  const persistAnswersToServer = useCallback(
    async (payloadToSave: ClassroomAnswers) => {
      if (isFinalizedRef.current) return;

      // Abort any prior in-flight autosave request
      if (inFlightAbortControllerRef.current) {
        inFlightAbortControllerRef.current.abort();
        inFlightAbortControllerRef.current = null;
      }

      clientSequenceRef.current += 1;
      const currentSeq = clientSequenceRef.current;
      const payloadWithSeq: ClassroomAnswers = {
        ...payloadToSave,
        _client_seq: currentSeq,
      };

      const abortController = new AbortController();
      inFlightAbortControllerRef.current = abortController;

      try {
        setAutosaveStatus("saving");

        const res = await fetch(
          `/api/classroom/session/${encodeURIComponent(participantId)}/answers`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ answers: payloadWithSeq }),
            signal: abortController.signal,
          },
        );

        if (inFlightAbortControllerRef.current === abortController) {
          inFlightAbortControllerRef.current = null;
        }

        if (res.status === 410) {
          setIsExpired(true);
          setAutosaveStatus("error");
          return;
        }

        if (!res.ok) {
          setAutosaveStatus("error");
          return;
        }

        const result = (await res.json().catch(() => null)) as {
          updatedAt?: string;
        } | null;

        setAutosaveStatus("saved");
        if (result?.updatedAt) {
          const d = new Date(result.updatedAt);
          setLastSavedAt(d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        } else {
          setLastSavedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          // Request superseded by newer autosave; ignore safely
          return;
        }
        console.error("Classroom autosave error:", err);
        setAutosaveStatus("error");
      }
    },
    [participantId],
  );

  // Flush any pending debounced save immediately
  const flushPendingAutosave = useCallback(async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      await persistAnswersToServer(answersRef.current);
    }
  }, [persistAnswersToServer]);

  // Handle answer change from inputs
  const handleAnswerChange = useCallback(
    (questionId: string, value: ClassroomAnswerValue, immediate = false) => {
      if (isFinalizedRef.current) return;

      const updated = {
        ...answersRef.current,
        [questionId]: value,
      };

      setAnswers(updated);
      answersRef.current = updated;

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      if (immediate) {
        void persistAnswersToServer(updated);
      } else {
        setAutosaveStatus("saving");
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          void persistAnswersToServer(answersRef.current);
        }, 800);
      }
    },
    [persistAnswersToServer],
  );

  // Manual retry for failed autosave
  const handleManualRetryAutosave = useCallback(() => {
    void persistAnswersToServer(answersRef.current);
  }, [persistAnswersToServer]);

  // Navigate between questions, flushing pending drafts
  const handleNavigateQuestion = useCallback(
    async (targetIndex: number) => {
      if (targetIndex === currentQuestionIndex) return;
      await flushPendingAutosave();
      setCurrentQuestionIndex(targetIndex);
    },
    [currentQuestionIndex, flushPendingAutosave],
  );

  // 4. Submit Assessment Flow
  const handleOpenSubmitModal = async () => {
    await flushPendingAutosave();
    setSubmitErrorMessage(null);
    setShowSubmitModal(true);
  };

  const handleConfirmSubmit = async () => {
    if (isSubmittingFinal || isFinalizedRef.current) return;

    setIsSubmittingFinal(true);
    setSubmitErrorMessage(null);

    // Abort any pending in-flight autosave before final submission
    if (inFlightAbortControllerRef.current) {
      inFlightAbortControllerRef.current.abort();
      inFlightAbortControllerRef.current = null;
    }

    clientSequenceRef.current += 1;
    const finalAnswersWithSeq: ClassroomAnswers = {
      ...answersRef.current,
      _client_seq: clientSequenceRef.current,
    };

    try {
      const response = await fetch(
        `/api/classroom/session/${encodeURIComponent(participantId)}/submit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            finalAnswers: finalAnswersWithSeq,
          }),
        },
      );

      const data = (await response.json().catch(() => null)) as {
        status?: string;
        submittedAt?: string;
        alreadySubmitted?: boolean;
        isExpired?: boolean;
        error?: string;
      } | null;

      if (response.status === 410 || data?.isExpired) {
        setIsExpired(true);
        setShowSubmitModal(false);
        setIsSubmittingFinal(false);
        return;
      }

      if (!response.ok && !data?.alreadySubmitted) {
        setSubmitErrorMessage(
          data?.error ||
            "Unable to complete submission. Please check your connection and retry.",
        );
        setIsSubmittingFinal(false);
        return;
      }

      setIsSubmitted(true);
      setSubmittedAtTime(data?.submittedAt || new Date().toISOString());
      setShowSubmitModal(false);
      setIsSubmittingFinal(false);
    } catch (err: unknown) {
      console.error("Submission request error:", err);
      setSubmitErrorMessage(
        "A network error occurred while submitting your assessment. Please try again.",
      );
      setIsSubmittingFinal(false);
    }
  };

  // Timer formatting helper
  const formatTimer = (totalSec: number | null): string => {
    if (totalSec === null) return "--:--";
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  };

  // ---------------------------------------------------------------------------
  // View 1: Loading State
  // ---------------------------------------------------------------------------
  if (sessionLoading) {
    return (
      <div className="classroom-shell min-h-screen flex flex-col items-center justify-center p-6">
        <div className="classroom-card rounded-2xl p-8 shadow-sm max-w-sm w-full text-center">
          <svg
            className="animate-spin h-8 w-8 text-emerald-700 mx-auto mb-4"
            fill="none"
            viewBox="0 0 24 24"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
          <h2 className="text-lg font-semibold text-[#202722]">
            Loading Assessment
          </h2>
          <p className="text-xs text-[#66716a] mt-1">
            Loading your assessment…
          </p>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // View 2: Authentication Error State
  // ---------------------------------------------------------------------------
  if (authError || !sessionData) {
    return (
      <div className="classroom-shell min-h-screen flex flex-col justify-between">
        <header className="classroom-header px-6 py-4 flex items-center justify-between">
          <Image
            src="/mustarred-logo-image.png"
            alt="Mustarred"
            width={120}
            height={32}
            className="h-8 w-auto object-contain"
          />
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="bg-[#fffefa] border border-[#e5e4dc] rounded-2xl p-8 shadow-sm max-w-md w-full text-center">
            <div className="w-12 h-12 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-200">
              <svg
                className="w-6 h-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-slate-900 mb-2">
              Assessment Access Error
            </h2>
            <p className="text-sm text-slate-600 mb-6 leading-relaxed">
              {authError ||
                "We were unable to authenticate your assessment session. Please verify your credentials and sign in again."}
            </p>
            <Link
              href="/classroom"
              className="classroom-btn-primary inline-flex items-center justify-center px-5 py-2.5 font-medium text-sm rounded-xl shadow-sm"
            >
              Return to Login Portal
            </Link>
          </div>
        </main>

        <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-slate-500">
          Mustarred Classroom Assessment Platform
        </footer>
      </div>
    );
  }

  if (sessionData.navigationMode === "sequential_irreversible") {
    return (
      <SequentialClassroomAssessment
        participantId={participantId}
        initialSession={sessionData}
        onAuthError={(message) => setAuthError(message)}
      />
    );
  }

  const { participant, questions } = sessionData;
  const currentQuestion: PublicClassroomQuestion | undefined =
    questions[currentQuestionIndex];

  const answeredCount = questions.filter((q) =>
    isAnswerProvided(answers[q.id]),
  ).length;
  const totalQuestions = questions.length;
  const progressPct =
    totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0;

  // ---------------------------------------------------------------------------
  // View 3: Finalized (Submitted or Expired) State
  // ---------------------------------------------------------------------------
  if (isSubmitted || isExpired) {
    const isSuccessSubmit = isSubmitted;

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
          <div className="bg-[#fffefa] border border-[#e5e4dc] rounded-2xl p-8 shadow-sm max-w-lg w-full">
            <div className="text-center mb-6">
              {isSuccessSubmit ? (
                <div className="w-14 h-14 bg-emerald-50 text-emerald-700 rounded-full flex items-center justify-center mx-auto mb-4 border border-emerald-200">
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
                <div className="w-14 h-14 bg-amber-50 text-amber-700 rounded-full flex items-center justify-center mx-auto mb-4 border border-amber-200">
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

              <h1 className="text-2xl font-bold text-slate-900 mb-1">
                {isSuccessSubmit
                  ? "Assessment Submitted"
                  : "Assessment Window Expired"}
              </h1>
              <p className="text-sm text-[#66716a]">
                Participant: <strong className="text-[#202722]">{participant.fullName}</strong>
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-6 space-y-2 text-xs text-slate-700">
              <div className="flex justify-between">
                <span className="text-slate-500">Assessment:</span>
                <span className="font-medium text-slate-900">
                  {sessionData.assessmentTitle ?? "Classroom Assessment"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Status:</span>
                <span
                  className={`font-semibold capitalize ${
                    isSuccessSubmit ? "text-emerald-700" : "text-amber-700"
                  }`}
                >
                  {isSuccessSubmit ? "Submitted" : "Expired"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Questions Answered:</span>
                <span className="font-medium text-slate-900">
                  {answeredCount} of {totalQuestions}
                </span>
              </div>
              {submittedAtTime && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Timestamp:</span>
                  <span className="font-mono text-slate-800">
                    {new Date(submittedAtTime).toLocaleString()}
                  </span>
                </div>
              )}
            </div>

            <div className="text-xs text-[#66716a] bg-[#f8f7f2] border border-[#e5e4dc] rounded-xl p-3.5 mb-6 leading-relaxed">
              {isSuccessSubmit ? (
                <>
                  Your responses have been recorded and locked for review.
                </>
              ) : (
                <>
                  The assessment time limit has expired. All answers saved before the deadline have been recorded for review.
                </>
              )}
            </div>

            <div className="flex justify-center">
              <Link
                href="/classroom"
                className="classroom-btn-primary inline-flex items-center justify-center px-5 py-2.5 font-medium text-xs rounded-xl shadow-sm"
              >
                Return to Classroom Portal
              </Link>
            </div>
          </div>
        </main>

        <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-slate-500">
          Mustarred Classroom Assessment Platform &copy; 2026
        </footer>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // View 4: Active Assessment Session
  // ---------------------------------------------------------------------------
  const isUrgent = remainingSeconds !== null && remainingSeconds < 300; // < 5 mins
  const isCritical = remainingSeconds !== null && remainingSeconds < 60; // < 1 min

  return (
    <div className="classroom-shell min-h-screen flex flex-col justify-between">
      {/* Top Header Bar */}
      <header className="classroom-header sticky top-0 z-20 px-4 sm:px-6 py-3">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
          {/* Brand & Participant Name */}
          <div className="flex items-center justify-between sm:justify-start gap-3">
            <div className="flex items-center">
              <Image
                src="/mustarred-logo-image.png"
                alt="Mustarred"
                width={105}
                height={28}
                className="h-6 sm:h-7 w-auto object-contain"
              />
            </div>
            <div className="hidden sm:block h-4 w-px bg-[#e5e4dc]" />
            <div className="text-xs truncate max-w-[200px] sm:max-w-none">
              <span className="text-[#66716a]">Participant: </span>
              <span className="font-semibold text-[#202722]">
                {participant.fullName}
              </span>
            </div>
          </div>

          {/* Autosave Status, Timer & Submit Button */}
          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 sm:gap-3 w-full sm:w-auto">
            {/* Autosave Status */}
            <div className="text-xs flex items-center gap-1.5">
              {autosaveStatus === "saving" && (
                <span className="text-[#66716a] font-medium">Saving…</span>
              )}
              {autosaveStatus === "saved" && (
                <span className="text-[#214f3c] font-medium">
                  Saved {lastSavedAt ? `(${lastSavedAt})` : ""}
                </span>
              )}
              {autosaveStatus === "error" && (
                <button
                  type="button"
                  onClick={handleManualRetryAutosave}
                  className="text-red-700 font-medium hover:underline"
                  title="Click to retry saving"
                >
                  Save failed — Retry
                </button>
              )}
              {autosaveStatus === "idle" && (
                <span className="text-[#66716a]">Autosave on</span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Countdown Timer */}
              <div
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-mono text-xs font-semibold ${
                  isCritical
                    ? "bg-red-50 border-red-300 text-red-700"
                    : isUrgent
                      ? "bg-amber-50 border-amber-300 text-amber-800"
                      : "bg-[#f8f7f2] border-[#e5e4dc] text-[#202722]"
                }`}
              >
                <svg
                  className={`w-3.5 h-3.5 ${
                    isCritical
                      ? "text-red-600"
                      : isUrgent
                        ? "text-amber-600"
                        : "text-[#66716a]"
                  }`}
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
                <span>{formatTimer(remainingSeconds)}</span>
              </div>

              {/* Final Submit Button */}
              <button
                type="button"
                onClick={() => void handleOpenSubmitModal()}
                className="classroom-btn-primary px-3.5 py-1.5 min-h-[34px] font-medium text-xs rounded-lg shadow-sm flex items-center gap-1.5 whitespace-nowrap"
              >
                <span>Submit Assessment</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Assessment Body */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-5 sm:p-6 lg:p-8 flex flex-col gap-5 sm:gap-6">
        {/* Navigation & Progress Row */}
        <div className="classroom-card rounded-2xl p-4 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          {/* Question Number Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 mr-1">
              Questions:
            </span>
            {questions.map((q, idx) => {
              const isCurrent = idx === currentQuestionIndex;
              const hasAnswer = isAnswerProvided(answers[q.id]);

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => void handleNavigateQuestion(idx)}
                  className={`w-9 h-9 rounded-xl text-xs font-semibold transition-all flex items-center justify-center relative ${
                    isCurrent
                      ? "bg-[#214f3c] text-white shadow-sm ring-2 ring-[#214f3c] ring-offset-2"
                      : hasAnswer
                        ? "bg-[#eef5f0] text-[#214f3c] border border-[#b9d4c2] hover:bg-[#e1eee5]"
                        : "bg-white text-slate-700 border border-[#e5e4dc] hover:bg-[#f8f7f2]"
                  }`}
                  aria-label={`Question ${idx + 1}`}
                >
                  <span>{idx + 1}</span>
                </button>
              );
            })}
          </div>

          {/* Progress Indicator */}
          <div className="w-full sm:w-64 flex flex-col gap-1.5">
            <div className="flex justify-between text-xs text-slate-600 font-medium">
              <span>Progress</span>
              <span>
                {answeredCount} of {totalQuestions} answered ({progressPct}%)
              </span>
            </div>
            <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden border border-slate-200">
              <div
                className="bg-emerald-600 h-full rounded-full transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Active Question Workspace */}
        {currentQuestion ? (
          <div className="classroom-card rounded-2xl p-5 sm:p-8 shadow-sm flex-1 flex flex-col justify-between">
            <div className="space-y-5 sm:space-y-6">
              {/* Question Header */}
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#efeee8] pb-4">
                <div>
                  <div className="text-xs font-semibold text-[#214f3c] uppercase tracking-wider">
                    {currentQuestion.section}
                  </div>
                  <h2 className="text-lg sm:text-xl font-bold text-[#202722] mt-1">
                    {currentQuestion.title}
                  </h2>
                </div>
                <div className="px-2.5 py-1 rounded-md bg-[#f8f7f2] border border-[#e5e4dc] text-xs font-medium text-[#202722] whitespace-nowrap">
                  {currentQuestion.maxScore} {currentQuestion.maxScore === 1 ? "Mark" : "Marks"}
                </div>
              </div>

              {/* Question Prompt */}
              <div className="text-sm sm:text-[15px] text-[#202722] leading-7 font-normal whitespace-pre-line bg-[#f8f7f2] p-4 sm:p-5 rounded-xl border border-[#e5e4dc]">
                {currentQuestion.prompt}
              </div>

              {/* Question Input Based on Type */}
              <div className="pt-2">
                {currentQuestion.type === "multiple_choice" && (
                  <div className="space-y-3">
                    <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">
                      Select one answer:
                    </p>
                    {currentQuestion.options?.map((opt) => {
                      const isSelected = answers[currentQuestion.id] === opt.id;

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            handleAnswerChange(currentQuestion.id, opt.id, true)
                          }
                          className={`w-full text-left p-4 rounded-xl border transition-all flex items-start gap-3.5 ${
                            isSelected
                              ? "bg-emerald-50/80 border-emerald-600 ring-1 ring-emerald-600 shadow-sm"
                              : "bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/60"
                          }`}
                        >
                          <span
                            className={`w-5 h-5 rounded-full border flex items-center justify-center flex-shrink-0 mt-0.5 transition-colors ${
                              isSelected
                                ? "border-emerald-600 bg-emerald-600 text-white"
                                : "border-slate-300 bg-white"
                            }`}
                          >
                            {isSelected && (
                              <span className="w-2 h-2 rounded-full bg-white" />
                            )}
                          </span>
                          <div className="flex-1 text-sm text-slate-900 leading-normal">
                            <strong className="font-semibold mr-1.5 text-slate-800">
                              {opt.id}.
                            </strong>
                            <span>{opt.label}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {currentQuestion.type === "short_text" && (
                  <div className="space-y-2">
                    <label
                      htmlFor={`input-${currentQuestion.id}`}
                      className="block text-xs font-semibold text-slate-600 uppercase tracking-wider"
                    >
                      Your Answer:
                    </label>
                    <textarea
                      id={`input-${currentQuestion.id}`}
                      rows={4}
                      maxLength={1000}
                      value={(answers[currentQuestion.id] as string) || ""}
                      onChange={(e) =>
                        handleAnswerChange(currentQuestion.id, e.target.value, false)
                      }
                      onBlur={() => void flushPendingAutosave()}
                      placeholder="Type your concise response here..."
                      className="w-full px-4 py-3 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-transparent transition resize-y leading-relaxed font-sans"
                    />
                  </div>
                )}

                {(currentQuestion.type === "long_text" ||
                  currentQuestion.type === "scenario") && (
                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label
                        htmlFor={`textarea-${currentQuestion.id}`}
                        className="block text-xs font-semibold text-slate-600 uppercase tracking-wider"
                      >
                        Your Detailed Response:
                      </label>
                      <span className="text-xs text-slate-500">
                        {countWords((answers[currentQuestion.id] as string) || "")} words
                      </span>
                    </div>
                    <textarea
                      id={`textarea-${currentQuestion.id}`}
                      rows={currentQuestion.type === "scenario" ? 9 : 7}
                      value={(answers[currentQuestion.id] as string) || ""}
                      onChange={(e) =>
                        handleAnswerChange(currentQuestion.id, e.target.value, false)
                      }
                      onBlur={() => void flushPendingAutosave()}
                      placeholder={
                        currentQuestion.type === "scenario"
                          ? "Write your structured analysis, key assumptions, trade-offs, and proposed implementation..."
                          : "Type your detailed explanation here..."
                      }
                      className="w-full px-4 py-3 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-transparent transition resize-y leading-relaxed font-sans"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Question Footer Actions */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-[#efeee8] pt-5 sm:pt-6 mt-7 sm:mt-8">
              <button
                type="button"
                onClick={() => void handleNavigateQuestion(currentQuestionIndex - 1)}
                disabled={currentQuestionIndex === 0}
                className="classroom-btn-secondary w-full sm:w-auto min-h-[42px] px-4 py-2 font-medium text-xs rounded-xl disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
              >
                <svg
                  className="w-3.5 h-3.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15 19l-7-7 7-7"
                  />
                </svg>
                <span>Previous Question</span>
              </button>

              <div className="text-xs text-[#66716a] font-medium text-center">
                Question {currentQuestionIndex + 1} of {totalQuestions}
              </div>

              {currentQuestionIndex < totalQuestions - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    void handleNavigateQuestion(currentQuestionIndex + 1)
                  }
                  className="classroom-btn-primary w-full sm:w-auto min-h-[42px] px-4 py-2 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm"
                >
                  <span>Next Question</span>
                  <svg
                    className="w-3.5 h-3.5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleOpenSubmitModal()}
                  className="classroom-btn-primary w-full sm:w-auto min-h-[42px] px-4 py-2 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm"
                >
                  <span>Submit Assessment</span>
                </button>
              )}
            </div>
          </div>
        ) : null}
      </main>

      {/* Confirmation Submit Modal */}
      {showSubmitModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#fffefa] border border-[#e5e4dc] rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center flex-shrink-0">
                <svg
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              <div className="flex-1">
                <h3 className="text-lg font-bold text-slate-900">
                  Submit Assessment?
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Please review your answering status before confirming your final submission.
                </p>
              </div>
            </div>

            {/* Completion Status Box */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs text-slate-700 space-y-2">
              <div className="flex justify-between font-medium">
                <span>Questions Answered:</span>
                <span className="text-slate-900 font-semibold">
                  {answeredCount} of {totalQuestions}
                </span>
              </div>
              {totalQuestions - answeredCount > 0 ? (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                  <svg
                    className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                    />
                  </svg>
                  <span>
                    Warning: You have{" "}
                    <strong>{totalQuestions - answeredCount}</strong> unanswered question(s). You can return to complete them before the time runs out.
                  </span>
                </div>
              ) : (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2">
                  <svg
                    className="w-4 h-4 text-emerald-600 flex-shrink-0"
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
                  <span>All {totalQuestions} questions have responses recorded.</span>
                </div>
              )}
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              Once submitted, your answers are finalized and cannot be modified.
            </p>

            {submitErrorMessage && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800">
                {submitErrorMessage}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={isSubmittingFinal}
                onClick={() => setShowSubmitModal(false)}
                className="px-4 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-xs rounded-xl transition disabled:opacity-50"
              >
                Review Answers
              </button>
              <button
                type="button"
                disabled={isSubmittingFinal}
                onClick={() => void handleConfirmSubmit()}
                className="classroom-btn-primary px-4 py-2 font-medium text-xs rounded-xl shadow-sm disabled:opacity-50 flex items-center gap-1.5"
              >
                {isSubmittingFinal ? (
                  <>
                    <svg
                      className="animate-spin h-3.5 w-3.5 text-white"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
                    </svg>
                    <span>Submitting...</span>
                  </>
                ) : (
                  <span>Confirm & Submit</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-slate-500">
        Mustarred Classroom Assessment Platform &copy; 2026
      </footer>
    </div>
  );
}
