import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { COOKIE_NAME, verifySessionToken } from "@/utils/authToken";

function getSupabaseServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false },
  });
}

// 1. Ambil seluruh profil runway tersimpan (urut ICAO & nomor runway)
export async function GET(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!verifySessionToken(token).valid) {
    return NextResponse.json(
      { ok: false, error: "Sesi tidak valid." },
      { status: 401 },
    );
  }

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi Supabase belum diatur di .env.local" },
      { status: 500 },
    );
  }

  const { data, error } = await supabase
    .from("aerodrome_runways")
    .select("*")
    .order("icao", { ascending: true })
    .order("runway_number", { ascending: true });

  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, runways: data ?? [] });
}

// 2. Simpan Baru atau Edit (Upsert berdasarkan ICAO + Nomor Runway)
export async function POST(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!verifySessionToken(token).valid) {
    return NextResponse.json(
      { ok: false, error: "Sesi tidak valid." },
      { status: 401 },
    );
  }

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi Supabase belum diatur di .env.local" },
      { status: 500 },
    );
  }

  try {
    const body = await req.json();
    const icao = String(body.icao || "")
      .trim()
      .toUpperCase();
    const designatorPair = String(body.designator_pair || "").trim();
    const magHeadingPrimary = Number(body.mag_heading_primary);
    const magVariation = Number(body.mag_variation) || 0;
    const elevationFt = Number(body.elevation_ft) || 0;
    const toraM =
      body.tora_m !== null &&
      body.tora_m !== undefined &&
      String(body.tora_m).trim() !== ""
        ? Number(body.tora_m)
        : null;

    if (!/^[A-Z]{4}$/.test(icao)) {
      return NextResponse.json(
        { ok: false, error: "Kode ICAO harus 4 huruf (contoh: WALS)." },
        { status: 400 },
      );
    }

    const rawRwyNum = String(body.runway_number || "")
      .trim()
      .toUpperCase();
    const rwyMatch = rawRwyNum.match(/^(\d{1,2})([LRC]?)$/);

    if (!rwyMatch) {
      return NextResponse.json(
        {
          ok: false,
          error: "Format nomor runway tidak valid (contoh: 04, 07L, 07R).",
        },
        { status: 400 },
      );
    }

    const rwyNumInt = parseInt(rwyMatch[1], 10);
    if (isNaN(rwyNumInt) || rwyNumInt < 1 || rwyNumInt > 36) {
      return NextResponse.json(
        { ok: false, error: "Nomor runway harus antara 01 sampai 36." },
        { status: 400 },
      );
    }

    const runwayNumber = `${String(rwyNumInt).padStart(2, "0")}${rwyMatch[2]}`;

    const payload = {
      icao,
      runway_number: runwayNumber,
      designator_pair: designatorPair,
      mag_heading_primary: magHeadingPrimary,
      mag_variation: magVariation,
      elevation_ft: elevationFt,
      tora_m: toraM,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from("aerodrome_runways")
      .upsert(payload, { onConflict: "icao,runway_number" })
      .select()
      .single();

    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 500 },
      );
    }

    return NextResponse.json({ ok: true, runway: data });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Format data tidak valid." },
      { status: 400 },
    );
  }
}

// 3. Hapus Profil Runway Tersimpan
export async function DELETE(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!verifySessionToken(token).valid) {
    return NextResponse.json(
      { ok: false, error: "Sesi tidak valid." },
      { status: 401 },
    );
  }

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi Supabase belum diatur di .env.local" },
      { status: 500 },
    );
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json(
      { ok: false, error: "ID runway tidak ditemukan." },
      { status: 400 },
    );
  }

  const { error } = await supabase
    .from("aerodrome_runways")
    .delete()
    .eq("id", id);

  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true });
}
