"use client";

import { useEffect, useSyncExternalStore } from "react";
import { CircleAlert } from "lucide-react";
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
  const title = t("Plot stopped running");
  const body = t("The terminal window that runs Plot was closed, so this page can no longer process files. Open the Plot folder and run `bash start.sh` (macOS) or `Start.cmd` (Windows), then reload this page.");
  const reload = t("Reload page");
  return (
    <div className="local-server-banner" role="alert">
      <CircleAlert size={18} aria-hidden />
      <div className="local-server-banner-copy">
        <strong>{title}</strong>
        <p>{body}</p>
      </div>
      <button type="button" onClick={() => location.reload()}>
        {reload}
      </button>
    </div>
  );
}
