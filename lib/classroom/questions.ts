import "server-only";

import { randomInt } from "node:crypto";
import type {
  ClassroomNavigationMode,
  ClassroomQuestion,
  PublicClassroomQuestion,
} from "./types";

/**
 * PROVISIONAL CLASSROOM ASSESSMENT CONFIGURATION
 *
 * NOTE: This question set is provisional practice material intended for architecture,
 * integration testing, and MVP workflow demonstration. The question structure, prompts,
 * answer formats, and marking weights are subject to final CEO review and approval.
 */

export const PROVISIONAL_ASSESSMENT_KEY = "mustarred-classroom-provisional-v1";
export const PROVISIONAL_ASSESSMENT_TITLE =
  "Mustarred Classroom Technical & Analytical Evaluation (Provisional)";
export const PROVISIONAL_ASSESSMENT_DESCRIPTION =
  "A provisional timed assessment testing system architecture, concurrency, and technical problem-solving.";
export const PROVISIONAL_ASSESSMENT_DURATION_MINUTES = 20;

export const DEMO_V2_ASSESSMENT_KEY = "mustarred-classroom-demo-v2";
export const DEMO_V2_ASSESSMENT_TITLE =
  "Mustarred Classroom Professional Assessment";
export const DEMO_V2_ASSESSMENT_DESCRIPTION =
  "A timed professional evaluation covering data protection governance, incident response, regulatory advisory, cross-border transfers, and AI governance.";
export const DEMO_V2_ASSESSMENT_DURATION_MINUTES = 20;

export const MCQ_V3_ASSESSMENT_KEY = "mustarred-classroom-mcq-v3";
export const MCQ_V3_ASSESSMENT_TITLE =
  "Mustarred Classroom Timed Assessment";
export const MCQ_V3_ASSESSMENT_DESCRIPTION =
  "A 10-question multiple-choice evaluation with a 20-second timer per question and forward-only navigation.";
export const MCQ_V3_DURATION_MINUTES = 5;
export const MCQ_V3_QUESTION_SECONDS = 20;

export const ACTIVE_CLASSROOM_ASSESSMENT_KEY = MCQ_V3_ASSESSMENT_KEY;

/**
 * Full server-side question bank.
 * NEVER send these objects directly to test-takers: answerKey and markingGuide
 * are confidential and reserved strictly for recruiters/evaluators.
 */
