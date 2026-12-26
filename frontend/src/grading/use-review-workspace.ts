import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Assignment,
  Evaluation,
  EvaluationAudit,
  Submission,
  SubmissionSummary,
} from "../types/grading";
import type { GradingGateway } from "./gateway";
import { gradingGateway } from "./http-adapter";
import {
  calculateAgentStats,
  calculateReviewStats,
  filterAndSortSubmissions,
  selectVisibleAssignments,
  type SubmissionSort,
  type SubmissionStatusFilter,
} from "./review-queue-model";
import { captureWorkspaceAction } from "./workspace-action";

export type EditDraft = {
  score: number;
  grade: Evaluation["grade"];
  correctnessComment: string;
};

export type ReviewWorkspaceOptions = {
  gateway?: GradingGateway;
};

function selectDefaultAssignment(assignments: Assignment[]) {
  return [...assignments].sort(
    (left, right) => right._count.submissions - left._count.submissions,
  )[0]?.id ?? "";
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export function useReviewWorkspace({
  gateway = gradingGateway,
}: ReviewWorkspaceOptions = {}) {
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [summary, setSummary] = useState<SubmissionSummary | null>(null);
  const [assignmentsLoading, setAssignmentsLoading] = useState(true);
  const [queueLoading, setQueueLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [assignmentSearch, setAssignmentSearch] = useState("");
  const [submissionSearch, setSubmissionSearch] = useState("");
  const [statusFilter, setStatusFilter] =
    useState<SubmissionStatusFilter>("all");
  const [gradeFilter, setGradeFilter] = useState<
    "all" | Evaluation["grade"]
  >("all");
  const [sortBy, setSortBy] = useState<SubmissionSort>("newest");
  const [expandedAuditId, setExpandedAuditId] = useState("");
  const [auditLoadingId, setAuditLoadingId] = useState("");
  const [auditBySubmission, setAuditBySubmission] = useState<
    Record<string, EvaluationAudit[]>
  >({});
  const [auditErrors, setAuditErrors] = useState<Record<string, string>>({});

  const editVersion = useRef<number | null>(null);
  const queueRead = useRef(0);
  const listRead = useRef(0);
  const auditRead = useRef(0);
  const activeWrite = useRef<symbol | null>(null);

  function selectAssignment(id: string) {
    if (id === selectedId) return;
    queueRead.current++;
    listRead.current++;
    auditRead.current++;
    activeWrite.current = null;
    setBusyId("");
    setAssignmentsLoading(false);
    setExpandedAuditId("");
    setAuditLoadingId("");
    setError("");
    setNotice("");
    setSummary(null);
    cancelEditing();
    setSelectedId(id);
  }

  useEffect(() => {
    const controller = new AbortController();
    const ticket = ++listRead.current;
    setAssignmentsLoading(true);
    setError("");

    gateway
      .listAssignments(controller.signal)
      .then((data) => {
        if (controller.signal.aborted || ticket !== listRead.current) return;
        setAssignments(data);
        setSelectedId((current) =>
          current && data.some((assignment) => assignment.id === current)
            ? current
            : selectDefaultAssignment(data),
        );
      })
      .catch((requestError) => {
        if (!controller.signal.aborted && ticket === listRead.current && !isAbortError(requestError)) {
          setError(
            requestError instanceof Error
              ? requestError.message
              : "页面数据加载失败。",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && ticket === listRead.current) setAssignmentsLoading(false);
      });

    return () => controller.abort();
  }, [gateway]);

  useEffect(() => {
    if (!selectedId) {
      setSummary(null);
      setQueueLoading(false);
      return;
    }

    const controller = new AbortController();
    const ticket = ++queueRead.current;
    setQueueLoading(true);
    setSummary(null);
    setError("");

    gateway
      .loadSubmissionSummary(selectedId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && ticket === queueRead.current) setSummary(data);
      })
      .catch((requestError) => {
        if (!controller.signal.aborted && ticket === queueRead.current && !isAbortError(requestError)) {
          setError(
            requestError instanceof Error
              ? requestError.message
              : "提交汇总加载失败。",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && ticket === queueRead.current) setQueueLoading(false);
      });

    return () => controller.abort();
  }, [gateway, selectedId]);

  const selectedAssignment = assignments.find(
    (assignment) => assignment.id === selectedId,
  );
  const visibleAssignments = useMemo(
    () => selectVisibleAssignments(assignments, selectedId, assignmentSearch),
    [assignmentSearch, assignments, selectedId],
  );
  const submissions = useMemo(() => summary?.submissions ?? [], [summary]);
  const stats = useMemo(() => calculateReviewStats(submissions), [submissions]);
  const agentStats = useMemo(() => calculateAgentStats(submissions), [submissions]);
  const filteredSubmissions = useMemo(
    () =>
      filterAndSortSubmissions(submissions, {
        search: submissionSearch,
        status: statusFilter,
        grade: gradeFilter,
        sort: sortBy,
      }),
    [gradeFilter, sortBy, statusFilter, submissionSearch, submissions],
  );
  const hasActiveFilters =
    submissionSearch.trim().length > 0 ||
    statusFilter !== "all" ||
    gradeFilter !== "all" ||
    sortBy !== "newest";

  async function loadAudits(submissionId: string) {
    const ticket = ++auditRead.current;
    try {
      setAuditLoadingId(submissionId);
      setAuditErrors((current) => ({ ...current, [submissionId]: "" }));
      const data = await gateway.loadEvaluationAudits(submissionId);
      if (ticket !== auditRead.current) return;
      setAuditBySubmission((current) => ({
        ...current,
        [submissionId]: data.audits,
      }));
    } catch (requestError) {
      if (ticket !== auditRead.current) return;
      setAuditErrors((current) => ({
        ...current,
        [submissionId]:
          requestError instanceof Error
            ? requestError.message
            : "审计记录加载失败。",
      }));
    } finally {
      if (ticket === auditRead.current) setAuditLoadingId("");
    }
  }

  async function toggleAudit(submissionId: string) {
    if (expandedAuditId === submissionId) {
      setExpandedAuditId("");
      return;
    }

    setExpandedAuditId(submissionId);
    await loadAudits(submissionId);
  }

  async function reloadQueue(id: string) {
    const ticket = ++queueRead.current;
    setQueueLoading(true);
    try {
      const summary = await gateway.loadSubmissionSummary(id);
      if (ticket === queueRead.current) setSummary(summary);
    } catch (error) {
      if (ticket === queueRead.current) throw error;
    } finally {
      if (ticket === queueRead.current) setQueueLoading(false);
    }
  }

  async function refresh() {
    const ticket = ++listRead.current;
    setAssignmentsLoading(true);
    setError("");
    setNotice("");
    const result = await captureWorkspaceAction(async () => {
      const data = await gateway.listAssignments();
      if (ticket !== listRead.current) return;
      setAssignments(data);
      const next = data.some((a) => a.id === selectedId) ? selectedId : selectDefaultAssignment(data);
      if (next !== selectedId) selectAssignment(next);
      else if (next) await reloadQueue(next);
    });
    if (ticket !== listRead.current) return;
    if (!result.ok) setError(result.message);
    setAssignmentsLoading(false);
  }

  async function runAction(
    id: string,
    action: () => Promise<void>,
    successMessage: string,
  ) {
    if (activeWrite.current) return false;
    const ticket = Symbol();
    activeWrite.current = ticket;
    const previousAuditRead = auditRead.current;
    setBusyId(id);
    setError("");
    setNotice("");

    // A failed follow-up read must not invite a duplicate write.
    const result = await captureWorkspaceAction(action);
    if (ticket !== activeWrite.current) return false;
    if (!result.ok) {
      setError(result.message);
    } else {
      setNotice(successMessage);
      const updated = await captureWorkspaceAction(async () => {
        if (selectedId) await reloadQueue(selectedId);
        if (expandedAuditId && previousAuditRead === auditRead.current) await loadAudits(expandedAuditId);
      });
      if (ticket !== activeWrite.current) return false;
      if (!updated.ok) setError("操作已保存，列表刷新失败。请刷新数据后再继续。");
    }
    activeWrite.current = null;
    setBusyId("");
    return result.ok;
  }

  function confirmEvaluation(evaluation: Evaluation) {
    return runAction(
      evaluation.id,
      () => gateway.confirmEvaluation(evaluation.id, evaluation.version),
      "评测结果已确认。",
    );
  }

  function regradeEvaluation(evaluation: Evaluation) {
    return runAction(
      evaluation.id,
      () => gateway.regradeEvaluation(evaluation.id, evaluation.version),
      "Agent 已完成重新评测，版本号已更新。",
    );
  }

  function createEvaluation(submission: Submission) {
    return runAction(
      submission.id,
      () => gateway.evaluateSubmission(submission.id),
      "基础评测报告已生成。",
    );
  }

  function beginEditing(evaluation: Evaluation) {
    editVersion.current = evaluation.version;
    setEditingId(evaluation.id);
    setEditDraft({
      score: evaluation.score,
      grade: evaluation.grade,
      correctnessComment: evaluation.correctnessComment,
    });
  }

  function cancelEditing() {
    editVersion.current = null;
    setEditingId("");
    setEditDraft(null);
  }

  async function saveEdit(evaluation: Evaluation) {
    if (!editDraft || editingId !== evaluation.id) return;
    if (editVersion.current !== evaluation.version) {
      setError("评分版本已更新，请对照当前结果后重新编辑。原草稿已保留。");
      return;
    }
    if (!Number.isInteger(editDraft.score) || editDraft.score < 0 || editDraft.score > 100 ||
        !editDraft.correctnessComment.trim()) {
      setError("请填写 0 到 100 的整数分数和非空评语。");
      return;
    }

    const saved = await runAction(
      evaluation.id,
      () =>
        gateway.updateEvaluation(evaluation.id, {
          expectedVersion: evaluation.version,
          ...editDraft,
        }),
      "教师修改已保存。",
    );

    if (saved) cancelEditing();
  }

  function clearFilters() {
    setSubmissionSearch("");
    setStatusFilter("all");
    setGradeFilter("all");
    setSortBy("newest");
  }

  return {
    assignments: {
      selectedId,
      select: selectAssignment,
      selected: selectedAssignment,
      visible: visibleAssignments,
      search: assignmentSearch,
      setSearch: setAssignmentSearch,
    },
    queue: {
      summary,
      loading: assignmentsLoading || queueLoading,
      search: submissionSearch,
      setSearch: setSubmissionSearch,
      statusFilter,
      setStatusFilter,
      gradeFilter,
      setGradeFilter,
      sortBy,
      setSortBy,
      stats,
      agentStats,
      submissions: filteredSubmissions,
      hasActiveFilters,
      clearFilters,
    },
    editor: {
      busyId,
      editingId,
      draft: editDraft,
      setDraft: setEditDraft,
      confirm: confirmEvaluation,
      regrade: regradeEvaluation,
      create: createEvaluation,
      begin: beginEditing,
      cancel: cancelEditing,
      save: saveEdit,
    },
    audit: {
      expandedId: expandedAuditId,
      loadingId: auditLoadingId,
      bySubmission: auditBySubmission,
      errors: auditErrors,
      load: loadAudits,
      toggle: toggleAudit,
    },
    feedback: {
      error,
      notice,
      refresh,
    },
  };
}

export type ReviewWorkspaceController = ReturnType<typeof useReviewWorkspace>;
