/**
 * Which recipient domains surely bounce, from DNS alone (free, nothing is sent).
 *
 * A bounce hurts the Gmail account's standing more than anything else a job application does, so a
 * letter to a domain that cannot take mail is held back. Dead means: the name does not exist, it
 * publishes a null MX, or it has neither a mail server nor an address to fall back to. A lookup that
 * times out proves nothing, so that domain is kept.
 */

import { promises as dns } from "node:dns";

export type Resolver = Pick<typeof dns, "resolveMx" | "resolve4" | "resolve6">;

async function isDead(domain: string, r: Resolver): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const mx = await r.resolveMx(domain);
      return !mx.some((m) => m.exchange && m.exchange !== ".");
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "ENOTFOUND") return true;
      if (code === "ENODATA") {
        // No MX: mail falls back to the domain's own address, if it has one.
        try { if ((await r.resolve4(domain)).length) return false; } catch { /* try v6 */ }
        try { if ((await r.resolve6(domain)).length) return false; } catch { /* none */ }
        return true;
      }
    }
  }
  return false;
}

export async function deadMailDomains(emails: string[], r: Resolver = dns): Promise<Set<string>> {
  const domains = [...new Set(emails.map((e) => e.split("@")[1]?.toLowerCase()).filter((d): d is string => !!d))];
  const dead = new Set<string>();
  for (let i = 0; i < domains.length; i += 25) {
    const batch = domains.slice(i, i + 25);
    (await Promise.all(batch.map((d) => isDead(d, r)))).forEach((x, j) => { if (x) dead.add(batch[j]!); });
  }
  return dead;
}

export const domainOf = (email: string): string => email.split("@")[1]?.toLowerCase() ?? "";
