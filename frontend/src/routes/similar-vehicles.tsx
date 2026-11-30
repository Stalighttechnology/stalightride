import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { api } from "@/lib/api";
import { SiteHeader } from "@/components/site-header";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { currency } from "@/lib/format";
import { useSignedUrls } from "@/hooks/use-signed-urls";
import {
  ArrowLeft,
  CalendarDays,
  CarFront,
  Fuel,
  MapPin,
  Settings2,
  Star,
  Users,
  Zap,
} from "lucide-react";

const searchSchema = z.object({
  vehicleId: z.string().optional(),
  city: z.string().optional(),
  category: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  pickupTime: z.string().optional(),
  dropoffTime: z.string().optional(),
});

export const Route = createFileRoute("/similar-vehicles")({
  validateSearch: (raw) => searchSchema.parse(raw),
  component: SimilarVehiclesPage,
});

const BODY_TYPES = [
  "sedan",
  "suv",
  "hatchback",
  "muv",
  "mpv",
  "coupe",
  "convertible",
  "cruiser",
  "sport",
  "tourer",
  "naked",
];

function SimilarVehiclesPage() {
  const { vehicleId, city, category, from, to, pickupTime, dropoffTime } = useSearch({
    from: "/similar-vehicles",
  });

  const [sourceVehicle, setSourceVehicle] = useState<any | null>(null);
  const [vehicles, setVehicles] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    (async () => {
      setVehicles(null);
      setError(null);

      try {
        let orig: any = null;
        if (vehicleId) {
          const { data } = await api
            .from("vehicles")
            .select("id,title,brand,model,year,category,city,price_daily,transmission,fuel,seats,description")
            .eq("id", vehicleId)
            .maybeSingle();
          orig = data ?? null;
        }
        if (!active) return;
        setSourceVehicle(orig);

        const targetCategory = orig?.category || category;
        const targetCity = orig?.city || city;

        let query = api
          .from("vehicles")
          .select(
            "id,title,brand,model,year,category,city,price_daily,transmission,fuel,seats,avg_rating,review_count,description,instant_book,vehicle_images(url,sort_order)",
          )
          .eq("is_deleted", false)
          .eq("status", "active")
          .eq("verification_status", "approved")
          .order("avg_rating", { ascending: false })
          .order("year", { ascending: false })
          .limit(36);

        if (vehicleId) {
          query = query.neq("id", vehicleId);
        }
        if (targetCategory) {
          query = query.eq("category", targetCategory);
        }

        const { data: rows, error: qErr } = await query;
        if (!active) return;
        if (qErr) {
          setError(qErr.message);
          setVehicles([]);
          return;
        }

        let candidates = (rows ?? []) as any[];

        // Fallback if category filter returned nothing
        if (candidates.length === 0 && targetCategory) {
          let fallbackQuery = api
            .from("vehicles")
            .select(
              "id,title,brand,model,year,category,city,price_daily,transmission,fuel,seats,avg_rating,review_count,description,instant_book,vehicle_images(url,sort_order)",
            )
            .eq("is_deleted", false)
            .eq("status", "active")
            .eq("verification_status", "approved")
            .order("avg_rating", { ascending: false })
            .limit(24);
          if (vehicleId) {
            fallbackQuery = fallbackQuery.neq("id", vehicleId);
          }
          const { data: fbRows } = await fallbackQuery;
          if (!active) return;
          candidates = (fbRows ?? []) as any[];
        }

        // Rank: same city first, then matching body type, then rating/year
        const textOf = (item: any) =>
          `${item.title ?? ""} ${item.model ?? ""} ${item.description ?? ""}`.toLowerCase();
        const sourceText = orig ? textOf(orig) : "";
        const matchedType = BODY_TYPES.find((t) => sourceText.includes(t));
        const cityNorm = (targetCity ?? "").trim().toLowerCase();

        const scored = [...candidates].sort((a, b) => {
          const aCity = cityNorm && (a.city ?? "").trim().toLowerCase() === cityNorm ? 1 : 0;
          const bCity = cityNorm && (b.city ?? "").trim().toLowerCase() === cityNorm ? 1 : 0;
          if (aCity !== bCity) return bCity - aCity;

          if (matchedType) {
            const aType = textOf(a).includes(matchedType) ? 1 : 0;
            const bType = textOf(b).includes(matchedType) ? 1 : 0;
            if (aType !== bType) return bType - aType;
          }

          return Number(b.avg_rating ?? 0) - Number(a.avg_rating ?? 0);
        });

        setVehicles(scored.slice(0, 18));
      } catch (err: any) {
        if (!active) return;
        setError(err?.message || "Failed to load similar vehicles.");
        setVehicles([]);
      }
    })();

    return () => {
      active = false;
    };
  }, [vehicleId, city, category]);

  const imgPaths = useMemo(
    () =>
      (vehicles ?? [])
        .map((v) => {
          const imgs = [...(v.vehicle_images ?? [])].sort(
            (a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0),
          );
          return imgs[0]?.url as string | undefined;
        })
        .filter((u): u is string => Boolean(u)),
    [vehicles],
  );
  const signedUrls = useSignedUrls("vehicle-images", imgPaths);

  const displayCity = sourceVehicle?.city || city;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Button asChild variant="ghost" size="sm" className="-ml-2 h-8 gap-1.5 text-xs">
                <Link to="/bookings">
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to My Bookings
                </Link>
              </Button>
            </div>
            <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
              {sourceVehicle?.title ? `Similar to ${sourceVehicle.title}` : "Similar Cars & Vehicles"}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {displayCity && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" />
                  Prioritizing {displayCity}
                </span>
              )}
              {from && to && (
                <span className="inline-flex items-center gap-1">
                  <CalendarDays className="h-3.5 w-3.5" />
                  {from} → {to}
                </span>
              )}
              {(sourceVehicle?.category || category) && (
                <Badge variant="secondary" className="text-[11px] capitalize">
                  {sourceVehicle?.category || category}
                </Badge>
              )}
            </div>
          </div>

          <Button asChild variant="outline" size="sm" className="rounded-full">
            <Link
              to="/browse"
              search={{
                city: displayCity,
                from,
                to,
                pickupTime,
                dropoffTime,
              }}
            >
              Browse all rentals
            </Link>
          </Button>
        </div>

        {error && (
          <Card className="mb-6 border-destructive/40 bg-destructive/5">
            <CardContent className="p-4 text-sm text-destructive">{error}</CardContent>
          </Card>
        )}

        {vehicles === null ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <Card key={idx} className="overflow-hidden">
                <Skeleton className="h-44 w-full rounded-none" />
                <CardContent className="space-y-3 p-4">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-8 w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : vehicles.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16 text-center">
              <CarFront className="mb-3 h-10 w-10 text-muted-foreground/50" />
              <h2 className="text-lg font-semibold">No similar vehicles found right now</h2>
              <p className="mt-1 max-w-md text-sm text-muted-foreground">
                Try browsing our full fleet to explore other categories and cities.
              </p>
              <Button asChild className="mt-5 rounded-full">
                <Link to="/browse">Explore all rentals</Link>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {vehicles.map((v) => {
              const imgs = [...(v.vehicle_images ?? [])].sort(
                (a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0),
              );
              const firstPath = imgs[0]?.url;
              const imgUrl = firstPath ? signedUrls[firstPath] : null;
              const isSameCity =
                displayCity &&
                (v.city ?? "").trim().toLowerCase() === displayCity.trim().toLowerCase();

              return (
                <Card
                  key={v.id}
                  className="group overflow-hidden border-border/80 transition-shadow hover:shadow-md"
                >
                  <Link
                    to="/vehicle/$id"
                    params={{ id: v.id }}
                    search={
                      from && to
                        ? ({ from, to, pickupTime, dropoffTime } as any)
                        : undefined
                    }
                    className="block"
                  >
                    <div className="relative h-44 w-full overflow-hidden bg-muted">
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={v.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                          <CarFront className="h-10 w-10 opacity-40" />
                        </div>
                      )}
                      <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
                        {isSameCity && (
                          <Badge className="bg-emerald-600 text-white text-[10px]">
                            Same City
                          </Badge>
                        )}
                        {v.instant_book && (
                          <Badge variant="secondary" className="gap-1 text-[10px]">
                            <Zap className="h-3 w-3 text-amber-500" />
                            Instant Book
                          </Badge>
                        )}
                      </div>
                    </div>
                  </Link>

                  <CardContent className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link
                          to="/vehicle/$id"
                          params={{ id: v.id }}
                          search={
                            from && to
                              ? ({ from, to, pickupTime, dropoffTime } as any)
                              : undefined
                          }
                          className="block truncate font-display text-base font-semibold hover:text-primary"
                        >
                          {v.title}
                        </Link>
                        <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                          <MapPin className="h-3 w-3 shrink-0" />
                          {v.city}
                          {v.year ? ` · ${v.year}` : ""}
                        </p>
                      </div>
                      {Number(v.avg_rating) > 0 && (
                        <div className="flex shrink-0 items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                          <Star className="h-3 w-3 fill-current" />
                          {Number(v.avg_rating).toFixed(1)}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      {v.transmission && (
                        <span className="inline-flex items-center gap-1 capitalize">
                          <Settings2 className="h-3.5 w-3.5" />
                          {v.transmission}
                        </span>
                      )}
                      {v.fuel && (
                        <span className="inline-flex items-center gap-1 capitalize">
                          <Fuel className="h-3.5 w-3.5" />
                          {v.fuel}
                        </span>
                      )}
                      {v.seats && (
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" />
                          {v.seats} seats
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between border-t border-border/60 pt-3">
                      <div>
                        <span className="text-base font-bold text-foreground">
                          {currency(v.price_daily)}
                        </span>
                        <span className="text-xs text-muted-foreground"> / day</span>
                      </div>
                      <Button asChild size="sm" className="rounded-full text-xs">
                        <Link
                          to="/vehicle/$id"
                          params={{ id: v.id }}
                          search={
                            from && to
                              ? ({ from, to, pickupTime, dropoffTime } as any)
                              : undefined
                          }
                        >
                          View &amp; Book
                        </Link>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
