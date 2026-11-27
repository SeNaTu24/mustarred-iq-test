import type { Metadata } from "next";
import { ClassroomAssessmentClient } from "./classroom-assessment-client";

export const metadata: Metadata = {
  title: "Classroom Assessment Session | Mustarred",
  description: "Complete your Mustarred Classroom timed evaluation.",
};

export default async function ClassroomAssessmentPage({
  params,
}: {
  params: Promise<{ participantId: string }>;
}) {
  const { participantId } = await params;
  return <ClassroomAssessmentClient participantId={participantId} />;
}
