"use client";

import { useRef, useState } from "react";

// Sends the report with fetch and shows errors in place. Without JavaScript
// the same form posts normally and the server redirects back to the page.
export function MistakeForm({ text, initialSite = "", initialError = null, limits }) {
  const [state, setState] = useState(initialError ? { status: "error", message: text.errors[initialError] ?? text.errors.bad_request } : { status: "idle" });
  const formRef = useRef(null);

  async function submit(event) {
    event.preventDefault();
    const form = formRef.current;
    setState({ status: "sending" });
    let response;
    try {
      response = await fetch(form.action, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(new FormData(form)).toString(),
      });
    } catch {
      setState({ status: "error", message: text.errors.unavailable });
      return;
    }
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    if (response.ok && body?.ok) {
      setState({ status: "sent" });
      return;
    }
    setState({ status: "error", message: body?.error?.message ?? text.errors.bad_request, field: body?.error?.field ?? null });
    const field = body?.error?.field && form.elements.namedItem(body.error.field);
    if (field && typeof field.focus === "function") field.focus();
  }

  if (state.status === "sent") {
    return (
      <div className="notice notice-ok" role="status" data-state="sent">
        <p><strong>{text.sentTitle}</strong></p>
        <p>{text.sentText}</p>
        <p><a href="/report-mistake">{text.another}</a></p>
      </div>
    );
  }

  return (
    <form ref={formRef} className="mistake-form" action="/report-mistake/submit" method="post" onSubmit={submit} noValidate>
      {state.status === "error" ? (
        <div className="notice notice-warn" role="alert" data-state="error">
          <p><strong>{text.errorTitle}</strong></p>
          <p>{state.message}</p>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="m-site">{text.site}</label>
        <input id="m-site" name="site" type="text" required maxLength={limits.siteMax} defaultValue={initialSite} autoComplete="off" autoCapitalize="none" spellCheck={false}
          placeholder={text.placeholder} aria-invalid={state.field === "site" ? "true" : undefined} />
      </div>
      <div className="field">
        <label htmlFor="m-message">{text.message}</label>
        <textarea id="m-message" name="message" required minLength={limits.messageMin} maxLength={limits.messageMax} rows={6}
          aria-describedby="m-message-hint" aria-invalid={state.field === "message" ? "true" : undefined} />
        <p id="m-message-hint" className="muted small">{text.messageHint}</p>
      </div>
      <div className="field">
        <label htmlFor="m-contact">{text.contact}</label>
        <input id="m-contact" name="contact" type="text" maxLength={limits.contactMax} autoComplete="off" aria-describedby="m-contact-hint"
          aria-invalid={state.field === "contact" ? "true" : undefined} />
        <p id="m-contact-hint" className="muted small">{text.contactHint}</p>
      </div>
      {/* Hidden from people; automated form-fillers tend to complete it. */}
      <div className="hp-field" aria-hidden="true">
        <label htmlFor="m-website">Website</label>
        <input id="m-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <button type="submit" disabled={state.status === "sending"}>{state.status === "sending" ? text.sending : text.submit}</button>
    </form>
  );
}
