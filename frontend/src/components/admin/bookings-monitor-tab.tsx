import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { ListPager, usePage } from "@/components/list-pager";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { currency } from "@/lib/format";
import { toast } from "sonner";
import {
  Search,
  Car,
  UserRound,
  Droplets,
  Users,
  CheckCircle2,
  Clock,
  XCircle,
  ArrowUpRight,
  AlertTriangle,
  History,
  RefreshCw,
} from "lucide-react";
import { BookingLogDrawer } from "@/components/admin/booking-log-drawer";

type BookingKind = "rental" | "driver" | "wash" | "pooling";

interface UnifiedBooking {
  id: string;
  kind: BookingKind;
  title: string;
  customer_id: string;
  provider_info?: string;
  amount: number;
  status: string;
  created_at: string;
  scheduled_time?: string;
}

export function BookingsMonitorTab() {
  const [items, setItems] = useState<UnifiedBooking[] | null>(null);
  const [kindFilter, setKindFilter] = useState<"all" | BookingKind>("all");
  const [search, setSearch] = useState("");
  const pager = usePage();

  // At risk washes
  const [atRiskWashes, setAtRiskWashes] = useState<any[]>([]);
  const [approvedCleaners, setApprovedCleaners] = useState<any[]>([]);
  const [assignCleanerMap, setAssignCleanerMap] = useState<Record<string, string>>({});
  const [assigning, setAssigning] = useState<string | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<{ id: string; kind: BookingKind; title: string } | null>(null);
  const [logRefreshKey, setLogRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const loadAtRiskWashes = async () => {
    const [wRes, cRes] = await Promise.all([
      api
        .from("wash_bookings")
        .select("id, city, address, slot_date, slot_time, price, admin_alerted_at, wash_services:service_id(name)")
        .eq("status", "confirmed")
        .eq("payment_status", "paid")
        .is("assigned_cleaner_id", null)
        .not("admin_alerted_at", "is", null),
      api
        .from("cleaners")
        .select("id, full_name, city")
        .eq("verification_status", "approved"),
    ]);
    if (wRes.data) setAtRiskWashes(wRes.data);
    if (cRes.data) setApprovedCleaners(cRes.data);
  };

  const assignCleaner = async (washId: string) => {
    const cleanerId = assignCleanerMap[washId];
    if (!cleanerId) return toast.error("Select a cleaner partner first");
    setAssigning(washId);
    const { error } = await api.rpc("admin_assign_wash_cleaner", {
      _wash_booking_id: washId,
      _cleaner_id: cleanerId,
    });
    setAssigning(null);
    if (error) return toast.error(error.message);
    toast.success("Washer partner assigned successfully!");
    loadAtRiskWashes();
    loadAllBookings();
  };

  // One server-side view of all four kinds, so paging, filters and counts are exact.
  const loadAllBookings = useCallback(async () => {
    let q = api
      .from("admin_bookings_feed" as any)
      .select("id, kind, title, customer_id, amount, status, created_at, scheduled_time", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .order("id")
      .range(pager.from, pager.to);
    if (kindFilter !== "all") q = q.eq("kind", kindFilter);
    const term = search.trim().replace(/[,()%]/g, "");
    if (term) q = q.ilike("title", `%${term}%`);
    const { data, error, count } = await q;
    if (error) {
      toast.error(error.message);
      return false;
    }
    setItems(((data as any[]) ?? []).map((b) => ({ ...b, amount: Number(b.amount) || 0 })));
    pager.setTotal(count ?? 0);
    setLogRefreshKey((k) => k + 1);
    return true;
  }, [pager.from, pager.to, kindFilter, search]);

  const loadAllBookingsRef = useRef(loadAllBookings);
  useEffect(() => {
    loadAllBookingsRef.current = loadAllBookings;
  }, [loadAllBookings]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    const [ok] = await Promise.all([loadAllBookings(), loadAtRiskWashes()]);
    setRefreshing(false);
    if (ok) toast.success("Live feed refreshed");
  };

  useEffect(() => {
    loadAllBookings();
    loadAtRiskWashes();
  }, [loadAllBookings]);

  useEffect(() => {
    const channel = api
      .channel("admin_bookings_monitor_realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "booking_activity_logs" },
        () => {
          loadAllBookingsRef.current();
          loadAtRiskWashes();
        },
      )
      .subscribe();

    const interval = setInterval(() => {
      loadAllBookingsRef.current();
      loadAtRiskWashes();
    }, 4000);

    return () => {
      api.removeChannel(channel);
      clearInterval(interval);
    };
  }, []);

  if (!items) return <Skeleton className="h-44 w-full mt-4" />;

  const filtered = items;

  const getKindBadge = (kind: BookingKind) => {
    switch (kind) {
      case "rental":
        return (
          <Badge variant="outline" className="text-blue-600 border-blue-200">
            <Car className="mr-1 h-3 w-3" /> Rental
          </Badge>
        );
      case "driver":
        return (
          <Badge variant="outline" className="text-purple-600 border-purple-200">
            <UserRound className="mr-1 h-3 w-3" /> Driver
          </Badge>
        );
      case "wash":
        return (
          <Badge variant="outline" className="text-cyan-600 border-cyan-200">
            <Droplets className="mr-1 h-3 w-3" /> Wash
          </Badge>
        );
      case "pooling":
        return (
          <Badge variant="outline" className="text-emerald-600 border-emerald-200">
            <Users className="mr-1 h-3 w-3" /> Carpool
          </Badge>
        );
    }
  };

  const getStatusBadge = (st: string) => {
    switch (st.toLowerCase()) {
      case "confirmed":
      case "completed":
        return (
          <Badge variant="secondary" className="bg-emerald-50 text-emerald-700">
            {st}
          </Badge>
        );
      case "pending":
      case "requested":
        return (
          <Badge variant="outline" className="bg-amber-50 text-amber-700">
            {st}
          </Badge>
        );
      case "cancelled":
      case "rejected":
        return <Badge variant="destructive">{st}</Badge>;
      default:
        return <Badge variant="outline">{st}</Badge>;
    }
  };

  const renderMinimalStepper = (status: string) => {
    const s = status.toLowerCase();
    const isCancelledOrRejected = s === "cancelled" || s === "rejected";
    const isCompleted = s === "completed";
    const isPending = s === "pending" || s === "requested";

    const currentLabel = isCancelledOrRejected
      ? s === "rejected"
        ? "Rejected"
        : "Cancelled"
      : isCompleted
        ? "Completed"
        : isPending
          ? "Waiting"
          : s === "in_progress"
            ? "In Progress"
            : "Confirmed";

    const lineColor = isCancelledOrRejected
      ? "bg-red-400/70"
      : isCompleted
        ? "bg-emerald-500"
        : isPending
          ? "bg-muted-foreground/25"
          : "bg-blue-500/80";

    const rightDotClass = isCancelledOrRejected
      ? "bg-red-500 border-red-200 dark:border-red-900"
      : isCompleted
        ? "bg-emerald-500 border-emerald-200 dark:border-emerald-900"
        : isPending
          ? "bg-amber-500 border-amber-200 dark:border-amber-900 animate-pulse"
          : "bg-blue-600 border-blue-200 dark:border-blue-900 animate-pulse";

    const rightTextClass = isCancelledOrRejected
      ? "text-red-600 dark:text-red-400"
      : isCompleted
        ? "text-emerald-600 dark:text-emerald-400"
        : isPending
          ? "text-amber-600 dark:text-amber-400"
          : "text-blue-600 dark:text-blue-400";

    return (
      <div className="w-44 sm:w-52 shrink-0 flex flex-col justify-center">
        <div className="flex items-center w-full px-2">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 border border-emerald-200 dark:border-emerald-900 shrink-0" />
          <span className={`h-0.5 flex-1 mx-1.5 rounded-full ${lineColor}`} />
          <span className={`h-2.5 w-2.5 rounded-full border shrink-0 ${rightDotClass}`} />
        </div>
        <div className="flex items-center justify-between text-[10px] font-medium mt-1 px-0.5">
          <span className="text-muted-foreground">Requested</span>
          <span className={rightTextClass}>{currentLabel}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="mt-4 space-y-4">
      {/* At risk: no washer list */}
      {atRiskWashes.length > 0 && (
        <Card className="border-amber-500/50 bg-amber-500/5">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-amber-600 font-semibold text-sm">
              <AlertTriangle className="h-4 w-4" />
              <span>At risk: no washer assigned ({atRiskWashes.length})</span>
            </div>
            <p className="text-xs text-muted-foreground">
              These doorstep washes have received an admin alert because no cleaner has claimed them before the deadline. Assign a cleaner manually or take action before auto-cancellation.
            </p>
            <div className="grid gap-2">
              {atRiskWashes.map((w) => {
                const cityCleaners = approvedCleaners.filter(
                  (c) => c.city?.toLowerCase() === w.city?.toLowerCase()
                );
                return (
                  <div
                    key={w.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3"
                  >
                    <div>
                      <p className="font-medium text-sm">
                        {w.wash_services?.name || "Doorstep Vehicle Wash"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {w.slot_date} · {String(w.slot_time).slice(0, 5)} · 📍 {w.address}, {w.city} · {currency(w.price)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="Assign cleaner"
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                        value={assignCleanerMap[w.id] ?? ""}
                        onChange={(e) =>
                          setAssignCleanerMap({ ...assignCleanerMap, [w.id]: e.target.value })
                        }
                      >
                        <option value="">Select cleaner partner…</option>
                        {cityCleaners.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.full_name} ({c.city})
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        disabled={assigning === w.id || !assignCleanerMap[w.id]}
                        onClick={() => assignCleaner(w.id)}
                      >
                        {assigning === w.id ? "Assigning…" : "Assign"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Search and Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              pager.setPage(0);
            }}
            placeholder="Search by vehicle, driver, package or route..."
            className="pl-9 text-xs"
          />
        </div>

        {/* Kind Filters */}
        <div className="flex items-center gap-1.5 text-xs">
          {(["all", "rental", "driver", "wash", "pooling"] as const).map((k) => (
            <Button
              key={k}
              type="button"
              size="sm"
              variant={kindFilter === k ? "default" : "outline"}
              className="h-8 text-xs capitalize"
              onClick={() => {
                setKindFilter(k);
                pager.setPage(0);
              }}
            >
              {k}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Monitoring {pager.total} active & past bookings</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={refreshing}
          onClick={handleManualRefresh}
          className="h-8 px-3 text-xs gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          {refreshing ? "Refreshing..." : "Refresh live feed"}
        </Button>
      </div>

      {/* Bookings Table / Feed */}
      <div className="grid gap-2.5">
        {filtered.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            No bookings found matching filters.
          </p>
        ) : (
          filtered.map((b) => (
            <Card
              key={`${b.kind}-${b.id}`}
              onClick={() => setSelectedBooking({ id: b.id, kind: b.kind, title: b.title })}
              className="cursor-pointer transition-colors hover:border-primary/40 hover:bg-muted/20"
            >
              <CardContent className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="mt-0.5 shrink-0">{getKindBadge(b.kind)}</div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-sm truncate">{b.title}</p>
                      {getStatusBadge(b.status)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground mt-0.5">
                      <span className="font-mono text-[11px]">ID: {b.id.slice(0, 8)}</span>
                      {b.scheduled_time && <span>Schedule: {b.scheduled_time}</span>}
                      <span>Created: {new Date(b.created_at).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
                  {renderMinimalStepper(b.status)}
                  <div className="text-right min-w-[72px]">
                    <p className="font-bold text-sm text-foreground">{currency(b.amount)}</p>
                    <p className="text-[10px] text-muted-foreground uppercase">{b.kind}</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs gap-1"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedBooking({ id: b.id, kind: b.kind, title: b.title });
                    }}
                  >
                    <History className="h-3 w-3" />
                    View Log
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      <ListPager {...pager} />

      <BookingLogDrawer
        booking={selectedBooking}
        open={!!selectedBooking}
        onOpenChange={(open) => {
          if (!open) setSelectedBooking(null);
        }}
        refreshKey={logRefreshKey}
      />
    </div>
  );
}
