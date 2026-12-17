import { ChevronDown, Laptop } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useT } from "@/components/locale";

const subscribe = () => () => {};
const onDevice = () => ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function LocalRun() {
  const t = useT();
  const local = useSyncExternalStore(subscribe, onDevice, () => false);
  return (
    <details className="local-run group mx-4 mt-2 rounded-2xl bg-blue/6 px-3 text-[13px]">
      <summary className="flex cursor-pointer items-center gap-2 py-2.5 font-medium text-blue">
        <Laptop size={16} />
        {local ? t("Running locally") : t("Large files? Run locally")}
        <ChevronDown className="ml-auto group-open:rotate-180" size={15} />
      </summary>
      <div className="grid gap-2 pb-3">
        <p>{t("Your browser uses this computer’s memory and processor. For large fields, use a desktop and close unused tabs.")}</p>
        {!local && <>
          <p>
            <a className="text-blue underline" href="https://github.com/joseluislandivars/plot/archive/refs/heads/main.zip">{t("Download ZIP")}</a>
            {" · "}<a className="text-blue underline" href="https://nodejs.org/" target="_blank" rel="noreferrer">Node.js</a>
          </p>
          <p>{t("Install Node.js 24, unzip the project and run these commands in its folder.")}</p>
          <pre className="rounded-xl bg-white/75 p-2 text-xs">{"npm ci\nnpm run build\nnpm start"}</pre>
          <a className="text-blue underline" href="http://127.0.0.1:4721" target="_blank" rel="noreferrer">{t("Open local app")} · 127.0.0.1:4721</a>
        </>}
        <p>{t("Choose None under Map style to work without online basemaps.")}</p>
      </div>
    </details>
  );
}

export async function sampleFile(name: string) {
  const response = await fetch(`/sample/${name}`);
  if (!response.ok) throw new Error("Sample unavailable");
  return new File([await response.blob()], name);
}
