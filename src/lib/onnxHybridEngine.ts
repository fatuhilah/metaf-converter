import * as ort from "onnxruntime-web";

export type EngineKey = "XGBOOST" | "RF" | "LSTM" | "CNN";

export interface HybridMetarRecord {
  icao_code: string;
  obs_time: string;
  raw_metar: string;
  wind_dir: number | null;
  is_vrb: boolean | null;
  wind_speed: number | null;
  wind_gust?: number | null;
  visibility_m: number | null;
  temp_c: number | null;
  dewpoint_c: number | null;
  dewpoint_spread: number | null;
  qnh_hpa: number | null;
  weather_phenomena?: string[] | string | null;
  has_ts: boolean | null;
  has_cb: boolean | null;
  lowest_ceiling_ft?: number | null;
  flight_category?: string | null;
}

export type MetarDbRecord = HybridMetarRecord;

export interface ChartSeriesPoint {
  timeLabel: string;
  observed: number | null;
  xgbPred: number | null;
  rfPred: number | null;
  lstmPred: number | null;
  cnnPred: number | null;
  ensemblePred: number | null;
}

export interface HybridPredictionOutput {
  moduleKey: string;
  icao: string;
  activeEngines: EngineKey[];
  combinationLabel: string;
  latestRawMetar: string;
  primaryMetricLabel: string;
  primaryMetricValue: string;
  badgeText: string;
  badgeVariant: "emerald" | "amber" | "rose" | "fuchsia" | "slate";
  summary: string;
  engineBreakdown: {
    engine: EngineKey;
    label: string;
    valueDisplay: string;
  }[];
  chartData?: {
    title: string;
    unit: string;
    yMin: number;
    yMax: number;
    points: ChartSeriesPoint[];
  };
  classProbabilities?: {
    VFR: number;
    MVFR: number;
    IFR: number;
    LIFR: number;
  };
  analogMatches?: {
    obsTime: string;
    rawMetar: string;
    similarityPercent: number;
    next3hOutcome: string;
  }[];
  indicators: { label: string; value: string }[];
}

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/";
ort.env.wasm.numThreads = 1;

const ENGINE_LABELS: Record<EngineKey, string> = {
  XGBOOST: "XGBoost",
  RF: "Random Forest",
  LSTM: "PyTorch LSTM",
  CNN: "1D-CNN",
};

const SHORT_TO_ENGINE: Record<string, EngineKey> = {
  XGB: "XGBOOST",
  XGBOOST: "XGBOOST",
  RF: "RF",
  LSTM: "LSTM",
  CNN: "CNN",
};

const CAT_TO_IDX: Record<string, number> = {
  VFR: 0,
  MVFR: 1,
  IFR: 2,
  LIFR: 3,
};
const IDX_TO_CAT = ["VFR", "MVFR", "IFR", "LIFR"] as const;

const SESSION_CACHE = new Map<string, ort.InferenceSession>();
const MAX_CACHED_SESSIONS = 24;

export function clearOnnxSessionCache(): void {
  SESSION_CACHE.clear();
}

/**
 * Mengonversi string konfigurasi model (misal "XGB+LSTM", "Ensemble", atau "Ensemble (4M)") ke EngineKey[] terurut.
 */
export function parseCombinationString(comboStr?: string | null): EngineKey[] {
  if (!comboStr) return ["XGBOOST", "RF", "LSTM", "CNN"];
  const normalized = comboStr.trim().toUpperCase();
  if (normalized.startsWith("ENSEMBLE")) {
    return ["XGBOOST", "RF", "LSTM", "CNN"];
  }

  const parsed = normalized
    .split("+")
    .map((s) => SHORT_TO_ENGINE[s.trim()])
    .filter((e): e is EngineKey => Boolean(e));

  if (parsed.length === 0) return ["XGBOOST", "RF", "LSTM", "CNN"];
  const canonicalOrder: EngineKey[] = ["XGBOOST", "RF", "LSTM", "CNN"];
  return canonicalOrder.filter((k) => parsed.includes(k));
}

/**
 * Membaca metrics_<icao>.json untuk mendapatkan konfigurasi model optimal pada suatu modul.
 */
