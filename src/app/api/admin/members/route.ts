import { z } from "zod";

import {
  addMember,
  deleteMember,
  revokeSubjectSessions,
  setMemberActive,
  setMemberRole,
} from "@/lib/admin/access";
import { adminResponse, SUBJECT_KEY_PATTERN } from "@/lib/admin/http";
import { requireApiSession } from "@/lib/auth/require";
import { jsonResponse, readJsonBody } from "@/lib/http/json-request";
import { getEnv } from "@/lib/security/env";
import { assertSameOrigin } from "@/lib/security/same-origin";

const subjectKey = z.string().regex(SUBJECT_KEY_PATTERN);
const teamRole = z.enum(["admin", "editor", "viewer"]);

const MemberAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("add"), email: z.string().max(254), role: teamRole }),
  z.strictObject({ action: z.literal("setRole"), subjectKey, role: teamRole }),
  z.strictObject({ action: z.literal("setActive"), subjectKey, active: z.boolean() }),
  z.strictObject({ action: z.literal("revokeSessions"), subjectKey }),
  z.strictObject({ action: z.literal("delete"), subjectKey }),
]);

/**
 * Administration des membres de l'équipe (`manageAccess`, admin uniquement). Ordre : origine
 * exacte ; garde de session et de rôle ; corps JSON strict ; action ; audit (dans `access.ts`).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
    if (forbidden) return forbidden;
    const access = await requireApiSession("manageAccess");
    if (access instanceof Response) return access;
    const body = await readJsonBody(request, MemberAction);
    if (!body.ok) return body.response;

    const ctx = { actor: access.session.subjectKey, now: new Date(), pepper: env.PII_PEPPER };
    const input = body.data;
    switch (input.action) {
      case "add":
        return adminResponse(
          await addMember(input.email, input.role, ctx),
          "member",
          "Membre ajouté.",
        );
      case "setRole":
        return adminResponse(
          await setMemberRole(input.subjectKey, input.role, ctx),
          "member",
          "Rôle modifié.",
        );
      case "setActive":
        return adminResponse(
          await setMemberActive(input.subjectKey, input.active, ctx),
          "member",
          input.active ? "Membre réactivé." : "Membre désactivé ; ses sessions ont été fermées.",
        );
      case "revokeSessions":
        return adminResponse(
          await revokeSubjectSessions("member", input.subjectKey, ctx),
          "member",
          "Sessions fermées.",
        );
      case "delete":
        return adminResponse(
          await deleteMember(input.subjectKey, ctx),
          "member",
          "Membre supprimé définitivement.",
        );
    }
  } catch {
    // Jamais l'objet d'erreur : il peut contenir une adresse.
    console.error("Erreur de la route d'administration des accès.");
    return jsonResponse(500, { message: "Une erreur est survenue." });
  }
}
