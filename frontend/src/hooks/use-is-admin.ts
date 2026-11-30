import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/hooks/use-session";

const adminCache = new Map<string, boolean>();

export function useIsAdmin() {
  const { user } = useSession();
  const [isAdmin, setIsAdmin] = useState<boolean>(() => {
    if (!user) return false;
    if (adminCache.has(user.id)) return adminCache.get(user.id)!;
    try {
      const cached = window.sessionStorage.getItem(`synchoo_is_admin_${user.id}`);
      if (cached === "true") return true;
      if (cached === "false") return false;
    } catch {
      // ignore storage errors
    }
    return false;
  });

  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      return;
    }

    if (adminCache.has(user.id)) {
      setIsAdmin(adminCache.get(user.id)!);
    }

    api
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id)
      .eq("role", "admin")
      .maybeSingle()
      .then(({ data }) => {
        const result = !!data;
        adminCache.set(user.id, result);
        try {
          window.sessionStorage.setItem(`synchoo_is_admin_${user.id}`, String(result));
        } catch {
          // ignore storage errors
        }
        setIsAdmin(result);
      });
  }, [user?.id]);
  return isAdmin;
}
