"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  BrainCircuit,
  Eye,
  CloudLightning,
  Wind,
  Thermometer,
  CloudRain,
  Gauge,
  Plane,
  Timer,
  CheckCircle2,
  AlertTriangle,
  Play,
  Activity,
  FileCode2,
  ExternalLink,
  UploadCloud,
  Cpu,
  LineChart,
  BarChart3,
  Table2,
  Image as ImageIcon,
  Check,
  Sparkles,
  Download,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import {
  runMultiEngineInference,
  parseCombinationString,
  clearOnnxSessionCache,
  EngineKey,
  HybridPredictionOutput,
  HybridMetarRecord,
} from "@/lib/onnxHybridEngine";

const COLAB_TRAINING_URL =
  "https://colab.research.google.com/drive/166eaIIxLMo8-vtMvHGiON5Lu0I_1nxVw#scrollTo=4Sb6xun7RW8z";

export type MlModelKey =
  | "VISIBILITY_NOWCAST"
  | "TS_CB_PREDICTION"
  | "FLIGHT_CATEGORY_TFT"
  | "WIND_SHEAR_BILSTM"
  | "TEMPERATURE_NOWCAST"
  | "RAIN_PREDICTION"
  | "QNH_NOWCAST"
  | "WEATHER_PERSISTENCE";

interface MlModuleMeta {
  key: MlModelKey;
  title: string;
  algo: string;
  filePrefix: string;
  desc: string;
  icon: React.ElementType;
}

const ML_MODELS: MlModuleMeta[] = [
  {
    key: "VISIBILITY_NOWCAST",
    title: "Nowcasting Jarak Pandang & Kabut (Fog)",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "vis_nowcast",
    desc: "Memprediksi jarak pandang mendatar minimum (meter) serta indikasi kabut (Fog: FG & < 1.000 m) 1 jam ke depan dari tren RH, T-Td, angin, dan QNH.",
    icon: Eye,
  },
  {
    key: "TS_CB_PREDICTION",
    title: "Prediksi Thunderstorm / CB Lokal",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "ts_cb",
    desc: "Mendeteksi probabilitas pertumbuhan awan Cumulonimbus (CB) dan kejadian TS/TSRA dalam 1 jam ke depan berdasarkan prekursor permukaan.",
    icon: CloudLightning,
  },
  {
    key: "FLIGHT_CATEGORY_TFT",
    title: "Prediksi Flight Category & Ceiling",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "flight_cat",
    desc: "Klasifikasi probabilistik kategori operasi penerbangan (VFR, MVFR, IFR, LIFR) dan batas awan rendah dalam 1 jam ke depan.",
    icon: Plane,
  },
  {
    key: "WIND_SHEAR_BILSTM",
    title: "Prediksi Wind Gust & Wind Shift Permukaan",
    algo: "XGB + RF + Bi-LSTM + 1D-CNN",
    filePrefix: "wind_shear",
    desc: "Memprediksi potensi kecepatan angin ≥ 15 kt, gust ≥ 18 kt, atau pergeseran arah angin permukaan ≥ 45° dalam 1 jam ke depan.",
    icon: Wind,
  },
  {
    key: "TEMPERATURE_NOWCAST",
    title: "Nowcasting Suhu Udara Permukaan",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "temp_nowcast",
    desc: "Memprediksi suhu udara permukaan (°C) 1 jam ke depan untuk pemantauan siklus termal diurnal, grup suhu TAF, dan evaluasi Density Altitude.",
    icon: Thermometer,
  },
  {
    key: "RAIN_PREDICTION",
    title: "Prediksi Presipitasi / Hujan Permukaan",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "rain_pred",
    desc: "Memprediksi peluang kejadian presipitasi (RA, SHRA, DZ) dalam 1 jam ke depan untuk antisipasi kondisi landas pacu basah (wet runway).",
    icon: CloudRain,
  },
  {
    key: "QNH_NOWCAST",
    title: "Nowcasting Tekanan Udara (QNH)",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "qnh_nowcast",
    desc: "Memprediksi tekanan atmosfer permukaan QNH (hPa) 1 jam ke depan guna mendukung kalibrasi altimeter pesawat dan deteksi konvergensi lokal.",
    icon: Gauge,
  },
  {
    key: "WEATHER_PERSISTENCE",
    title: "Prediksi Durasi Pemulihan Cuaca",
    algo: "XGB + RF + LSTM + 1D-CNN",
    filePrefix: "clearing_time",
    desc: "Memprediksi estimasi durasi pemulihan (menit hingga kembali VFR) ketika fenomena cuaca signifikan sedang berlangsung di bandara.",
    icon: Timer,
  },
];

const ENGINE_CHIPS: {
  key: EngineKey;
  label: string;
  tag: string;
  prefix: string;
  activeBg: string;
}[] = [
  {
    key: "XGBOOST",
    label: "XGBoost",
    tag: "Boosting",
    prefix: "xgb",
    activeBg: "bg-blue-600 text-white border-blue-700",
  },
  {
    key: "RF",
    label: "Random Forest",
    tag: "Bagging",
    prefix: "rf",
    activeBg: "bg-violet-600 text-white border-violet-700",
  },
  {
    key: "LSTM",
    label: "PyTorch LSTM",
    tag: "Recurrent",
    prefix: "lstm",
    activeBg: "bg-rose-600 text-white border-rose-700",
  },
  {
    key: "CNN",
    label: "1D-CNN",
    tag: "Conv1D",
    prefix: "cnn",
    activeBg: "bg-emerald-600 text-white border-emerald-700",
  },
];

interface RegressionMetricRow {
  r2: number;
  mae: number;
  rmse: number;
  corr?: number;
  crmse?: number;
  mbe?: number;
  std?: number;
  nModels?: number;
  label?: string;
}

interface VerificationMetricRow {
  pod: number;
  far: number;
  pofd?: number;
  sr?: number;
  csi: number;
  tss: number;
  hss?: number;
  f1?: number;
  bias?: number;
  roc_auc?: number;
  pr_auc?: number;
  acc?: number;
  eventCount?: number;
  nModels?: number;
  label?: string;
}

interface ModuleEvalPayload {
  bestCombination?: string;
  regression?: Record<string, RegressionMetricRow>;
  verification?: {
    eventLabel: string;
    [modelName: string]: string | VerificationMetricRow;
  };
  ablation15Regression?: Record<string, RegressionMetricRow>;
  ablation15Verification?: Record<string, VerificationMetricRow>;
  featureImportance?: { name: string; importance: number }[];
}

interface StationScientificMetrics {
  icao: string;
  forecastHorizon?: string;
  totalSamples: number;
  trainSamples: number;
  testSamples: number;
  modules: Record<string, ModuleEvalPayload>;
}

type GalleryTabKey =
  | "MODULE_MAIN"
  | "SCATTER_RES"
  | "LOSS_VIS"
  | "LOSS_TEMP"
  | "LEADERBOARD"
  | "TAYLOR"
  | "ROEBBER"
  | "ABLATION_FI"
  | "CORR";

