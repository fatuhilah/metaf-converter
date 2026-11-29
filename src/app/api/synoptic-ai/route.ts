import { NextRequest, NextResponse } from "next/server";
import { COOKIE_NAME, verifySessionToken } from "@/utils/authToken";

async function fetchImageAsInlineData(url: string) {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "image/png";
    if (!contentType.startsWith("image/")) return null;

    const arrayBuffer = await res.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString("base64");
    return {
      inlineData: {
        data: base64,
        mimeType: contentType,
      },
    };
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!verifySessionToken(token).valid) {
    return NextResponse.json(
      { ok: false, error: "Sesi tidak valid. Silakan login ulang." },
      { status: 401 },
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { ok: false, error: "GEMINI_API_KEY belum diatur di .env.local" },
      { status: 500 },
    );
  }

  try {
    const {
      cycleUtc,
      dateStamp,
      highSigwxUrl,
      medSigwxUrl,
      windTempUrl,
      satelliteUrl,
      lang = "ID",
    } = await req.json();

    const [highSigwxPart, medSigwxPart, windTempPart, satellitePart] =
      await Promise.all([
        fetchImageAsInlineData(highSigwxUrl),
        fetchImageAsInlineData(medSigwxUrl),
        fetchImageAsInlineData(windTempUrl),
        fetchImageAsInlineData(satelliteUrl),
      ]);

    const imageParts = [
      highSigwxPart,
      medSigwxPart,
      windTempPart,
      satellitePart,
    ].filter(Boolean);

    if (imageParts.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Gagal mengunduh citra SIGWX/Satelit dari server BMKG untuk siklus jam tersebut.",
        },
        { status: 502 },
      );
    }

    const systemInstructionText =
      lang === "EN"
        ? "You are a senior aviation meteorologist (BMKG Forecaster on Duty). Focus strictly on Indonesian territory and airspace (Sumatra, Java, Kalimantan, Sulawesi, Bali–Nusa Tenggara, Maluku, and Papua) within the 90°E–142°E and 6°N–11°S domain. Write 2 cohesive, authoritative paragraphs in plain text using standard ICAO aviation meteorology terminology without bullet points, section headers, bold labels, or markdown symbols."
        : "Anda adalah Prakirawan Cuaca Penerbangan senior (Forecaster on Duty BMKG). Fokuskan analisis secara khusus pada wilayah daratan, perairan, dan ruang udara Indonesia (Sumatra, Jawa, Kalimantan, Sulawesi, Bali–Nusa Tenggara, Maluku, dan Papua dalam domain 90°BT–142°BT dan 6°LU–11°LS). Tuliskan tepat 2 paragraf utuh, spesifik, dan mengalir dalam bahasa Indonesia baku standar BMKG tanpa poin-poin, tanpa judul bagian, tanpa label berbintang, dan tanpa format markdown.";

    const promptText =
      lang === "EN"
        ? `Analyze the four attached BMKG aviation meteorological charts (High Level SIGWX, Medium Level SIGWX, Wind/Temp Chart, and Himawari-8/9 Enhanced IR Satellite imagery) for valid cycle ${dateStamp} ${cycleUtc} UTC, covering Indonesian airspace:

- Paragraph 1 (Indonesian Satellite & SIGWX Overview): Describe the distribution, intensity, and cloud-top temperature characteristics of convective clouds (Cumulonimbus/CB and Towering Cumulus) visible on the Himawari Enhanced IR satellite imagery across Indonesian islands and waters, combined with the delineated CB/ISOL/OCNL/EMBD polygons, cloud-top flight levels, and significant weather hazards shown on the High Level and Medium Level SIGWX charts over Indonesia.
- Paragraph 2 (Indonesian Upper-Air Wind Flow & Synoptic Dynamics): Describe the dominant upper-air wind direction and speed (in knots) across western, central, and eastern Indonesia from the Wind/Temp chart, highlighting key synoptic features such as wind convergence zones, shearlines, cyclonic/anticyclonic circulations, or troughs, along with their operational implications for domestic and regional flight routes across Indonesia.`
        : `Lakukan analisis terhadap empat citra meteorologi penerbangan BMKG terlampir (High Level SIGWX, Medium Level SIGWX, Wind/Temp Chart, dan Citra Satelit Himawari Enhanced IR) untuk siklus ${dateStamp} ${cycleUtc} UTC, dengan cakupan khusus pada wilayah Indonesia:

- Paragraf 1 (Kondisi Tutupan Awan & Cuaca Signifikan Wilayah Indonesia): Jelaskan sebaran, intensitas, serta indikasi suhu puncak awan konvektif (Cumulonimbus/CB maupun Towering Cumulus) pada citra satelit Himawari Enhanced IR di wilayah daratan dan perairan Indonesia (sebutkan pulau/perairan yang terdampak seperti Sumatra, Jawa, Kalimantan, Sulawesi, Bali–Nusa Tenggara, Maluku, atau Papua), serta padukan dengan area poligon CB (ISOL/OCNL/EMBD), ketinggian puncak awan (FL), dan fenomena cuaca signifikan pada peta High Level SIGWX maupun Medium Level SIGWX di ruang udara Indonesia.
- Paragraf 2 (Pola Angin Lapisan Atas & Dinamika Sinoptik Indonesia): Jelaskan pola umum arah dan kecepatan angin lapisan atas (dalam knot) di wilayah Indonesia bagian barat, tengah, dan timur berdasarkan peta Wind/Temp, identifikasi adanya daerah konvergensi, belokan angin (shearline), palung tekanan rendah, atau pusaran sirkulasi, serta jelaskan implikasi operasionalnya terhadap pertumbuhan awan konvektif dan keselamatan jalur penerbangan di wilayah Indonesia.`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstructionText }],
          },
          contents: [
            {
              role: "user",
              parts: [{ text: promptText }, ...imageParts],
            },
          ],
          generationConfig: {
            maxOutputTokens: 4096,
          },
        }),
      },
    );

    const geminiData = await geminiRes.json();

    if (!geminiRes.ok) {
      return NextResponse.json(
        {
          ok: false,
          error:
            geminiData?.error?.message ||
            "Gagal memproses analisis Gemini API.",
        },
        { status: geminiRes.status },
      );
    }

    const responseParts: Array<{ text?: string; thought?: boolean }> =
      geminiData?.candidates?.[0]?.content?.parts || [];

    const rawText = responseParts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n\n")
      .trim();

    const cleanAnalysis = rawText
      .replace(/\*\*/g, "")
      .replace(/^\s*[-*•]\s+/gm, "")
      .trim();

    return NextResponse.json({
      ok: true,
      analysis: cleanAnalysis,
      imagesAnalyzed: imageParts.length,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Terjadi kesalahan internal saat analisis AI.",
      },
      { status: 500 },
    );
  }
}
