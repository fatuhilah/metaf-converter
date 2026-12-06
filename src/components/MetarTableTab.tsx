"use client";
import { useState, useRef, useMemo } from "react";
import {
  parseSingleMetar,
  getCommonWeatherDesc,
  MetarParsedData,
} from "@/utils/parser";
import { getStationByIcao } from "@/utils/stations";
import {
  Bot,
  Copy,
  Download,
  Check,
  TrendingUp,
  AlertCircle,
  Edit,
  Save,
  ArrowDown,
  Clock,
  MapPin,
} from "lucide-react";
import { toJpeg } from "html-to-image";
import { Bar } from "react-chartjs-2";
import { Line } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Title,
  Tooltip,
  Legend,
} from "chart.js";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Title,
  Tooltip,
  Legend,
);

type TimezoneOption = "UTC" | "WIB" | "WITA" | "WIT";

interface ExtendedMetarData extends MetarParsedData {
  recentWxTokens: string[];
}

const TZ_OFFSETS: Record<TimezoneOption, number> = {
  UTC: 0,
  WIB: 7,
  WITA: 8,
  WIT: 9,
};

const getAirportName = (info: unknown): string => {
  if (!info || typeof info !== "object") return "";
  const record = info as Record<string, unknown>;

  const direct =
    record.nama_bandara ||
    record.namaBandara ||
    record.bandar_udara ||
    record.bandarUdara ||
    record.bandara ||
    record.airport ||
    record.airport_name ||
    record.airportName ||
    record.nama ||
    record.name;

  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }

  for (const [key, val] of Object.entries(record)) {
    if (
      typeof val === "string" &&
      val.trim() &&
      !/^[A-Z]{4}$/.test(val.trim()) &&
      !key.toLowerCase().includes("stasiun") &&
      !key.toLowerCase().includes("station") &&
      !key.toLowerCase().includes("wmo")
    ) {
      return val.trim();
    }
  }

  return "";
};

const getStationName = (info: unknown): string => {
  if (!info || typeof info !== "object") return "";
  const record = info as Record<string, unknown>;

  const direct =
    record.nama_stasiun ||
    record.namaStasiun ||
    record.stasiun_meteorologi ||
    record.stasiunMeteorologi ||
    record.stasiun ||
    record.station ||
    record.station_name ||
    record.stationName;

  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }

  for (const [key, val] of Object.entries(record)) {
    if (
      typeof val === "string" &&
      val.trim() &&
      (key.toLowerCase().includes("stasiun") ||
        key.toLowerCase().includes("station"))
    ) {
      return val.trim();
    }
  }

  return "";
};

// Ekstrak kode ICAO 4 huruf secara eksplisit sebelum grup waktu Zulu (tanpa fallback default)
const extractIcaoCode = (rawLine: string): string => {
  const clean = rawLine.replace(/=.*$/g, "").trim().toUpperCase();
  const tokens = clean.split(/\s+/);
  const ignoreTokens = new Set([
    "METAR",
    "SPECI",
    "COR",
    "AUTO",
    "AMD",
    "RTD",
    "NIL",
  ]);

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^\d{6}Z$/.test(t) || /^(\d{3}|VRB)P?\d{2,3}/.test(t)) {
      break;
    }
    if (ignoreTokens.has(t)) continue;
    if (/^[A-Z]{4}$/.test(t)) {
      return t;
    }
  }
  return "";
};

// Ekstrak token Recent Weather (misal: RERA, RETS, RETSRA, RESHRA)
const extractRecentWeather = (rawLine: string): string[] => {
  const clean = rawLine.replace(/=.*$/g, "").trim().toUpperCase();
  const tokens = clean.split(/\s+/);
  const recentRegex =
    /^RE(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$/;
  const found: string[] = [];

  for (const t of tokens) {
    if (t === "RMK") break;
    if (recentRegex.test(t)) {
      found.push(t);
    }
  }
  return found;
};

// Format awan: FEW015CB -> FEW CB 1500 FT, SCT016 -> SCT 1600 FT
const formatCloudForTable = (cld: string): string => {
  if (cld === "NSC" || cld === "NCD" || cld === "CAVOK") return cld;
  const match = cld.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)(CB|TCU)?$/);
  if (match) {
    const type = match[1];
    const heightRaw = match[2];
    const cbTcu = match[3] ? ` ${match[3]}` : "";
    const height =
      heightRaw === "///" ? "/// FT" : `${parseInt(heightRaw, 10) * 100} FT`;
    return `${type}${cbTcu} ${height}`;
  }
  return cld;
};

// Format Recent Weather untuk tampilan tabel
const formatRecentWeather = (tokens: string[]): string => {
  if (!tokens || tokens.length === 0) return "-";
  return tokens
    .map((t) => {
      const wxPart = t.startsWith("RE") ? t.slice(2) : t;
      const desc = getCommonWeatherDesc(wxPart);
      return desc && desc !== wxPart ? `${desc} (${t})` : t;
    })
    .join(", ");
};

