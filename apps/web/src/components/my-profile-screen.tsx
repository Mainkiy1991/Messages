import { useEffect, useRef, useState } from "react";
import type { ChatController, ProfileError } from "../lib/chat-controller.js";
import type { Strings } from "../i18n.js";
import { profileErrorText } from "../lib/profile-errors.js";
import { nextProfileFields } from "../lib/profile-form.js";
import { SingleLineField } from "./single-line-field.js";

type ProfileFields = { name: string; about: string };

export function MyProfileView({
  controller,
  ownProfile,
  ready,
  strings,
  userId,
  copied,
  copyFailed,
  onCopy,
}: {
  controller: Pick<ChatController, "saveOwnProfile" | "reloadProfiles">;
  ownProfile: ProfileFields | null;
  ready: boolean;
  strings: Strings;
  userId: string;
  copied: boolean;
  copyFailed: boolean;
  onCopy: () => void;
}) {
  const [fields, setFields] = useState<ProfileFields>(() =>
    nextProfileFields({
      dirty: false,
      ownProfile,
      current: { name: "", about: "" },
    }),
  );
  const fieldsRef = useRef(fields);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<ProfileError | null>(null);
  const [saved, setSaved] = useState(false);
  const [retried, setRetried] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);

  useEffect(() => {
    if (dirty) return;
    const next = nextProfileFields({
      dirty,
      ownProfile,
      current: fieldsRef.current,
    });
    fieldsRef.current = next;
    setFields(next);
  }, [ownProfile, dirty]);

  function changeField(key: keyof ProfileFields, value: string) {
    const next = { ...fieldsRef.current, [key]: value };
    fieldsRef.current = next;
    setFields(next);
    setDirty(true);
    setError(null);
    setSaved(false);
  }

  async function save() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const current = fieldsRef.current;
    try {
      const result = await controller.saveOwnProfile(
        current.name,
        current.about,
      );
      if (result.ok) {
        const next = { name: current.name.trim(), about: current.about.trim() };
        fieldsRef.current = next;
        setFields(next);
        setDirty(false);
        setError(null);
        setSaved(true);
      } else {
        setError(result.error);
        setSaved(false);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function retry() {
    if (retryBusy) return;
    setRetryBusy(true);
    try {
      await controller.reloadProfiles();
    } finally {
      setRetried(true);
      setRetryBusy(false);
    }
  }

  return (
    <div className="profile-me">
      <div
        className="profile-id"
        role="group"
        aria-labelledby="profile-id-label"
      >
        <span className="profile-me-label" id="profile-id-label">
          {strings.userId}
        </span>
        <button
          className="contact-id-button"
          type="button"
          aria-label={strings.contactsCopyId}
          title={strings.contactsCopyId}
          onClick={onCopy}
        >
          <code data-testid="user-id">{userId}</code>
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        </button>
        {copied && <span role="status">{strings.copied}</span>}
        {copyFailed && (
          <p
            className="error profile-copy-error"
            role="alert"
            data-testid="profile-id-copy-failed"
          >
            {strings.idCopyFailed}
          </p>
        )}
      </div>
      {!ready ? (
        <>
          <p data-testid="profile-not-loaded" role="status">
            {retried ? strings.profileLoadFailed : strings.profileNotLoaded}
          </p>
          <button
            className="secondary"
            data-testid="profile-retry"
            disabled={retryBusy}
            onClick={() => void retry()}
          >
            {retryBusy ? strings.loading : strings.retry}
          </button>
        </>
      ) : (
        <form
          data-testid="profile-me-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            {strings.profileNameLabel}
            <SingleLineField
              data-testid="profile-name-input"
              autoComplete="off"
              value={fields.name}
              disabled={busy}
              onChange={(event) => changeField("name", event.target.value)}
              onEnter={() => void save()}
            />
          </label>
          <label>
            {strings.profileAboutLabel}
            <SingleLineField
              data-testid="profile-about-input"
              autoComplete="off"
              value={fields.about}
              disabled={busy}
              onChange={(event) => changeField("about", event.target.value)}
              onEnter={() => void save()}
            />
          </label>
          <button
            className="primary"
            data-testid="profile-save"
            type="submit"
            disabled={busy}
          >
            {strings.contactsSave}
          </button>
          {error ? (
            <p className="error" data-testid="profile-error" role="alert">
              {profileErrorText(error, strings)}
            </p>
          ) : saved ? (
            <p data-testid="profile-saved" role="status">
              {strings.profileSaved}
            </p>
          ) : null}
          <p className="profile-me-hint" data-testid="profile-hint">
            {strings.profileHint}
          </p>
        </form>
      )}
    </div>
  );
}