export async function resolveBestEnginesForModule(
  icao: string,
  moduleKey: string,
  metricsUrl?: string,
): Promise<{ engines: EngineKey[]; comboLabel: string }> {
  const url = metricsUrl || `/models/metrics_${icao.toLowerCase()}.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const bestStr: string | undefined =
      data?.modules?.[moduleKey]?.bestCombination;
    const engines = parseCombinationString(bestStr);
    return {
      engines,
      comboLabel: bestStr || engines.join("+"),
    };
  } catch {
    return {
      engines: ["XGBOOST", "RF", "LSTM", "CNN"],
      comboLabel: "XGB+RF+LSTM+CNN",
    };
  }
}

function calcAngularDiff(deg1: number, deg2: number): number {
  const diff = Math.abs(deg1 - deg2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function getDayOfYear(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / (1000 * 60 * 60 * 24));
}

function isSpeciReport(rawMetar: string): boolean {
  return (rawMetar || "").trim().toUpperCase().startsWith("SPECI");
}

function hasRainPhenomena(wx: string[] | string | null | undefined): boolean {
  const s = Array.isArray(wx) ? wx.join(" ") : String(wx ?? "");
  return /\b(?:\+|-|VC)?(?:TSRA|SHRA|FZRA|RA|DZ)\b/i.test(s);
}

function safeNum(val: unknown, fallback: number): number {
  if (val == null || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function resolveSpread(
  rawSpread: number | null | undefined,
  tempC: number,
  dewC: number,
): number {
  if (rawSpread != null && Number.isFinite(Number(rawSpread))) {
    return Number(rawSpread);
  }
  return Number((tempC - dewC).toFixed(1));
}

function sanitizeFloat32(arr: Float32Array): Float32Array {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) arr[i] = 0;
  }
  return arr;
}

/**
 * Formulasi Magnus untuk Kelembapan Relatif (%) — Alduchov & Eskridge (1996); Lawrence (2005).
 */
function calcRelativeHumidity(tempC: number, dewC: number): number {
  const es = Math.exp((17.625 * tempC) / (243.04 + tempC));
  const e = Math.exp((17.625 * dewC) / (243.04 + dewC));
  const rh = 100.0 * (e / (es === 0 ? 1e-6 : es));
  return Math.min(100.0, Math.max(5.0, rh));
}

function computeDynamicBounds(values: number[], pad: number, minSpan: number) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return { yMin: 0, yMax: minSpan };
  let lo = Math.floor(Math.min(...clean) - pad);
  let hi = Math.ceil(Math.max(...clean) + pad);
  if (hi - lo < minSpan) {
    const extra = Math.ceil((minSpan - (hi - lo)) / 2);
    lo -= extra;
    hi += extra;
  }
  const rem = (hi - lo) % 4;
  if (rem !== 0) hi += 4 - rem;
  return { yMin: lo, yMax: hi };
}

function findRecordNearMinutesAgo(
  recordsAsc: HybridMetarRecord[],
  endIdx: number,
  minutesAgo: number,
): HybridMetarRecord {
  const anchorMs = new Date(recordsAsc[endIdx].obs_time).getTime();
  if (Number.isNaN(anchorMs)) {
    return recordsAsc[Math.max(0, endIdx - Math.round(minutesAgo / 30))];
  }
  const targetMs = anchorMs - minutesAgo * 60_000;

  let bestIdx = endIdx;
  let bestDiff = Infinity;

  for (let i = endIdx; i >= 0; i--) {
    const tMs = new Date(recordsAsc[i].obs_time).getTime();
    if (Number.isNaN(tMs)) continue;
    const diff = Math.abs(tMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
    if (tMs < targetMs && diff > bestDiff) break;
  }

  return recordsAsc[bestIdx];
}

function buildTimeAlignedSequence6(
  recordsAsc: HybridMetarRecord[],
  endIdx: number,
): HybridMetarRecord[] {
  const stepOffsetsMin = [150, 120, 90, 60, 30, 0];
  return stepOffsetsMin.map((minAgo) =>
    minAgo === 0
      ? recordsAsc[endIdx]
      : findRecordNearMinutesAgo(recordsAsc, endIdx, minAgo),
  );
}

// 16 fitur dasar (urutan 100% identik dengan BASE_FEATURES di Google Colab)
function extractBase16Features(r: HybridMetarRecord): number[] {
  const parsedDate = new Date(r.obs_time);
  const obsDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const hourFloat = obsDate.getUTCHours() + obsDate.getUTCMinutes() / 60.0;
  const doyFloat = getDayOfYear(obsDate);

  const hourSin = Math.sin((2 * Math.PI * hourFloat) / 24.0);
  const hourCos = Math.cos((2 * Math.PI * hourFloat) / 24.0);
  const doySin = Math.sin((2 * Math.PI * doyFloat) / 365.25);
  const doyCos = Math.cos((2 * Math.PI * doyFloat) / 365.25);

  const windSpeed = safeNum(r.wind_speed, 0);
  const windGust = safeNum(r.wind_gust, windSpeed);

  let windU = 0;
  let windV = 0;
  if (!r.is_vrb && r.wind_dir != null && r.wind_speed != null) {
    const rad = (safeNum(r.wind_dir, 0) * Math.PI) / 180.0;
    windU = -windSpeed * Math.sin(rad);
    windV = -windSpeed * Math.cos(rad);
  }

  const visM = safeNum(r.visibility_m, 9999);
  const ceilFt = safeNum(r.lowest_ceiling_ft, 10000);
  const tempC = safeNum(r.temp_c, 28);
  const dewC = safeNum(r.dewpoint_c, 24);
  const spread = resolveSpread(r.dewpoint_spread, tempC, dewC);
  const relHum = calcRelativeHumidity(tempC, dewC);
  const qnhHpa = safeNum(r.qnh_hpa, 1010);
  const hasTsCb = r.has_ts || r.has_cb ? 1.0 : 0.0;

  return [
    hourSin,
    hourCos,
    doySin,
    doyCos,
    windU,
    windV,
    windSpeed,
    windGust,
    visM,
    ceilFt,
    tempC,
    dewC,
    spread,
    relHum,
    qnhHpa,
    hasTsCb,
  ];
}

// Susun Tensor Tabular [1, 26] (urutan 100% identik dengan TABULAR_FEATURES di Google Colab)
function buildTabular26TensorAt(
  recordsAsc: HybridMetarRecord[],
  endIdx: number,
): ort.Tensor {
  const curr = recordsAsc[endIdx];
  const prev1h = findRecordNearMinutesAgo(recordsAsc, endIdx, 60);
  const prev3h = findRecordNearMinutesAgo(recordsAsc, endIdx, 180);

  const base16 = extractBase16Features(curr);
  const currSpd = base16[6];
  const currVis = base16[8];
  const currTemp = base16[10];
  const currDew = base16[11];
  const currSpread = base16[12];
  const currRh = base16[13];
  const currQnh = base16[14];

  const p1Temp = safeNum(prev1h.temp_c, currTemp);
  const p3Temp = safeNum(prev3h.temp_c, currTemp);
  const p1Dew = safeNum(prev1h.dewpoint_c, currDew);
  const p1Spread = resolveSpread(prev1h.dewpoint_spread, p1Temp, p1Dew);
  const p1Rh = calcRelativeHumidity(p1Temp, p1Dew);
  const p1Qnh = safeNum(prev1h.qnh_hpa, currQnh);
  const p3Qnh = safeNum(prev3h.qnh_hpa, currQnh);
  const p1Vis = safeNum(prev1h.visibility_m, currVis);
  const p1Spd = safeNum(prev1h.wind_speed, currSpd);

  const currDir = safeNum(curr.wind_dir, 0);
  const dirShift1h = calcAngularDiff(
    currDir,
    safeNum(prev1h.wind_dir, currDir),
  );
  const catIdx = CAT_TO_IDX[(curr.flight_category || "VFR").toUpperCase()] ?? 0;

  const full26 = sanitizeFloat32(
    Float32Array.from([
      ...base16,
      currTemp - p1Temp,
      currTemp - p3Temp,
      currSpread - p1Spread,
      currRh - p1Rh,
      currQnh - p1Qnh,
      currQnh - p3Qnh,
      currVis - p1Vis,
      currSpd - p1Spd,
      dirShift1h,
      catIdx,
    ]),
  );

  return new ort.Tensor("float32", full26, [1, 26]);
}

// Susun Tensor Sekuensial [1, 6, 16]
function buildSequence6x16TensorAt(
  recordsAsc: HybridMetarRecord[],
  endIdx: number,
): ort.Tensor {
  const aligned6 = buildTimeAlignedSequence6(recordsAsc, endIdx);
  const flat = new Float32Array(6 * 16);
  for (let t = 0; t < 6; t++) {
    const row16 = extractBase16Features(aligned6[t]);
    flat.set(row16, t * 16);
  }
  return new ort.Tensor("float32", sanitizeFloat32(flat), [1, 6, 16]);
}

async function fetchSession(
  url: string,
  label: string,
): Promise<ort.InferenceSession> {
  const cached = SESSION_CACHE.get(url);
  if (cached) return cached;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `File model ${label} belum tersedia di Cloud Registry (HTTP ${res.status}). Silakan unggah hasil pelatihan Google Colab terlebih dahulu.`,
    );
  }
  const buf = await res.arrayBuffer();
  const session = await ort.InferenceSession.create(buf, {
    executionProviders: ["wasm"],
  });

  if (SESSION_CACHE.size >= MAX_CACHED_SESSIONS) {
    const oldestKey = SESSION_CACHE.keys().next().value;
    if (oldestKey) SESSION_CACHE.delete(oldestKey);
  }
  SESSION_CACHE.set(url, session);
  return session;
}

function formatConfigurationTitle(engines: EngineKey[]): string {
  if (engines.length === 1) return `Single Model (${engines[0]})`;
  if (engines.length === 4) return "4-Model Ensemble (XGB + RF + LSTM + CNN)";
  return `${engines.length}-Model Ensemble (${engines.join(" + ")})`;
}

export async function runMultiEngineInference(params: {
  moduleKey: string;
  filePrefix: string;
  icao: string;
  activeEngines: EngineKey[];
  recordsAsc: HybridMetarRecord[];
  modelUrls: Record<EngineKey, string | null>;
}): Promise<HybridPredictionOutput> {
  const { moduleKey, filePrefix, icao, activeEngines, recordsAsc, modelUrls } =
    params;

  if (activeEngines.length === 0) {
    throw new Error("Pilih minimal 1 arsitektur model untuk dijalankan.");
  }

  if (recordsAsc.length < 7) {
    throw new Error(
      `Data ${icao} baru ${recordsAsc.length} baris. Minimal diperlukan 7 observasi berurutan untuk membentuk fitur kecenderungan 3 jam.`,
    );
  }

  const pfx = icao.toLowerCase();
  const configLabel = formatConfigurationTitle(activeEngines);

  const endIdx = recordsAsc.length - 1;
  const curr = recordsAsc[endIdx];
  const prev1h = findRecordNearMinutesAgo(recordsAsc, endIdx, 60);

  const tabTensor = buildTabular26TensorAt(recordsAsc, endIdx);
  const seqTensor = buildSequence6x16TensorAt(recordsAsc, endIdx);

  const isSpeciNow = isSpeciReport(curr.raw_metar);
  const currTemp = safeNum(curr.temp_c, 28);
  const currDew = safeNum(curr.dewpoint_c, 24);
  const currSpread = resolveSpread(curr.dewpoint_spread, currTemp, currDew);
  const currRh = Number(calcRelativeHumidity(currTemp, currDew).toFixed(0));
  const currQnh = safeNum(curr.qnh_hpa, 1010);
  const qnhDiff1h = Number(
    (currQnh - safeNum(prev1h.qnh_hpa, currQnh)).toFixed(1),
  );
  const tempDiff1h = Number(
    (currTemp - safeNum(prev1h.temp_c, currTemp)).toFixed(1),
  );
  const currVis = safeNum(curr.visibility_m, 9999);
  const currSpd = safeNum(curr.wind_speed, 0);

  const baseIndicators = [
    {
      label: "Jenis Sandi",
      value: isSpeciNow ? "SPECI (Khusus)" : "METAR (Rutin)",
    },
    { label: "Suhu / Titik Embun", value: `${currTemp}°C / ${currDew}°C` },
    {
      label: "Kelembapan Relatif",
      value: `${currRh}% (T−Td ${currSpread}°C)`,
    },
    {
      label: "Tekanan QNH (Δ1j)",
      value: `${currQnh} hPa (${qnhDiff1h >= 0 ? "+" : ""}${qnhDiff1h})`,
    },
    { label: "Angin / Jarak Pandang", value: `${currSpd} kt / ${currVis} m` },
  ];

  const speciPrefixNote = isSpeciNow
    ? "[Laporan SPECI Terdeteksi — Perubahan Cuaca Signifikan] "
    : "";

  const runEngineRaw = async (eng: EngineKey) => {
    const filePrefixMap: Record<EngineKey, string> = {
      XGBOOST: "xgb",
      RF: "rf",
      LSTM: "lstm",
      CNN: "cnn",
    };
    const fileName = `${filePrefixMap[eng]}_${filePrefix}_${pfx}.onnx`;
    const url = modelUrls[eng] || `/models/${fileName}`;
    const session = await fetchSession(url, fileName);
    const isSeq = eng === "LSTM" || eng === "CNN";
    const outputs = await session.run(
      isSeq ? { seq_input: seqTensor } : { float_input: tabTensor },
    );
    return { session, outputs };
  };

  const buildSeriesPoints = (
    extractor: (r: HybridMetarRecord) => number,
    preds: Partial<Record<EngineKey, number>>,
    ensVal: number | null,
    horizonLabel = "+1j",
  ): ChartSeriesPoint[] => {
    const recent = recordsAsc.slice(-10);
    const pts: ChartSeriesPoint[] = recent.map((r, idx) => {
      const d = new Date(r.obs_time);
      const hh = String(d.getUTCHours()).padStart(2, "0");
      const mm = String(d.getUTCMinutes()).padStart(2, "0");
      const val = extractor(r);
      const isLast = idx === recent.length - 1;
      const speciTag = isSpeciReport(r.raw_metar) ? "*" : "";
      return {
        timeLabel: `${hh}:${mm}Z${speciTag}`,
        observed: val,
        xgbPred: isLast && preds.XGBOOST !== undefined ? val : null,
        rfPred: isLast && preds.RF !== undefined ? val : null,
        lstmPred: isLast && preds.LSTM !== undefined ? val : null,
        cnnPred: isLast && preds.CNN !== undefined ? val : null,
        ensemblePred: isLast && ensVal !== null ? val : null,
      };
    });

    pts.push({
      timeLabel: horizonLabel,
      observed: null,
      xgbPred: preds.XGBOOST ?? null,
      rfPred: preds.RF ?? null,
      lstmPred: preds.LSTM ?? null,
      cnnPred: preds.CNN ?? null,
      ensemblePred: ensVal,
    });
    return pts;
  };

  // =======================================================================
  // 1. VISIBILITY & FOG (< 1000 m) NOWCASTING (+1 Jam)
  // =======================================================================
  if (moduleKey === "VISIBILITY_NOWCAST") {
    const vals: Partial<Record<EngineKey, number>> = {};
    const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

    for (const eng of activeEngines) {
      const { session, outputs } = await runEngineRaw(eng);
      const raw = (outputs[session.outputNames[0]].data as Float32Array)[0];
      const v = Math.round(Math.min(9999, Math.max(100, raw)));
      vals[eng] = v;
      breakdown.push({
        engine: eng,
        label: ENGINE_LABELS[eng],
        valueDisplay: `${v.toLocaleString("id-ID")} m`,
      });
    }

    const numList = Object.values(vals) as number[];
    const finalVis = Math.round(
      numList.reduce((a, b) => a + b, 0) / numList.length,
    );

    const isFog = finalVis < 1000;
    const isReduced = finalVis <= 5000;

    return {
      moduleKey,
      icao,
      activeEngines,
      combinationLabel: configLabel,
      latestRawMetar: curr.raw_metar,
      primaryMetricLabel: "Prediksi Jarak Pandang Minimum (+1 Jam)",
      primaryMetricValue: `${finalVis.toLocaleString("id-ID")} m`,
      badgeText: isFog
        ? "INDIKASI FOG (< 1.000 M)"
        : isReduced
          ? "JARAK PANDANG MENURUN (1–5 KM)"
          : "VFR (> 5.000 M)",
      badgeVariant: isFog ? "rose" : isReduced ? "amber" : "emerald",
      summary:
        speciPrefixNote +
        (isFog
          ? "Peringatan Jarak Pandang Kritis (< 1.000 m): Terdeteksi kondisi kondusif pembentukan kabut (Fog / FG) atau presipitasi intensitas tinggi dalam 1 jam ke depan."
          : isReduced
            ? "Waspada Penurunan Jarak Pandang (1.000–5.000 m): Berpotensi terjadi mist (BR), haze (HZ), atau hujan ringan–sedang dalam 1 jam ke depan."
            : "Jarak pandang mendatar diprakirakan bertahan kondusif di atas 5.000 meter dalam 1 jam ke depan."),
      engineBreakdown: breakdown,
      chartData: {
        title: `Observed vs. +1 h Predicted Horizontal Visibility — ${icao} (${configLabel})`,
        unit: "m",
        yMin: 0,
        yMax: 10000,
        points: buildSeriesPoints(
          (r) => safeNum(r.visibility_m, 9999),
          vals,
          activeEngines.length > 1 ? finalVis : null,
          "+1j",
        ),
      },
      indicators: baseIndicators,
    };
  }

  // =======================================================================
  // 2, 4, & 6. BINARY CLASSIFICATION (+1 Jam): TS/CB, WIND GUST/SHIFT, & RAIN
  // =======================================================================
  if (
    moduleKey === "TS_CB_PREDICTION" ||
    moduleKey === "WIND_SHEAR_BILSTM" ||
    moduleKey === "RAIN_PREDICTION"
  ) {
    const probs: Partial<Record<EngineKey, number>> = {};
    const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

    for (const eng of activeEngines) {
      const { session, outputs } = await runEngineRaw(eng);
      let rawP = 0;
      if (eng === "XGBOOST" || eng === "RF") {
        const probName =
          session.outputNames.find((n) => n.toLowerCase().includes("prob")) ||
          session.outputNames[session.outputNames.length - 1];
        const arr = outputs[probName].data as Float32Array;
        rawP = arr.length >= 2 ? arr[1] : arr[0];
      } else {
        rawP = (outputs[session.outputNames[0]].data as Float32Array)[0];
      }
      const pct = Math.min(100, Math.max(0, Number((rawP * 100).toFixed(1))));
      probs[eng] = pct;
      breakdown.push({
        engine: eng,
        label: ENGINE_LABELS[eng],
        valueDisplay: `${pct}%`,
      });
    }

    const numList = Object.values(probs) as number[];
    const finalProb = Number(
      (numList.reduce((a, b) => a + b, 0) / numList.length).toFixed(1),
    );

    const isHigh = finalProb >= 65;
    const isMed = finalProb >= 35;

    if (moduleKey === "RAIN_PREDICTION") {
      return {
        moduleKey,
        icao,
        activeEngines,
        combinationLabel: configLabel,
        latestRawMetar: curr.raw_metar,
        primaryMetricLabel: "Probabilitas Presipitasi / Hujan (+1 Jam)",
        primaryMetricValue: `${finalProb}%`,
        badgeText: isHigh
          ? "POTENSI TINGGI"
          : isMed
            ? "POTENSI SEDANG"
            : "POTENSI RENDAH",
        badgeVariant: isHigh ? "rose" : isMed ? "amber" : "emerald",
        summary:
          speciPrefixNote +
          (isHigh
            ? "Peringatan Presipitasi (RA / SHRA / DZ): Kejenuhan lapisan permukaan dan penurunan tekanan mengindikasikan peluang tinggi kejadian hujan serta potensi landas pacu basah (wet runway) dalam 1 jam ke depan."
            : isMed
              ? "Waspada Potensi Hujan Lokal: Terdeteksi peningkatan kelembapan relatif yang dapat memicu hujan ringan hingga sedang dalam 1 jam ke depan."
              : "Peluang terjadinya presipitasi permukaan dalam 1 jam ke depan tergolong rendah."),
        engineBreakdown: breakdown,
        chartData: {
          title: `Observed Precipitation Occurrence & +1 h Forecast Probability — ${icao}`,
          unit: "%",
          yMin: 0,
          yMax: 100,
          points: buildSeriesPoints(
            (r) => (hasRainPhenomena(r.weather_phenomena) ? 100 : 0),
            probs,
            activeEngines.length > 1 ? finalProb : null,
            "+1j",
          ),
        },
        indicators: baseIndicators,
      };
    }

    const isTs = moduleKey === "TS_CB_PREDICTION";
    const chartProjMap: Partial<Record<EngineKey, number>> = {};
    for (const [k, v] of Object.entries(probs)) {
      chartProjMap[k as EngineKey] = isTs
        ? (v as number)
        : Math.round(((v as number) / 100) * 30);
    }

    return {
      moduleKey,
      icao,
      activeEngines,
      combinationLabel: configLabel,
      latestRawMetar: curr.raw_metar,
      primaryMetricLabel: isTs
        ? "Probabilitas TS / CB (+1 Jam)"
        : "Probabilitas Wind Gust / Shift (+1 Jam)",
      primaryMetricValue: `${finalProb}%`,
      badgeText: isHigh
        ? "POTENSI TINGGI"
        : isMed
          ? "POTENSI SEDANG"
          : "POTENSI RENDAH",
      badgeVariant: isHigh ? "rose" : isMed ? "amber" : "emerald",
      summary:
        speciPrefixNote +
        (isTs
          ? isHigh
            ? "Peringatan Aktivitas Konvektif: Tren tekanan QNH, kelembapan, dan konvergensi angin permukaan menunjukkan potensi tinggi pembentukan awan Cumulonimbus (CB) atau Thunderstorm (TS) dalam 1 jam ke depan."
            : isMed
              ? "Waspada Pertumbuhan Awan Konvektif: Terdeteksi peningkatan labilitas atmosfer lokal dalam 1 jam ke depan."
              : "Kondisi atmosfer permukaan relatif stabil dengan peluang rendah pertumbuhan awan TS/CB lokal dalam 1 jam ke depan."
          : isHigh
            ? "Peringatan Wind Gust & Wind Shift Permukaan: Dinamika gradien tekanan dan vektor angin berpotensi memicu lonjakan kecepatan angin (gust ≥ 18 kt) atau perubahan arah ≥ 45° dalam 1 jam ke depan."
            : isMed
              ? "Waspada Fluktuasi Angin Permukaan: Berpotensi terjadi peningkatan kecepatan angin atau pergeseran arah bertahap dalam 1 jam ke depan."
              : "Vektor angin permukaan diprakirakan relatif konsisten dalam 1 jam ke depan tanpa indikasi gust kencang maupun perubahan arah tajam."),
      engineBreakdown: breakdown,
      chartData: {
        title: isTs
          ? `Observed TS/CB Occurrence & +1 h Forecast Probability — ${icao}`
          : `Observed Surface Wind Speed (kt) & +1 h Gust/Shift Risk — ${icao}`,
        unit: isTs ? "%" : "kt",
        yMin: 0,
        yMax: isTs ? 100 : 40,
        points: buildSeriesPoints(
          (r) =>
            isTs ? (r.has_ts || r.has_cb ? 100 : 0) : safeNum(r.wind_speed, 0),
          chartProjMap,
          activeEngines.length > 1
            ? isTs
              ? finalProb
              : Math.round((finalProb / 100) * 30)
            : null,
          "+1j",
        ),
      },
      indicators: baseIndicators,
    };
  }

  // =======================================================================
  // 3. FLIGHT CATEGORY & CEILING (+1 Jam: 4-Class Probability)
  // =======================================================================
  if (moduleKey === "FLIGHT_CATEGORY_TFT") {
    const perEngineProbs: Partial<Record<EngineKey, number[]>> = {};
    const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

    for (const eng of activeEngines) {
      const { session, outputs } = await runEngineRaw(eng);
      let arr: number[] = [0, 0, 0, 0];
      if (eng === "XGBOOST" || eng === "RF") {
        const probName =
          session.outputNames.find((n) => n.toLowerCase().includes("prob")) ||
          session.outputNames[session.outputNames.length - 1];
        const raw = Array.from(outputs[probName].data as Float32Array);
        arr = [0, 1, 2, 3].map((i) => (raw[i] ?? 0) * 100);
      } else {
        const raw = Array.from(
          outputs[session.outputNames[0]].data as Float32Array,
        );
        arr = [0, 1, 2, 3].map((i) => (raw[i] ?? 0) * 100);
      }
      perEngineProbs[eng] = arr;

      let bi = 0;
      for (let i = 1; i < 4; i++) if (arr[i] > arr[bi]) bi = i;
      breakdown.push({
        engine: eng,
        label: ENGINE_LABELS[eng],
        valueDisplay: `${IDX_TO_CAT[bi]} (${arr[bi].toFixed(0)}%)`,
      });
    }

    const activeArrays = Object.values(perEngineProbs) as number[][];
    const finalProbs = [0, 1, 2, 3].map((clsIdx) =>
      Number(
        (
          activeArrays.reduce((sum, a) => sum + a[clsIdx], 0) /
          activeArrays.length
        ).toFixed(1),
      ),
    );

    let bestIdx = 0;
    for (let i = 1; i < 4; i++) {
      if (finalProbs[i] > finalProbs[bestIdx]) bestIdx = i;
    }
    const bestCat = IDX_TO_CAT[bestIdx];

    return {
      moduleKey,
      icao,
      activeEngines,
      combinationLabel: configLabel,
      latestRawMetar: curr.raw_metar,
      primaryMetricLabel: "Prediksi Kategori Penerbangan Terburuk (+1 Jam)",
      primaryMetricValue: `${bestCat} (${finalProbs[bestIdx]}%)`,
      badgeText: bestCat,
      badgeVariant:
        bestCat === "LIFR"
          ? "fuchsia"
          : bestCat === "IFR"
            ? "rose"
            : bestCat === "MVFR"
              ? "amber"
              : "emerald",
      summary:
        speciPrefixNote +
        (bestCat === "VFR"
          ? "Kategori operasi penerbangan diprakirakan bertahan pada Visual Flight Rules (VFR) dalam 1 jam ke depan."
          : `Peringatan Penurunan Kategori ke ${bestCat}: Terdeteksi peluang signifikan penurunan batas dasar awan rendah (ceiling) atau jarak pandang dalam 1 jam ke depan.`),
      engineBreakdown: breakdown,
      classProbabilities: {
        VFR: finalProbs[0],
        MVFR: finalProbs[1],
        IFR: finalProbs[2],
        LIFR: finalProbs[3],
      },
      indicators: baseIndicators,
    };
  }

  // =======================================================================
  // 5. SURFACE AIR TEMPERATURE NOWCASTING (+1 Jam: °C)
  // =======================================================================
  if (moduleKey === "TEMPERATURE_NOWCAST") {
    const vals: Partial<Record<EngineKey, number>> = {};
    const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

    for (const eng of activeEngines) {
      const { session, outputs } = await runEngineRaw(eng);
      const raw = (outputs[session.outputNames[0]].data as Float32Array)[0];
      const tVal = Number(Math.min(50.0, Math.max(-15.0, raw)).toFixed(1));
      vals[eng] = tVal;
      breakdown.push({
        engine: eng,
        label: ENGINE_LABELS[eng],
        valueDisplay: `${tVal.toFixed(1)} °C`,
      });
    }

    const numList = Object.values(vals) as number[];
    const finalTemp = Number(
      (numList.reduce((a, b) => a + b, 0) / numList.length).toFixed(1),
    );
    const deltaNext1h = Number((finalTemp - currTemp).toFixed(1));
    const isHighHeat = finalTemp >= 33.0;
    const isWarm = finalTemp >= 31.0;

    const recentTemps = recordsAsc
      .slice(-10)
      .map((r) => safeNum(r.temp_c, currTemp));
    const { yMin, yMax } = computeDynamicBounds(
      [...recentTemps, ...numList, finalTemp],
      2,
      8,
    );

    return {
      moduleKey,
      icao,
      activeEngines,
      combinationLabel: configLabel,
      latestRawMetar: curr.raw_metar,
      primaryMetricLabel: "Prediksi Suhu Udara Permukaan (+1 Jam)",
      primaryMetricValue: `${finalTemp.toFixed(1)} °C`,
      badgeText: isHighHeat
        ? "DENSITY ALTITUDE TINGGI (≥ 33°C)"
        : isWarm
          ? "TERMAL HANGAT (31–33°C)"
          : `PERUBAHAN ${deltaNext1h >= 0 ? "+" : ""}${deltaNext1h}°C`,
      badgeVariant: isHighHeat ? "rose" : isWarm ? "amber" : "emerald",
      summary:
        speciPrefixNote +
        (isHighHeat
          ? `Peringatan Suhu Permukaan Tinggi (${finalTemp.toFixed(1)} °C): Peningkatan suhu menurunkan kerapatan udara (high density altitude) yang berdampak langsung pada kinerja daya angkat dan batas beban lepas landas pesawat.`
          : `Suhu udara permukaan 1 jam ke depan diprakirakan berada pada ${finalTemp.toFixed(1)} °C (${deltaNext1h >= 0 ? "+" : ""}${deltaNext1h} °C terhadap observasi saat ini; tren 1 jam terakhir ${tempDiff1h >= 0 ? "+" : ""}${tempDiff1h} °C).`),
      engineBreakdown: breakdown,
      chartData: {
        title: `Observed vs. +1 h Predicted Surface Air Temperature — ${icao} (${configLabel})`,
        unit: "°C",
        yMin,
        yMax,
        points: buildSeriesPoints(
          (r) => safeNum(r.temp_c, currTemp),
          vals,
          activeEngines.length > 1 ? finalTemp : null,
          "+1j",
        ),
      },
      indicators: baseIndicators,
    };
  }

  // =======================================================================
  // 7. ATMOSPHERIC PRESSURE QNH NOWCASTING (+1 Jam: hPa)
  // =======================================================================
  if (moduleKey === "QNH_NOWCAST") {
    const vals: Partial<Record<EngineKey, number>> = {};
    const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

    for (const eng of activeEngines) {
      const { session, outputs } = await runEngineRaw(eng);
      const raw = (outputs[session.outputNames[0]].data as Float32Array)[0];
      const qVal = Number(Math.min(1050.0, Math.max(950.0, raw)).toFixed(1));
      vals[eng] = qVal;
      breakdown.push({
        engine: eng,
        label: ENGINE_LABELS[eng],
        valueDisplay: `${qVal.toFixed(1)} hPa`,
      });
    }

    const numList = Object.values(vals) as number[];
    const finalQnh = Number(
      (numList.reduce((a, b) => a + b, 0) / numList.length).toFixed(1),
    );
    const deltaQnh = Number((finalQnh - currQnh).toFixed(1));
    const isRapidDrop = deltaQnh <= -1.5;
    const isModerateShift = Math.abs(deltaQnh) >= 1.0;

    const recentQnhs = recordsAsc
      .slice(-10)
      .map((r) => safeNum(r.qnh_hpa, currQnh));
    const { yMin, yMax } = computeDynamicBounds(
      [...recentQnhs, ...numList, finalQnh],
      2,
      8,
    );

    return {
      moduleKey,
      icao,
      activeEngines,
      combinationLabel: configLabel,
      latestRawMetar: curr.raw_metar,
      primaryMetricLabel: "Prediksi Tekanan Udara QNH (+1 Jam)",
      primaryMetricValue: `${finalQnh.toFixed(1)} hPa`,
      badgeText: isRapidDrop
        ? `PENURUNAN QNH (${deltaQnh} HPA)`
        : isModerateShift
          ? `PERUBAHAN QNH (${deltaQnh >= 0 ? "+" : ""}${deltaQnh} HPA)`
          : "TEKANAN STABIL",
      badgeVariant: isRapidDrop
        ? "rose"
        : isModerateShift
          ? "amber"
          : "emerald",
      summary:
        speciPrefixNote +
        (isRapidDrop
          ? `Peringatan Penurunan Tekanan QNH (${deltaQnh} hPa dalam 1 jam ke depan): Penurunan tekanan cepat memerlukan pembaruan kalibrasi altimeter pesawat secara berkala serta mengindikasikan konvergensi atau aktivitas konvektif.`
          : `Tekanan atmosfer QNH 1 jam ke depan diprakirakan pada ${finalQnh.toFixed(1)} hPa (${deltaQnh >= 0 ? "+" : ""}${deltaQnh} hPa dari observasi terakhir ${currQnh} hPa).`),
      engineBreakdown: breakdown,
      chartData: {
        title: `Observed vs. +1 h Predicted Atmospheric Pressure (QNH) — ${icao} (${configLabel})`,
        unit: "hPa",
        yMin,
        yMax,
        points: buildSeriesPoints(
          (r) => safeNum(r.qnh_hpa, currQnh),
          vals,
          activeEngines.length > 1 ? finalQnh : null,
          "+1j",
        ),
      },
      indicators: baseIndicators,
    };
  }

  // =======================================================================
  // 8. ADVERSE WEATHER CLEARING PERSISTENCE (Menit hingga kembali VFR)
  // =======================================================================
  const minsMap: Partial<Record<EngineKey, number>> = {};
  const breakdown: HybridPredictionOutput["engineBreakdown"] = [];

  for (const eng of activeEngines) {
    const { session, outputs } = await runEngineRaw(eng);
    const raw = (outputs[session.outputNames[0]].data as Float32Array)[0];
    const m = Math.round(Math.min(360, Math.max(0, raw)));
    minsMap[eng] = m;
    breakdown.push({
      engine: eng,
      label: ENGINE_LABELS[eng],
      valueDisplay: `±${m} mnt`,
    });
  }

  const fcat = (curr.flight_category || "VFR").toUpperCase();
  const wxStr = Array.isArray(curr.weather_phenomena)
    ? curr.weather_phenomena.join(" ")
    : String(curr.weather_phenomena ?? "");
  const isAdverseNow =
    fcat !== "VFR" ||
    Boolean(curr.has_ts || curr.has_cb) ||
    /(RA|TS|FG|BR|HZ)/.test(wxStr);

  const mList = Object.values(minsMap) as number[];
  const finalMins = !isAdverseNow
    ? 0
    : Math.max(15, Math.round(mList.reduce((a, b) => a + b, 0) / mList.length));

  return {
    moduleKey,
    icao,
    activeEngines,
    combinationLabel: configLabel,
    latestRawMetar: curr.raw_metar,
    primaryMetricLabel: "Estimasi Durasi Pemulihan ke VFR",
    primaryMetricValue: isAdverseNow ? `±${finalMins} Menit` : "0 Menit (VFR)",
    badgeText: isAdverseNow
      ? `PEMULIHAN ±${finalMins} MENIT`
      : "KONDISI AKTIF VFR",
    badgeVariant: isAdverseNow ? "amber" : "emerald",
    summary:
      speciPrefixNote +
      (isAdverseNow
        ? `Fenomena cuaca signifikan saat ini diprakirakan berangsur pulih menuju kriteria VFR dalam ±${finalMins} menit (${(
            finalMins / 60
          ).toFixed(1)} jam).`
        : "Observasi terakhir menunjukkan kondisi VFR tanpa gangguan cuaca signifikan pada stasiun."),
    engineBreakdown: breakdown,
    indicators: baseIndicators,
  };
}