export default function MetarTableTab() {
  const [inputText, setInputText] = useState("");
  const [parsedData, setParsedData] = useState<ExtendedMetarData[]>([]);

  // States AI & UI
  const [aiResponse, setAiResponse] = useState<string>("");
  const [loadingAi, setLoadingAi] = useState<boolean>(false);
  const [isEditingAi, setIsEditingAi] = useState<boolean>(false);
  const [copiedAi, setCopiedAi] = useState<boolean>(false);

  const [copiedTable, setCopiedTable] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  const tableRef = useRef<HTMLDivElement>(null);
  const dashboardRef = useRef<HTMLDivElement>(null);

  const [timezone, setTimezone] = useState<TimezoneOption>("UTC");
  const [showDashboard, setShowDashboard] = useState(false);

  // States Override Bulan & Tahun Manual
  const [overrideMonth, setOverrideMonth] = useState<string>("");
  const [overrideYear, setOverrideYear] = useState<string>("");

  const [visibleColumns, setVisibleColumns] = useState({
    angin: true,
    variabilitas: true,
    visibility: true,
    cuaca: true,
    awan: true,
    suhu: true,
    qnh: true,
    recentWeather: true,
    trend: true,
    remark: true,
  });

  const columnLabels: Record<keyof typeof visibleColumns, string> = {
    angin: "Angin",
    variabilitas: "Variabilitas",
    visibility: "Visibility",
    cuaca: "Cuaca",
    awan: "Awan",
    suhu: "Suhu",
    qnh: "QNH",
    recentWeather: "Recent Weather",
    trend: "Trend",
    remark: "Remark",
  };

  const monthNamesFull = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ];

  const toggleColumn = (key: keyof typeof visibleColumns) =>
    setVisibleColumns((prev) => ({ ...prev, [key]: !prev[key] }));

  const showToastMsg = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  // Deteksi otomatis info bandara & stasiun dari baris pertama input
  const detectedStation = useMemo(() => {
    if (!inputText.trim()) return null;
    const firstValidLine = inputText
      .trim()
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("SAID"));
    if (!firstValidLine) return null;

    const code = extractIcaoCode(firstValidLine);
    if (!code) {
      return {
        icao: "",
        bandara: "",
        stasiun: "",
        found: false,
        missingIcao: true,
      };
    }

    const info = getStationByIcao(code);
    const bandara = getAirportName(info);
    const stasiun = getStationName(info);

    return {
      icao: code,
      bandara,
      stasiun,
      found: Boolean(info && (bandara || stasiun)),
      missingIcao: false,
    };
  }, [inputText]);

  const handleGenerate = () => {
    if (!inputText.trim())
      return showToastMsg("⚠️ Masukkan data METAR/SPECI dulu to yaa...");

    const lines = inputText.trim().split("\n");
    let list: ExtendedMetarData[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("SAID")) continue;

      const icaoCode = extractIcaoCode(line);
      if (!icaoCode) {
        return showToastMsg(
          "⚠️ Kode ICAO stasiun tidak ditemukan! Pastikan kode ICAO (4 huruf) dicantumkan.",
        );
      }

      const parsed = parseSingleMetar(line);
      const recentWxTokens = extractRecentWeather(line);

      list.push({
        ...parsed,
        station: icaoCode,
        recentWxTokens,
      });
    }

    if (list.length === 0)
      return showToastMsg("⚠️ Format METAR tidak ditemukan atau data kosong!");

    // Sorting Chronological dengan Cek Nyebrang Bulan
    list.sort((a, b) => {
      let dayA = parseInt(a.day, 10),
        dayB = parseInt(b.day, 10);
      let timeA = parseInt(a.waktuZ.replace("Z", ""), 10),
        timeB = parseInt(b.waktuZ.replace("Z", ""), 10);

      if (dayA > 20 && dayB < 10) return -1;
      if (dayB > 20 && dayA < 10) return 1;

      if (dayA !== dayB) return dayA - dayB;
      return timeA - timeB;
    });

    setParsedData(list);
    setAiResponse("");
    setIsEditingAi(false);
  };

  // KALKULASI BARIS OTOMATIS: Track offset bulan dan tahun yang menyebrang
  const processedRows = useMemo(() => {
    if (parsedData.length === 0) return [];

    // 1. Hitung Offset Bulan
    let monthOffsets = new Array(parsedData.length).fill(0);
    let currentOffset = 0;
    for (let i = 1; i < parsedData.length; i++) {
      let prevDay = parseInt(parsedData[i - 1].day, 10);
      let currDay = parseInt(parsedData[i].day, 10);
      if (prevDay > 20 && currDay < 10) {
        currentOffset += 1;
      }
      monthOffsets[i] = currentOffset;
    }

    let maxOffset = currentOffset;
    let startM = 0;
    let startY = 0;
    let now = new Date();

    if (overrideMonth !== "" && overrideYear !== "") {
      // MODE MANUAL: Jangkar bulan/tahun pada data PERTAMA (terlama)
      startM = parseInt(overrideMonth, 10);
      startY = parseInt(overrideYear, 10);
    } else {
      // MODE AUTO: Jangkar bulan/tahun pada data TERAKHIR (terbaru) terhadap waktu sekarang
      let lastDay = parseInt(parsedData[parsedData.length - 1].day, 10);
      let endM = now.getUTCMonth();
      let endY = now.getUTCFullYear();

      if (lastDay > now.getUTCDate() + 5) {
        endM -= 1;
        if (endM < 0) {
          endM = 11;
          endY -= 1;
        }
      }

      startM = endM - maxOffset;
      startY = endY;
      while (startM < 0) {
        startM += 12;
        startY -= 1;
      }
    }

    const offsetMs = TZ_OFFSETS[timezone] * 3600000;

    // 2. Terapkan Tanggal Mutlak ke Semua Row
    return parsedData.map((data, idx) => {
      let day = parseInt(data.day, 10);
      let m = startM + monthOffsets[idx];
      let y = startY;

      while (m > 11) {
        m -= 12;
        y += 1;
      }

      let hours =
        data.waktuZ === "-" ? 0 : parseInt(data.waktuZ.slice(0, 2), 10);
      let mins =
        data.waktuZ === "-" ? 0 : parseInt(data.waktuZ.slice(2, 4), 10);

      let utcDateObj = new Date(Date.UTC(y, m, day, hours, mins));
      let displayDateObj = new Date(utcDateObj.getTime() + offsetMs);

      return {
        ...data,
        displayDay: displayDateObj.getUTCDate(),
        displayMonthName: monthNamesFull[displayDateObj.getUTCMonth()],
        displayYear: displayDateObj.getUTCFullYear(),
        displayDateStr: `${displayDateObj.getUTCDate()} ${monthNamesFull[displayDateObj.getUTCMonth()]} ${displayDateObj.getUTCFullYear()}`,
        displayTimeStr:
          data.waktuZ !== "-"
            ? `${displayDateObj.getUTCHours().toString().padStart(2, "0")}${displayDateObj.getUTCMinutes().toString().padStart(2, "0")}`
            : "-",
      };
    });
  }, [parsedData, timezone, overrideMonth, overrideYear]);

  // Judul Bandara Dinamis dari stations.ts dengan prefix "Data Cuaca"
  const tableHeaderTitle = useMemo(() => {
    if (processedRows.length === 0) return "Data Cuaca Bandara";

    const uniqueStations = Array.from(
      new Set(
        processedRows
          .map((r) => (r.station || "").trim().toUpperCase())
          .filter(Boolean),
      ),
    );

    if (uniqueStations.length > 1) {
      return `Data Cuaca Multi-Stasiun (${uniqueStations.join(", ")})`;
    }

    const stationCode = uniqueStations[0];
    if (!stationCode) return "Data Cuaca Bandara";

    const stationInfo = getStationByIcao(stationCode);
    const airportName = getAirportName(stationInfo);

    if (airportName) {
      const formattedAirport = airportName.toLowerCase().startsWith("bandara ")
        ? airportName
        : `Bandara ${airportName}`;
      return `Data Cuaca ${formattedAirport} (${stationCode})`;
    }

    return `Data Cuaca Bandara (${stationCode})`;
  }, [processedRows]);

  const uniqueDates = new Set(processedRows.map((r) => r.displayDateStr));
  const hasMultipleDates = uniqueDates.size > 1;

  let titleDateStr = "";
  if (processedRows.length > 0) {
    if (hasMultipleDates) {
      const first = processedRows[0];
      const last = processedRows[processedRows.length - 1];
      titleDateStr = `Periode: ${first.displayDay} ${first.displayMonthName} ${first.displayYear} - ${last.displayDateStr}`;
    } else {
      titleDateStr = `Tanggal: ${processedRows[0].displayDateStr}`;
    }
  }

  const handleAskAI = async () => {
    if (processedRows.length === 0) return;
    setLoadingAi(true);
    setIsEditingAi(false);
    try {
      const res = await fetch("/api/gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dataMetar: processedRows,
          timezone: timezone,
          period: titleDateStr,
        }),
      });
      const data = await res.json();

      let cleanText = (data.reply || "Tidak ada respon dari AI.")
        .replace(/[*$#_~`]/g, "")
        .replace(/\\/g, "");

      setAiResponse(cleanText);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      setAiResponse(`Gagal memproses AI: ${errMsg}`);
    } finally {
      setLoadingAi(false);
    }
  };

  const copyToClipboard = (text: string, type: "table" | "ai") => {
    if (type === "table" && tableRef.current) {
      const range = document.createRange();
      range.selectNode(tableRef.current);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.execCommand("copy");
      window.getSelection()?.removeAllRanges();
      setCopiedTable(true);
      setTimeout(() => setCopiedTable(false), 2000);
    } else {
      navigator.clipboard.writeText(text);
      setCopiedAi(true);
      setTimeout(() => setCopiedAi(false), 2000);
    }
  };

  const handleDownloadJPG = async () => {
    if (!tableRef.current) return;
    try {
      const dataUrl = await toJpeg(tableRef.current, {
        quality: 0.95,
        backgroundColor: "#ffffff",
      });
      const link = document.createElement("a");
      link.download = `Data_Cuaca_${Date.now()}.jpg`;
      link.href = dataUrl;
      link.click();
    } catch {
      showToastMsg("⚠️ Gagal generate JPG.");
    }
  };

  const handleDownloadDashboard = async () => {
    if (!dashboardRef.current) return;
    try {
      const dataUrl = await toJpeg(dashboardRef.current, {
        quality: 0.95,
        backgroundColor: "#ffffff",
      });
      const link = document.createElement("a");
      link.download = `Dashboard_Angin_Vis_${Date.now()}.jpg`;
      link.href = dataUrl;
      link.click();
    } catch {
      showToastMsg("⚠️ Gagal generate JPG Dashboard.");
    }
  };

  let dateCounts: Record<string, number> = {};
  if (hasMultipleDates) {
    processedRows.forEach((r) => {
      dateCounts[r.displayDateStr] = (dateCounts[r.displayDateStr] || 0) + 1;
    });
  }

  let sumU = 0,
    sumV = 0,
    validWindCount = 0,
    sumSpd = 0;
  let chartLabels: string[] = [],
    chartVisData: number[] = [];

  processedRows.forEach((d) => {
    chartLabels.push(d.displayTimeStr);
    chartVisData.push(d.visAngka);
    if (d.rawDir !== null && d.rawSpd !== null) {
      let rad = d.rawDir * (Math.PI / 180);
      sumU += Math.sin(rad);
      sumV += Math.cos(rad);
      sumSpd += d.rawSpd;
      validWindCount++;
    }
  });

  let avgDirRaw =
    validWindCount > 0 ? Math.atan2(sumU, sumV) * (180 / Math.PI) : 0;
  if (avgDirRaw < 0) avgDirRaw += 360;
  let avgDir = Math.round(avgDirRaw / 10) * 10;
  if (avgDir === 0 && validWindCount > 0) avgDir = 360;
  let avgSpd = validWindCount > 0 ? Math.round(sumSpd / validWindCount) : 0;

  // Kalkulasi Distribusi Windrose (8 Arah Mata Angin & 4 Kelas Kecepatan)
  const WINDROSE_DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
  const SPEED_CLASSES = [
    { label: "1–5 KT", color: "#38bdf8" }, // Sky
    { label: "6–10 KT", color: "#10b981" }, // Emerald
    { label: "11–15 KT", color: "#f59e0b" }, // Amber
    { label: "> 15 KT", color: "#f43f5e" }, // Rose
  ] as const;

  const windroseData = useMemo(() => {
    const counts = Array.from({ length: 8 }, () => [0, 0, 0, 0]);
    let calmCount = 0;
    let vrbCount = 0;
    let dirCount = 0;

    processedRows.forEach((d) => {
      const spdRaw =
        d.rawSpd !== null ? d.rawSpd : d.windSpd ? parseFloat(d.windSpd) : null;
      const dirStr = (d.windDir || "").trim().toUpperCase();

      if (spdRaw === null && !dirStr) return;

      if (spdRaw === 0 || dirStr === "000") {
        calmCount++;
        return;
      }

      const spdKt =
        (d.windUnit || "").toUpperCase() === "MPS" && spdRaw !== null
          ? spdRaw * 1.94384
          : spdRaw || 0;

      if (dirStr === "VRB" || d.rawDir === null) {
        if (spdKt > 0) vrbCount++;
        return;
      }

      if (spdKt > 0) {
        const deg = ((d.rawDir % 360) + 360) % 360;
        const sectorIdx = Math.floor(((deg + 22.5) % 360) / 45);
        const bucketIdx =
          spdKt <= 5 ? 0 : spdKt <= 10 ? 1 : spdKt <= 15 ? 2 : 3;
        counts[sectorIdx][bucketIdx]++;
        dirCount++;
      }
    });

    const totalObs = calmCount + vrbCount + dirCount;
    const denom = totalObs > 0 ? totalObs : 1;

    const sectorPcts = counts.map((buckets) =>
      buckets.map((c) => (c / denom) * 100),
    );
    const sectorTotals = sectorPcts.map((b) =>
      b.reduce((acc, val) => acc + val, 0),
    );

    const maxSectorPct = Math.max(...sectorTotals, 10);
    const scaleMax =
      [20, 40, 60, 80, 100].find((v) => v >= maxSectorPct) || 100;

    // Cari arah dominan
    let domIdx = -1;
    let domMax = 0;
    sectorTotals.forEach((tot, idx) => {
      if (tot > domMax) {
        domMax = tot;
        domIdx = idx;
      }
    });

    return {
      totalObs,
      sectorPcts,
      scaleMax,
      calmPct: (calmCount / denom) * 100,
      vrbPct: (vrbCount / denom) * 100,
      dominantDir: domIdx >= 0 ? WINDROSE_DIRS[domIdx] : "-",
      dominantPct: domMax,
    };
  }, [processedRows]);

  // Helper pembuat path kelopak (wedge) SVG Windrose
  const createWindroseWedge = (
    cx: number,
    cy: number,
    r0: number,
    r1: number,
    angleDeg: number,
    halfAngleDeg = 16,
  ): string => {
    const a1 = ((angleDeg - halfAngleDeg) * Math.PI) / 180;
    const a2 = ((angleDeg + halfAngleDeg) * Math.PI) / 180;
    const x1 = cx + r1 * Math.sin(a1);
    const y1 = cy - r1 * Math.cos(a1);
    const x2 = cx + r1 * Math.sin(a2);
    const y2 = cy - r1 * Math.cos(a2);
    const x3 = cx + r0 * Math.sin(a2);
    const y3 = cy - r0 * Math.cos(a2);
    const x4 = cx + r0 * Math.sin(a1);
    const y4 = cy - r0 * Math.cos(a1);
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r1.toFixed(2)} ${r1.toFixed(2)} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${r0.toFixed(2)} ${r0.toFixed(2)} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
  };

  return (
    <div className="space-y-6 relative animate-in fade-in zoom-in-95 duration-300">
      {toast && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 bg-slate-800 text-white px-6 py-3 rounded-full shadow-2xl z-50 flex items-center gap-2 animate-in slide-in-from-bottom-5">
          <AlertCircle size={18} className="text-rose-400" />
          <span className="text-sm font-semibold">{toast}</span>
        </div>
      )}

      {/* Input Section */}
      <div className="bg-white/80 p-5 rounded-xl border border-slate-200 shadow-sm space-y-4">
        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Paste data METAR / SPECI di sini..."
          className="w-full h-36 p-3 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50/50"
        />
        {detectedStation && (
          <div
            className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border ${
              detectedStation.missingIcao
                ? "text-rose-700 bg-rose-50 border-rose-200"
                : "text-slate-600 bg-slate-50 border-slate-200"
            }`}
          >
            <MapPin
              size={14}
              className={`shrink-0 ${
                detectedStation.missingIcao ? "text-rose-600" : "text-blue-600"
              }`}
            />
            {detectedStation.missingIcao ? (
              <span>
                <span className="font-bold">Peringatan:</span> Kode ICAO
                stasiun/bandara belum terdeteksi pada baris pertama.
              </span>
            ) : detectedStation.found ? (
              <span>
                Terdeteksi:{" "}
                <span className="font-bold text-slate-800">
                  Bandara {detectedStation.bandara} ({detectedStation.icao})
                </span>
                {detectedStation.stasiun
                  ? ` — Stamet ${detectedStation.stasiun}`
                  : ""}
              </span>
            ) : (
              <span>
                Kode ICAO terdeteksi:{" "}
                <span className="font-bold text-slate-800">
                  {detectedStation.icao}
                </span>{" "}
                (belum terdaftar di master stasiun)
              </span>
            )}
          </div>
        )}
        <div className="flex gap-3">
          <button
            onClick={handleGenerate}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg shadow-md transition-all"
          >
            Generate Tabel
          </button>
          <button
            onClick={() => {
              setInputText("");
              setParsedData([]);
              setAiResponse("");
              setShowDashboard(false);
            }}
            className="px-5 py-2.5 bg-slate-200 text-slate-700 font-semibold rounded-lg transition-all"
          >
            🗑️ Bersihkan
          </button>
        </div>
      </div>

      {processedRows.length > 0 && (
        <>
          <div className="bg-slate-100/80 p-4 rounded-xl border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center gap-4 border-b border-slate-200 pb-3">
              {/* Pilihan Zona Waktu: UTC, WIB, WITA, WIT */}
              <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg shadow-sm border border-slate-200">
                <Clock size={15} className="text-blue-600 shrink-0" />
                <span className="text-xs font-bold text-slate-600 mr-1">
                  Zona Waktu:
                </span>
                <div className="flex gap-1">
                  {(["UTC", "WIB", "WITA", "WIT"] as TimezoneOption[]).map(
                    (tz) => (
                      <button
                        key={tz}
                        type="button"
                        onClick={() => setTimezone(tz)}
                        className={`px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                          timezone === tz
                            ? "bg-blue-600 text-white shadow-sm"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {tz}
                      </button>
                    ),
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 cursor-pointer text-sm font-bold text-slate-700 bg-white px-4 py-2 rounded-lg shadow-sm border border-slate-200">
                  <input
                    type="checkbox"
                    checked={showDashboard}
                    onChange={() => setShowDashboard(!showDashboard)}
                    className="rounded text-blue-600 w-4 h-4"
                  />{" "}
                  Grafik Angin & Visibility
                </label>

                <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 shadow-sm">
                  <select
                    value={overrideMonth}
                    onChange={(e) => setOverrideMonth(e.target.value)}
                    className="bg-transparent text-slate-700 text-xs font-semibold focus:outline-none cursor-pointer"
                  >
                    <option value="">Bulan (Auto)</option>
                    {monthNamesFull.map((m, i) => (
                      <option key={i} value={i}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-300">|</span>
                  <select
                    value={overrideYear}
                    onChange={(e) => setOverrideYear(e.target.value)}
                    className="bg-transparent text-slate-700 text-xs font-semibold focus:outline-none cursor-pointer"
                  >
                    <option value="">Tahun (Auto)</option>
                    {Array.from({ length: 10 }).map((_, i) => {
                      const y = new Date().getFullYear() - i;
                      return (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              {(
                Object.keys(visibleColumns) as Array<
                  keyof typeof visibleColumns
                >
              ).map((col) => (
                <label
                  key={col}
                  className="flex items-center gap-1.5 cursor-pointer bg-white px-3 py-1.5 rounded-md shadow-sm"
                >
                  <input
                    type="checkbox"
                    checked={visibleColumns[col]}
                    onChange={() => toggleColumn(col)}
                    className="rounded text-blue-600"
                  />
                  <span className="text-slate-700">{columnLabels[col]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => copyToClipboard("", "table")}
              className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-medium rounded-lg text-sm"
            >
              {copiedTable ? <Check size={16} /> : <Copy size={16} />}{" "}
              {copiedTable ? "Tersalin!" : "Copy Tabel"}
            </button>
            <button
              onClick={handleDownloadJPG}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-lg text-sm"
            >
              <Download size={16} /> Download Tabel
            </button>
          </div>

          <div className="bg-slate-200/50 p-2 rounded-xl overflow-x-auto">
            <div
              ref={tableRef}
              style={{ backgroundColor: "#ffffff", color: "#1e293b" }}
              className="p-6 rounded-xl shadow-md border border-slate-200 min-w-max"
            >
              <h3 className="text-center font-extrabold text-xl mb-1 text-slate-800">
                {tableHeaderTitle}
              </h3>
              <p className="text-center text-blue-600 font-bold mb-5 text-sm">
                {titleDateStr}
              </p>

              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-100 border-b-2 border-slate-300">
                    {hasMultipleDates && (
                      <th className="p-3 border border-slate-200 text-center">
                        Tanggal
                      </th>
                    )}
                    <th className="p-3 border border-slate-200 whitespace-nowrap">
                      Waktu{" "}
                      <span className="text-xs text-blue-600">
                        ({timezone})
                      </span>
                    </th>
                    {visibleColumns.angin && (
                      <th className="p-3 border border-slate-200">Angin</th>
                    )}
                    {visibleColumns.variabilitas && (
                      <th className="p-3 border border-slate-200">
                        Variabilitas
                      </th>
                    )}
                    {visibleColumns.visibility && (
                      <th className="p-3 border border-slate-200">
                        Visibility
                      </th>
                    )}
                    {visibleColumns.cuaca && (
                      <th className="p-3 border border-slate-200 min-w-[120px]">
                        Cuaca
                      </th>
                    )}
                    {visibleColumns.awan && (
                      <th className="p-3 border border-slate-200">Awan</th>
                    )}
                    {visibleColumns.suhu && (
                      <th className="p-3 border border-slate-200">Suhu (°C)</th>
                    )}
                    {visibleColumns.qnh && (
                      <th className="p-3 border border-slate-200">QNH</th>
                    )}
                    {visibleColumns.recentWeather && (
                      <th className="p-3 border border-slate-200">
                        Recent Weather
                      </th>
                    )}
                    {visibleColumns.trend && (
                      <th className="p-3 border border-slate-200">Trend</th>
                    )}
                    {visibleColumns.remark && (
                      <th className="p-3 border border-slate-200 min-w-[150px]">
                        Remark
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {processedRows.map((data, idx) => {
                    const isFirstOfDate =
                      idx === 0 ||
                      data.displayDateStr !==
                        processedRows[idx - 1].displayDateStr;

                    let anginStr =
                      data.windDir && data.windSpd
                        ? `${data.windDir}°/${data.windSpd}${data.windUnit}`
                        : "-";
                    let visTabel =
                      data.visMetar === "CAVOK" || data.visAngka === 10000
                        ? "≥10 km"
                        : data.visAngka > 0
                          ? `${data.visAngka} m`
                          : "-";

                    let cuacaStr =
                      data.wxTokens.length > 0
                        ? data.wxTokens.map(getCommonWeatherDesc).join(", ")
                        : "NSW";
                    if (data.visMetar === "CAVOK") cuacaStr = "CAVOK";

                    let rmkJoined = data.rmkTokens.join(" ").toUpperCase();
                    if (
                      rmkJoined.includes("FU IN APCH") ||
                      rmkJoined.includes("FU IN AREA")
                    ) {
                      if (cuacaStr === "NSW" || cuacaStr === "CAVOK")
                        cuacaStr = "Asap";
                      else if (!cuacaStr.includes("Asap")) cuacaStr += ", Asap";
                    }

                    const formattedClouds =
                      data.cloudTokens.length > 0
                        ? data.cloudTokens.map(formatCloudForTable).join(", ")
                        : "-";

                    const formattedRecentWx = formatRecentWeather(
                      data.recentWxTokens,
                    );

                    return (
                      <tr
                        key={idx}
                        className="hover:bg-blue-50/50 border-b border-slate-200"
                      >
                        {hasMultipleDates && isFirstOfDate && (
                          <td
                            rowSpan={dateCounts[data.displayDateStr]}
                            className="p-3 border border-slate-200 text-center align-middle font-bold text-blue-800 bg-white shadow-inner"
                          >
                            {data.displayDay}
                            <br />
                            <span className="text-xs font-normal text-slate-500">
                              {data.displayMonthName} {data.displayYear}
                            </span>
                          </td>
                        )}
                        <td className="p-3 border border-slate-200 font-mono font-bold">
                          {data.displayTimeStr}
                        </td>
                        {visibleColumns.angin && (
                          <td className="p-3 border border-slate-200">
                            {anginStr}
                          </td>
                        )}
                        {visibleColumns.variabilitas && (
                          <td className="p-3 border border-slate-200">
                            {data.windVar}
                          </td>
                        )}
                        {visibleColumns.visibility && (
                          <td className="p-3 border border-slate-200">
                            {visTabel}
                          </td>
                        )}
                        {visibleColumns.cuaca && (
                          <td className="p-3 border border-slate-200 font-medium">
                            {cuacaStr}
                          </td>
                        )}
                        {visibleColumns.awan && (
                          <td className="p-3 border border-slate-200">
                            {formattedClouds}
                          </td>
                        )}
                        {visibleColumns.suhu && (
                          <td className="p-3 border border-slate-200">
                            {data.tt && data.td ? `${data.tt}/${data.td}` : "-"}
                          </td>
                        )}
                        {visibleColumns.qnh && (
                          <td className="p-3 border border-slate-200">
                            {data.qnh ? `${data.qnh} hPa` : "-"}
                          </td>
                        )}
                        {visibleColumns.recentWeather && (
                          <td className="p-3 border border-slate-200">
                            {formattedRecentWx}
                          </td>
                        )}
                        {visibleColumns.trend && (
                          <td className="p-3 border border-slate-200">
                            {data.trendTokens.join(" ") || "-"}
                          </td>
                        )}
                        {visibleColumns.remark && (
                          <td className="p-3 border border-slate-200 text-xs">
                            {data.rmkTokens.join(" ") || "-"}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Legend Minimalis Tutupan Awan & Cuaca */}
              <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="font-bold text-slate-700 mr-1">
                  Keterangan:
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">FEW</span> = 1-2
                  Oktas
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">SCT</span> = 3-4
                  Oktas
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">BKN</span> = 5-7
                  Oktas
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">OVC</span> = 8
                  Oktas
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">NSC</span> = Nil
                  Significant Cloud
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200">
                  <span className="font-bold text-slate-800">NSW</span> = Nil
                  Significant Weather
                </span>
              </div>
            </div>
          </div>

          {showDashboard && (
            <div className="space-y-3 animate-in slide-in-from-top-4">
              <div className="flex justify-end">
                <button
                  onClick={handleDownloadDashboard}
                  className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-lg shadow-sm text-xs transition-all"
                >
                  <Download size={14} /> Download Grafik
                </button>
              </div>

              <div
                ref={dashboardRef}
                style={{ backgroundColor: "#f8fafc" }}
                className="p-4 rounded-xl grid grid-cols-1 md:grid-cols-3 gap-4 border border-slate-200 shadow-sm"
              >
                {/* 1. Rata-Rata Angin Permukaan (Tetap Dipertahankan) */}
                <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm flex flex-col justify-center items-center text-center">
                  <h4 className="text-sm font-bold text-slate-500 tracking-wide mb-4">
                    RATA-RATA ANGIN PERMUKAAN
                  </h4>
                  <div className="relative w-24 h-24 rounded-full border-4 border-slate-200 bg-slate-50 flex items-center justify-center shadow-inner mb-3">
                    <span className="absolute top-1 text-[10px] font-bold text-slate-400">
                      N
                    </span>
                    <span className="absolute bottom-1 text-[10px] font-bold text-slate-400">
                      S
                    </span>
                    <span className="absolute left-1 text-[10px] font-bold text-slate-400">
                      W
                    </span>
                    <span className="absolute right-1 text-[10px] font-bold text-slate-400">
                      E
                    </span>
                    {validWindCount > 0 ? (
                      <ArrowDown
                        size={36}
                        className="text-rose-500 drop-shadow-md"
                        style={{ transform: `rotate(${avgDir}deg)` }}
                      />
                    ) : (
                      <div className="w-2 h-2 bg-slate-300 rounded-full"></div>
                    )}
                  </div>
                  <p className="text-2xl font-extrabold text-slate-800">
                    {avgSpd} KT
                  </p>
                  <p className="text-sm font-medium text-slate-500 mt-1">
                    {validWindCount > 0
                      ? `${avgDir.toString().padStart(3, "0")}°`
                      : "Calm"}
                  </p>
                </div>

                {/* 2. Windrose (Distribusi Arah & Kecepatan Angin) */}
                <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm md:col-span-2 flex flex-col">
                  <h4 className="text-sm font-bold text-slate-600 tracking-wide mb-2 text-center md:text-left">
                    WINDROSE (DISTRIBUSI ARAH & KECEPATAN ANGIN)
                  </h4>
                  <div className="flex-1 flex flex-col sm:flex-row items-center justify-around gap-4">
                    <svg
                      viewBox="0 0 260 260"
                      className="w-56 h-56 shrink-0 select-none"
                    >
                      {/* Lingkaran Skala Persentase */}
                      {[0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                        const r = 18 + ratio * (96 - 18);
                        const pctLabel = Math.round(
                          windroseData.scaleMax * ratio,
                        );
                        return (
                          <g key={idx}>
                            <circle
                              cx={130}
                              cy={130}
                              r={r}
                              fill="none"
                              stroke="#e2e8f0"
                              strokeWidth={1}
                              strokeDasharray={idx < 3 ? "3 3" : undefined}
                            />
                            <text
                              x={133}
                              y={130 - r + 8}
                              fontSize="7.5"
                              fill="#94a3b8"
                              fontWeight="600"
                            >
                              {pctLabel}%
                            </text>
                          </g>
                        );
                      })}

                      {/* Garis Sumbu 8 Arah Mata Angin */}
                      {WINDROSE_DIRS.map((dir, i) => {
                        const angleDeg = i * 45;
                        const rad = (angleDeg * Math.PI) / 180;
                        const x1 = 130 + 18 * Math.sin(rad);
                        const y1 = 130 - 18 * Math.cos(rad);
                        const x2 = 130 + 96 * Math.sin(rad);
                        const y2 = 130 - 96 * Math.cos(rad);
                        const lx = 130 + 112 * Math.sin(rad);
                        const ly = 130 - 112 * Math.cos(rad);

                        return (
                          <g key={dir}>
                            <line
                              x1={x1}
                              y1={y1}
                              x2={x2}
                              y2={y2}
                              stroke="#e2e8f0"
                              strokeWidth={1}
                            />
                            <text
                              x={lx}
                              y={ly}
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={i % 2 === 0 ? "10" : "8.5"}
                              fontWeight={i % 2 === 0 ? "800" : "600"}
                              fill={i % 2 === 0 ? "#334155" : "#64748b"}
                            >
                              {dir}
                            </text>
                          </g>
                        );
                      })}

                      {/* Kelopak Bertumpuk (Stacked Petals) per Kelas Kecepatan */}
                      {WINDROSE_DIRS.map((_, sectorIdx) => {
                        const angleDeg = sectorIdx * 45;
                        let cumPct = 0;

                        return SPEED_CLASSES.map((cls, bucketIdx) => {
                          const pct =
                            windroseData.sectorPcts[sectorIdx][bucketIdx];
                          if (pct <= 0) return null;

                          const r0 =
                            18 + (cumPct / windroseData.scaleMax) * (96 - 18);
                          cumPct += pct;
                          const r1 =
                            18 + (cumPct / windroseData.scaleMax) * (96 - 18);

                          return (
                            <path
                              key={`${sectorIdx}-${bucketIdx}`}
                              d={createWindroseWedge(
                                130,
                                130,
                                r0,
                                r1,
                                angleDeg,
                              )}
                              fill={cls.color}
                              stroke="#ffffff"
                              strokeWidth={0.6}
                            />
                          );
                        });
                      })}

                      {/* Lingkaran Pusat (Calm) */}
                      <circle
                        cx={130}
                        cy={130}
                        r={18}
                        fill="#f8fafc"
                        stroke="#cbd5e1"
                        strokeWidth={1.5}
                      />
                      <text
                        x={130}
                        y={127}
                        textAnchor="middle"
                        fontSize="6.5"
                        fontWeight="700"
                        fill="#64748b"
                      >
                        CALM
                      </text>
                      <text
                        x={130}
                        y={136}
                        textAnchor="middle"
                        fontSize="7.5"
                        fontWeight="800"
                        fill="#1e293b"
                      >
                        {Math.round(windroseData.calmPct)}%
                      </text>
                    </svg>

                    {/* Legenda & Ringkasan Statistik Windrose */}
                    <div className="space-y-3 text-xs w-full sm:w-auto min-w-[160px]">
                      <div className="space-y-1.5">
                        <p className="font-bold text-slate-500 uppercase text-[10px] tracking-wider">
                          Kecepatan Angin
                        </p>
                        {SPEED_CLASSES.map((cls) => (
                          <div
                            key={cls.label}
                            className="flex items-center gap-2 text-slate-700 font-medium"
                          >
                            <span
                              className="w-3.5 h-3.5 rounded-sm shrink-0 shadow-xs"
                              style={{ backgroundColor: cls.color }}
                            />
                            <span>{cls.label}</span>
                          </div>
                        ))}
                      </div>

                      <div className="pt-2 border-t border-slate-200 space-y-1 text-slate-600">
                        <div className="flex justify-between gap-4">
                          <span>Dominan:</span>
                          <span className="font-bold text-slate-800">
                            {windroseData.dominantDir !== "-"
                              ? `${windroseData.dominantDir} (${windroseData.dominantPct.toFixed(1)}%)`
                              : "-"}
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span>Calm (0 KT):</span>
                          <span className="font-bold text-slate-800">
                            {windroseData.calmPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span>Variabel (VRB):</span>
                          <span className="font-bold text-slate-800">
                            {windroseData.vrbPct.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3. Grafik Garis Tren Visibility (Lebar Penuh agar Pola Tren Terlihat Jelas) */}
                <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm md:col-span-3 h-72 flex flex-col">
                  <div className="flex items-center gap-2 mb-3 text-slate-600 font-bold text-sm">
                    <TrendingUp size={16} className="text-blue-600" /> Tren
                    Visibility (Meter)
                  </div>
                  <div className="flex-1 min-h-0">
                    <Line
                      data={{
                        labels: chartLabels,
                        datasets: [
                          {
                            label: "Visibility (m)",
                            data: chartVisData,
                            borderColor: "#2563eb",
                            backgroundColor: "rgba(37, 99, 235, 0.12)",
                            borderWidth: 2.5,
                            pointRadius: 4,
                            pointHoverRadius: 6,
                            pointBackgroundColor: "#ffffff",
                            pointBorderColor: "#2563eb",
                            pointBorderWidth: 2,
                            fill: true,
                            tension: 0.3,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                          legend: { display: false },
                          tooltip: {
                            callbacks: {
                              label: (ctx) =>
                                ` Visibility: ${Number(ctx.parsed.y).toLocaleString("id-ID")} m`,
                            },
                          },
                        },
                        scales: {
                          y: {
                            beginAtZero: true,
                            suggestedMax: 10000,
                            grid: { color: "#f1f5f9" },
                          },
                          x: {
                            grid: { display: false },
                          },
                        },
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Gemini AI Section */}
          <div className="p-6 bg-gradient-to-br from-slate-900 to-slate-800 text-white rounded-xl shadow-lg border border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2 text-cyan-400 font-bold text-lg">
                <Bot size={24} /> <span>Interpretasi AI</span>
              </div>
              <button
                onClick={handleAskAI}
                disabled={loadingAi}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold rounded-lg shadow-md text-sm transition-all"
              >
                {loadingAi ? "Menganalisis..." : "Tanya AI Sekarang"}
              </button>
            </div>

            {aiResponse ? (
              <div className="border-t border-slate-700 pt-5 space-y-4">
                {isEditingAi ? (
                  <textarea
                    value={aiResponse}
                    onChange={(e) => setAiResponse(e.target.value)}
                    className="w-full h-48 p-4 bg-slate-800 border border-slate-600 rounded-lg text-slate-200 text-sm md:text-base leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500 text-justify"
                  />
                ) : (
                  <div className="text-slate-200 text-sm md:text-base leading-relaxed whitespace-pre-line text-justify">
                    {aiResponse}
                  </div>
                )}

                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setIsEditingAi(!isEditingAi)}
                    className="flex items-center gap-2 px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white text-sm font-semibold rounded-lg transition-all"
                  >
                    {isEditingAi ? <Save size={16} /> : <Edit size={16} />}{" "}
                    {isEditingAi ? "Simpan Perubahan" : "Edit Teks"}
                  </button>
                  <button
                    onClick={() => copyToClipboard(aiResponse, "ai")}
                    className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold rounded-lg transition-all"
                  >
                    {copiedAi ? <Check size={16} /> : <Copy size={16} />}{" "}
                    {copiedAi ? "Tersalin!" : "Salin Paragraf"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-slate-400 text-sm italic border-t border-slate-700 pt-4">
                Klik tombol di atas untuk mendapatkan ringkasan kondisi cuaca
                berdasarkan data METAR/SPECI.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
