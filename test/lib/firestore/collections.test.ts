import { describe, expect, it } from "vitest";

import { COLLECTIONS } from "@/lib/firestore/collections";

describe("COLLECTIONS", () => {
  it("noms des collections du socle", () => {
    expect(COLLECTIONS).toEqual({
      members: "members",
      guests: "guests",
      sessions: "sessions",
      otp: "otp",
      auditLog: "audit_log",
      loginNonces: "login_nonces",
    });
  });
});
