import { describe, expect, it } from "vitest";
import { assertNoSecrets, scanForSecrets } from "../src/secrets.js";
import { makeMemory } from "./helpers.js";

/**
 * Test fixtures deliberately avoid pasting raw key patterns into the source.
 * Repo-level secret scanners (push protection) would flag them even though
 * they're clearly fake. We build the fake keys at runtime via string
 * concatenation so the literal form never appears in git history.
 */
const fake = {
  awsAccessKey: "AKIA" + "IOSFODNN7EXAMPLE",
  stripeTest: "sk_" + "test_" + "EXAMPLEkeyfortestsNOTREAL0123",
  stripeLive: "sk_" + "live_" + "EXAMPLEkeyfortestsNOTREAL0123",
  openAi: "sk-" + "EXAMPLEkeyfortestsNOTREAL012345678901234",
  pemHeader: "----" + "-BEGIN RSA PRIVATE KEY----" + "-",
};

describe("secret scanner", () => {
  it("catches AWS access key", () => {
    const hits = scanForSecrets(`AWS_ACCESS_KEY=${fake.awsAccessKey} and more text`);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.rule).toBe("aws-access-key-id");
  });

  it("catches Stripe test key", () => {
    const hits = scanForSecrets(`STRIPE=${fake.stripeTest}`);
    expect(hits.map((h) => h.rule)).toContain("stripe-test");
  });

  it("catches OpenAI-style key", () => {
    const hits = scanForSecrets(`key=${fake.openAi}`);
    expect(hits.map((h) => h.rule)).toContain("openai-key");
  });

  it("catches PEM private key", () => {
    const hits = scanForSecrets(fake.pemHeader);
    expect(hits.map((h) => h.rule)).toContain("pem-private-key");
  });

  it("catches hard-coded password assignment", () => {
    const hits = scanForSecrets(`const password = "hunter2hunter"`);
    expect(hits.map((h) => h.rule)).toContain("password-assignment");
  });

  it("does not false-alarm on structure descriptions", () => {
    const benign = "The Stripe key is loaded from STRIPE_SECRET_KEY and passed to the initializer.";
    expect(scanForSecrets(benign)).toEqual([]);
  });

  it("assertNoSecrets throws with structured error", () => {
    expect(() => assertNoSecrets(`STRIPE=${fake.stripeLive}`)).toThrowError(
      /longrun: error secret-detected/,
    );
  });

  it("override bypasses when allowed", () => {
    expect(() => assertNoSecrets(fake.awsAccessKey, true, true)).not.toThrow();
  });

  it("Memory.write refuses by default on detected secrets", async () => {
    const mem = makeMemory();
    await expect(
      mem.write({
        kind: "project",
        title: "deploy config",
        body: `The Stripe test key is ${fake.stripeTest}`,
      }),
    ).rejects.toThrow(/secret-detected/);
  });

  it("Memory.write accepts with explicit override", async () => {
    const mem = makeMemory();
    const e = await mem.write(
      {
        kind: "project",
        title: "deploy config",
        body: `The Stripe test key is ${fake.stripeTest}`,
      },
      { bypassSecretScan: true },
    );
    expect(e.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
