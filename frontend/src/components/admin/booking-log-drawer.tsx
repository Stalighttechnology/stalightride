import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { currency } from "@/lib/format";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowDownUp,
  ArrowRight,
  Car,
  CheckCircle2,
  Circle,
  Clock,
  CreditCard,
  Droplets,
  ShieldAlert,
  UserRound,
  Users,
  XCircle,
} from "lucide-react";

export type BookingKind = "rental" | "driver" | "wash" | "pooling";

export interface BookingLogEntry {
  id: string;
  booking_kind: BookingKind;
  booking_id: string;
  stage:
    | "requested"
    | "approved"
    | "payment"
    | "assigned"
    | "in_progress"
    | "completed"
    | "cancelled"
    | "rejected"
    | "refunded"
    | "disputed";
  event_type: string;
  title: string;
  from_status: string | null;
  to_status: string | null;
  actor_id: string | null;
  actor_role: string;
  actor_name: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface BookingLogSummary {
  id: string;
  kind: BookingKind;
  title: string;
  status: string;
  progress?: string;
  payment_status: string;
  amount: number;
  commission_amount?: number;
  service_fee?: number;
  gst_amount?: number;
  commission_gst?: number;
  provider_earning?: number;
  created_at: string;
  scheduled_time?: string;
  customer_name?: string;
  customer_phone?: string;
  provider_name?: string;
  provider_role?: string;
}

interface BookingLogDrawerProps {
  booking: { id: string; kind: BookingKind; title?: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refreshKey?: number;
}

interface StageTemplate {
  stage: BookingLogEntry["stage"];
  label: string;
  waitingText: string;
}

const SERVICE_PIPELINES: Record<BookingKind, StageTemplate[]> = {
  rental: [
    { stage: "requested", label: "Booking Requested", waitingText: "Waiting for customer request..." },
    { stage: "approved", label: "Host Approval", waitingText: "Waiting for host approval..." },
    { stage: "payment", label: "Payment", waitingText: "Waiting for customer payment..." },
    { stage: "in_progress", label: "Pickup & Trip Active", waitingText: "Waiting for pickup inspection..." },
    { stage: "completed", label: "Trip Completed", waitingText: "Waiting for trip completion..." },
  ],
  driver: [
    { stage: "requested", label: "Driver Hire Requested", waitingText: "Waiting for hire request..." },
    { stage: "approved", label: "Driver Acceptance", waitingText: "Waiting for driver acceptance..." },
    { stage: "payment", label: "Payment", waitingText: "Waiting for customer payment..." },
    { stage: "completed", label: "Hire Completed", waitingText: "Waiting for trip completion..." },
  ],
  wash: [
    { stage: "requested", label: "Wash Booking Requested", waitingText: "Waiting for wash request..." },
    { stage: "approved", label: "Admin / Center Approval", waitingText: "Waiting for approval..." },
    { stage: "payment", label: "Payment", waitingText: "Waiting for customer payment..." },
    { stage: "assigned", label: "Washer Assigned", waitingText: "Waiting for washer assignment..." },
    { stage: "in_progress", label: "Wash In Progress", waitingText: "Waiting for wash to start..." },
    { stage: "completed", label: "Wash Completed", waitingText: "Waiting for wash completion..." },
  ],
  pooling: [
    { stage: "requested", label: "Trip & Seat Request", waitingText: "Waiting for seat request..." },
    { stage: "approved", label: "Driver Approval", waitingText: "Waiting for driver approval..." },
    { stage: "in_progress", label: "Ride In Progress", waitingText: "Waiting for ride start..." },
    { stage: "completed", label: "Ride Completed", waitingText: "Waiting for ride completion..." },
  ],
};

const TERMINAL_STATUSES = new Set(["completed", "cancelled", "rejected", "refunded"]);
const ISSUE_STAGES = new Set<BookingLogEntry["stage"]>(["cancelled", "rejected", "refunded", "disputed"]);

type TimelineNode =
  | { kind: "logged"; log: BookingLogEntry }
  | { kind: "upcoming"; stage: BookingLogEntry["stage"]; label: string; waitingText: string; isCurrentWaiting: boolean };

function getStageColor(stage: BookingLogEntry["stage"], isIssue: boolean) {
  if (stage === "cancelled" || stage === "rejected" || stage === "disputed" || isIssue) {
    return {
      dot: "bg-red-500 border-red-200 dark:border-red-900 text-white",
      line: "bg-red-300 dark:bg-red-900/60",
      badge: "border-red-200 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
    };
  }
  if (stage === "refunded") {
    return {
      dot: "bg-amber-500 border-amber-200 dark:border-amber-900 text-white",
      line: "bg-amber-300 dark:bg-amber-900/60",
      badge: "border-amber-200 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
    };
  }
  return {
    dot: "bg-emerald-500 border-emerald-200 dark:border-emerald-900 text-white",
    line: "bg-emerald-400/70 dark:bg-emerald-800/70",
    badge: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
  };
}

function getStageIcon(stage: BookingLogEntry["stage"]) {
  switch (stage) {
    case "payment":
      return <CreditCard className="h-3 w-3" />;
    case "cancelled":
    case "rejected":
      return <XCircle className="h-3 w-3" />;
    case "disputed":
    case "refunded":
      return <ShieldAlert className="h-3 w-3" />;
    case "in_progress":
    case "assigned":
      return <Clock className="h-3 w-3" />;
    default:
      return <CheckCircle2 className="h-3 w-3" />;
  }
}

function getKindIcon(kind: BookingKind) {
  switch (kind) {
    case "rental":
      return <Car className="h-3.5 w-3.5 text-blue-600" />;
    case "driver":
      return <UserRound className="h-3.5 w-3.5 text-purple-600" />;
    case "wash":
      return <Droplets className="h-3.5 w-3.5 text-cyan-600" />;
    case "pooling":
      return <Users className="h-3.5 w-3.5 text-emerald-600" />;
  }
}

export function BookingLogDrawer({
  booking,
  open,
  onOpenChange,
  refreshKey = 0,
}: BookingLogDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<BookingLogSummary | null>(null);
  const [logs, setLogs] = useState<BookingLogEntry[]>([]);
  const [newestFirst, setNewestFirst] = useState(false);
  const [stageFilter, setStageFilter] = useState<"all" | "requests" | "payments" | "issues">("all");

  const fetchLogs = useCallback(
    (showSpinner: boolean) => {
      if (!open || !booking) return;
      if (showSpinner) setLoading(true);
      setError(null);

      api
        .rpc("admin_get_booking_logs" as any, {
          _kind: booking.kind,
          _booking_id: booking.id,
        })
        .then(({ data, error: rpcErr }) => {
          if (showSpinner) setLoading(false);
          if (rpcErr) {
            setError(rpcErr.message);
            return;
          }
          const payload = data as { summary?: BookingLogSummary; logs?: BookingLogEntry[] } | null;
          setSummary(payload?.summary ?? null);
          setLogs(payload?.logs ?? []);
        });
    },
    [open, booking?.id, booking?.kind]
  );

  useEffect(() => {
    if (!open || !booking) return;
    fetchLogs(true);
  }, [open, booking?.id, booking?.kind, refreshKey, fetchLogs]);

  // Real-time updates while drawer is open so newly completed stages fill in immediately
  useEffect(() => {
    if (!open || !booking) return;

    const channel = api
      .channel(`booking_log_drawer_${booking.kind}_${booking.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "booking_activity_logs",
          filter: `booking_id=eq.${booking.id}`,
        },
        () => fetchLogs(false)
      )
      .subscribe();

    const interval = setInterval(() => {
      fetchLogs(false);
    }, 2500);

    return () => {
      api.removeChannel(channel);
      clearInterval(interval);
    };
  }, [open, booking?.id, booking?.kind, fetchLogs]);

  const isTerminal = TERMINAL_STATUSES.has((summary?.status || "").toLowerCase());

  const timelineNodes = useMemo<TimelineNode[]>(() => {
    const matchesFilter = (stage: BookingLogEntry["stage"]) => {
      if (stageFilter === "requests") {
        return stage === "requested" || stage === "approved" || stage === "assigned";
      }
      if (stageFilter === "payments") {
        return stage === "payment" || stage === "refunded";
      }
      if (stageFilter === "issues") {
        return stage === "cancelled" || stage === "rejected" || stage === "disputed";
      }
      return true;
    };

    const nodes: TimelineNode[] = logs
      .filter((l) => matchesFilter(l.stage))
      .map((log) => ({ kind: "logged", log }));

    // Append remaining pipeline stages even when the booking is still in progress
    if (!isTerminal && booking) {
      const pipeline = SERVICE_PIPELINES[booking.kind] || [];
      const reachedStages = new Set(logs.map((l) => l.stage));
      let highestIdx = -1;
      pipeline.forEach((p, idx) => {
        if (reachedStages.has(p.stage)) highestIdx = idx;
      });
      // For wash where payment can happen before approval, ensure we still show unreached steps in order
      let waitingAssigned = false;
      pipeline.forEach((step, idx) => {
        if (reachedStages.has(step.stage)) return;
        // Skip "in_progress" if booking is already past it, otherwise show all unreached stages
        if (idx < highestIdx && step.stage !== "payment" && step.stage !== "assigned") return;
        if (!matchesFilter(step.stage)) return;
        const isCurrentWaiting = !waitingAssigned;
        if (isCurrentWaiting) waitingAssigned = true;
        nodes.push({
          kind: "upcoming",
          stage: step.stage,
          label: step.label,
          waitingText: step.waitingText,
          isCurrentWaiting,
        });
      });
    }

    return newestFirst ? [...nodes].reverse() : nodes;
  }, [logs, stageFilter, newestFirst, isTerminal, booking]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto p-5 sm:p-6">
        <SheetHeader className="pb-4 border-b border-border">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {booking && getKindIcon(booking.kind)}
            <span className="uppercase tracking-wider font-semibold">{booking?.kind}</span>
            <span>·</span>
            <span className="font-mono">{booking?.id.slice(0, 8)}</span>
            {!isTerminal && (
              <Badge variant="outline" className="ml-auto text-[10px] border-blue-300 text-blue-600 dark:text-blue-400">
                <span className="mr-1.5 h-1.5 w-1.5 rounded-full bg-blue-500 animate-ping inline-block" />
                Live
              </Badge>
            )}
          </div>
          <SheetTitle className="text-base sm:text-lg font-semibold leading-snug">
            {summary?.title || booking?.title || "Booking Activity Log"}
          </SheetTitle>
          <SheetDescription className="text-xs">
            Request details and full service lifecycle audit trail (updates in real time).
          </SheetDescription>
        </SheetHeader>

        {loading && !summary ? (
          <div className="mt-5 space-y-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-52 w-full rounded-xl" />
          </div>
        ) : error ? (
          <div className="mt-5 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-xs text-destructive">
            Failed to load booking logs: {error}
          </div>
        ) : (
          <div className="mt-5 space-y-6">
            {/* 1. Request Info Summary */}
            {summary && (
              <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary" className="capitalize text-xs">
                      Status: {summary.status}
                    </Badge>
                    {summary.payment_status !== "n/a" && (
                      <Badge variant="outline" className="capitalize text-xs">
                        Payment: {summary.payment_status}
                      </Badge>
                    )}
                  </div>
                  <span className="font-bold text-sm">{currency(Number(summary.amount) || 0)}</span>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs pt-1 border-t border-border/60">
                  <div>
                    <p className="text-muted-foreground">Customer</p>
                    <p className="font-medium text-foreground">{summary.customer_name || "Customer"}</p>
                    {summary.customer_phone && (
                      <p className="text-[11px] text-muted-foreground">{summary.customer_phone}</p>
                    )}
                  </div>
                  <div>
                    <p className="text-muted-foreground">{summary.provider_role || "Provider"}</p>
                    <p className="font-medium text-foreground">{summary.provider_name || "—"}</p>
                    {summary.scheduled_time && (
                      <p className="text-[11px] text-muted-foreground truncate">
                        {summary.scheduled_time}
                      </p>
                    )}
                  </div>
                </div>

                {summary.kind !== "pooling" && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-border/60 text-[11px]">
                    <div>
                      <p className="text-muted-foreground">Commission</p>
                      <p className="font-semibold text-foreground">
                        {currency(Number(summary.commission_amount) || 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Service Fee</p>
                      <p className="font-semibold text-foreground">
                        {currency(Number(summary.service_fee) || 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Booking GST</p>
                      <p className="font-semibold text-foreground">
                        {currency(Number(summary.gst_amount) || 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Comm GST</p>
                      <p className="font-semibold text-foreground">
                        {currency(Number(summary.commission_gst) || 0)}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 2. Vertical Workflow Log Timeline */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Workflow Logs ({logs.length})
                </h3>
                <div className="flex items-center gap-1.5">
                  {(["all", "requests", "payments", "issues"] as const).map((f) => (
                    <Button
                      key={f}
                      type="button"
                      size="sm"
                      variant={stageFilter === f ? "default" : "ghost"}
                      className="h-6 px-2 text-[11px] capitalize"
                      onClick={() => setStageFilter(f)}
                    >
                      {f}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px] gap-1"
                    onClick={() => setNewestFirst((v) => !v)}
                  >
                    <ArrowDownUp className="h-3 w-3" />
                    {newestFirst ? "Newest" : "Oldest"}
                  </Button>
                </div>
              </div>

              {timelineNodes.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground border border-dashed rounded-xl">
                  No activity logs match this filter.
                </p>
              ) : (
                <div className="relative pl-1">
                  {timelineNodes.map((node, idx) => {
                    const isLastItem = idx === timelineNodes.length - 1;

                    if (node.kind === "upcoming") {
                      return (
                        <div key={`upcoming-${node.stage}`} className="relative flex gap-3.5 pb-4 last:pb-0">
                          {!isLastItem && (
                            <span
                              aria-hidden
                              className="absolute left-[13px] top-6 bottom-0 w-0.5 border-l-2 border-dashed border-muted-foreground/30"
                            />
                          )}

                          <div
                            className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
                              node.isCurrentWaiting
                                ? "border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-600 ring-4 ring-blue-500/20"
                                : "border-muted-foreground/30 bg-background text-muted-foreground/50"
                            }`}
                          >
                            {node.isCurrentWaiting ? (
                              <span className="h-2 w-2 rounded-full bg-blue-600 animate-ping" />
                            ) : (
                              <Circle className="h-2.5 w-2.5" />
                            )}
                          </div>

                          <div
                            className={`flex-1 min-w-0 rounded-lg border px-3 py-2.5 ${
                              node.isCurrentWaiting
                                ? "border-dashed border-blue-300 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/20"
                                : "border-dashed border-border/70 bg-muted/20 opacity-75"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p
                                className={`text-xs font-semibold ${
                                  node.isCurrentWaiting
                                    ? "text-blue-700 dark:text-blue-300"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {node.label}
                              </p>
                              <Badge
                                variant="outline"
                                className={`text-[10px] px-1.5 py-0 ${
                                  node.isCurrentWaiting
                                    ? "border-blue-300 text-blue-600 dark:text-blue-300"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {node.isCurrentWaiting ? "In Queue / Waiting" : "Upcoming"}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {node.isCurrentWaiting ? node.waitingText : "Pending previous step"}
                            </p>
                          </div>
                        </div>
                      );
                    }

                    const { log } = node;
                    const colors = getStageColor(log.stage, ISSUE_STAGES.has(log.stage));
                    const metaEntries = Object.entries(log.metadata || {}).filter(
                      ([, v]) => v !== null && v !== undefined && v !== ""
                    );

                    return (
                      <div key={log.id} className="relative flex gap-3.5 pb-4 last:pb-0">
                        {!isLastItem && (
                          <span
                            aria-hidden
                            className={`absolute left-[13px] top-6 bottom-0 w-0.5 ${colors.line}`}
                          />
                        )}

                        <div
                          className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${colors.dot}`}
                        >
                          {getStageIcon(log.stage)}
                        </div>

                        <div className="flex-1 min-w-0 rounded-lg border border-border bg-card p-3 space-y-1.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="text-xs font-semibold text-foreground leading-snug">
                              {log.title}
                            </p>
                            <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                              {new Date(log.created_at).toLocaleString(undefined, {
                                dateStyle: "medium",
                                timeStyle: "medium",
                              })}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className={`text-[10px] px-1.5 py-0 capitalize ${colors.badge}`}>
                              {log.stage.replace("_", " ")}
                            </Badge>
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                              {log.actor_name} ({log.actor_role.replace("_", " ")})
                            </Badge>
                            {log.from_status && log.to_status && log.from_status !== log.to_status && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                                {log.from_status}
                                <ArrowRight className="h-2.5 w-2.5" />
                                {log.to_status}
                              </span>
                            )}
                          </div>

                          {metaEntries.length > 0 && (
                            <div className="pt-1.5 mt-1 border-t border-border/50 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                              {metaEntries.map(([k, v]) => (
                                <span key={k} className="truncate max-w-full">
                                  <span className="font-medium text-foreground/80">
                                    {k.replace(/_/g, " ")}:
                                  </span>{" "}
                                  <span className="font-mono">
                                    {typeof v === "object" ? JSON.stringify(v) : String(v)}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
