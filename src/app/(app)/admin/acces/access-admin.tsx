"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";

import { type AdminResource, submitAdminAction } from "@/lib/admin/admin-flow";

import styles from "./page.module.css";

/** Ligne affichée (données préparées côté serveur, dates déjà formatées). */
export type AccessRow = {
  subjectKey: string;
  email: string;
  role: string;
  roleLabel: string;
  active: boolean;
  statusLabel: string;
  activeSessions: number;
  lastSeenLabel: string;
  self: boolean;
};

type Pending = { resource: AdminResource; body: object; question: string; confirm: string };
type Feedback = { resource: AdminResource; ok: boolean; message: string } | null;

const TEAM_ROLES = [
  ["viewer", "lecteur"],
  ["editor", "éditeur"],
  ["admin", "administrateur"],
] as const;

/**
 * Écran d'administration. Aucune logique propre : les appels passent par
 * `@/lib/admin/admin-flow` (testé à 100 %). Les actions destructrices (désactivation,
 * révocation, fermeture des sessions, suppression) demandent une confirmation (`<dialog>`).
 */
export function AccessAdmin({
  members,
  guests,
  warnings,
}: {
  members: AccessRow[];
  guests: AccessRow[];
  warnings: string[];
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [busy, setBusy] = useState(false);

  async function run(resource: AdminResource, body: object) {
    setBusy(true);
    const result = await submitAdminAction(resource, body, {
      fetch: (...args: Parameters<typeof fetch>) => window.fetch(...args),
    });
    setBusy(false);
    setFeedback({ resource, ...result });
    if (result.ok) router.refresh();
  }

  function ask(next: Pending, event: { currentTarget: HTMLElement }) {
    opener.current = event.currentTarget;
    setPending(next);
    dialog.current?.showModal();
  }

  function closeDialog() {
    dialog.current?.close();
    setPending(null);
    opener.current?.focus();
  }

  async function confirmPending() {
    const action = pending;
    closeDialog();
    if (action !== null) await run(action.resource, action.body);
  }

  function onAdd(resource: AdminResource) {
    return async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const email = String(form.get("email") ?? "");
      await run(
        resource,
        resource === "members"
          ? { action: "add", email, role: String(form.get("role") ?? "viewer") }
          : { action: "invite", email },
      );
    };
  }

  function onRole(subjectKey: string) {
    return async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const role = String(new FormData(event.currentTarget).get("role") ?? "");
      await run("members", { action: "setRole", subjectKey, role });
    };
  }

  function messages(resource: AdminResource) {
    const current = feedback?.resource === resource ? feedback : null;
    return (
      <>
        <p role="status" aria-live="polite" className={styles.status}>
          {current?.ok ? current.message : ""}
        </p>
        <p role="alert" className={styles.error}>
          {current && !current.ok ? current.message : ""}
        </p>
      </>
    );
  }

  return (
    <>
      {warnings.length > 0 && (
        <ul className={styles.warnings} aria-label="Avertissements">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      <section aria-labelledby="titre-equipe" className={styles.section}>
        <h2 id="titre-equipe">Équipe Médéré</h2>
        <table className={styles.table}>
          <caption>Membres de l’équipe ({members.length})</caption>
          <thead>
            <tr>
              <th scope="col">Adresse</th>
              <th scope="col">Rôle</th>
              <th scope="col">Statut</th>
              <th scope="col">Sessions actives</th>
              <th scope="col">Dernière activité</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {members.map((row) => (
              <tr key={row.subjectKey}>
                <th scope="row">{row.email}</th>
                <td>{row.roleLabel}</td>
                <td>{row.statusLabel}</td>
                <td>{row.activeSessions}</td>
                <td>{row.lastSeenLabel}</td>
                <td>
                  {row.self ? (
                    <span>Vous ne pouvez pas modifier votre propre accès.</span>
                  ) : (
                    <div className={styles.actions}>
                      <form onSubmit={onRole(row.subjectKey)} className={styles.inline}>
                        <label htmlFor={`role-${row.subjectKey}`} className={styles.visuallyHidden}>
                          Nouveau rôle pour {row.email}
                        </label>
                        <select id={`role-${row.subjectKey}`} name="role" defaultValue={row.role}>
                          {TEAM_ROLES.map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <button type="submit" disabled={busy}>
                          Modifier le rôle
                        </button>
                      </form>
                      {row.active ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(event) =>
                            ask(
                              {
                                resource: "members",
                                body: {
                                  action: "setActive",
                                  subjectKey: row.subjectKey,
                                  active: false,
                                },
                                question: `Désactiver ${row.email} ? Ses ${row.activeSessions} session(s) seront fermées.`,
                                confirm: "Désactiver",
                              },
                              event,
                            )
                          }
                        >
                          Désactiver
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            run("members", {
                              action: "setActive",
                              subjectKey: row.subjectKey,
                              active: true,
                            })
                          }
                        >
                          Réactiver
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(event) =>
                          ask(
                            {
                              resource: "members",
                              body: { action: "revokeSessions", subjectKey: row.subjectKey },
                              question: `Fermer les ${row.activeSessions} session(s) de ${row.email} ? Son accès reste actif.`,
                              confirm: "Fermer les sessions",
                            },
                            event,
                          )
                        }
                      >
                        Fermer les sessions
                      </button>
                      {!row.active && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(event) =>
                            ask(
                              {
                                resource: "members",
                                body: { action: "delete", subjectKey: row.subjectKey },
                                question: `Supprimer définitivement ${row.email} ? Cette action est irréversible.`,
                                confirm: "Supprimer définitivement",
                              },
                              event,
                            )
                          }
                        >
                          Supprimer
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form onSubmit={onAdd("members")} className={styles.form}>
          <h3>Ajouter un membre</h3>
          <label htmlFor="ajout-membre-email">Adresse @medere.fr</label>
          <input
            id="ajout-membre-email"
            name="email"
            type="email"
            autoComplete="off"
            required
            maxLength={254}
          />
          <label htmlFor="ajout-membre-role">Rôle</label>
          <select id="ajout-membre-role" name="role" defaultValue="viewer">
            {TEAM_ROLES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button type="submit" disabled={busy}>
            Ajouter
          </button>
        </form>
        {messages("members")}
      </section>

      <section aria-labelledby="titre-invites" className={styles.section}>
        <h2 id="titre-invites">Invités Novétude</h2>
        <table className={styles.table}>
          <caption>Invités ({guests.length})</caption>
          <thead>
            <tr>
              <th scope="col">Adresse</th>
              <th scope="col">Statut</th>
              <th scope="col">Sessions actives</th>
              <th scope="col">Dernière activité</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {guests.map((row) => (
              <tr key={row.subjectKey}>
                <th scope="row">{row.email}</th>
                <td>{row.statusLabel}</td>
                <td>{row.activeSessions}</td>
                <td>{row.lastSeenLabel}</td>
                <td>
                  <div className={styles.actions}>
                    {row.active ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(event) =>
                          ask(
                            {
                              resource: "guests",
                              body: { action: "revoke", subjectKey: row.subjectKey },
                              question: `Révoquer ${row.email} ? Ses ${row.activeSessions} session(s) et son code en cours seront supprimés.`,
                              confirm: "Révoquer",
                            },
                            event,
                          )
                        }
                      >
                        Révoquer
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          run("guests", { action: "reinvite", subjectKey: row.subjectKey })
                        }
                      >
                        Réinviter
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(event) =>
                        ask(
                          {
                            resource: "guests",
                            body: { action: "revokeSessions", subjectKey: row.subjectKey },
                            question: `Fermer les ${row.activeSessions} session(s) de ${row.email} ? Son accès reste actif.`,
                            confirm: "Fermer les sessions",
                          },
                          event,
                        )
                      }
                    >
                      Fermer les sessions
                    </button>
                    {!row.active && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(event) =>
                          ask(
                            {
                              resource: "guests",
                              body: { action: "delete", subjectKey: row.subjectKey },
                              question: `Supprimer définitivement ${row.email} ? Cette action est irréversible.`,
                              confirm: "Supprimer définitivement",
                            },
                            event,
                          )
                        }
                      >
                        Supprimer
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form onSubmit={onAdd("guests")} className={styles.form}>
          <h3>Inviter un dirigeant Novétude</h3>
          <label htmlFor="ajout-invite-email">Adresse @novetude.com</label>
          <input
            id="ajout-invite-email"
            name="email"
            type="email"
            autoComplete="off"
            required
            maxLength={254}
          />
          <button type="submit" disabled={busy}>
            Inviter
          </button>
        </form>
        {messages("guests")}
      </section>

      <dialog
        ref={dialog}
        aria-labelledby="titre-confirmation"
        className={styles.dialog}
        onCancel={(event) => {
          event.preventDefault();
          closeDialog();
        }}
      >
        <h2 id="titre-confirmation">Confirmation</h2>
        <p>{pending?.question}</p>
        <div className={styles.actions}>
          <button type="button" autoFocus onClick={closeDialog}>
            Annuler
          </button>
          <button type="button" onClick={confirmPending}>
            {pending?.confirm}
          </button>
        </div>
      </dialog>
    </>
  );
}
