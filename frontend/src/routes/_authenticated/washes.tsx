import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/hooks/use-session";
import { SiteHeader } from "@/components/site-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { currency } from "@/lib/format";
import { toast } from "sonner";
import { usePage, ListPager } from "@/components/list-pager";
import {
  CreditCard,
  Wallet as WalletIcon,
  Droplets,
  ReceiptText,
  Camera,
  Star,
  CheckCircle2,
  CircleDot,
} from "lucide-react";
import { createWashRazorpayOrder, verifyWashRazorpayPayment } from "@/lib/actions";
import { openRazorpayCheckout } from "@/lib/razorpay-checkout";
import { useConfirm } from "@/components/confirm-dialog";

export const Route = createFileRoute("/_authenticated/washes")({
  component: WashesPage,
  head: () => ({
    meta: [
      { title: "My vehicle washes — Synchoo" },
      {
        name: "description",
        content: "Track your doorstep wash slots, see approval status and pay by wallet or card.",
      },
      { property: "og:title", content: "My vehicle washes — Synchoo" },
      { property: "og:description", content: "Track wash slot approvals and pay securely." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

/** Refund on a customer cancellation: 100% >24h before the slot, 50% >2h, else nothing. */
export function refundPercent(b: any, now: number = Date.now()) {
  const time = b.slot_time ? String(b.slot_time).slice(0, 8) : "00:00:00";
  const timePart = time.length === 5 ? `${time}:00` : time;
  const start = new Date(`${b.slot_date}T${timePart}+05:30`);
  const hoursLeft = (start.getTime() - now) / 3600000;
  if (hoursLeft >= 24) return 100;
  if (hoursLeft >= 2) return 50;
  return 0;
}

/** Status pipeline steps */
const WASH_STEPS = [
  { key: "pending", label: "Requested" },
  { key: "confirmed", label: "Confirmed" },
  { key: "assigned", label: "Cleaner assigned" },
  { key: "on_the_way", label: "On the way" },
  { key: "started", label: "Started" },
  { key: "completed", label: "Completed" },
];

function WashStepper({ status }: { status: string }) {
  const stepIndex = WASH_STEPS.findIndex((s) => s.key === status);
  const activeIndex = stepIndex === -1 ? 0 : stepIndex;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1">
      {WASH_STEPS.map((step, i) => {
        const done = i < activeIndex;
        const active = i === activeIndex;
        return (
          <div key={step.key} className="flex items-center gap-1">
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold
                ${done ? "bg-emerald-600 text-white" : active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
            >
              {done ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : active ? (
                <CircleDot className="h-3.5 w-3.5" />
              ) : (
                i + 1
              )}
            </span>
            <span
              className={`text-[11px] ${active ? "font-semibold text-foreground" : "text-muted-foreground"}`}
            >
              {step.label}
            </span>
            {i < WASH_STEPS.length - 1 && <span className="mx-1 text-muted-foreground/40">›</span>}
          </div>
        );
      })}
    </div>
  );
}

function StatusBadge({ b }: { b: any }) {
  const isPaid = b.payment_status === "paid";
  const isPayExpired = b.pay_by && new Date(b.pay_by).getTime() < Date.now();
  const ended = ["cancelled", "rejected", "completed"].includes(b.status);
  const currentStatus = ended ? b.status : b.progress || b.status;

  if (b.status === "cancelled") {
    if (b.cancellation_reason === "no_washer") {
      return <Badge variant="outline" className="border-amber-400 text-amber-700">Cancelled (No washer)</Badge>;
    }
    if (b.cancellation_reason === "payment_timeout") {
      return <Badge variant="outline" className="border-rose-400 text-rose-700">Payment expired</Badge>;
    }
    return <Badge variant="outline">Cancelled</Badge>;
  }
  if (b.status === "rejected") return <Badge variant="destructive">Rejected</Badge>;
  if (b.status === "completed" || b.progress === "completed") {
    return <Badge variant="secondary">Completed</Badge>;
  }

  // Not ended:
  if (!isPaid) {
    if (isPayExpired) {
      return <Badge variant="outline" className="border-rose-400 text-rose-700">Payment expired</Badge>;
    }
    return <Badge className="bg-amber-500 text-white">Payment pending</Badge>;
  }

  // Paid:
  if (b.assigned_cleaner_id) {
    if (b.progress === "on_the_way") return <Badge className="bg-cyan-600 text-white">On the way</Badge>;
    if (b.progress === "started") return <Badge className="bg-orange-500 text-white">In progress</Badge>;
    return <Badge className="bg-blue-600 text-white">Washer assigned</Badge>;
  }

  return <Badge className="bg-indigo-600 text-white animate-pulse">Finding a washer</Badge>;
}

/** Star rating picker */
function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" onClick={() => onChange(n)} aria-label={`${n} star`}>
          <Star
            className={`h-5 w-5 ${n <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground"}`}
          />
        </button>
      ))}
    </div>
  );
}

/** Wash review form shown after completion */
function WashReviewForm({ bookingId, onDone }: { bookingId: string; onDone: () => void }) {
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    setSubmitting(true);
    const { error } = await api.from("wash_reviews").insert({
      wash_booking_id: bookingId,
      rating,
      comment: comment.trim() || null,
    });
    setSubmitting(false);
    if (error) return toast.error(error.message ?? "Could not save review");
    toast.success("Thanks for your review!");
    onDone();
  };

  return (
    <div className="mt-3 rounded-xl border border-border bg-muted/40 p-3">
      <p className="text-sm font-medium">Rate the wash service</p>
      <StarPicker value={rating} onChange={setRating} />
      <Textarea
        className="mt-2"
        rows={2}
        placeholder="How was the cleaning quality?"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <Button size="sm" className="mt-2" onClick={submit} disabled={submitting}>
        {submitting ? "Posting…" : "Post review"}
      </Button>
    </div>
  );
}

