import { useState } from "react";
import { copyText } from "../lib/clipboard.js";
import { getLoadFailures, type LoadFailure } from "../lib/load-log.js";
import type { Strings } from "../i18n.js";

function describe(failure: LoadFailure, t: Strings): string {
  const what = {
    session: t.loadLogSession,
    conversations: t.loadLogConversations,
    contacts: t.loadLogContacts,
  }[failure.what];
  const kind = {
    timeout: t.loadLogTimeout,
    network: t.loadLogNetwork,
    http: `${t.loadLogServer}${failure.status === undefined ? "" : ` (${failure.status})`}`,
    other: t.loadLogOther,
  }[failure.kind];
  const date = new Date(failure.at).toLocaleString();
  return `${date} · ${what} · ${kind} · ${(failure.durationMs / 1000).toFixed(1)} ${t.loadLogSeconds} · ${t.loadLogChannel}: ${failure.ws}${failure.online ? "" : ` · ${t.loadLogOffline}`}${failure.visible ? "" : ` · ${t.loadLogBackground}`}`;
}

export function LoadLog({ t }: { t: Strings }) {
  const [copyState, setCopyState] = useState<"" | "copied" | "failed">("");
  const entries = getLoadFailures();
  if (entries.length === 0) return null;
  const latest = entries.slice(-5).reverse();
  const copyAll = async () => {
    setCopyState(
      (await copyText(entries.map((entry) => describe(entry, t)).join("\n")))
        ? "copied"
        : "failed",
    );
  };

  return (
    <section className="load-log" aria-label={t.loadLogTitle}>
      <h3>{t.loadLogTitle}</h3>
      <div className="load-log-entries">
        {latest.map((entry, index) => (
          <p key={`${entry.at}-${index}`}>{describe(entry, t)}</p>
        ))}
      </div>
      <button className="secondary profile-item" onClick={() => void copyAll()}>
        {t.loadLogCopy}
      </button>
      {copyState === "copied" && <span role="status">{t.copied}</span>}
      {copyState === "failed" && (
        <span role="status">{t.loadLogCopyFailed}</span>
      )}
    </section>
  );
}
