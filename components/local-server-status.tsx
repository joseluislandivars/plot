"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/locale";

const POLL_MS = 5000;
const TIMEOUT_MS = 3000;
const FAIL_LIMIT = 2;

const listeners = new Set<() => void>();
let stopped = false;

function emit() {
  for (const listener of listeners) listener();
}

function setStopped(next: boolean) {
  if (stopped === next) return;
  stopped = next;
  emit();
}

export function localServerStopped() {
  return stopped;
}

export function subscribeLocalServer(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLocalServerStopped() {
  return useSyncExternalStore(subscribeLocalServer, localServerStopped, () => false);
}

export function isLocalLauncherPage(hostname = typeof window === "undefined" ? "" : window.location.hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

async function checkHealth() {
  const response = await fetch("/api/local-health", {
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return false;
  const body = await response.json() as { ok?: unknown };
  return body?.ok === true;
}

function AlertIcon() {
  // Same filled error mark Sonner uses for toast.error in this app.
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" height="20" width="20" aria-hidden="true">
      <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
    </svg>
  );
}

export function LocalServerStatus() {
  const t = useT();
  const down = useLocalServerStopped();

  useEffect(() => {
    if (!isLocalLauncherPage()) return;
    let failures = 0;
    let active = true;
    let inflight = false;
    let pending = false;

    const run = async () => {
      if (!active) return;
      if (inflight) {
        pending = true;
        return;
      }
      inflight = true;
      let ok = false;
      try {
        ok = await checkHealth();
      } catch {
        ok = false;
      }
      inflight = false;
      if (!active) return;
      if (ok) {
        failures = 0;
        setStopped(false);
      } else {
        failures += 1;
        if (failures >= FAIL_LIMIT) setStopped(true);
      }
      if (pending) {
        pending = false;
        void run();
      }
    };

    void run();
    const timer = window.setInterval(() => { void run(); }, POLL_MS);
    const onFocus = () => { void run(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!down) return null;
  return (
    <div className="banner local-stop-banner" role="alert">
      <AlertIcon />
      <div className="local-stop-copy">
        <strong>{t("Plot stopped running")}</strong>
        <p>{t("The terminal window that runs Plot was closed, so this page can no longer process files. Open the Plot folder and run `bash start.sh` (macOS) or `Start.cmd` (Windows), then reload this page.")}</p>
      </div>
      <Button variant="primary" onClick={() => location.reload()}>{t("Reload page")}</Button>
    </div>
  );
}