export const PROVISIONAL_QUESTIONS: ClassroomQuestion[] = [
  {
    id: "CQ-01",
    section: "Section A: Architecture & Invariants",
    title: "Question 1: Database Row Locking",
    type: "multiple_choice",
    prompt:
      "In an assessment system handling concurrent autosave requests and final submissions, why is acquiring a row lock (FOR UPDATE) on the participant record necessary before validating the deadline and updating answers?",
    options: [
      {
        id: "A",
        label:
          "To allow multiple browser tabs of the same candidate to write conflicting answers simultaneously.",
      },
      {
        id: "B",
        label:
          "To bypass foreign key checks between participants and submission tables.",
      },
      {
        id: "C",
        label:
          "To serialize concurrent updates and prevent an autosave from modifying answers after submission or expiry wins.",
      },
      {
        id: "D",
        label:
          "To speed up database indexing by disabling constraint triggers during the session.",
      },
    ],
    maxScore: 2,
    answerKey: "C",
    markingGuide:
      "Award 2 points for option C. Option C correctly explains that serializing participant updates prevents race conditions between autosave, submission, and expiry. Zero points for any other selection.",
  },
  {
    id: "CQ-02",
    section: "Section A: Architecture & Invariants",
    title: "Question 2: Concurrency & Autosave Buffering",
    type: "short_text",
    prompt:
      "Describe how a client-side debounced autosaver should handle an unexpected network timeout to ensure unsaved candidate drafts are not lost.",
    maxScore: 4,
    answerKey: [
      "retain draft in pending map",
      "version check",
      "retry on reconnection",
      "prevent overwrite with older state",
    ],
    markingGuide:
      "Award up to 4 points:\n- 1 point: Retaining the unpersisted draft in local pending memory rather than discarding it.\n- 1 point: Tracking version numbers so subsequent keystrokes don't get superseded by late responses.\n- 1 point: Retrying the save on connection restoration or flushing upon explicit submission.\n- 1 point: Visual feedback to the candidate showing an unsaved/pending state indicator.",
  },
  {
    id: "CQ-03",
    section: "Section B: Security & Session Isolation",
    title: "Question 3: Session Token Storage",
    type: "multiple_choice",
    prompt:
      "When authenticating an unauthenticated classroom participant who has no login account, which session-token storage strategy satisfies the highest security bar?",
    options: [
      {
        id: "A",
        label:
          "Store the raw token in localStorage and pass the stored SHA-256 hash in request headers.",
      },
      {
        id: "B",
        label:
          "Store the raw token in an HttpOnly, Secure, SameSite=Lax cookie; have the server compute the SHA-256 hash before RPC lookup.",
      },
      {
        id: "C",
        label:
          "Pass the raw access token in URL query parameters on every request so links can be shared freely.",
      },
      {
        id: "D",
        label:
          "Store the plaintext session token directly in the database without hashing.",
      },
    ],
    maxScore: 2,
    answerKey: "B",
    markingGuide:
      "Award 2 points for option B. Option B eliminates XSS token exfiltration (HttpOnly) and prevents client spoofing by keeping the hash derivation server-side. Zero points for other options.",
  },
  {
    id: "CQ-04",
    section: "Section C: Resilience & Incident Recovery",
    title: "Question 4: Handling Mid-Session Interruptions",
    type: "scenario",
    prompt:
      "A participant's browser unexpectedly crashes 10 minutes into a 20-minute assessment. They reopen the classroom URL within 2 minutes. Explain the correct system behavior regarding their session token, elapsed timer, and saved answers.",
    maxScore: 5,
    answerKey:
      "Resume session using matching cookie, maintain original wall-clock deadline without timer extension, restore saved answers.",
    markingGuide:
      "Award up to 5 points:\n- 1 point: Verifying the participant's identity against the approved record.\n- 2 points: Validating the existing session token from the participant-scoped cookie without issuing an unauthorized new session.\n- 1 point: Strictly enforcing the original server-side deadline (expires_at) without resetting or extending the timer.\n- 1 point: Restoring all previously persisted answers so the participant can continue seamlessly.",
  },
  {
    id: "CQ-05",
    section: "Section D: Technical Communication & Evaluation",
    title: "Question 5: Trade-Off Analysis",
    type: "long_text",
    prompt:
      "Analyze the trade-offs between fully automated objective scoring (multiple choice/automated unit tests) versus manual recruiter/CEO evaluation for senior engineering candidates. When should an organization transition between the two?",
    maxScore: 5,
    markingGuide:
      "Award up to 5 points:\n- 2 points: Contrasting throughput and consistency of automated scoring against depth and reasoning insight of manual evaluation.\n- 2 points: Identifying recruitment stages (e.g. early top-of-funnel screening vs late-stage executive calibration).\n- 1 point: Discussing evaluator bias and the necessity of structured marking rubrics and immutable audit trails.",
  },
];

/**
 * Demo v2 question bank (20 points total).
 * Grounded in the Nigeria Data Protection Act (NDPA) 2023 and NDPC GAID 2025.
 */
