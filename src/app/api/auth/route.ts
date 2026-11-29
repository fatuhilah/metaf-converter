import { NextRequest, NextResponse } from "next/server";
import {
  COOKIE_NAME,
  SESSION_MAX_AGE_SEC,
  createSessionToken,
  verifySessionToken,
} from "@/utils/authToken";

// 1. Cek Status Token Sesi Aktif
export async function GET(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  const result = verifySessionToken(token);

  if (!result.valid) {
    const res = NextResponse.json(
      { ok: false, expired: Boolean(result.expired) },
      { status: 401 },
    );
    if (result.expired) {
      res.cookies.delete(COOKIE_NAME);
    }
    return res;
  }

  return NextResponse.json({ ok: true });
}

// 2. Login & Terbitkan HttpOnly Cookie Token
export async function POST(req: NextRequest) {
  try {
    const { password } = await req.json();
    const validPassword = process.env.APP_PASSWORD;

    if (!validPassword || password !== validPassword) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }

    const token = createSessionToken();
    const res = NextResponse.json({ ok: true });

    res.cookies.set({
      name: COOKIE_NAME,
      value: token,
      httpOnly: true, // Tidak bisa diakses / diedit lewat JavaScript browser
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: SESSION_MAX_AGE_SEC,
    });

    return res;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
}

// 3. Logout & Hapus Cookie Token
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE_NAME);
  return res;
}
