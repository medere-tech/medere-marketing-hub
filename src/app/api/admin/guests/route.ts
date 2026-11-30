import { z } from "zod";

import {
  deleteGuest,
  inviteGuest,
  reinviteGuest,
  revokeGuest,
  revokeSubjectSessions,
} from "@/lib/admin/access";
import { adminResponse, SUBJECT_KEY_PATTERN } from "@/lib/admin/http";
import { requireApiSession } from "@/lib/auth/require";
import { jsonResponse, readJsonBody } from "@/lib/http/json-request";
import { getEnv } from "@/lib/security/env";
import { assertSameOrigin } from "@/lib/security/same-origin";

const subjectKey = z.string().regex(SUBJECT_KEY_PATTERN);

const GuestAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("invite"), email: z.string().max(254) }),
  z.strictObject({ action: z.literal("revoke"), subjectKey }),
  z.strictObject({ action: z.literal("reinvite"), subjectKey }),
  z.strictObject({ action: z.literal("revokeSessions"), subjectKey }),
  z.strictObject({ action: z.literal("delete"), subjectKey }),
]);

/**
 * Administration des invités Novétude (`manageAccess`, admin uniquement). Ordre : origine
 * exacte ; garde de session et de rôle ; corps JSON strict ; action ; audit (dans `access.ts`).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
    if (forbidden) return forbidden;
    const access = await requireApiSession("manageAccess");
    if (access instanceof Response) return access;
    const body = await readJsonBody(request, GuestAction);
    if (!body.ok) return body.response;

    const ctx = { actor: access.session.subjectKey, now: new Date(), pepper: env.PII_PEPPER };
    const input = body.data;
    switch (input.action) {
      case "invite":
        return adminResponse(
          await inviteGuest(input.email, ctx),
          "guest",
          "Invitation enregistrée.",
        );
      case "revoke":
        return adminResponse(
          await revokeGuest(input.subjectKey, ctx),
          "guest",
          "Invité révoqué ; ses sessions ont été fermées.",
        );
      case "reinvite":
        return adminResponse(
          await reinviteGuest(input.subjectKey, ctx),
          "guest",
          "Invité réactivé ; ses anciennes sessions ont été fermées.",
        );
      case "revokeSessions":
        return adminResponse(
          await revokeSubjectSessions("guest", input.subjectKey, ctx),
          "guest",
          "Sessions fermées.",
        );
      case "delete":
        return adminResponse(
          await deleteGuest(input.subjectKey, ctx),
          "guest",
          "Invité supprimé définitivement.",
        );
    }
  } catch {
    // Jamais l'objet d'erreur : il peut contenir une adresse.
    console.error("Erreur de la route d'administration des accès.");
    return jsonResponse(500, { message: "Une erreur est survenue." });
  }
}
