import type { prisma } from "../prisma";

type Database = typeof prisma;
const include = {
  student: { select: { id: true, username: true, displayName: true, role: true } },
  evaluation: true,
} as const;

// The HTTP adapter times out after one minute. A dead process cannot clear
// its claim, so an explicit retry may take over after a longer grace period.
export function expiredClaim() {
  return { status: "evaluating" as const, updatedAt: { lte: new Date(Date.now() - 5 * 60_000) } };
}

// Match the Python provider's Unicode character limits, including non-BMP text.
export function fitsAgent(value: string, limit: number) {
  return value.length <= limit || Array.from(value).length <= limit;
}

export function validAssignmentSize(title: string, question: string, instructions?: string | null) {
  return fitsAgent(title, 500) && fitsAgent(question, 50_000) && fitsAgent(instructions ?? "", 50_000);
}

/** HTTP and Mattermost must reserve the same submission row before retiring a report. */
export async function submitAnswer(
  database: Database,
  data: { assignmentId: string; studentId: string; answer: string },
) {
  const { assignmentId, studentId } = data;
  const answer = data.answer.trim();
  if (!answer || !fitsAgent(answer, 200_000)) return { kind: "invalid" } as const;
  try {
    return await database.$transaction(async (tx) => {
      const assignment = await tx.assignment.findUnique({
        where: { id: assignmentId },
        select: { id: true, title: true, status: true },
      });
      if (!assignment) return { kind: "missing" } as const;
      if (assignment.status !== "published") return { kind: "closed" } as const;
      const existing = await tx.submission.findUnique({
        where: { assignmentId_studentId: { assignmentId, studentId } },
        select: { id: true, updatedAt: true },
      });
      if (!existing) {
        const submission = await tx.submission.create({
          data: { assignmentId, studentId, answer }, include,
        });
        return { kind: "saved", created: true, submission, assignment } as const;
      }
      const reserved = await tx.submission.updateMany({
        where: { ...existing, OR: [{ status: { not: "evaluating" } }, expiredClaim()] },
        data: {
          answer, submittedAt: new Date(), status: "submitted",
          // Keep consecutive revisions distinct even on the same clock tick.
          updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
        },
      });
      if (reserved.count !== 1) return { kind: "busy" } as const;
      // Prior audit snapshots remain attached to the submission (ON DELETE SET NULL).
      await tx.evaluation.deleteMany({ where: { submissionId: existing.id } });
      const submission = await tx.submission.findUniqueOrThrow({ where: { id: existing.id }, include });
      return { kind: "saved", created: false, submission, assignment } as const;
    });
  } catch (error) {
    // Two first submissions can race on the unique (assignment, student) pair.
    if (error instanceof Error && "code" in error && error.code === "P2002") {
      return { kind: "busy" } as const;
    }
    throw error;
  }
}
