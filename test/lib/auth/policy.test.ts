import { describe, expect, it } from "vitest";

import {
  type Action,
  can,
  GUEST_DOMAIN,
  isGuestEmail,
  isTeamEmail,
  type Role,
  TEAM_DOMAIN,
} from "@/lib/auth/policy";

describe("domaines", () => {
  it("constantes figées dans le code", () => {
    expect(TEAM_DOMAIN).toBe("medere.fr");
    expect(GUEST_DOMAIN).toBe("novetude.com");
  });

  it("e-mail équipe : accepté, y compris après normalisation (casse, espaces)", () => {
    expect(isTeamEmail("prenom.nom@medere.fr")).toBe(true);
    expect(isTeamEmail("  Prenom.Nom@MEDERE.FR ")).toBe(true);
  });

  it("e-mail invité : accepté, y compris après normalisation", () => {
    expect(isGuestEmail("x@novetude.com")).toBe(true);
    expect(isGuestEmail(" X@NovEtude.COM ")).toBe(true);
  });

  it("x@novetude.com est invité, pas équipe", () => {
    expect(isGuestEmail("x@novetude.com")).toBe(true);
    expect(isTeamEmail("x@novetude.com")).toBe(false);
  });

  it("x@medere.fr est équipe, pas invité", () => {
    expect(isTeamEmail("x@medere.fr")).toBe(true);
    expect(isGuestEmail("x@medere.fr")).toBe(false);
  });

  it("+alias : traité sur le domaine exact, adresse conservée telle quelle", () => {
    expect(isGuestEmail("x+test@novetude.com")).toBe(true);
    expect(isTeamEmail("x+test@novetude.com")).toBe(false);
  });

  describe("e-mails piégés (point de vigilance 1) → refusés", () => {
    const trapped = [
      "x@novetude.com.evil.io",
      "x@sub.novetude.com",
      "x@novetude.com@evil.io",
      "x@medere.fr.evil.io",
      "x@sub.medere.fr",
      "x@medere.fr@evil.io",
      "x@evil-medere.fr",
      "x@evilnovetude.com",
      "x@medere.fr.",
      "x@novetude.com\u0000",
      "x@medere\u0000.fr",
      "x@medere.fr\r\nBcc: y@evil.io",
      "medere.fr",
      "novetude.com",
      "@medere.fr",
      "@novetude.com",
      "",
    ];

    for (const email of trapped) {
      it(`${JSON.stringify(email)} → ni équipe ni invité`, () => {
        expect(isTeamEmail(email)).toBe(false);
        expect(isGuestEmail(email)).toBe(false);
      });
    }
  });
});

describe("can : matrice des rôles (20 cas)", () => {
  const matrix: Record<Role, Record<Action, boolean>> = {
    admin: { read: true, editTargets: true, manageAccess: true, resync: true, viewAudit: true },
    editor: { read: true, editTargets: true, manageAccess: false, resync: false, viewAudit: false },
    viewer: {
      read: true,
      editTargets: false,
      manageAccess: false,
      resync: false,
      viewAudit: false,
    },
    guest: { read: true, editTargets: false, manageAccess: false, resync: false, viewAudit: false },
  };

  for (const [role, actions] of Object.entries(matrix) as [Role, Record<Action, boolean>][]) {
    for (const [action, expected] of Object.entries(actions) as [Action, boolean][]) {
      it(`${role} / ${action} → ${expected}`, () => {
        expect(can(role, action)).toBe(expected);
      });
    }
  }
});