function WashesPage() {
  const { user } = useSession();
  const confirm = useConfirm();
  const pager = usePage(10);
  const [items, setItems] = useState<any[] | null>(null);
  const [wallet, setWallet] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set());
  const createOrder = createWashRazorpayOrder;
  const verifyPayment = verifyWashRazorpayPayment;

  const load = async () => {
    if (!user) return;
    const [{ data, error, count }, { data: w }] = await Promise.all([
      api
        .from("wash_bookings")
        .select("*, wash_services:service_id(name,duration_minutes,vehicle_category)", {
          count: "exact",
        })
        .eq("customer_id", user.id)
        .order("created_at", { ascending: false })
        .range(pager.from, pager.to),
      api.from("wallets").select("balance").eq("user_id", user.id).maybeSingle(),
    ]);
    if (error) toast.error(error.message);
    const rows = data ?? [];
    setItems(rows);
    pager.setTotal(count ?? 0);
    setWallet(Number(w?.balance ?? 0));

    const pageBookingIds = rows.map((b: any) => b.id);
    if (pageBookingIds.length > 0) {
      const { data: revData } = await api
        .from("wash_reviews")
        .select("wash_booking_id")
        .in("wash_booking_id", pageBookingIds);
      if (revData) {
        setReviewedIds(new Set(revData.map((r) => r.wash_booking_id)));
      }
    } else {
      setReviewedIds(new Set());
    }
  };
  useEffect(() => {
    load();
  }, [user?.id, pager.page]);

  useEffect(() => {
    if (!user) return;
    const channel = api
      .channel("customer_washes_realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "wash_bookings" },
        () => {
          load();
        },
      )
      .subscribe();

    const interval = setInterval(() => {
      load();
    }, 4000);

    return () => {
      api.removeChannel(channel);
      clearInterval(interval);
    };
  }, [user?.id]);

  const cancel = async (b: any) => {
    const paid = b.payment_status === "paid";
    const pct = refundPercent(b);
    const desc = paid
      ? pct === 100
        ? `You'll get a full refund of ${currency(b.price)} to your wallet.`
        : pct === 50
          ? `The slot is within 24 hours, so 50% (${currency(Number(b.price) / 2)}) will be refunded.`
          : "The slot starts in under 2 hours, so no refund is available."
      : "Are you sure you want to cancel this wash request?";
    const ok = await confirm({
      title: "Cancel this wash?",
      description: desc,
      confirmText: "Cancel wash",
      cancelText: "Keep wash",
      variant: "destructive",
    });
    if (!ok) return;
    setBusy(b.id);
    const { data, error } = await api.rpc("cancel_wash_booking", {
      _wash_booking_id: b.id,
      _reason: null,
    } as any);
    setBusy(null);
    if (error) return toast.error(error.message);
    const refund = Number((data as any)?.refund ?? 0);
    toast.success(
      refund > 0 ? `Cancelled — ${currency(refund)} refunded to your wallet` : "Wash cancelled",
    );
    load();
  };

  const payWallet = async (b: any) => {
    setBusy(b.id);
    const { error } = await api.rpc("wallet_pay_wash_booking", { _wash_booking_id: b.id } as any);
    setBusy(null);
    if (error) return toast.error(error.message);
    toast.success("Paid from wallet");
    load();
  };

  const payCard = async (b: any) => {
    if (!user) return;
    setBusy(b.id);
    try {
      const order = await createOrder({ data: { washBookingId: b.id } });
      await openRazorpayCheckout({
        keyId: order.keyId,
        amount: order.amount,
        currency: order.currency,
        orderId: order.orderId,
        name: "Synchoo",
        description: b.wash_services?.name ?? "Vehicle wash",
        prefill: {
          email: user.email ?? undefined,
          name: user.user_metadata?.full_name ?? undefined,
        },
        onSuccess: async (resp) => {
          try {
            await verifyPayment({ data: { washBookingId: b.id, ...resp } });
            toast.success("Payment successful");
            load();
          } catch (e: any) {
            toast.error(e.message ?? "Payment verification failed");
          }
        },
        onDismiss: () => setBusy(null),
      });
    } catch (e: any) {
      toast.error(e.message ?? "Could not start payment");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-3xl font-semibold">My washes</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Track your doorstep wash slots and reviews.
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link to="/wash">Book a wash</Link>
          </Button>
        </div>

        {!items && (
          <div className="mt-6 grid gap-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-40 rounded-2xl" />
            ))}
          </div>
        )}

        {items && items.length === 0 && (
          <div className="mt-10 rounded-2xl border border-border bg-card p-10 text-center">
            <Droplets className="mx-auto h-10 w-10 text-muted-foreground/60" />
            <p className="mt-3 font-display text-xl font-semibold">No wash bookings yet</p>
            <Button asChild className="mt-4">
              <Link to="/wash">Book a doorstep wash</Link>
            </Button>
          </div>
        )}

        <ul className="mt-6 grid gap-3">
          {(items ?? []).map((b) => {
            // Cancelling, rejecting or completing changes only status; progress keeps its last step.
            const ended = ["cancelled", "rejected", "completed"].includes(b.status);
            const currentStatus = ended ? b.status : b.progress || b.status;
            const isPayExpired = b.pay_by && new Date(b.pay_by).getTime() < Date.now();
            const canPay =
              !ended &&
              b.payment_status !== "paid" &&
              !isPayExpired &&
              (b.status === "pending" || b.status === "confirmed" || b.progress === "confirmed");
            const canCancel =
              !ended &&
              (b.status === "pending" ||
                b.status === "confirmed" ||
                b.progress === "requested" ||
                b.progress === "confirmed");
            const canReview =
              (b.status === "completed" || b.progress === "completed") && !reviewedIds.has(b.id);
            return (
              <Card key={b.id}>
                <CardContent className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">{b.wash_services?.name ?? "Vehicle wash"}</p>
                      <p className="text-xs text-muted-foreground">
                        {b.slot_date} · {String(b.slot_time).slice(0, 5)} ·{" "}
                        {b.wash_services?.duration_minutes ?? 45} min
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge b={b} />
                      {b.payment_status === "paid" && (
                        <Badge className="bg-emerald-600 text-white">Paid</Badge>
                      )}
                      {b.payment_status === "refunded" && (
                        <Badge variant="outline" className="border-emerald-300 text-emerald-700">
                          Refunded
                        </Badge>
                      )}
                      {b.payment_status === "partially_refunded" && (
                        <Badge variant="outline" className="border-amber-300 text-amber-700">
                          Partly refunded
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Status stepper */}
                  {currentStatus !== "cancelled" && currentStatus !== "rejected" && (
                    <WashStepper status={currentStatus} />
                  )}

                  <div className="mt-3 grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
                    <div>
                      📍 {b.address}, {b.city}
                    </div>
                    {b.vehicle_label && <div>🚗 {b.vehicle_label}</div>}
                    {b.notes && <div className="sm:col-span-2">📝 {b.notes}</div>}
                  </div>
                  {b.after_photos && b.after_photos.length > 0 && (
                    <div className="mt-2 text-xs text-muted-foreground flex items-center gap-1.5">
                      <Camera className="h-3.5 w-3.5 text-emerald-600" />
                      <span className="font-medium text-emerald-700">
                        {b.after_photos.length} completion proof photo(s) attached
                      </span>
                    </div>
                  )}
                  <p className="mt-1 text-sm">
                    Total: <span className="font-semibold">{currency(b.price)}</span>
                  </p>

                  {b.payment_status !== "paid" && !isPayExpired && b.pay_by && !ended && (
                    <p className="mt-1 text-xs text-amber-600 font-medium">
                      Payment pending (pay by {new Date(b.pay_by).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
                    </p>
                  )}
                  {b.payment_status === "paid" && !b.assigned_cleaner_id && !ended && (
                    <p className="mt-1 text-xs text-indigo-600 font-medium">
                      Finding a washer partner near you for your slot…
                    </p>
                  )}
                  {b.payment_status === "paid" && b.assigned_cleaner_id && !ended && (
                    <p className="mt-1 text-xs text-blue-600 font-medium">
                      Washer assigned and confirmed for your slot.
                    </p>
                  )}
                  {b.status === "cancelled" && b.cancellation_reason === "no_washer" && (
                    <p className="mt-1 text-xs text-amber-600 font-medium">
                      No washer was available for your slot. A full refund has been credited to your wallet.
                    </p>
                  )}
                  {b.status === "cancelled" && b.cancellation_reason === "payment_timeout" && (
                    <p className="mt-1 text-xs text-rose-600 font-medium">
                      Cancelled because payment was not completed in time.
                    </p>
                  )}
                  {b.status === "rejected" && b.rejection_reason && (
                    <p className="mt-1 text-sm text-destructive">Rejected: {b.rejection_reason}</p>
                  )}
                  {b.admin_note && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Note from team: {b.admin_note}
                    </p>
                  )}
                  {Number(b.refund_amount ?? 0) > 0 && b.cancellation_reason !== "no_washer" && (
                    <p className="text-sm text-emerald-700">
                      Refunded {currency(b.refund_amount)} to your wallet
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {canPay && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === b.id || (wallet ?? 0) < Number(b.price)}
                          onClick={() => payWallet(b)}
                        >
                          <WalletIcon className="mr-1.5 h-4 w-4" />
                          {busy === b.id ? "Paying…" : "Pay with wallet"}
                        </Button>
                        <Button size="sm" disabled={busy === b.id} onClick={() => payCard(b)}>
                          <CreditCard className="mr-1.5 h-4 w-4" />
                          Pay by card / UPI
                        </Button>
                      </>
                    )}
                    {canCancel && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy === b.id}
                        onClick={() => cancel(b)}
                      >
                        Cancel
                      </Button>
                    )}
                    {(b.payment_status === "paid" ||
                      b.paid_at ||
                      Number(b.refund_amount ?? 0) > 0) && (
                      <Button asChild size="sm" variant="outline">
                        <Link to="/receipt/$kind/$id" params={{ kind: "wash", id: b.id }}>
                          <ReceiptText className="mr-1.5 h-4 w-4" />
                          Receipt
                        </Link>
                      </Button>
                    )}
                  </div>

                  {/* Wash review */}
                  {canReview && (
                    <WashReviewForm
                      bookingId={b.id}
                      onDone={() => setReviewedIds((prev) => new Set([...prev, b.id]))}
                    />
                  )}
                </CardContent>
              </Card>
            );
          })}
        </ul>
        <ListPager {...pager} />
      </div>
    </div>
  );
}
