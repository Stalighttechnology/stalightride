import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/hooks/use-session";
import { SiteHeader } from "@/components/site-header";
import { PoolRouteMap } from "@/components/pool-route-map";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { currency } from "@/lib/format";
import { normalizeRoute } from "@/lib/pool-match";
import { toast } from "sonner";
import { useConfirm } from "@/components/confirm-dialog";
import { usePage, ListPager } from "@/components/list-pager";
import { EmptyState } from "@/components/empty-state";
import {
  Users,
  CalendarClock,
  Clock,
  MapPin,
  Search,
  CircleSlash,
  Star,
  AlertTriangle,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/pooling/mine")({
  component: MyPooling,
  head: () => ({
    meta: [
      { title: "My car pooling bookings — Synchoo" },
      {
        name: "description",
        content: "Track your car pooling seat requests, driver decisions, fares and pickup points.",
      },
      { property: "og:title", content: "My car pooling bookings — Synchoo" },
      {
        property: "og:description",
        content: "Track your pooling seat requests and driver decisions.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const LABEL: Record<string, string> = {
  pending: "Pending",
  confirmed: "Accepted",
  rejected: "Rejected",
  cancelled: "Cancelled",
  completed: "Completed",
};

function whenLabel(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCountdown(target: string | Date | null | undefined, now: number) {
  if (!target) return "";
  const diff = new Date(target).getTime() - now;
  if (diff <= 0) return "Expired";
  const totalMins = Math.floor(diff / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${mins}m left`;
}

function formatTime(target: string | Date | null | undefined) {
  if (!target) return "";
  return new Date(target).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });
}

function MyPooling() {
  const { user } = useSession();
  const confirm = useConfirm();
  const pager = usePage(10);
  const [rows, setRows] = useState<any[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ratedTrips, setRatedTrips] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);

  const load = async () => {
    if (!user) return;
    const { data, count } = await api
      .from("pool_requests")
      .select("*, pool_trips(*)", { count: "exact" })
      .eq("passenger_id", user.id)
      .order("created_at", { ascending: false })
      .range(pager.from, pager.to);
    const resultRows = data ?? [];
    setRows(resultRows);
    pager.setTotal(count ?? 0);

    const pageRequestIds = resultRows.map((r: any) => r.id);
    if (pageRequestIds.length > 0) {
      const { data: userRatings } = await api
        .from("pool_ratings")
        .select("request_id")
        .eq("rater_id", user.id)
        .in("request_id", pageRequestIds);
      if (userRatings) {
        setRatedTrips(new Set(userRatings.map((x) => x.request_id).filter(Boolean) as string[]));
      }
    } else {
      setRatedTrips(new Set());
    }
  };
  useEffect(() => {
    load();
  }, [user?.id, pager.page]);

  const cancel = async (r: any) => {
    const ok = await confirm({
      title: "Cancel this pooling booking?",
      description: "Are you sure you want to cancel your seat request for this trip?",
      confirmText: "Cancel booking",
      cancelText: "Keep booking",
      variant: "destructive",
    });
    if (!ok) return;
    setBusy(r.id);
    const { error } = await api
      .from("pool_requests")
      .update({ status: "cancelled" } as any)
      .eq("id", r.id);
    setBusy(null);
    if (error) return toast.error(error.message);
    toast.success("Booking cancelled");
    load();
  };

  const rateDriver = async (r: any) => {
    const isCompleted = r.status === "completed" || r.pool_trips?.status === "completed";
    if (!isCompleted) {
      return toast.error("Ratings can only be submitted after the trip is completed");
    }
    const stars = window.prompt("Rate your ride (1 to 5 stars):", "5");
    if (!stars) return;
    const ratingNum = Number(stars);
    if (ratingNum < 1 || ratingNum > 5 || isNaN(ratingNum)) {
      return toast.error("Please enter a valid rating between 1 and 5");
    }
    const comment = window.prompt("Optional review feedback / comment:") || "";
    const { error } = await api.from("pool_ratings").insert({
      trip_id: r.trip_id,
      request_id: r.id,
      rater_id: user!.id,
      ratee_id: r.pool_trips.driver_id,
      role: "passenger_to_driver",
      rating: ratingNum,
      comment: comment.trim() || null,
    });
    if (error) {
      return toast.error(error.message);
    }
    toast.success("Thank you for rating your ride!");
    setRatedTrips((prev) => new Set([...prev, r.id]));
  };

  const reportDriver = async (r: any) => {
    const reason = window.prompt("Reason for report / safety concern:");
    if (!reason?.trim()) return;
    const details = window.prompt("Additional details (optional):") || "";
    const { error } = await api.from("user_reports").insert({
      reporter_id: user!.id,
      reported_user_id: r.pool_trips?.driver_id || null,
      target_type: "pooling_trip",
      target_id: r.trip_id,
      reason: reason.trim(),
      details: details.trim() || null,
    });
    if (error) {
      return toast.error(error.message);
    }
    toast.success("Report submitted to trust & safety moderation");
  };

  if (!user || rows === null)
    return (
      <div className="min-h-screen bg-background">
        <SiteHeader />
        <div className="mx-auto max-w-4xl space-y-4 px-4 py-8 sm:px-6">
          <Skeleton className="h-10 w-56 rounded-full" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      </div>
    );

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Badge variant="secondary" className="rounded-full">
              Car pooling
            </Badge>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight">
              My pooling bookings
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Requests you sent to drivers and their decisions.
            </p>
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline" className="rounded-full">
              <Link to="/pooling">
                <Search className="mr-1.5 h-4 w-4" /> Find a ride
              </Link>
            </Button>
            <Button asChild variant="ghost" className="rounded-full">
              <Link to="/pooling/driver">Trips I offer</Link>
            </Button>
          </div>
        </div>

        {rows.length === 0 && (
          <EmptyState
            className="mt-6"
            icon={Users}
            title="No pooling bookings yet"
            description="Search your route and request a seat to ride together."
            action={
              <Button asChild className="rounded-full">
                <Link to="/pooling">
                  <Search className="mr-1.5 h-4 w-4" /> Find a ride
                </Link>
              </Button>
            }
          />
        )}

        <div className="mt-6 space-y-4">
          {rows.map((r) => {
            const trip = r.pool_trips;
            const open = ["pending", "confirmed"].includes(r.status);
            const isCompleted = r.status === "completed";
            return (
              <Card key={r.id}>
                <CardContent className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_300px]">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge className="rounded-full">{LABEL[r.status]}</Badge>
                      {trip && (
                        <span className="text-xs text-muted-foreground">{trip.vehicle_label}</span>
                      )}
                      <Badge variant="secondary" className="rounded-full">
                        {Number(r.match_score)}% route match
                      </Badge>
                    </div>
                    <p className="flex items-start gap-2 text-sm">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                      <span className="break-words">{r.pickup_label}</span>
                    </p>
                    <p className="flex items-start gap-2 text-sm">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="break-words">{r.drop_label}</span>
                    </p>
                    <div className="flex flex-wrap gap-2 text-xs">
                      {trip && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
                          <CalendarClock className="h-3.5 w-3.5" /> {whenLabel(trip.depart_at)}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
                        <Users className="h-3.5 w-3.5" /> {r.seats} seat{r.seats > 1 ? "s" : ""}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-semibold">
                        {currency(Number(r.fare_total))} total
                      </span>
                      {r.emergency_contact && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/30 px-2.5 py-1 text-xs text-muted-foreground">
                          SOS contact: {r.emergency_contact}
                        </span>
                      )}
                    </div>
                    {trip && (
                      <p className="text-xs text-muted-foreground">
                        Driver route: {trip.origin_label} → {trip.dest_label}
                      </p>
                    )}
                    {r.status === "pending" && r.respond_by && (
                      <div className="flex items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Driver responds by {formatTime(r.respond_by)} ({formatCountdown(r.respond_by, now)})
                        </span>
                      </div>
                    )}
                    {r.status === "rejected" && r.cancellation_reason && (
                      <div className="flex items-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {r.cancellation_reason === "Driver didn't respond"
                            ? "Request expired — Driver didn't respond in time"
                            : r.cancellation_reason === "Trip departed"
                              ? "Request closed — Trip already departed"
                              : `Declined: ${r.cancellation_reason}`}
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {open && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="rounded-full"
                          disabled={busy === r.id}
                          onClick={() => cancel(r)}
                        >
                          <CircleSlash className="mr-1.5 h-4 w-4" /> Cancel booking
                        </Button>
                      )}
                      {isCompleted && !ratedTrips.has(r.id) && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="rounded-full"
                          onClick={() => rateDriver(r)}
                        >
                          <Star className="mr-1.5 h-4 w-4 text-amber-500" /> Rate ride & driver
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="rounded-full text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => reportDriver(r)}
                      >
                        <AlertTriangle className="mr-1.5 h-3.5 w-3.5" /> Report issue
                      </Button>
                    </div>
                  </div>
                  {trip && (
                    <PoolRouteMap
                      route={normalizeRoute(trip)}
                      pickup={{ lat: Number(r.pickup_lat), lng: Number(r.pickup_lng) }}
                      drop={{ lat: Number(r.drop_lat), lng: Number(r.drop_lng) }}
                      className="h-44 w-full lg:h-full"
                    />
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
        <ListPager {...pager} />
      </div>
    </div>
  );
}
