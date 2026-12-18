import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";

export function useSession() {
  return useQuery({ queryKey: ["me"], queryFn: ({ signal }) => api.me(signal) });
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("wallet-change", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("wallet-change", notify);
  };
}

export function useDeviceAddress() {
  return useSyncExternalStore(subscribe, () => {
    try {
      return localStorage.getItem("pshik-keystore") ? localStorage.getItem("pshik-address") : null;
    } catch { return null; }
  }, () => null);
}
