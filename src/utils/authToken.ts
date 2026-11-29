import crypto from "crypto";

const SECRET = process.env.AUTH_SECRET || "default-metaf-secret-change-in-env";
export const COOKIE_NAME = "metaf_session_token";
export const SESSION_MAX_AGE_SEC = 12 * 60 * 60; // 12 jam dalam detik

export function createSessionToken(): string {
  const exp = Date.now() + SESSION_MAX_AGE_SEC * 1000;
  const payload = Buffer.from(JSON.stringify({ auth: true, exp })).toString(
    "base64url",
  );
  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(payload)
    .digest("base64url");

  return `${payload}.${signature}`;
}

export function verifySessionToken(token: string | undefined): {
  valid: boolean;
  expired?: boolean;
} {
  if (!token) return { valid: false };

  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };

  const [payload, signature] = parts;
  const expectedSig = crypto
    .createHmac("sha256", SECRET)
    .update(payload)
    .digest("base64url");

  // Bandingkan signature secara aman (timing-safe)
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expBuf)
  ) {
    return { valid: false };
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (!decoded.auth || typeof decoded.exp !== "number") {
      return { valid: false };
    }
    if (Date.now() >= decoded.exp) {
      return { valid: false, expired: true };
    }
    return { valid: true };
  } catch {
    return { valid: false };
  }
}