export const DEMO_V2_QUESTIONS: ClassroomQuestion[] = [
  {
    id: "CQ-01",
    section: "Section A: Data Protection & DPO Governance",
    title: "DPO Independence & Conflict of Interest",
    type: "multiple_choice",
    prompt:
      "A fast-growing Nigerian fintech (classified as a Data Controller of Major Importance under the NDPA 2023) is preparing for its annual compliance audit. To keep headcount lean, the CEO proposes designating the Head of Growth as the company's Data Protection Officer (DPO). As external compliance advisor, how should you evaluate this proposal under the NDPA 2023 and NDPC GAID 2025?",
    options: [
      {
        id: "A",
        label:
          "Reject the proposal outright because the NDPA 2023 imposes an automatic prohibition on a DPO holding any commercial or operational role within the same organization.",
      },
      {
        id: "B",
        label:
          "Approve the appointment automatically, provided the Head of Growth reports to the Chief Technology Officer rather than the CEO and signs an internal confidentiality undertaking.",
      },
      {
        id: "C",
        label:
          "Assess the Head of Growth's actual duties and decision-making authority: dual roles are permitted only where they do not create a conflict of interest, so they cannot serve as DPO if their growth role determines the purposes and means of personal data processing or requires auditing their own decisions; where that conflict exists, recommend an unconflicted officer reporting to highest management or an external DPO.",
      },
      {
        id: "D",
        label:
          "Defer the conflict-of-interest review until the next annual audit, as DPO independence obligations under the GAID 2025 apply only when the organization processes sensitive health or biometric data.",
      },
    ],
    maxScore: 2,
    answerKey: "C",
    markingGuide:
      "Award 2 points for option C. Under the NDPA 2023 and NDPC GAID 2025, a DPO may hold other duties provided there is no conflict of interest—requiring an assessment of actual decision-making authority over the purposes and means of processing and self-auditing risk, rather than an automatic ban on all commercial roles. Zero points for any other selection.",
  },
  {
    id: "CQ-02",
    section: "Section B: Data Breach & Incident Response",
    title: "Unauthorized Bucket Access & Breach Notification Thresholds",
    type: "multiple_choice",
    prompt:
      "At 08:30 on a Tuesday, a Lagos-based healthtech platform discovers that an unauthorized actor accessed a cloud backup bucket containing 14,000 patient names, phone numbers, and diagnostic summaries. By 14:00, engineering revokes the compromised credentials and secures the bucket, but incomplete access logs mean the team cannot yet confirm whether files were exfiltrated or only listed. The COO wants to wait 10 days for full forensic certainty before notifying anyone. What should you advise under the NDPA 2023 and GAID 2025?",
    options: [
      {
        id: "A",
        label:
          "Wait until forensic investigators confirm actual exfiltration before notifying the NDPC or affected patients, because suspected access without proven download is never notifiable.",
      },
      {
        id: "B",
        label:
          "Evaluate whether the incident is likely to result in a risk to data subjects' rights and freedoms (triggering NDPC notification within 72 hours of awareness, using phased updates while forensics continue) and separately assess whether it poses a high risk to individuals (requiring prompt notification to affected patients without undue delay, rather than treating every health-data exposure identically or waiting 10 days for certainty).",
      },
      {
        id: "C",
        label:
          "Notify affected patients immediately by email today, but withhold notification from the NDPC until the final root-cause forensic report is signed off.",
      },
      {
        id: "D",
        label:
          "Document the incident only in the internal breach register, because revoking credentials within 6 hours automatically eliminates any statutory notification obligation.",
      },
    ],
    maxScore: 2,
    answerKey: "B",
    markingGuide:
      "Award 2 points for option B. Option B accurately distinguishes the 72-hour NDPC notification threshold (likely risk to rights and freedoms, with phased updates where forensics are ongoing) from the high-risk threshold for notifying affected individuals without undue delay, and evaluates actual exposure rather than assuming identical obligations or delaying 10 days. Zero points for any other selection.",
  },
  {
    id: "CQ-03",
    section: "Section C: Regulatory Compliance & Commercial Pressure",
    title: "Product Launch Under Incomplete Compliance",
    type: "short_text",
    prompt:
      'A B2B SaaS client in Lagos is 72 hours away from launching an employee-monitoring feature that records screen activity and keystrokes for remote workers. The VP of Product insists the feature is already sold to two enterprise clients and tells you: "Just add a line to the privacy policy after launch—we cannot delay revenue." What are your immediate priorities and risk-based recommendation before launch?',
    maxScore: 4,
    answerKey: [
      "Post-launch privacy notice cannot cure unlawful or disproportionate processing",
      "Assess whether processing is likely to result in high risk requiring a DPIA",
      "Apply necessity, proportionality, and data minimization; note employee consent limits",
      "Recommend phased or risk-mitigated launch (hold high-risk telemetry, ship compliant scope)",
    ],
    markingGuide:
      "Award up to 4 points for defensible professional reasoning and a practical risk-based recommendation:\n- 1 point: Explains clearly why a post-launch privacy notice update cannot substitute for lawful basis, necessity, and pre-launch compliance.\n- 1 point: Assesses whether systematic/intrusive employee monitoring is likely to result in high risk to rights and freedoms, triggering a pre-deployment DPIA under the NDPA 2023 / GAID 2025 (rather than claiming all employee monitoring automatically requires one).\n- 1 point: Applies proportionality and data minimization (challenging continuous keystroke/screen capture) and notes power-imbalance limits on employee consent.\n- 1 point: Proposes a commercially practical, risk-based path (e.g., decoupling/holding the high-risk telemetry module pending DPIA and safeguards while shipping compliant core features on schedule).",
  },
  {
    id: "CQ-04",
    section: "Section D: Legal & Contractual Advisory",
    title: "Cross-Border Data Transfer to a US Vendor",
    type: "short_text",
    prompt:
      "Your client, a Nigerian HR-tech company, plans to onboard a US-based payroll analytics vendor that will process Nigerian employees' bank details, tax IDs, and salary records on US servers. The vendor refuses to negotiate its standard click-wrap terms, which contain no Data Processing Agreement (DPA) or cross-border transfer safeguards. How do you advise the client, and what must be satisfied before any personal data is transferred?",
    maxScore: 4,
    answerKey: [
      "Block transfer on bare click-wrap terms; apply NDPA Part VIII / GAID 2025 transfer conditions",
      "Distinguish adequacy decisions, appropriate safeguards (SCCs/BCRs), and narrow derogations",
      "Signing a DPA/SCC alone does not make transfer lawful without enforceability, security assessment, and underlying lawful basis",
      "Require compliant DPA + safeguards + supplementary controls or select alternative vendor",
    ],
    markingGuide:
      "Award up to 4 points:\n- 1 point: Accurately explains the NDPA 2023 / GAID 2025 cross-border transfer framework: transfers require an NDPC adequacy decision, appropriate safeguards (e.g., SCCs, binding corporate rules, or approved contractual instruments), or a strictly applicable statutory derogation (noting consent/derogations are weak for routine, ongoing bulk payroll).\n- 1 point: Explicitly recognizes that merely signing a DPA or SCCs does not automatically make a transfer lawful—the controller must still verify practical enforceability, assess vendor security and destination-country access risks, apply supplementary technical measures, and have a valid underlying lawful basis.\n- 1 point: Identifies concrete contractual and governance prerequisites (binding DPA terms, sub-processor controls, encryption/access safeguards, privacy notice and RoPA updates).\n- 1 point: Provides clear, actionable advice (do not transfer on click-wrap terms; require compliant safeguards or choose an alternative vendor/region).",
  },
  {
    id: "CQ-05",
    section: "Section E: AI Governance & Accountability",
    title: "Automated Credit-Scoring Deployment Review",
    type: "scenario",
    prompt:
      "A Nigerian microfinance bank plans to deploy a third-party AI credit-scoring model to automate loan approvals and rejections for SME applicants. Early pilot testing reveals three issues:\n1. Applicants from two geographic regions are rejected at nearly twice the rate of similar applicants elsewhere, despite comparable cashflow.\n2. The vendor claims the model is proprietary and refuses to disclose feature weights or provide applicant-level rejection reasons.\n3. Operations proposes removing human review entirely for loans under ₦5 million to cut turnaround time from 48 hours to 5 minutes.\n\nAs Lead AI Governance & Compliance Advisor, provide a structured assessment covering:\n(a) How the NDPA 2023 and GAID 2025 distinguish decisions based solely on automated processing from AI-assisted decisions involving meaningful human judgement, including the conditions/exceptions for solely automated decisions, the separate risk-based DPIA requirement, and the safeguards that apply.\n(b) Key fairness, transparency, and controller accountability risks raised by the pilot findings.\n(c) Concrete pre-go-live controls and a practical, phased recommendation for executive leadership.",
    maxScore: 8,
    answerKey:
      "Distinguish solely automated decisions with legal/significant effects (exceptions vs. risk-based DPIA vs. mandatory safeguards like human intervention and contestation) from AI-assisted human judgement; address regional proxy bias, vendor opacity, controller accountability, and recommend shadow/human-assisted rollout.",
    markingGuide:
      "Award up to 8 points:\n- 2 points (NDPA/GAID Automated Decision-Making Analysis): Accurately distinguishes decisions based solely on automated processing producing legal or similarly significant effects from AI-assisted decisions involving meaningful human judgement (not rubber-stamping); clearly separates the statutory exceptions permitting solely automated decisions (contractual necessity, legal authorization, explicit consent) from the risk-based DPIA requirement for high-risk processing and the mandatory safeguards (right to obtain human intervention, express view, contest decision, and transparency).\n- 2 points (Fairness, Transparency & Controller Accountability): Diagnoses regional proxy-discrimination risk, explains why vendor refusal to provide applicant-level rejection reasons undermines explainability and contestation rights, and confirms the bank retains controller accountability despite outsourcing.\n- 2 points (Pre-Go-Live Controls): Specifies concrete controls (risk-based DPIA, pre-deployment bias/proxy testing, vendor SLAs for reason codes and auditability, human override/appeal workflow, ongoing drift monitoring).\n- 2 points (Phased Executive Recommendation): Rejects immediate zero-human-review automation for loans under ₦5M and recommends a practical phased rollout (shadow mode or human-assisted underwriting first).",
  },
];

