"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";

import { GUEST_MESSAGES, requestGuestCode, verifyGuestCode } from "@/lib/auth/guest-sign-in-flow";

import styles from "./page.module.css";

/**
 * Formulaire « Invité Novétude » : adresse, puis code reçu par e-mail. Aucune logique propre :
 * tout est dans `@/lib/auth/guest-sign-in-flow` (testé à 100 %).
 */
export function GuestSignIn() {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === "code") codeInput.current?.focus();
  }, [step]);

  const deps = {
    fetch: (...args: Parameters<typeof fetch>) => window.fetch(...args),
    navigate: (url: string) => window.location.assign(url),
  };

  async function onRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setStatus(GUEST_MESSAGES.sending);
    const result = await requestGuestCode(email, deps);
    setBusy(false);
    if (result.status === "code_sent") {
      setStatus(result.message);
      setStep("code");
    } else {
      setStatus("");
      setError(result.message);
    }
  }

  async function onVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setStatus(GUEST_MESSAGES.verifying);
    const result = await verifyGuestCode(email, code, deps);
    if (result.status === "success") return;
    setBusy(false);
    setStatus("");
    setError(result.message);
  }

  function changeAddress() {
    setStep("email");
    setCode("");
    setStatus("");
    setError("");
  }

  return (
    <div className={styles.guest}>
      {step === "email" ? (
        <form className={styles.form} onSubmit={onRequest} noValidate>
          <label htmlFor="invite-email" className={styles.label}>
            Adresse e-mail
          </label>
          <input
            id="invite-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={styles.input}
          />
          <button type="submit" className={styles.button} disabled={busy}>
            Recevoir un code
          </button>
        </form>
      ) : (
        <form className={styles.form} onSubmit={onVerify} noValidate>
          <label htmlFor="invite-code" className={styles.label}>
            Code reçu par e-mail (6 chiffres)
          </label>
          <input
            id="invite-code"
            ref={codeInput}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value.trim())}
            className={styles.input}
          />
          <button type="submit" className={styles.button} disabled={busy}>
            Se connecter
          </button>
          <button type="button" className={styles.linkButton} onClick={changeAddress}>
            Changer d’adresse
          </button>
        </form>
      )}
      <p role="status" aria-live="polite" className={styles.status}>
        {status}
      </p>
      <p role="alert" className={styles.error}>
        {error}
      </p>
    </div>
  );
}
