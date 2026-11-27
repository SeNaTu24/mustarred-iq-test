import type { Metadata } from "next";
import { Suspense } from "react";
import { RecruiterParticipantDetail } from "./recruiter-participant-detail";

export const metadata: Metadata = {
  title: "Classroom Participant Detail | Recruiter | Mustarred",
  description: "Inspect classroom participant sitting details, answers, and rubric evaluation.",
};

export default function RecruiterClassroomParticipantPage({
  params,
}: {
  params: Promise<{ participantId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <main className="recruiter-page">
          <p role="status">Loading participant assessment details…</p>
        </main>
      }
    >
      <ResolvedParticipantPage params={params} />
    </Suspense>
  );
}

async function ResolvedParticipantPage({
  params,
}: {
  params: Promise<{ participantId: string }>;
}) {
  const { participantId } = await params;
  return <RecruiterParticipantDetail participantId={participantId} />;
}