export interface ClassroomAssessmentConfig {
  key: string;
  title: string;
  description: string;
  durationMinutes: number;
  navigationMode: ClassroomNavigationMode;
  questionDurationSeconds?: number;
  questions: ClassroomQuestion[];
  maxScore: number;
}

/**
 * Temporary 10-question MCQ bank for mustarred-classroom-mcq-v3 (10 points total).
 * Ready to be replaced with final CEO-approved questions.
 */
export const MCQ_V3_QUESTIONS: ClassroomQuestion[] = [
  {
    id: "CQ-01",
    section: "Data Protection & DPO Governance",
    title: "DPO Conflict of Interest",
    type: "multiple_choice",
    prompt:
      "Under the NDPA 2023 and GAID 2025, when does holding an operational role disqualify an internal staff member from serving as DPO?",
    options: [
      { id: "A", label: "Whenever they hold any non-legal title in the company." },
      { id: "B", label: "When their other role determines the purposes and means of processing or requires auditing their own decisions." },
      { id: "C", label: "Only when the company processes biometric data." },
      { id: "D", label: "Never, as long as they report to the CTO." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-02",
    section: "Data Breach & Incident Response",
    title: "NDPC Breach Notification Clock",
    type: "multiple_choice",
    prompt:
      "Within what timeframe must a data controller notify the NDPC after becoming aware of a personal data breach likely to result in a risk to rights and freedoms?",
    options: [
      { id: "A", label: "Within 24 hours of initial suspicion." },
      { id: "B", label: "Within 72 hours of becoming aware of the breach." },
      { id: "C", label: "Within 14 business days after forensics conclude." },
      { id: "D", label: "Only during the annual compliance audit." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-03",
    section: "Data Breach & Incident Response",
    title: "Notifying Affected Individuals",
    type: "multiple_choice",
    prompt:
      "When is a controller required to communicate a personal data breach directly to affected data subjects without undue delay?",
    options: [
      { id: "A", label: "Only if the regulator issues a public enforcement notice." },
      { id: "B", label: "When the breach is likely to result in a high risk to the rights and freedoms of the individuals." },
      { id: "C", label: "For every security alert, including blocked login attempts." },
      { id: "D", label: "Only when financial account numbers are lost." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-04",
    section: "Regulatory Compliance",
    title: "High-Risk Processing & DPIA",
    type: "multiple_choice",
    prompt:
      "Before deploying a new processing activity likely to result in a high risk to data subjects' rights and freedoms, what must the controller complete?",
    options: [
      { id: "A", label: "A Data Protection Impact Assessment (DPIA)." },
      { id: "B", label: "A post-launch privacy policy footnote." },
      { id: "C", label: "A press release to customers." },
      { id: "D", label: "A verbal sign-off from the sales lead." },
    ],
    maxScore: 1,
    answerKey: "A",
    markingGuide: "Award 1 point for option A. Zero points for any other selection.",
  },
  {
    id: "CQ-05",
    section: "Lawful Basis",
    title: "Employee Consent Reliability",
    type: "multiple_choice",
    prompt:
      "Why is relying on employee consent problematic for routine workplace monitoring?",
    options: [
      { id: "A", label: "Consent cannot be documented electronically." },
      { id: "B", label: "The employer-employee power imbalance makes freely given consent difficult to establish." },
      { id: "C", label: "Employees are excluded from data protection laws." },
      { id: "D", label: "Consent expires after 24 hours." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-06",
    section: "Cross-Border Data Transfers",
    title: "Transfer Safeguards",
    type: "multiple_choice",
    prompt:
      "In the absence of an NDPC adequacy decision, which mechanism can support a lawful cross-border transfer of personal data?",
    options: [
      { id: "A", label: "Unnegotiated vendor click-wrap terms with no data protection clauses." },
      { id: "B", label: "Appropriate safeguards such as approved Standard Contractual Clauses alongside practical enforceability and security controls." },
      { id: "C", label: "Storing backups in an unencrypted public bucket." },
      { id: "D", label: "Internal verbal approval by the engineering team." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-07",
    section: "Vendor & Processor Governance",
    title: "Controller Accountability",
    type: "multiple_choice",
    prompt:
      "If a third-party cloud vendor processes customer personal data on behalf of a Nigerian fintech, who remains primarily accountable to data subjects for lawful processing?",
    options: [
      { id: "A", label: "The cloud vendor exclusively." },
      { id: "B", label: "The fintech as data controller, alongside processor obligations." },
      { id: "C", label: "The telecommunications provider." },
      { id: "D", label: "Neither party if the contract disclaims liability." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-08",
    section: "AI Governance & Accountability",
    title: "Solely Automated Decisions",
    type: "multiple_choice",
    prompt:
      "What distinguishes an AI-assisted decision from a decision based solely on automated processing?",
    options: [
      { id: "A", label: "Whether a human exercises meaningful judgement and authority to override the model output." },
      { id: "B", label: "Whether the model runs on a cloud server or on-premise." },
      { id: "C", label: "Whether the output score is displayed as a percentage." },
      { id: "D", label: "Whether the vendor uses neural networks." },
    ],
    maxScore: 1,
    answerKey: "A",
    markingGuide: "Award 1 point for option A. Zero points for any other selection.",
  },
  {
    id: "CQ-09",
    section: "AI Governance & Accountability",
    title: "Safeguards for Automated Decisions",
    type: "multiple_choice",
    prompt:
      "When a solely automated decision producing legal or similarly significant effects is permitted under an exception, which safeguard must still be provided?",
    options: [
      { id: "A", label: "Keeping rejection reasons completely secret." },
      { id: "B", label: "The right to obtain human intervention, express a point of view, and contest the decision." },
      { id: "C", label: "Disabling all audit logs." },
      { id: "D", label: "Requiring applicants to waive statutory rights." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
  {
    id: "CQ-10",
    section: "Data Minimization",
    title: "Proportionality in Product Design",
    type: "multiple_choice",
    prompt:
      "Which approach best reflects data minimization when designing a remote-work productivity feature?",
    options: [
      { id: "A", label: "Capturing continuous keystrokes and webcam photos by default." },
      { id: "B", label: "Limiting collection strictly to the least intrusive metrics necessary for the stated purpose." },
      { id: "C", label: "Retaining all raw telemetry indefinitely for unspecified future uses." },
      { id: "D", label: "Collecting personal browsing history outside work hours." },
    ],
    maxScore: 1,
    answerKey: "B",
    markingGuide: "Award 1 point for option B. Zero points for any other selection.",
  },
];

export const CLASSROOM_ASSESSMENTS: Record<string, ClassroomAssessmentConfig> = {
  [PROVISIONAL_ASSESSMENT_KEY]: {
    key: PROVISIONAL_ASSESSMENT_KEY,
    title: PROVISIONAL_ASSESSMENT_TITLE,
    description: PROVISIONAL_ASSESSMENT_DESCRIPTION,
    durationMinutes: PROVISIONAL_ASSESSMENT_DURATION_MINUTES,
    navigationMode: "free",
    questions: PROVISIONAL_QUESTIONS,
    maxScore: PROVISIONAL_QUESTIONS.reduce((sum, q) => sum + q.maxScore, 0),
  },
  [DEMO_V2_ASSESSMENT_KEY]: {
    key: DEMO_V2_ASSESSMENT_KEY,
    title: DEMO_V2_ASSESSMENT_TITLE,
    description: DEMO_V2_ASSESSMENT_DESCRIPTION,
    durationMinutes: DEMO_V2_ASSESSMENT_DURATION_MINUTES,
    navigationMode: "free",
    questions: DEMO_V2_QUESTIONS,
    maxScore: DEMO_V2_QUESTIONS.reduce((sum, q) => sum + q.maxScore, 0),
  },
  [MCQ_V3_ASSESSMENT_KEY]: {
    key: MCQ_V3_ASSESSMENT_KEY,
    title: MCQ_V3_ASSESSMENT_TITLE,
    description: MCQ_V3_ASSESSMENT_DESCRIPTION,
    durationMinutes: MCQ_V3_DURATION_MINUTES,
    navigationMode: "sequential_irreversible",
    questionDurationSeconds: MCQ_V3_QUESTION_SECONDS,
    questions: MCQ_V3_QUESTIONS,
    maxScore: MCQ_V3_QUESTIONS.reduce((sum, q) => sum + q.maxScore, 0),
  },
};

/**
 * Generates a cryptographically randomized permutation of question IDs using Fisher-Yates.
 */
export function generateRandomQuestionOrder(
  questions: ClassroomQuestion[],
): string[] {
  const ids = questions.map((q) => q.id);
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = ids[i];
    ids[i] = ids[j];
    ids[j] = tmp;
  }
  return ids;
}

/**
 * Reorders an assessment's questions according to a persisted question_order array.
 */
export function orderQuestionsByPersistedOrder(
  questions: ClassroomQuestion[],
  questionOrder?: string[] | null,
): ClassroomQuestion[] {
  if (!questionOrder || questionOrder.length === 0) {
    return questions;
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  const ordered: ClassroomQuestion[] = [];
  for (const id of questionOrder) {
    const match = byId.get(id);
    if (match) {
      ordered.push(match);
    }
  }
  return ordered.length === questions.length ? ordered : questions;
}

export function getClassroomAssessmentByKey(
  assessmentKey: string,
): ClassroomAssessmentConfig | undefined {
  return CLASSROOM_ASSESSMENTS[assessmentKey];
}

export function getActiveClassroomAssessment(): ClassroomAssessmentConfig {
  return CLASSROOM_ASSESSMENTS[ACTIVE_CLASSROOM_ASSESSMENT_KEY];
}

/**
 * Calculates the total maximum score for the provisional question set.
 */
export function calculateClassroomMaxScore(
  questions: ClassroomQuestion[] = PROVISIONAL_QUESTIONS,
): number {
  return questions.reduce((sum, q) => sum + q.maxScore, 0);
}

/**
 * Sanitizes a server-side question for public delivery to participants.
 * Strips confidential answer keys, marking guides, and evaluation notes.
 */
export function sanitizePublicQuestion(
  question: ClassroomQuestion,
): PublicClassroomQuestion {
  return {
    id: question.id,
    section: question.section,
    title: question.title,
    prompt: question.prompt,
    type: question.type,
    options: question.options ? question.options.map((opt) => ({ ...opt })) : undefined,
    maxScore: question.maxScore,
  };
}

/**
 * Returns the array of public questions safe for browser consumption.
 */
export function getPublicClassroomQuestions(
  questions: ClassroomQuestion[] = PROVISIONAL_QUESTIONS,
): PublicClassroomQuestion[] {
  return questions.map(sanitizePublicQuestion);
}

/**
 * Retrieves the full server-side question definition by ID.
 * Restricted to server-side marking and evaluation workflows.
 */
export function getClassroomQuestionById(
  questionId: string,
  questions: ClassroomQuestion[] = PROVISIONAL_QUESTIONS,
): ClassroomQuestion | undefined {
  return questions.find((q) => q.id === questionId);
}

export const MAX_ANSWERS_PAYLOAD_BYTES = 65536; // 64 KB total JSON size
export const MAX_SHORT_TEXT_LENGTH = 1000; // 1,000 characters
export const MAX_LONG_TEXT_LENGTH = 15000; // 15,000 characters (~2,500 words)
export const MAX_SAFE_CLIENT_SEQUENCE = 9007199254740991; // Number.MAX_SAFE_INTEGER, safely within Postgres signed bigint

export type AnswersValidationResult =
  | { valid: true; sanitizedAnswers: Record<string, unknown> }
  | { valid: false; error: string };

/**
 * Validates and sanitizes a complete answers payload for autosave or final submission.
 * - Rejects non-objects, arrays, and null.
 * - Enforces total serialized payload size limit (64 KB).
 * - Strictly requires valid _client_seq metadata (safe non-negative integer <= MAX_SAFE_CLIENT_SEQUENCE).
 * - Rejects any unknown question IDs or keys.
 * - Strictly validates answer types and per-question length/option bounds.
 */
export function validateClassroomAnswersPayload(
  rawAnswers: unknown,
  questions: ClassroomQuestion[] = PROVISIONAL_QUESTIONS,
): AnswersValidationResult {
  if (
    !rawAnswers ||
    typeof rawAnswers !== "object" ||
    Array.isArray(rawAnswers)
  ) {
    return {
      valid: false,
      error: "Answers payload must be a valid non-empty JSON object.",
    };
  }

  // 1. Enforce total serialized payload size
  let serialized: string;
  try {
    serialized = JSON.stringify(rawAnswers);
  } catch {
    return { valid: false, error: "Answers payload is not serializable to JSON." };
  }

  if (serialized.length > MAX_ANSWERS_PAYLOAD_BYTES) {
    return {
      valid: false,
      error: `Answers payload exceeds maximum allowed size (${MAX_ANSWERS_PAYLOAD_BYTES} bytes).`,
    };
  }

  const entries = rawAnswers as Record<string, unknown>;
  const questionMap = new Map(questions.map((q) => [q.id, q]));
  const sanitized: Record<string, unknown> = {};

  // 2. Strictly require valid _client_seq
  if (!("_client_seq" in entries)) {
    return {
      valid: false,
      error: "Missing required _client_seq metadata in answers payload.",
    };
  }

  const seqVal = entries._client_seq;
  if (
    typeof seqVal !== "number" ||
    !Number.isSafeInteger(seqVal) ||
    seqVal < 0 ||
    seqVal > MAX_SAFE_CLIENT_SEQUENCE
  ) {
    return {
      valid: false,
      error: `Invalid _client_seq metadata: must be a safe non-negative integer between 0 and ${MAX_SAFE_CLIENT_SEQUENCE}.`,
    };
  }
  sanitized._client_seq = seqVal;

  // 3. Reject unknown keys and validate question answers
  for (const [key, value] of Object.entries(entries)) {
    if (key === "_client_seq") {
      continue;
    }

    const question = questionMap.get(key);
    if (!question) {
      return {
        valid: false,
        error: `Unknown question ID in answers payload: "${key}".`,
      };
    }

    // 3. Validate answer type and boundaries
    if (value === null || value === undefined) {
      sanitized[key] = null;
      continue;
    }

    if (question.type === "multiple_choice") {
      if (typeof value !== "string") {
        return {
          valid: false,
          error: `Answer for question ${key} must be a string option identifier.`,
        };
      }
      const trimmed = value.trim();
      if (trimmed === "") {
        sanitized[key] = null;
        continue;
      }
      const optionExists = question.options?.some((opt) => opt.id === trimmed);
      if (!optionExists) {
        return {
          valid: false,
          error: `Invalid option "${trimmed}" for question ${key}.`,
        };
      }
      sanitized[key] = trimmed;
    } else if (question.type === "short_text") {
      if (typeof value !== "string") {
        return {
          valid: false,
          error: `Answer for question ${key} must be text.`,
        };
      }
      if (value.length > MAX_SHORT_TEXT_LENGTH) {
        return {
          valid: false,
          error: `Answer for question ${key} exceeds maximum length of ${MAX_SHORT_TEXT_LENGTH} characters.`,
        };
      }
      sanitized[key] = value;
    } else if (
      question.type === "long_text" ||
      question.type === "scenario"
    ) {
      if (typeof value !== "string") {
        return {
          valid: false,
          error: `Answer for question ${key} must be text.`,
        };
      }
      if (value.length > MAX_LONG_TEXT_LENGTH) {
        return {
          valid: false,
          error: `Answer for question ${key} exceeds maximum length of ${MAX_LONG_TEXT_LENGTH} characters.`,
        };
      }
      sanitized[key] = value;
    } else {
      return {
        valid: false,
        error: `Unsupported question type for question ${key}.`,
      };
    }
  }

  return { valid: true, sanitizedAnswers: sanitized };
}

/**
 * Basic format validation for submitted answers.
 * Returns null if valid, or a human-readable validation error string.
 */
export function validateClassroomAnswer(
  question: ClassroomQuestion,
  answer: unknown,
): string | null {
  if (answer === null || answer === undefined) {
    return null; // Empty answer is allowed (unanswered question)
  }

  if (question.type === "multiple_choice") {
    if (typeof answer !== "string") {
      return "Answer must be a selected option identifier.";
    }
    const optionExists = question.options?.some((opt) => opt.id === answer);
    if (!optionExists) {
      return `Invalid option "${answer}" for question ${question.id}.`;
    }
    return null;
  }

  if (question.type === "short_text" || question.type === "long_text" || question.type === "scenario") {
    if (typeof answer !== "string") {
      return "Answer must be text.";
    }
    return null;
  }

  return null;
}
