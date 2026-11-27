"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

interface ClassroomLoginClientProps {
  assessmentTitle?: string;
  durationMinutes?: number;
}

export function ClassroomLoginClient({
  assessmentTitle,
  durationMinutes = 20,
}: ClassroomLoginClientProps) {
  const router = useRouter();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setErrorMessage(null);

    const trimmedName = fullName.trim();
    const normalizedEmail = email.trim().toLowerCase();

    if (!trimmedName) {
      setErrorMessage("Please enter your full name as registered for the classroom assessment.");
      return;
    }

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch("/api/classroom/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fullName: trimmedName,
          email: normalizedEmail,
        }),
      });

      const data = (await response.json().catch(() => null)) as
        | { participantId?: string; error?: string }
        | null;

      if (!response.ok || !data?.participantId) {
        const errorText =
          data?.error ||
          "We could not verify an approved classroom assessment matching the provided details. Please check your spelling or contact your coordinator.";
        setErrorMessage(errorText);
        setIsSubmitting(false);
        return;
      }

      // Verification successful; cookie is set by server response. Redirect to assessment session.
      router.push(`/classroom/${encodeURIComponent(data.participantId)}`);
    } catch (err: unknown) {
      console.error("Classroom verification network error:", err);
      setErrorMessage(
        "A network error occurred while verifying your session. Please check your connection and try again.",
      );
      setIsSubmitting(false);
    }
  };

  return (
    <div className="classroom-shell min-h-screen flex flex-col justify-between">
      {/* Brand Header */}
      <header className="classroom-header px-4 sm:px-6 py-3.5 sm:py-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Image
            src="/mustarred-logo-image.png"
            alt="Mustarred"
            width={120}
            height={32}
            className="h-7 sm:h-8 w-auto object-contain"
            priority
          />
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 flex items-center justify-center px-4 py-6 sm:p-6 lg:p-8">
        <div className="w-full max-w-[440px]">
          {/* Portal Card */}
          <div className="classroom-card rounded-2xl shadow-sm p-5 sm:p-8">
            <div className="mb-5 sm:mb-6">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#202722]">
                {assessmentTitle ?? "Classroom Assessment"}
              </h1>
              <p className="text-sm text-[#66716a] mt-1.5 leading-relaxed">
                Enter your assigned participant details to start or resume your assessment.
              </p>
            </div>

            {/* Assessment Info Highlights */}
            <div className="mb-5 sm:mb-6 bg-[#f8f7f2] border border-[#e5e4dc] rounded-xl px-4 py-3 text-xs text-[#66716a] space-y-1">
              <div className="font-semibold text-[#202722]">
                {durationMinutes}-minute timed assessment
              </div>
              <div>Answers save automatically · One sitting per participant</div>
            </div>

            {/* Error Banner */}
            {errorMessage && (
              <div
                className="mb-6 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5 animate-in fade-in duration-200"
                role="alert"
              >
                <svg
                  className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5"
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
                <div className="flex-1 leading-relaxed">{errorMessage}</div>
              </div>
            )}

            {/* Form */}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="fullName"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id="fullName"
                  name="fullName"
                  type="text"
                  autoComplete="name"
                  required
                  disabled={isSubmitting}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Alex Morgan"
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-white border border-[#d6d4ca] rounded-xl text-sm text-[#202722] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#214f3c] focus:border-transparent transition disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>

              <div>
                <label
                  htmlFor="email"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  disabled={isSubmitting}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex.morgan@example.com"
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-white border border-[#d6d4ca] rounded-xl text-sm text-[#202722] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#214f3c] focus:border-transparent transition disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="classroom-btn-primary w-full min-h-[46px] mt-2 py-3 px-4 font-medium text-sm rounded-xl shadow-sm flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <svg
                      className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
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
                    <span>Verifying Session...</span>
                  </>
                ) : (
                  <>
                    <span>Begin or Resume Assessment</span>
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M14 5l7 7m0 0l-7 7m7-7H3"
                      />
                    </svg>
                  </>
                )}
              </button>
            </form>
          </div>

          <p className="text-center text-xs text-slate-500 mt-6">
            Need assistance? Please reach out to your assessment coordinator.
          </p>
        </div>
      </main>

      {/* Brand Footer */}
      <footer className="border-t border-[#e5e4dc] py-4 text-center text-xs text-slate-500">
        Mustarred Classroom Assessment Platform &copy; {new Date().getFullYear()}
      </footer>
    </div>
  );
}
