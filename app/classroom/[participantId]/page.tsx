import type { Metadata } from "next";
import { Suspense } from "react";
import { ClassroomAssessmentClient } from "./classroom-assessment-client";

export const metadata: Metadata = {
  title: "Classroom Assessment Session | Mustarred",
  description: "Complete your Mustarred Classroom timed evaluation.",
};

export default function ClassroomAssessmentPage({
  params,
}: {
  params: Promise<{ participantId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="classroom-shell min-h-screen flex flex-col items-center justify-center p-6">
          <div className="classroom-card rounded-2xl p-8 shadow-sm max-w-sm w-full text-center">
            <h2 className="text-lg font-semibold text-[#202722]">
              Loading Assessment
            </h2>
            <p className="text-xs text-[#66716a] mt-1" role="status">
              Loading your assessment…
            </p>
          </div>
        </div>
      }
    >
      <ResolvedClassroomAssessmentPage params={params} />
    </Suspense>
  );
}

async function ResolvedClassroomAssessmentPage({
  params,
}: {
  params: Promise<{ participantId: string }>;
}) {
  const { participantId } = await params;
  return <ClassroomAssessmentClient participantId={participantId} />;
}
