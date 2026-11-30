/**
 * Admin money tabs: payouts (withdrawal queue), coupons, platform fee
 * settings and promo credits. Same pattern as the queues in
 * src/routes/_authenticated/admin.tsx: local load(), direct queries / RPCs,
 * toast, reload.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { ListPager, usePage } from "@/components/list-pager";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { currency } from "@/lib/format";
import { DatePicker } from "@/components/ui/date-picker";
import { useConfirm } from "@/components/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/* ------------------------------------------------------------------ */
/* Payouts                                                             */
/* ------------------------------------------------------------------ */
export function WithdrawalQueue() {
  const [items, setItems] = useState<any[] | null>(null);
  const [filter, setFilter] = useState<"requested" | "paid" | "rejected">("requested");
  const [pendingDecision, setPendingDecision] = useState<{
    id: string;
    decision: "paid" | "rejected";
    amount: number;
    method: string;
    dest: string;
  } | null>(null);
  const [decisionInput, setDecisionInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const pager = usePage();

  const load = async () => {
    setItems(null);
    const { data, error, count } = await api
      .from("withdrawals")
      .select("*", { count: "exact" })
      .eq("status", filter)
      .order("created_at", { ascending: filter === "requested" })
      .range(pager.from, pager.to);
    if (error) toast.error(error.message);
    setItems(data ?? []);
    pager.setTotal(count ?? 0);
  };
  useEffect(() => {
    load();
  }, [filter, pager.page]);

  const openDecisionDialog = (w: any, decision: "paid" | "rejected", dest: string) => {
    setDecisionInput("");
    setPendingDecision({
      id: w.id,
      decision,
      amount: Number(w.amount),
      method: w.method,
      dest,
    });
  };

  const submitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingDecision) return;
    const trimmed = decisionInput.trim();
    if (pendingDecision.decision === "paid" && !trimmed) {
      toast.error("Enter the payment reference (UTR)");
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await api.rpc("admin_decide_withdrawal", {
        _withdrawal_id: pendingDecision.id,
        _decision: pendingDecision.decision,
        _reference: pendingDecision.decision === "paid" ? trimmed : undefined,
        _note: pendingDecision.decision === "rejected" && trimmed ? trimmed : undefined,
      });
      if (error) {
        toast.error(error.message);
        return;
      }
      toast.success(
        pendingDecision.decision === "paid"
          ? "Marked as paid"
          : "Rejected — amount returned to wallet",
      );
      setPendingDecision(null);
      setDecisionInput("");
      load();
    } finally {
      setSubmitting(false);
    }
  };

  const copy = (text: string) =>
    navigator.clipboard?.writeText(text).then(() => toast.success("Copied"));

  return (
    <div className="mt-4">
      <div className="flex gap-2">
        {(["requested", "paid", "rejected"] as const).map((f) => (
          <Button
            key={f}
            size="sm"
            variant={filter === f ? "default" : "outline"}
            onClick={() => {
              setFilter(f);
              pager.setPage(0);
            }}
            className="capitalize"
          >
            {f}
          </Button>
        ))}
      </div>
      {!items ? (
        <Skeleton className="mt-4 h-40" />
      ) : items.length === 0 ? (
        <div className="mt-6 flex min-h-[180px] flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-muted/20 px-6 py-10 text-center">
          <p className="font-display text-lg font-semibold text-foreground">
            No {filter} withdrawals
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {items.map((w) => {
            const dest =
              w.method === "upi" ? w.upi_id : `${w.account_name} · ${w.account_number} · ${w.ifsc}`;
            return (
              <Card key={w.id}>
                <CardContent className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="font-display text-lg font-semibold">
                          {currency(Number(w.amount))}
                        </p>
                        <Badge variant="outline" className="uppercase">
                          {w.method}
                        </Badge>
                        <Badge
                          variant={
                            w.status === "paid"
                              ? "secondary"
                              : w.status === "rejected"
                                ? "destructive"
                                : "outline"
                          }
                        >
                          {w.status}
                        </Badge>
                      </div>
                      <button
                        type="button"
                        className="mt-1 break-all text-left text-sm hover:underline"
                        onClick={() => copy(dest)}
                        title="Copy payout details"
                      >
                        {dest}
                      </button>
                      <p className="text-xs text-muted-foreground">
                        User {String(w.user_id).slice(0, 8)} ·{" "}
                        {new Date(w.created_at).toLocaleString()}
                        {w.reference ? ` · Ref ${w.reference}` : ""}
                        {w.admin_note ? ` · ${w.admin_note}` : ""}
                      </p>
                    </div>
                    {w.status === "requested" && (
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => openDecisionDialog(w, "paid", dest)}>
                          Mark paid
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openDecisionDialog(w, "rejected", dest)}
                        >
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <ListPager {...pager} />

      <Dialog
        open={Boolean(pendingDecision)}
        onOpenChange={(open) => {
          if (!open && !submitting) {
            setPendingDecision(null);
            setDecisionInput("");
          }
        }}
      >
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-2xl bg-card border-border/80">
          <form onSubmit={submitDecision} className="space-y-4">
            <DialogHeader>
              <DialogTitle className="text-base font-bold">
                {pendingDecision?.decision === "paid"
                  ? "Confirm Payout & Enter UTR"
                  : "Reject Payout Request"}
              </DialogTitle>
              <DialogDescription className="text-xs">
                {pendingDecision && (
                  <>
                    {currency(pendingDecision.amount)} ·{" "}
                    <span className="uppercase">{pendingDecision.method}</span> ·{" "}
                    <span className="break-all">{pendingDecision.dest}</span>
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5">
              <Label htmlFor="payout-decision-input" className="text-xs font-medium">
                {pendingDecision?.decision === "paid"
                  ? "Payment reference (UTR / transaction ID)"
                  : "Reason shown to the provider (optional)"}
              </Label>
              <Input
                id="payout-decision-input"
                autoFocus
                value={decisionInput}
                onChange={(e) => setDecisionInput(e.target.value)}
                placeholder={
                  pendingDecision?.decision === "paid"
                    ? "e.g. UTR432198765432"
                    : "e.g. Invalid IFSC or bank account mismatch"
                }
                disabled={submitting}
              />
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => {
                  setPendingDecision(null);
                  setDecisionInput("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                variant={pendingDecision?.decision === "rejected" ? "destructive" : "default"}
                disabled={submitting}
              >
                {submitting
                  ? "Saving…"
                  : pendingDecision?.decision === "paid"
                    ? "Confirm Paid"
                    : "Reject Payout"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Coupons                                                             */
/* ------------------------------------------------------------------ */
export function CouponManager() {
  const [items, setItems] = useState<any[] | null>(null);
  const [form, setForm] = useState({
    code: "",
    kind: "percent" as "percent" | "amount",
    value: "",
    starts_at: "",
    ends_at: "",
  });
  const [saving, setSaving] = useState(false);
  const pager = usePage();

  const load = async () => {
    const { data, error, count } = await api
      .from("coupons")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(pager.from, pager.to);
    if (error) toast.error(error.message);
    setItems(data ?? []);
    pager.setTotal(count ?? 0);
  };
  useEffect(() => {
    load();
  }, [pager.page]);

  const create = async () => {
    const code = form.code.trim().toUpperCase();
    const value = Number(form.value);
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return toast.error("Code: 3–30 letters, numbers, - or _");
    if (!Number.isFinite(value) || value <= 0) return toast.error("Enter a discount value");
    if (form.kind === "percent" && value > 100) return toast.error("Percent off can't exceed 100");
    setSaving(true);
    const { error } = await api.from("coupons").insert({
      code,
      percent_off: form.kind === "percent" ? value : null,
      amount_off: form.kind === "amount" ? value : null,
      starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
      ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
      active: true,
    });
    setSaving(false);
    if (error)
      return toast.error(
        error.message.includes("duplicate") ? "That code already exists" : error.message,
      );
    toast.success(`Coupon ${code} created`);
    setForm({ code: "", kind: form.kind, value: "", starts_at: "", ends_at: "" });
    load();
  };

  const toggle = async (c: any) => {
    const { error } = await api.from("coupons").update({ active: !c.active }).eq("id", c.id);
    if (error) return toast.error(error.message);
    load();
  };

  return (
    <div className="mt-4 space-y-4">
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-6 sm:items-end">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cp-code">Code</Label>
            <Input
              id="cp-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder="WELCOME20"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cp-kind">Type</Label>
            <select
              id="cp-kind"
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as any })}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="percent">% off</option>
              <option value="amount">₹ off</option>
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cp-value">Value</Label>
            <Input
              id="cp-value"
              type="number"
              min={1}
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5 min-w-0">
            <Label htmlFor="cp-end">Ends (optional)</Label>
            <DatePicker
              id="cp-end"
              value={form.ends_at}
              onChange={(d) => setForm({ ...form, ends_at: d })}
              minDate={new Date()}
              placeholder="dd-mm-yyyy"
              className="h-9"
            />
          </div>
          <Button onClick={create} disabled={saving}>
            {saving ? "Saving…" : "Create"}
          </Button>
        </CardContent>
      </Card>

      {!items ? (
        <Skeleton className="h-32" />
      ) : items.length === 0 ? (
        <div className="flex min-h-[180px] flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-muted/20 px-6 py-10 text-center">
          <p className="font-display text-lg font-semibold text-foreground">No coupons yet</p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((c) => (
            <Card key={c.id}>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div>
                  <p className="font-mono font-semibold">{c.code}</p>
                  <p className="text-xs text-muted-foreground">
                    {c.percent_off != null
                      ? `${c.percent_off}% off`
                      : `${currency(Number(c.amount_off ?? 0))} off`}
                    {c.ends_at
                      ? ` · until ${new Date(c.ends_at).toLocaleDateString()}`
                      : " · no expiry"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={c.active ? "secondary" : "outline"}>
                    {c.active ? "active" : "paused"}
                  </Badge>
                  <Button size="sm" variant="outline" onClick={() => toggle(c)}>
                    {c.active ? "Pause" : "Activate"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <ListPager {...pager} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Platform fees                                                       */
/* ------------------------------------------------------------------ */
const SETTING_FIELDS = [
  { key: "commission_pct", label: "Commission on provider earnings (%)", max: 100 },
  { key: "service_fee_pct", label: "Service fee charged to customers (%)", max: 100 },
  { key: "gst_pct", label: "GST on platform fees (%)", max: 100 },
  { key: "min_withdrawal", label: "Minimum withdrawal (₹)", max: 1_000_000 },
] as const;

export function PlatformSettingsForm() {
  const pager = usePage(1);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .from("platform_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) toast.error(error.message);
        setValues(
          Object.fromEntries(
            SETTING_FIELDS.map((f) => [f.key, String((data as any)?.[f.key] ?? "")]),
          ),
        );
      });
  }, []);

  const save = async () => {
    if (!values) return;
    const patch: Partial<Record<(typeof SETTING_FIELDS)[number]["key"], number>> = {};
    for (const f of SETTING_FIELDS) {
      const n = Number(values[f.key]);
      if (!Number.isFinite(n) || n < 0 || n > f.max)
        return toast.error(`${f.label}: enter 0–${f.max}`);
      patch[f.key] = n;
    }
    setSaving(true);
    const { error } = await api.from("platform_settings").update(patch).eq("id", 1);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Settings saved — they apply to new bookings");
  };

  if (!values) return <Skeleton className="mt-4 h-40" />;
  return (
    <div className="space-y-4">
      <Card className="mt-4 max-w-xl">
        <CardContent className="grid gap-3 p-4">
          {SETTING_FIELDS.map((f) => (
            <div key={f.key} className="grid gap-1.5">
              <Label htmlFor={`ps-${f.key}`}>{f.label}</Label>
              <Input
                id={`ps-${f.key}`}
                type="number"
                min={0}
                max={f.max}
                step="0.01"
                value={values[f.key]}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            Changes affect bookings created from now on. Existing bookings keep the fees they were
            priced with.
          </p>
          <Button onClick={save} disabled={saving} className="w-fit">
            {saving ? "Saving…" : "Save settings"}
          </Button>
        </CardContent>
      </Card>
      <ListPager {...pager} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Promo credit                                                        */
/* ------------------------------------------------------------------ */
export function GrantCreditForm() {
  const pager = usePage(1);
  const confirm = useConfirm();
  const [form, setForm] = useState({ email: "", amount: "", note: "" });
  const [saving, setSaving] = useState(false);

  const grant = async () => {
    const amount = Number(form.amount);
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) return toast.error("Enter the user's email");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000)
      return toast.error("Amount must be between 1 and 100000");
    const ok = await confirm({
      title: "Confirm Promo Credit",
      description: `Credit ${currency(amount)} to ${form.email.trim()}?`,
      confirmText: "Grant Credit",
      cancelText: "Cancel",
      variant: "default",
    });
    if (!ok) return;
    setSaving(true);
    const { error } = await api.rpc("admin_grant_credit", {
      _email: form.email.trim(),
      _amount: amount,
      _note: form.note.trim() || undefined,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Promo credit added");
    setForm({ email: "", amount: "", note: "" });
  };

  return (
    <div className="space-y-4">
      <Card className="mt-4 max-w-xl">
        <CardContent className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            Promo credit can be spent on bookings but is never withdrawable.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="gc-email">User email</Label>
            <Input
              id="gc-email"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="gc-amount">Amount (₹)</Label>
            <Input
              id="gc-amount"
              type="number"
              min={1}
              max={100000}
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="gc-note">Note shown in their wallet (optional)</Label>
            <Input
              id="gc-note"
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="Sorry for the delay — here's ₹200"
            />
          </div>
          <Button onClick={grant} disabled={saving} className="w-fit">
            {saving ? "Crediting…" : "Grant credit"}
          </Button>
        </CardContent>
      </Card>
      <ListPager {...pager} />
    </div>
  );
}