function formatFormalConfigName(rawKey: string): string {
  if (rawKey === "XGB+RF+LSTM+CNN" || rawKey === "Grand Ensemble") {
    return "Ensemble (XGB+RF+LSTM+CNN)";
  }
  return rawKey;
}

function formatOrderLabel(nModels: number): string {
  return nModels === 1 ? "Single" : `${nModels}-Model`;
}

function TimeSeriesForecastChart({
  chartData,
}: {
  chartData: NonNullable<HybridPredictionOutput["chartData"]>;
}) {
  const { title, unit, yMin, yMax, points } = chartData;
  const W = 720;
  const H = 225;
  const padL = 54;
  const padR = 24;
  const padT = 22;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const spanY = Math.max(1, yMax - yMin);
  const getX = (idx: number) =>
    padL + (idx / Math.max(1, points.length - 1)) * plotW;
  const getY = (val: number) => padT + plotH - ((val - yMin) / spanY) * plotH;

  const buildPolyline = (
    selector: (p: (typeof points)[0]) => number | null,
  ) => {
    const coords: string[] = [];
    points.forEach((p, idx) => {
      const v = selector(p);
      if (v !== null && !Number.isNaN(v)) {
        coords.push(`${getX(idx).toFixed(1)},${getY(v).toFixed(1)}`);
      }
    });
    return coords.join(" ");
  };

  const obsLine = buildPolyline((p) => p.observed);
  const xgbLine = buildPolyline((p) => p.xgbPred);
  const rfLine = buildPolyline((p) => p.rfPred);
  const lstmLine = buildPolyline((p) => p.lstmPred);
  const cnnLine = buildPolyline((p) => p.cnnPred);
  const ensLine = buildPolyline((p) => p.ensemblePred);

  const lastIdx = points.length - 1;
  const lastPt = points[lastIdx];
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) =>
    Math.round(yMin + t * spanY),
  );

  return (
    <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
          <LineChart size={16} className="text-[#b84a39]" />
          <span>{title}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold">
          <span className="inline-flex items-center gap-1.5 text-amber-600">
            <span className="w-3 h-0.5 bg-amber-500 inline-block" /> Observed
          </span>
          {lastPt?.xgbPred !== null && (
            <span className="inline-flex items-center gap-1.5 text-blue-600">
              <span className="w-3 h-0.5 bg-blue-600 inline-block" /> XGB
            </span>
          )}
          {lastPt?.rfPred !== null && (
            <span className="inline-flex items-center gap-1.5 text-violet-600">
              <span className="w-3 h-0.5 bg-violet-600 inline-block" /> RF
            </span>
          )}
          {lastPt?.lstmPred !== null && (
            <span className="inline-flex items-center gap-1.5 text-rose-600">
              <span className="w-3 h-0.5 bg-rose-600 inline-block" /> LSTM
            </span>
          )}
          {lastPt?.cnnPred !== null && (
            <span className="inline-flex items-center gap-1.5 text-teal-600">
              <span className="w-3 h-0.5 bg-teal-600 inline-block" /> 1D-CNN
            </span>
          )}
          {lastPt?.ensemblePred !== null && (
            <span className="inline-flex items-center gap-1.5 text-emerald-700">
              <span className="w-3 h-1 bg-emerald-600 inline-block" /> Ensemble
            </span>
          )}
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto min-w-[540px] select-none"
        >
          <rect
            x={getX(lastIdx - 1)}
            y={padT}
            width={getX(lastIdx) - getX(lastIdx - 1)}
            height={plotH}
            fill="#fef3c7"
            opacity={0.45}
          />
          {yTicks.map((tick) => {
            const y = getY(tick);
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={W - padR}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="#64748b"
                  fontFamily="monospace"
                >
                  {tick}
                </text>
              </g>
            );
          })}
          {points.map((p, idx) => {
            if (idx % 2 !== 0 && idx !== lastIdx) return null;
            return (
              <text
                key={`${p.timeLabel}-${idx}`}
                x={getX(idx)}
                y={H - 10}
                textAnchor="middle"
                fontSize="10"
                fontWeight={idx === lastIdx ? "bold" : "normal"}
                fill={idx === lastIdx ? "#b84a39" : "#64748b"}
                fontFamily="monospace"
              >
                {p.timeLabel}
              </text>
            );
          })}
          {obsLine && (
            <polyline
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2.4"
              points={obsLine}
            />
          )}
          {points.map(
            (p, idx) =>
              p.observed !== null && (
                <circle
                  key={`obs-${idx}`}
                  cx={getX(idx)}
                  cy={getY(p.observed)}
                  r="3"
                  fill="#f59e0b"
                />
              ),
          )}
          {xgbLine && (
            <polyline
              fill="none"
              stroke="#2563eb"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              points={xgbLine}
            />
          )}
          {lastPt?.xgbPred !== null && (
            <circle
              cx={getX(lastIdx)}
              cy={getY(lastPt.xgbPred)}
              r="4"
              fill="#2563eb"
            />
          )}
          {rfLine && (
            <polyline
              fill="none"
              stroke="#7c3aed"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              points={rfLine}
            />
          )}
          {lastPt?.rfPred !== null && (
            <circle
              cx={getX(lastIdx)}
              cy={getY(lastPt.rfPred)}
              r="4"
              fill="#7c3aed"
            />
          )}
          {lstmLine && (
            <polyline
              fill="none"
              stroke="#e11d48"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              points={lstmLine}
            />
          )}
          {lastPt?.lstmPred !== null && (
            <circle
              cx={getX(lastIdx)}
              cy={getY(lastPt.lstmPred)}
              r="4"
              fill="#e11d48"
            />
          )}
          {cnnLine && (
            <polyline
              fill="none"
              stroke="#0d9488"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              points={cnnLine}
            />
          )}
          {lastPt?.cnnPred !== null && (
            <circle
              cx={getX(lastIdx)}
              cy={getY(lastPt.cnnPred)}
              r="4"
              fill="#0d9488"
            />
          )}
          {ensLine && (
            <polyline
              fill="none"
              stroke="#059669"
              strokeWidth="2.8"
              points={ensLine}
            />
          )}
          {lastPt?.ensemblePred !== null && (
            <g>
              <circle
                cx={getX(lastIdx)}
                cy={getY(lastPt.ensemblePred)}
                r="5.5"
                fill="#059669"
              />
              <text
                x={getX(lastIdx) - 6}
                y={getY(lastPt.ensemblePred) - 9}
                textAnchor="end"
                fontSize="10"
                fontWeight="bold"
                fill="#065f46"
              >
                {lastPt.ensemblePred} {unit}
              </text>
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}

interface MlModulesWorkspaceProps {
  selectedIcao: string;
  dbStatus: "CHECKING" | "CONNECTED" | "ERROR";
  onAutoSelectIcao?: (icao: string) => void;
}

export default function MlModulesWorkspace({
  selectedIcao,
  dbStatus,
  onAutoSelectIcao,
}: MlModulesWorkspaceProps) {
  const [selectedModel, setSelectedModel] =
    useState<MlModelKey>("VISIBILITY_NOWCAST");

  const [selectedEngines, setSelectedEngines] = useState<EngineKey[]>([
    "XGBOOST",
    "RF",
    "LSTM",
    "CNN",
  ]);

  const [tableViewMode, setTableViewMode] = useState<"SUMMARY" | "ABLATION_15">(
    "SUMMARY",
  );
  const [activeGalleryTab, setActiveGalleryTab] =
    useState<GalleryTabKey>("MODULE_MAIN");

  const activeModelMeta =
    ML_MODELS.find((m) => m.key === selectedModel) || ML_MODELS[0];
  const ActiveModelIcon = activeModelMeta.icon;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [modelUrls, setModelUrls] = useState<Record<EngineKey, string | null>>({
    XGBOOST: null,
    RF: null,
    LSTM: null,
    CNN: null,
  });

  // URL 11 Gambar Evaluasi Ilmiah & 2 CSV Publikasi dari Google Colab
  const [visChartUrl, setVisChartUrl] = useState<string | null>(null);
  const [scatterChartUrl, setScatterChartUrl] = useState<string | null>(null);
  const [lossVisChartUrl, setLossVisChartUrl] = useState<string | null>(null);
  const [lossTempChartUrl, setLossTempChartUrl] = useState<string | null>(null);
  const [tempChartUrl, setTempChartUrl] = useState<string | null>(null);
  const [qnhChartUrl, setQnhChartUrl] = useState<string | null>(null);
  const [tscbChartUrl, setTscbChartUrl] = useState<string | null>(null);
  const [corrChartUrl, setCorrChartUrl] = useState<string | null>(null);
  const [taylorChartUrl, setTaylorChartUrl] = useState<string | null>(null);
  const [roebberChartUrl, setRoebberChartUrl] = useState<string | null>(null);
  const [leaderboardChartUrl, setLeaderboardChartUrl] = useState<string | null>(
    null,
  );
  const [ablationFiChartUrl, setAblationFiChartUrl] = useState<string | null>(
    null,
  );
  const [verificationCsvUrl, setVerificationCsvUrl] = useState<string | null>(
    null,
  );
  const [actualPredCsvUrl, setActualPredCsvUrl] = useState<string | null>(null);

  const [stationMetrics, setStationMetrics] =
    useState<StationScientificMetrics | null>(null);
  const [isCheckingModel, setIsCheckingModel] = useState(false);
  const [isUploadingModel, setIsUploadingModel] = useState(false);
  const [modelUploadFeedback, setModelUploadFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [isPredicting, setIsPredicting] = useState(false);
  const [predictionError, setPredictionError] = useState<string | null>(null);
  const [result, setResult] = useState<HybridPredictionOutput | null>(null);

  const toggleEngineChip = (eng: EngineKey) => {
    setSelectedEngines((prev) => {
      if (prev.includes(eng)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== eng);
      }
      const order: EngineKey[] = ["XGBOOST", "RF", "LSTM", "CNN"];
      return order.filter((k) => prev.includes(k) || k === eng);
    });
  };

  const applyConfigurationString = (cfgStr: string) => {
    setSelectedEngines(parseCombinationString(cfgStr));
  };

  const getConfigurationBadge = () => {
    const n = selectedEngines.length;
    if (n === 1) return `Single Model (${selectedEngines[0]})`;
    if (n === 4) return "4-Model Ensemble (XGB + RF + LSTM + CNN)";
    return `${n}-Model Ensemble (${selectedEngines.join(" + ")})`;
  };

  const checkCloudAssets = useCallback(async () => {
    if (!supabase || selectedIcao === "ALL") {
      setModelUrls({ XGBOOST: null, RF: null, LSTM: null, CNN: null });
      setVisChartUrl(null);
      setScatterChartUrl(null);
      setLossVisChartUrl(null);
      setLossTempChartUrl(null);
      setTempChartUrl(null);
      setQnhChartUrl(null);
      setTscbChartUrl(null);
      setCorrChartUrl(null);
      setTaylorChartUrl(null);
      setRoebberChartUrl(null);
      setLeaderboardChartUrl(null);
      setAblationFiChartUrl(null);
      setVerificationCsvUrl(null);
      setActualPredCsvUrl(null);
      setStationMetrics(null);
      return;
    }

    setIsCheckingModel(true);
    const pfx = selectedIcao.toLowerCase();
    const ts = Date.now();

    const resolvePublicUrl = async (candidates: string[]) => {
      for (const fileName of candidates) {
        const { data } = supabase!.storage
          .from("ml_models")
          .getPublicUrl(fileName);
        const urlWithTs = `${data.publicUrl}?t=${ts}`;
        try {
          const res = await fetch(urlWithTs, { method: "HEAD" });
          if (res.ok) return urlWithTs;
        } catch {
          // lanjut kandidat berikutnya
        }
      }
      return null;
    };

    try {
      const [
        uXgb,
        uRf,
        uLstm,
        uCnn,
        foundVisPng,
        foundScatterPng,
        foundLossVisPng,
        foundLossTempPng,
        foundTempPng,
        foundQnhPng,
        foundTscbPng,
        foundCorrPng,
        foundTaylorPng,
        foundRoebberPng,
        foundLeaderboardPng,
        foundAblationFiPng,
        foundVerCsvUrl,
        foundActPredCsvUrl,
        foundJsonUrl,
      ] = await Promise.all([
        resolvePublicUrl([
          `xgb_${activeModelMeta.filePrefix}_${pfx}.onnx`,
          `${activeModelMeta.filePrefix}_${pfx}.onnx`,
        ]),
        resolvePublicUrl([`rf_${activeModelMeta.filePrefix}_${pfx}.onnx`]),
        resolvePublicUrl([`lstm_${activeModelMeta.filePrefix}_${pfx}.onnx`]),
        resolvePublicUrl([`cnn_${activeModelMeta.filePrefix}_${pfx}.onnx`]),
        resolvePublicUrl([`eval_chart_${pfx}.png`]),
        resolvePublicUrl([`eval_scatter_${pfx}.png`]),
        resolvePublicUrl([`eval_loss_${pfx}.png`]),
        resolvePublicUrl([`eval_loss_temp_${pfx}.png`]),
        resolvePublicUrl([`eval_temp_${pfx}.png`]),
        resolvePublicUrl([`eval_qnh_${pfx}.png`]),
        resolvePublicUrl([`eval_tscb_${pfx}.png`]),
        resolvePublicUrl([`eval_corr_${pfx}.png`]),
        resolvePublicUrl([`eval_taylor_${pfx}.png`]),
        resolvePublicUrl([`eval_roebber_${pfx}.png`]),
        resolvePublicUrl([`eval_leaderboard_${pfx}.png`]),
        resolvePublicUrl([`eval_ablation_fi_${pfx}.png`]),
        resolvePublicUrl([
          `table_verification_15configs_${pfx}.csv`,
          `table_verification_15combos_${pfx}.csv`,
        ]),
        resolvePublicUrl([`table_actual_vs_predicted_${pfx}.csv`]),
        resolvePublicUrl([`metrics_${pfx}.json`]),
      ]);

      setModelUrls({
        XGBOOST: uXgb,
        RF: uRf,
        LSTM: uLstm,
        CNN: uCnn,
      });
      setVisChartUrl(foundVisPng);
      setScatterChartUrl(foundScatterPng);
      setLossVisChartUrl(foundLossVisPng);
      setLossTempChartUrl(foundLossTempPng);
      setTempChartUrl(foundTempPng);
      setQnhChartUrl(foundQnhPng);
      setTscbChartUrl(foundTscbPng);
      setCorrChartUrl(foundCorrPng);
      setTaylorChartUrl(foundTaylorPng);
      setRoebberChartUrl(foundRoebberPng);
      setLeaderboardChartUrl(foundLeaderboardPng);
      setAblationFiChartUrl(foundAblationFiPng);
      setVerificationCsvUrl(foundVerCsvUrl);
      setActualPredCsvUrl(foundActPredCsvUrl);

      if (foundJsonUrl) {
        const jRes = await fetch(foundJsonUrl);
        if (jRes.ok) {
          setStationMetrics((await jRes.json()) as StationScientificMetrics);
        } else {
          setStationMetrics(null);
        }
      } else {
        setStationMetrics(null);
      }
    } finally {
      setIsCheckingModel(false);
    }
  }, [selectedIcao, activeModelMeta]);

  useEffect(() => {
    checkCloudAssets();
    setResult(null);
    setPredictionError(null);
    setModelUploadFeedback(null);
  }, [checkCloudAssets]);

  const handleBatchUploadAssets = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0 || !supabase) return;
    e.target.value = "";

    const validFiles = files.filter((f) => {
      const n = f.name.toLowerCase();
      return (
        n.endsWith(".onnx") ||
        n.endsWith(".json") ||
        n.endsWith(".png") ||
        n.endsWith(".csv")
      );
    });

    if (validFiles.length === 0) {
      setModelUploadFeedback({
        type: "error",
        text: "Pilih file .onnx, metrics_<icao>.json, eval_*.png, atau table_*.csv dari hasil ekstraksi ZIP Google Colab.",
      });
      return;
    }

    setIsUploadingModel(true);
    setModelUploadFeedback(null);

    let uploadedCount = 0;
    let detectedIcao: string | null = null;

    try {
      for (const file of validFiles) {
        const lower = file.name.toLowerCase();
        const matchIcao = lower.match(/_([a-z]{4})\.(onnx|json|png|csv)$/);
        if (matchIcao) {
          detectedIcao = matchIcao[1].toUpperCase();
        }

        const contentType = lower.endsWith(".json")
          ? "application/json"
          : lower.endsWith(".png")
            ? "image/png"
            : lower.endsWith(".csv")
              ? "text/csv"
              : "application/octet-stream";

        const { error } = await supabase.storage
          .from("ml_models")
          .upload(lower, file, {
            upsert: true,
            contentType,
          });

        if (error) throw error;
        uploadedCount++;
      }

      clearOnnxSessionCache();

      setModelUploadFeedback({
        type: "success",
        text: `Berhasil mengunggah ${uploadedCount} artefak model (+1 jam), grafik evaluasi, dan tabel CSV ke Cloud Registry.`,
      });

      if (detectedIcao && selectedIcao !== detectedIcao && onAutoSelectIcao) {
        onAutoSelectIcao(detectedIcao);
      } else {
        await checkCloudAssets();
      }
    } catch (err: unknown) {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as { message: unknown }).message)
          : "Gagal mengunggah file ke Supabase Storage.";
      setModelUploadFeedback({
        type: "error",
        text: `Error Upload: ${msg}`,
      });
    } finally {
      setIsUploadingModel(false);
    }
  };

  const handleRunInference = async () => {
    if (!supabase) return;
    if (selectedIcao === "ALL") {
      setPredictionError(
        "Pilih kode stasiun ICAO spesifik terlebih dahulu pada pemilih stasiun di atas.",
      );
      return;
    }

    setIsPredicting(true);
    setPredictionError(null);
    setResult(null);

    try {
      const { data, error } = await supabase
        .from("metar_observations")
        .select(
          "icao_code, obs_time, raw_metar, wind_dir, is_vrb, wind_speed, wind_gust, visibility_m, temp_c, dewpoint_c, dewpoint_spread, qnh_hpa, weather_phenomena, has_ts, has_cb, lowest_ceiling_ft, flight_category",
        )
        .eq("icao_code", selectedIcao)
        .order("obs_time", { ascending: false })
        .limit(24);

      if (error) throw new Error(error.message);

      const recordsAsc = ((data || []) as HybridMetarRecord[]).reverse();
      const output = await runMultiEngineInference({
        moduleKey: selectedModel,
        filePrefix: activeModelMeta.filePrefix,
        icao: selectedIcao,
        activeEngines: selectedEngines,
        recordsAsc,
        modelUrls,
      });

      setResult(output);
    } catch (err: unknown) {
      setPredictionError(
        err instanceof Error
          ? err.message
          : "Gagal menjalankan inferensi model.",
      );
    } finally {
      setIsPredicting(false);
    }
  };

  const getBadgeColor = (variant: HybridPredictionOutput["badgeVariant"]) => {
    switch (variant) {
      case "fuchsia":
        return "bg-fuchsia-700 text-white";
      case "rose":
        return "bg-rose-600 text-white";
      case "amber":
        return "bg-amber-500 text-white";
      case "emerald":
        return "bg-emerald-600 text-white";
      default:
        return "bg-slate-800 text-amber-200";
    }
  };

  const pfx = selectedIcao === "ALL" ? "<icao>" : selectedIcao.toLowerCase();
  const activeModEval = stationMetrics?.modules?.[selectedModel];
  const hasAblation15 = Boolean(
    activeModEval?.ablation15Regression ||
    activeModEval?.ablation15Verification,
  );
  const regDecimals =
    selectedModel === "TEMPERATURE_NOWCAST" || selectedModel === "QNH_NOWCAST"
      ? 2
      : 1;

  // Pemetaan grafik utama kontekstual (+1 jam, 300 observasi uji terakhir)
  let moduleMainUrl = visChartUrl;
  let moduleMainLabel = "Time-Series Visibilitas (+1j)";
  let moduleMainTitle =
    "Perbandingan Terpisah Single Model, 2-Model, 3-Model, dan 4-Model Ensemble terhadap Observasi Jarak Pandang (+1 Jam, 300 Data Uji Terakhir)";

  if (selectedModel === "TS_CB_PREDICTION") {
    moduleMainUrl = tscbChartUrl || roebberChartUrl;
    moduleMainLabel = "Evaluasi TS/CB (+1j, ROC & PR)";
    moduleMainTitle =
      "Timeline Probabilitas TS/CB (+1 Jam, 300 Data Uji Terakhir), Confusion Matrix, Kurva ROC, dan Kurva Precision–Recall";
  } else if (selectedModel === "TEMPERATURE_NOWCAST") {
    moduleMainUrl = tempChartUrl || taylorChartUrl;
    moduleMainLabel = "Time-Series Suhu Udara (+1j)";
    moduleMainTitle =
      "Perbandingan Terpisah Konfigurasi Model (Single s/d 4-Model Ensemble) terhadap Observasi Suhu Udara Permukaan (+1 Jam, 300 Data Uji Terakhir)";
  } else if (selectedModel === "QNH_NOWCAST") {
    moduleMainUrl = qnhChartUrl || taylorChartUrl;
    moduleMainLabel = "Time-Series Tekanan QNH (+1j)";
    moduleMainTitle =
      "Perbandingan Terpisah Konfigurasi Model (Single s/d 4-Model Ensemble) terhadap Observasi Tekanan QNH (+1 Jam, 300 Data Uji Terakhir)";
  } else if (
    selectedModel === "RAIN_PREDICTION" ||
    selectedModel === "WIND_SHEAR_BILSTM" ||
    selectedModel === "FLIGHT_CATEGORY_TFT"
  ) {
    moduleMainUrl = roebberChartUrl || tscbChartUrl;
    moduleMainLabel = "Roebber Verification Diagram";
    moduleMainTitle =
      "Diagram Verifikasi Kategorikal Roebber (+1 Jam: POD, Success Ratio, CSI, dan Frequency Bias)";
  } else if (selectedModel === "WEATHER_PERSISTENCE") {
    moduleMainUrl = taylorChartUrl || visChartUrl;
    moduleMainLabel = "Taylor Diagram (4 Variabel)";
    moduleMainTitle =
      "Evaluasi Taylor Diagram (+1 Jam) untuk Jarak Pandang, Suhu Udara, Tekanan QNH, dan Durasi Pemulihan Cuaca";
  }

  const availableGalleryTabs: {
    key: GalleryTabKey;
    label: string;
    title: string;
    url: string;
  }[] = [
    ...(moduleMainUrl
      ? [
          {
            key: "MODULE_MAIN" as const,
            label: moduleMainLabel,
            title: moduleMainTitle,
            url: moduleMainUrl,
          },
        ]
      : []),
    ...(scatterChartUrl
      ? [
          {
            key: "SCATTER_RES" as const,
            label: "Scatter & Residual",
            title:
              "Validasi Scatter 1:1 (+1 Jam, Linear Fit) dan Distribusi Residual Error Konfigurasi Model",
            url: scatterChartUrl,
          },
        ]
      : []),
    ...(lossVisChartUrl
      ? [
          {
            key: "LOSS_VIS" as const,
            label: "Loss Visibilitas",
            title:
              "Diagnostik Konvergensi Deep Learning — Jarak Pandang (+1 Jam: Training & Validation MAE, MSE, dan RMSE per Epoch — LSTM & 1D-CNN)",
            url: lossVisChartUrl,
          },
        ]
      : []),
    ...(lossTempChartUrl
      ? [
          {
            key: "LOSS_TEMP" as const,
            label: "Loss Suhu Udara",
            title:
              "Diagnostik Konvergensi Deep Learning — Suhu Udara Permukaan (+1 Jam: Training & Validation MAE, MSE, dan RMSE per Epoch — LSTM & 1D-CNN)",
            url: lossTempChartUrl,
          },
        ]
      : []),
    ...(taylorChartUrl && moduleMainUrl !== taylorChartUrl
      ? [
          {
            key: "TAYLOR" as const,
            label: "Taylor Diagram",
            title:
              "Evaluasi Taylor Diagram 2×2 pada Variabel Meteorologi Kontinu (+1 Jam, 15 Konfigurasi Model)",
            url: taylorChartUrl,
          },
        ]
      : []),
    ...(roebberChartUrl && moduleMainUrl !== roebberChartUrl
      ? [
          {
            key: "ROEBBER" as const,
            label: "Roebber Diagram",
            title:
              "Diagram Verifikasi Kategorikal Roebber 2×2 (+1 Jam: Fog [FG & < 1.000 m], TS/CB, Hujan, dan Wind Gust/Shift)",
            url: roebberChartUrl,
          },
        ]
      : []),
    ...(leaderboardChartUrl
      ? [
          {
            key: "LEADERBOARD" as const,
            label: "Matriks Verifikasi (15 Model)",
            title:
              "Matriks Evaluasi Multi-Variabel (+1 Jam) pada 15 Konfigurasi Model (30% Out-of-Sample Test Set)",
            url: leaderboardChartUrl,
          },
        ]
      : []),
    ...(ablationFiChartUrl
      ? [
          {
            key: "ABLATION_FI" as const,
            label: "Sensitivitas Orde & Prediktor",
            title:
              "Analisis Sensitivitas Orde Ensemble (+1 Jam: Single s/d 4-Model) dan Atribusi Prediktor Fisik",
            url: ablationFiChartUrl,
          },
        ]
      : []),
    ...(corrChartUrl
      ? [
          {
            key: "CORR" as const,
            label: "Matriks Korelasi",
            title: "Matriks Korelasi Pearson Antar-Prediktor Meteorologi",
            url: corrChartUrl,
          },
        ]
      : []),
  ];

  const currentGalleryItem =
    availableGalleryTabs.find((t) => t.key === activeGalleryTab) ||
    availableGalleryTabs[0] ||
    null;

  const sortedAblationReg = activeModEval?.ablation15Regression
    ? Object.entries(activeModEval.ablation15Regression).sort(
        ([, a], [, b]) => a.rmse - b.rmse || b.r2 - a.r2,
      )
    : [];

  const sortedAblationVer = activeModEval?.ablation15Verification
    ? Object.entries(activeModEval.ablation15Verification).sort(
        ([, a], [, b]) =>
          b.csi - a.csi || b.tss - a.tss || (b.roc_auc ?? 0) - (a.roc_auc ?? 0),
      )
    : [];

  const summaryVerModelNames = [
    "XGBoost",
    "Random Forest",
    "PyTorch LSTM",
    "1D-CNN",
    "Ensemble",
    "Grand Ensemble",
  ];

  return (
    <div className="space-y-6">
      {/* 1. GRID 8 MODUL SUPERVISED ML / DL (+1 JAM) */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <BrainCircuit size={20} className="text-[#b84a39]" />
            <h3 className="text-sm md:text-base font-extrabold text-slate-800">
              Pilih Modul Prediksi Machine Learning / Deep Learning (Horizon +1
              Jam)
            </h3>
          </div>
          <span className="text-xs font-bold text-slate-600 bg-white/80 px-3 py-1 rounded-full border border-slate-200">
            Stasiun Aktif:{" "}
            <span className="text-[#b84a39]">
              {selectedIcao === "ALL" ? "Semua Stasiun" : selectedIcao}
            </span>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {ML_MODELS.map((model) => {
            const Icon = model.icon;
            const isSelected = selectedModel === model.key;
            const modOpt =
              stationMetrics?.modules?.[model.key]?.bestCombination;
            return (
              <button
                key={model.key}
                onClick={() => setSelectedModel(model.key)}
                className={`text-left p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between ${
                  isSelected
                    ? "bg-slate-800 text-white border-slate-900 shadow-lg ring-2 ring-[#b84a39]"
                    : "bg-white/90 hover:bg-white text-slate-800 border-slate-200/90 shadow-sm"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div
                      className={`p-2 rounded-lg ${
                        isSelected
                          ? "bg-[#b84a39] text-white"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      <Icon size={16} />
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        isSelected
                          ? "bg-white/15 text-amber-200"
                          : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {modOpt
                        ? `Optimal: ${modOpt === "XGB+RF+LSTM+CNN" ? "Ensemble (4M)" : modOpt}`
                        : "4-Engine ONNX"}
                    </span>
                  </div>
                  <h4 className="font-extrabold text-xs md:text-sm leading-snug">
                    {model.title}
                  </h4>
                </div>
                <p
                  className={`text-[11px] font-mono mt-2.5 ${
                    isSelected ? "text-slate-300" : "text-slate-500"
                  }`}
                >
                  {model.algo}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. WORKSPACE KONFIGURASI & INFERENSI MODEL AKTIF */}
      <section className="bg-white/95 border border-slate-200 rounded-2xl p-5 md:p-6 shadow-sm space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-start gap-3">
            <div className="p-3 rounded-xl bg-[#b84a39]/10 text-[#b84a39]">
              <ActiveModelIcon size={22} />
            </div>
            <div>
              <h4 className="text-base md:text-lg font-extrabold text-slate-800">
                {activeModelMeta.title}
              </h4>
              <p className="text-xs text-slate-600 mt-1">
                {activeModelMeta.desc}
              </p>
            </div>
          </div>

          <a
            href={COLAB_TRAINING_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 font-bold text-xs transition-colors shrink-0"
          >
            <ExternalLink size={14} />
            Notebook Pelatihan Colab
          </a>
        </div>

        {/* PEMILIH KONFIGURASI ARSITEKTUR MODEL (15 KONFIGURASI) */}
        <div className="p-4 rounded-xl bg-slate-100/80 border border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-700">
              <Cpu size={16} className="text-[#b84a39]" />
              <span>
                Konfigurasi Arsitektur Model (Single Model, 2-Model, 3-Model,
                atau 4-Model Ensemble):
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeModEval?.bestCombination && (
                <button
                  type="button"
                  onClick={() =>
                    applyConfigurationString(activeModEval.bestCombination!)
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-colors cursor-pointer"
                  title="Terapkan konfigurasi model dengan metrik evaluasi +1 jam terbaik pada stasiun ini"
                >
                  <Sparkles size={12} />
                  Gunakan Model Optimal:{" "}
                  {activeModEval.bestCombination === "XGB+RF+LSTM+CNN"
                    ? "Ensemble (4M)"
                    : activeModEval.bestCombination}
                </button>
              )}
              <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-slate-800 text-amber-200">
                {getConfigurationBadge()}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {ENGINE_CHIPS.map((chip) => {
              const isOn = selectedEngines.includes(chip.key);
              return (
                <button
                  key={chip.key}
                  onClick={() => toggleEngineChip(chip.key)}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs font-extrabold transition-all cursor-pointer ${
                    isOn
                      ? `${chip.activeBg} shadow-sm`
                      : "bg-white hover:bg-slate-50 text-slate-600 border-slate-300"
                  }`}
                >
                  <div className="text-left">
                    <div>{chip.label}</div>
                    <div
                      className={`text-[10px] font-mono ${
                        isOn ? "text-white/80" : "text-slate-400"
                      }`}
                    >
                      {chip.tag}
                    </div>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-md flex items-center justify-center border ${
                      isOn
                        ? "bg-white/20 border-white/40 text-white"
                        : "border-slate-300 bg-slate-100 text-transparent"
                    }`}
                  >
                    <Check size={13} strokeWidth={3} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* PANEL CLOUD REGISTRY & BATCH UPLOAD */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <FileCode2 size={16} className="text-[#b84a39]" />
                <span className="text-xs font-extrabold text-slate-800">
                  Cloud Model Registry ({selectedIcao})
                </span>
              </div>

              {selectedIcao !== "ALL" && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {ENGINE_CHIPS.map((chip) => {
                    const urlReady = Boolean(modelUrls[chip.key]);
                    return (
                      <span
                        key={chip.key}
                        className={`px-2.5 py-0.5 rounded-full font-bold ${
                          isCheckingModel
                            ? "bg-slate-200 text-slate-600"
                            : urlReady
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {isCheckingModel ? "…" : urlReady ? "●" : "○"}{" "}
                        {chip.prefix}_{activeModelMeta.filePrefix}_{pfx}.onnx
                      </span>
                    );
                  })}
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-bold ${
                      stationMetrics
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {stationMetrics ? "●" : "○"} metrics_{pfx}.json
                  </span>
                </div>
              )}

              <p className="text-[11px] text-slate-500">
                Unggah seluruh isi folder hasil ekstraksi ZIP Google Colab (32
                file <code className="font-mono">.onnx</code>,{" "}
                <code className="font-mono">metrics_{pfx}.json</code>, 11 gambar{" "}
                <code className="font-mono">eval_*.png</code>, serta tabel{" "}
                <code className="font-mono">table_*.csv</code>) melalui Batch
                Upload.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".onnx,.json,.png,.csv"
                multiple
                onChange={handleBatchUploadAssets}
                className="hidden"
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploadingModel || dbStatus !== "CONNECTED"}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 font-bold text-xs shadow-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                <UploadCloud size={15} className="text-[#b84a39]" />
                {isUploadingModel
                  ? "Mengunggah..."
                  : "Batch Upload (.onnx / .json / .png / .csv)"}
              </button>

              <button
                onClick={handleRunInference}
                disabled={isPredicting || dbStatus !== "CONNECTED"}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-slate-900 hover:bg-[#b84a39] disabled:opacity-50 text-white font-bold text-xs shadow-sm transition-all cursor-pointer"
              >
                <Play size={15} />
                {isPredicting
                  ? "Menghitung..."
                  : `Jalankan Inferensi (${selectedEngines.length} Model)`}
              </button>
            </div>
          </div>

          {modelUploadFeedback && (
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold ${
                modelUploadFeedback.type === "success"
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  : "bg-rose-50 text-rose-800 border border-rose-200"
              }`}
            >
              {modelUploadFeedback.type === "success" ? (
                <CheckCircle2 size={14} className="shrink-0" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" />
              )}
              <span>{modelUploadFeedback.text}</span>
            </div>
          )}
        </div>

        {/* PESAN ERROR */}
        {predictionError && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle size={16} className="shrink-0" />
            <span>{predictionError}</span>
          </div>
        )}

        {/* PANEL HASIL INFERENSI REAL-TIME (+1 JAM) */}
        {result && (
          <div className="p-5 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <div className="flex items-center gap-2">
                  <Activity size={18} className="text-[#b84a39]" />
                  <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                    Luaran Prediksi (+1 Jam) • {result.icao} •{" "}
                    {result.combinationLabel}
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-600 mt-1.5 bg-slate-100 px-2.5 py-1 rounded-lg inline-block">
                  Observasi Acuan: {result.latestRawMetar}
                </p>
              </div>

              <div className="flex items-center gap-3">
                <div className="text-right">
                  <div className="text-2xl md:text-3xl font-black text-slate-900">
                    {result.primaryMetricValue}
                  </div>
                  <div className="text-[11px] font-bold text-slate-500">
                    {result.primaryMetricLabel}
                  </div>
                </div>
                <span
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold ${getBadgeColor(
                    result.badgeVariant,
                  )}`}
                >
                  {result.badgeText}
                </span>
              </div>
            </div>

            <p className="text-xs md:text-sm font-medium text-slate-700 leading-relaxed">
              {result.summary}
            </p>

            {/* RINCIAN PREDIKSI PER ARSITEKTUR MODEL */}
            {result.engineBreakdown.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 p-3 rounded-xl bg-slate-800 text-white">
                {result.engineBreakdown.map((item) => (
                  <div
                    key={item.engine}
                    className="text-center px-2 py-1.5 rounded-lg bg-slate-900/60 border border-slate-700"
                  >
                    <div className="text-[10px] font-bold text-slate-400">
                      {item.label}
                    </div>
                    <div className="text-sm font-extrabold text-amber-200 mt-0.5">
                      {item.valueDisplay}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* GRAFIK TIME-SERIES INTERAKTIF */}
            {result.chartData && (
              <TimeSeriesForecastChart chartData={result.chartData} />
            )}

            {/* PROBABILITAS PER KELAS KATEGORI PENERBANGAN */}
            {result.classProbabilities && (
              <div className="grid grid-cols-4 gap-2">
                {(["VFR", "MVFR", "IFR", "LIFR"] as const).map((cat) => (
                  <div
                    key={cat}
                    className="p-2.5 rounded-xl bg-white border border-slate-200 text-center"
                  >
                    <div className="text-[10px] font-extrabold text-slate-500">
                      {cat}
                    </div>
                    <div className="text-sm font-black text-slate-800 mt-0.5">
                      {result.classProbabilities![cat]}%
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* INDIKATOR PARAMETER METEOROLOGI TERKINI */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1">
              {result.indicators.map((ind) => (
                <div
                  key={ind.label}
                  className="p-2.5 rounded-xl bg-white border border-slate-200"
                >
                  <div className="text-[10px] font-bold text-slate-400">
                    {ind.label}
                  </div>
                  <div className="text-xs md:text-sm font-extrabold text-slate-800 mt-0.5">
                    {ind.value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PANEL EVALUASI KUANTITATIF & GALERI VISUALISASI ILMIAH */}
        {stationMetrics && activeModEval && (
          <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2 text-xs md:text-sm font-extrabold text-slate-800">
                <Table2 size={17} className="text-[#b84a39]" />
                <span>
                  Evaluasi Model ({stationMetrics.forecastHorizon || "+1h"})
                  &amp; Studi Ablasi 15 Konfigurasi — {stationMetrics.icao}{" "}
                  (Data Latih 70%: {stationMetrics.trainSamples} | Data Uji 30%:{" "}
                  {stationMetrics.testSamples})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {hasAblation15 && (
                  <div className="inline-flex p-0.5 rounded-lg bg-slate-200/80 border border-slate-300">
                    <button
                      type="button"
                      onClick={() => setTableViewMode("SUMMARY")}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                        tableViewMode === "SUMMARY"
                          ? "bg-white text-slate-900 shadow-sm"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Ringkasan (5 Model)
                    </button>
                    <button
                      type="button"
                      onClick={() => setTableViewMode("ABLATION_15")}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                        tableViewMode === "ABLATION_15"
                          ? "bg-[#b84a39] text-white shadow-sm"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Tabel Lengkap (15 Konfigurasi)
                    </button>
                  </div>
                )}

                {verificationCsvUrl && (
                  <a
                    href={verificationCsvUrl}
                    download={`table_verification_15configs_${pfx}.csv`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold transition-colors"
                  >
                    <Download size={13} />
                    CSV Verifikasi (15 Model)
                  </a>
                )}

                {actualPredCsvUrl && (
                  <a
                    href={actualPredCsvUrl}
                    download={`table_actual_vs_predicted_${pfx}.csv`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold transition-colors"
                  >
                    <Download size={13} />
                    CSV Aktual vs Prediksi (+1j)
                  </a>
                )}
              </div>
            </div>

            {/* MODE A: RINGKASAN 5 KONFIGURASI UTAMA */}
            {tableViewMode === "SUMMARY" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {activeModEval.regression && (
                  <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
                    <div className="text-xs font-extrabold text-slate-800">
                      Metrik Evaluasi Regresi (+1 Jam, Data Uji 30%)
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-bold">
                            <th className="py-2 pr-2">Konfigurasi Model</th>
                            <th className="py-2 px-2 text-right">R²</th>
                            <th className="py-2 px-2 text-right">MAE</th>
                            <th className="py-2 pl-2 text-right">RMSE</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {Object.entries(activeModEval.regression).map(
                            ([mName, vals]) => (
                              <tr key={mName} className="text-slate-800">
                                <td className="py-2 pr-2 font-sans font-bold">
                                  {mName === "Grand Ensemble"
                                    ? "Ensemble"
                                    : mName}
                                </td>
                                <td className="py-2 px-2 text-right font-bold text-emerald-700">
                                  {vals.r2.toFixed(3)}
                                </td>
                                <td className="py-2 px-2 text-right">
                                  {vals.mae.toFixed(regDecimals)}
                                </td>
                                <td className="py-2 pl-2 text-right">
                                  {vals.rmse.toFixed(regDecimals)}
                                </td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {activeModEval.verification && (
                  <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
                    <div className="text-xs font-extrabold text-slate-800">
                      Metrik Verifikasi Kategorikal (
                      {activeModEval.verification.eventLabel})
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-bold">
                            <th className="py-2 pr-2">Konfigurasi Model</th>
                            <th className="py-2 px-2 text-right">POD</th>
                            <th className="py-2 px-2 text-right">FAR</th>
                            <th className="py-2 px-2 text-right">CSI</th>
                            <th className="py-2 pl-2 text-right">TSS</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {summaryVerModelNames.map((mName) => {
                            if (
                              mName === "Grand Ensemble" &&
                              activeModEval.verification!["Ensemble"]
                            ) {
                              return null;
                            }
                            const row = activeModEval.verification![mName];
                            if (!row || typeof row === "string") return null;
                            return (
                              <tr key={mName} className="text-slate-800">
                                <td className="py-2 pr-2 font-sans font-bold">
                                  {mName === "Grand Ensemble"
                                    ? "Ensemble"
                                    : mName}
                                </td>
                                <td className="py-2 px-2 text-right">
                                  {row.pod.toFixed(1)}%
                                </td>
                                <td className="py-2 px-2 text-right">
                                  {row.far.toFixed(1)}%
                                </td>
                                <td className="py-2 px-2 text-right font-bold text-blue-700">
                                  {row.csi.toFixed(1)}%
                                </td>
                                <td className="py-2 pl-2 text-right font-bold text-emerald-700">
                                  {row.tss.toFixed(1)}%
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* MODE B: TABEL STUDI ABLASI LENGKAP 15 KONFIGURASI MODEL */}
            {tableViewMode === "ABLATION_15" && (
              <div className="space-y-4">
                {sortedAblationReg.length > 0 && (
                  <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-slate-800">
                        Evaluasi Regresi (+1 Jam) pada 15 Konfigurasi Model
                        (Diurutkan Berdasarkan RMSE Terendah)
                      </span>
                      <span className="text-[11px] text-slate-500">
                        *Klik baris mana pun untuk menerapkan konfigurasi model
                        tersebut pada panel inferensi.
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-bold">
                            <th className="py-2 pr-2">Peringkat</th>
                            <th className="py-2 px-2">Konfigurasi Model</th>
                            <th className="py-2 px-2 text-center">Orde</th>
                            <th className="py-2 px-2 text-right">R²</th>
                            <th className="py-2 px-2 text-right">Corr (r)</th>
                            <th className="py-2 px-2 text-right">MAE</th>
                            <th className="py-2 px-2 text-right">RMSE</th>
                            <th className="py-2 pl-2 text-right">MBE</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {sortedAblationReg.map(([cfgKey, vals], idx) => {
                            const nOrd =
                              vals.nModels ?? cfgKey.split("+").length;
                            return (
                              <tr
                                key={cfgKey}
                                onClick={() => applyConfigurationString(cfgKey)}
                                className={`cursor-pointer transition-colors hover:bg-amber-50/70 ${
                                  idx === 0
                                    ? "bg-emerald-50/70 font-bold text-emerald-950"
                                    : "text-slate-800"
                                }`}
                              >
                                <td className="py-1.5 pr-2">{idx + 1}</td>
                                <td className="py-1.5 px-2 font-sans font-bold">
                                  {formatFormalConfigName(cfgKey)}
                                  {idx === 0 && (
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px]">
                                      OPTIMAL
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 px-2 text-center">
                                  {formatOrderLabel(nOrd)}
                                </td>
                                <td className="py-1.5 px-2 text-right text-emerald-700 font-bold">
                                  {vals.r2.toFixed(3)}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.corr !== undefined
                                    ? vals.corr.toFixed(3)
                                    : "-"}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.mae.toFixed(regDecimals)}
                                </td>
                                <td className="py-1.5 px-2 text-right font-bold">
                                  {vals.rmse.toFixed(regDecimals)}
                                </td>
                                <td className="py-1.5 pl-2 text-right">
                                  {vals.mbe !== undefined
                                    ? vals.mbe.toFixed(regDecimals)
                                    : "-"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {sortedAblationVer.length > 0 && (
                  <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-slate-800">
                        Evaluasi Verifikasi Kategorikal (+1 Jam) pada 15
                        Konfigurasi Model —{" "}
                        {activeModEval.verification?.eventLabel || "Fenomena"}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        *Klik baris mana pun untuk menerapkan konfigurasi model
                        tersebut.
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-bold">
                            <th className="py-2 pr-2">Peringkat</th>
                            <th className="py-2 px-2">Konfigurasi Model</th>
                            <th className="py-2 px-2 text-center">Orde</th>
                            <th className="py-2 px-2 text-right">POD%</th>
                            <th className="py-2 px-2 text-right">FAR%</th>
                            <th className="py-2 px-2 text-right">POFD%</th>
                            <th className="py-2 px-2 text-right">CSI%</th>
                            <th className="py-2 px-2 text-right">TSS%</th>
                            <th className="py-2 px-2 text-right">HSS%</th>
                            <th className="py-2 px-2 text-right">Bias</th>
                            <th className="py-2 pl-2 text-right">AUC</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {sortedAblationVer.map(([cfgKey, vals], idx) => {
                            const nOrd =
                              vals.nModels ?? cfgKey.split("+").length;
                            return (
                              <tr
                                key={cfgKey}
                                onClick={() => applyConfigurationString(cfgKey)}
                                className={`cursor-pointer transition-colors hover:bg-amber-50/70 ${
                                  idx === 0
                                    ? "bg-emerald-50/70 font-bold text-emerald-950"
                                    : "text-slate-800"
                                }`}
                              >
                                <td className="py-1.5 pr-2">{idx + 1}</td>
                                <td className="py-1.5 px-2 font-sans font-bold">
                                  {formatFormalConfigName(cfgKey)}
                                  {idx === 0 && (
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px]">
                                      OPTIMAL
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 px-2 text-center">
                                  {formatOrderLabel(nOrd)}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.pod.toFixed(1)}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.far.toFixed(1)}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.pofd !== undefined
                                    ? vals.pofd.toFixed(1)
                                    : "-"}
                                </td>
                                <td className="py-1.5 px-2 text-right font-bold text-blue-700">
                                  {vals.csi.toFixed(1)}
                                </td>
                                <td className="py-1.5 px-2 text-right font-bold text-emerald-700">
                                  {vals.tss.toFixed(1)}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.hss !== undefined
                                    ? vals.hss.toFixed(1)
                                    : "-"}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {vals.bias !== undefined
                                    ? vals.bias.toFixed(2)
                                    : "-"}
                                </td>
                                <td className="py-1.5 pl-2 text-right">
                                  {vals.roc_auc !== undefined
                                    ? vals.roc_auc.toFixed(3)
                                    : "-"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TOP-8 PREDIKTOR FISIK DOMINAN */}
            {activeModEval.featureImportance && (
              <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
                  <BarChart3 size={16} className="text-[#b84a39]" />
                  <span>
                    8 Prediktor Meteorologi Dominan (+1 Jam Feature Attribution
                    — {stationMetrics.icao})
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {activeModEval.featureImportance.map((feat) => (
                    <div
                      key={feat.name}
                      className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono font-bold text-slate-700 truncate">
                          {feat.name}
                        </span>
                        <span className="font-mono font-extrabold text-[#b84a39]">
                          {feat.importance.toFixed(3)}
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#b84a39] rounded-full"
                          style={{
                            width: `${Math.min(100, feat.importance * 300)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* GALERI VISUALISASI ILMIAH (300 DPI) */}
            {currentGalleryItem && (
              <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
                    <ImageIcon size={16} className="text-[#b84a39]" />
                    <span>
                      Galeri Grafik Evaluasi Ilmiah (+1 Jam) —{" "}
                      {stationMetrics.icao}
                    </span>
                  </div>
                  <a
                    href={currentGalleryItem.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#b84a39] hover:underline"
                  >
                    <ExternalLink size={12} />
                    Buka Gambar Resolusi Penuh (300 DPI)
                  </a>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {availableGalleryTabs.map((tab) => {
                    const isActive = tab.key === currentGalleryItem.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setActiveGalleryTab(tab.key)}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                          isActive
                            ? "bg-slate-800 text-amber-200 border-slate-900 shadow-sm"
                            : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="text-[11px] font-semibold text-slate-600">
                  {currentGalleryItem.title}
                </div>

                <div className="rounded-xl overflow-hidden border border-slate-200 bg-white p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={currentGalleryItem.url}
                    alt={`${currentGalleryItem.title} ${stationMetrics.icao}`}
                    className="w-full max-w-4xl mx-auto h-auto"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
