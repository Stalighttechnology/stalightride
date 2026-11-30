import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  isRedirect,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect } from "react";

import { Toaster } from "@/components/ui/sonner";
import { ConfirmDialogProvider } from "@/components/confirm-dialog";
import { api } from "@/lib/api";
import { landingPathForUser } from "@/lib/post-login";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { MobileBottomNav } from "@/components/mobile-bottom-nav";
import { SiteFooter } from "@/components/site-footer";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This ride has gone off the map. Let's get you back.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

export function ErrorComponent({ error, reset }: ErrorComponentProps) {
  if (isRedirect(error)) {
    return null;
  }
  const errObj = error as any;
  if (
    errObj?.name === "AbortError" ||
    (typeof errObj?.message === "string" && errObj.message.toLowerCase().includes("aborted"))
  ) {
    return null;
  }
  console.error("Root Error Boundary caught:", error);
  const router = useRouter();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Something broke</h1>
        <p className="mt-2 text-sm text-muted-foreground">We hit a snag loading this page.</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="rounded-md border border-input bg-background px-4 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { title: "Synchoo — Rent cars, bikes & EVs near you" },
      {
        name: "description",
        content:
          "Book cars, motorcycles, scooters and EVs from verified local hosts. Hourly, daily or weekly rentals with instant confirmation and secure payments.",
      },
      { name: "author", content: "Synchoo" },
      { property: "og:title", content: "Synchoo — Rent cars, bikes & EVs near you" },
      {
        property: "og:description",
        content:
          "Book cars, motorcycles, scooters and EVs from verified local hosts. Hourly, daily or weekly rentals with instant confirmation and secure payments.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "Synchoo — Rent cars, bikes & EVs near you" },
      {
        name: "twitter:description",
        content:
          "Book cars, motorcycles, scooters and EVs from verified local hosts. Hourly, daily or weekly rentals with instant confirmation and secure payments.",
      },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Geist:wght@300;400;500;600;700;800&family=Inter:wght@400;500;600;700&display=swap",
      },
      { rel: "icon", type: "image/png", href: "/favicon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/favicon.png" },
    ],
  }),
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    const { data: sub } = api.auth.onAuthStateChange(async (event, session) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      if (event === "SIGNED_OUT") {
        router.invalidate();
      } else {
        queryClient.invalidateQueries();
      }

      if (
        typeof window !== "undefined" &&
        window.location.hash.includes("id_token") &&
        session?.user
      ) {
        try {
          const target = await landingPathForUser(session.user.id);
          window.history.replaceState(null, "", window.location.pathname);
          router.navigate({ to: target as any });
        } catch {
          // ignore
        }
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [queryClient, router]);

  // Ensure stale body scroll/pointer locks from unmounted overlays never trap navigation
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!document.querySelector('[role="dialog"]')) {
      document.body.style.pointerEvents = "";
      document.body.style.overflow = "";
      document.body.removeAttribute("data-scroll-locked");
    }
  }, [pathname]);

  const isAdminRoute = pathname.startsWith("/admin");

  if (isAdminRoute) {
    return (
      <QueryClientProvider client={queryClient}>
        <HeadContent />
        <ConfirmDialogProvider>
          <Outlet />
        </ConfirmDialogProvider>
        <Toaster />
      </QueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <HeadContent />
      <ConfirmDialogProvider>
        <SidebarProvider defaultOpenMobile={false}>
          <div className="flex min-h-screen w-full">
            <AppSidebar />
            <SidebarInset className="flex min-w-0 flex-1 flex-col overflow-x-clip pb-24 md:pb-0">
              <div className="min-w-0 flex-1">
                <Outlet />
              </div>
              <SiteFooter />
            </SidebarInset>
          </div>
          <MobileBottomNav />
        </SidebarProvider>
      </ConfirmDialogProvider>
      <Toaster />
    </QueryClientProvider>
  );
}
