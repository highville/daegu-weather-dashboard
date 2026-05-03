/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, ReactNode } from 'react';
import { RefreshCcw, Thermometer, MapPin, Clock, AlertCircle, AlertTriangle, CloudRain, Info, Snowflake, Calendar, Search, Database, ExternalLink } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// --- Sub-components for Cleaner UI ---

const Badge = ({ children, variant = 'default' }: { children: React.ReactNode, variant?: 'default' | 'error' | 'warning' | 'success' | 'info' }) => {
  const styles = {
    default: 'bg-slate-100 text-slate-600 border-slate-200',
    error: 'bg-red-50 text-red-600 border-red-100',
    warning: 'bg-amber-50 text-amber-700 border-amber-100',
    success: 'bg-emerald-50 text-emerald-600 border-emerald-100',
    info: 'bg-blue-50 text-blue-600 border-blue-100',
  };
  return (
    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-black uppercase tracking-tight ${styles[variant]}`}>
      {children}
    </span>
  );
};

const SectionHeader = ({ title, icon: Icon }: { title: string, icon: any }) => (
  <div className="flex items-center gap-3 mb-6">
    <div className="h-8 w-1.5 bg-blue-600 rounded-full"></div>
    <div className="flex items-center gap-2">
      {Icon && <Icon size={20} className="text-blue-600" />}
      <h2 className="text-xl font-black tracking-tight text-slate-900">{title}</h2>
    </div>
  </div>
);

const Card = ({ children, title, className = '', headerExtra }: { children: React.ReactNode, title?: string, className?: string, headerExtra?: React.ReactNode }) => (
  <div className={`bg-white border border-slate-200 rounded-[32px] overflow-hidden shadow-sm ${className}`}>
    {title && (
      <div className="px-8 py-5 border-b border-slate-100 flex items-center justify-between">
        <h3 className="text-sm font-black text-slate-900">{title}</h3>
        {headerExtra}
      </div>
    )}
    <div className="p-8">{children}</div>
  </div>
);

interface WeatherLocation {
  name: string;
  nx: number;
  ny: number;
  stn: string;
  forecastTmax: number | null;
  forecastTmaxDate: string | null;
  forecastTmaxTime: string | null;
  actualTmax: number | null;
  actualTmaxTime: string | null;
  actualTmin: number | null;
  actualTminTime: string | null;
  observationSource: string;
  observationSourceLabel: string;
  unit: string;
  status: {
    forecast: string;
    observation: string;
  };
}

interface PrecipitationRankItem {
  rank?: number;
  name: string;
  stn: string;
  amount?: number;
  label?: string;
  snowfallAmount?: number;
  snowfallLabel?: string;
  snowDepth?: number;
  snowDepthLabel?: string;
  dailySnowfall?: number;
  dailySnowfallLabel?: string;
  lastObservedAtLabel: string;
  status: string;
  isInTop5?: boolean;
}

interface PrecipitationResponse {
  base: {
    updatedAt: string;
    updatedAtLabel: string;
    source: string;
  };
  period: {
    start: string;
    end: string;
    startLabel: string;
    endLabel: string;
  };
  dataMode: string;
  rainfall: {
    status: string;
    summary: string;
    top3: PrecipitationRankItem[];
    top5: PrecipitationRankItem[];
    keyStations: PrecipitationRankItem[];
  };
  snowfall: {
    status: string;
    summary: string;
    top3: PrecipitationRankItem[];
    top5: PrecipitationRankItem[];
    keyStations: PrecipitationRankItem[];
  };
}

interface WarningItem {
  warningName: string;
  warningType: string;
  warningLevel: string;
  region: string;
  regionUpper: string;
  regionCode: string;
  command: string;
  displayRegionGroups?: {
    key: string;
    label: string;
    regions: string[];
  }[];
  displayRegionsLabel?: string;
  issuedAt: string;
  issuedAtLabel: string | null;
  issuedAtNote?: string | null;
  effectiveAt: string;
  effectiveAtLabel: string | null;
  effectiveAtNote?: string | null;
  severity: 'warning' | 'advisory' | 'preliminary' | 'unknown';
  status: string;
  sourceApi?: string;
}

interface WarningsResponse {
  warnings: {
    updatedAt: string;
    updatedAtLabel: string;
    source: string;
    status: 'active' | 'none' | 'no_data' | 'error' | 'parse_failed';
    summary: string;
    items: WarningItem[];
    activeWarnings?: WarningItem[];
    preliminaryWarnings?: WarningItem[];
    counts?: {
      active: number;
      preliminary: number;
      total: number;
    };
  };
}

interface WeatherSituationResponse {
  weatherSituation: {
    status: 'ok' | 'no_data' | 'error';
    source: string;
    stnId: string;
    stnName: string;
    issuedAt: string;
    issuedAtLabel: string | null;
    periodTitle: string;
    headline: string | null;
    situationText: string | null;
    tempSummaryText?: string | null;
    displaySituationText?: string | null;
    temperatureTable?: {
      columns: { key: string; label: string }[];
      rows: { key: string; label: string; values: string[] }[];
    } | null;
    rainfallText: string | null;
    warningText: string | null;
    preWarningText: string | null;
    updatedAt: string;
    updatedAtLabel: string;
  };
}

interface WeatherResponse {
  base: {
    baseDate: string;
    baseTime: string;
    updatedAt: string;
    updatedAtLabel: string;
    source: {
      forecast: string;
      observation: string;
    };
  };
  forecastTarget: {
    date: string;
    label: string;
    reason: string;
  };
  observationTarget: {
    date: string;
    label: string;
    note: string;
  };
  locations: WeatherLocation[];
  weatherSituation?: WeatherSituationResponse['weatherSituation'] | null;
}

export default function App() {
  const [data, setData] = useState<WeatherResponse | null>(null);
  const [precipData, setPrecipData] = useState<PrecipitationResponse | null>(null);
  const [warningsData, setWarningsData] = useState<WarningsResponse | null>(null);
  const [situationData, setSituationData] = useState<WeatherSituationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [precipLoading, setPrecipLoading] = useState(false);
  const [warningsLoading, setWarningsLoading] = useState(false);
  const [situationLoading, setSituationLoading] = useState(false);
  const [mockRain, setMockRain] = useState(false);
  const [error, setError] = useState<{message: string, instruction?: string} | null>(null);
  const [warningsError, setWarningsError] = useState<string | null>(null);
  const [situationError, setSituationError] = useState<string | null>(null);

  const [precipPeriodPreset, setPrecipPeriodPreset] = useState<'today' | '1h' | '3h' | '6h' | 'custom'>('today');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');

  const getKstString = (offsetHours = 0) => {
    const kst = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 + (offsetHours * 60 * 60 * 1000));
    const y = kst.getUTCFullYear();
    const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
    const d = String(kst.getUTCDate()).padStart(2, '0');
    const h = String(kst.getUTCHours()).padStart(2, '0');
    return `${y}${m}${d}${h}00`;
  };

  const fetchData = async (pStart?: string, pEnd?: string) => {
    setLoading(true);
    setPrecipLoading(true);
    setSituationLoading(true);
    setError(null);
    try {
      const url = new URL('/api/weather/dashboard-summary', window.location.origin);
      if (pStart) url.searchParams.set('precipStart', pStart);
      if (pEnd) url.searchParams.set('precipEnd', pEnd);
      
      const response = await fetch(url.toString());
      if (!response.ok) {
        const err = await response.json();
        throw err;
      }
      const result = await response.json();
      setData(result);
      if (result.weatherSituation) {
        setSituationData({ weatherSituation: result.weatherSituation });
      }
      if (result.precipitationSummary) {
        setPrecipData(result.precipitationSummary);
        setPeriodStart(result.precipitationSummary.period.start);
        setPeriodEnd(result.precipitationSummary.period.end);
      }
    } catch (err: any) {
      setError({
        message: err.error || '자료를 가져오지 못했습니다.',
        instruction: err.instruction
      });
    } finally {
      setLoading(false);
      setPrecipLoading(false);
      setSituationLoading(false);
    }
  };

  const fetchWarnings = async () => {
    setWarningsLoading(true);
    setWarningsError(null);
    try {
      const response = await fetch('/api/weather/warnings');
      if (!response.ok) throw new Error('기상특보 조회를 실패했습니다.');
      const result = await response.json();
      setWarningsData(result);
    } catch (err: any) {
      setWarningsError(err.message || '기상특보 조회 실패');
    } finally {
      setWarningsLoading(false);
    }
  };

  const fetchSituation = async () => {
    setSituationLoading(true);
    setSituationError(null);
    try {
      const response = await fetch('/api/weather/situation');
      if (!response.ok) throw new Error('기상개황 조회를 실패했습니다.');
      const result = await response.json();
      setSituationData(result);
    } catch (err: any) {
      setSituationError(err.message || '기상개황 조회 실패');
    } finally {
      setSituationLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
    fetchWarnings();
    fetchSituation();
    
    const interval = setInterval(() => {
      fetchData(periodStart, periodEnd);
      fetchWarnings();
      fetchSituation();
    }, 5 * 60 * 1000); // Poll every 5 minutes
    
    return () => clearInterval(interval);
  }, []); // Initial load only

  const handlePeriodQuickSelect = (type: 'today' | '1h' | '3h' | '6h') => {
     setPrecipPeriodPreset(type);
     let start = '';
     const now = getKstString();
     if (type === 'today') {
        const today = now.substring(0, 8);
        start = today + '0000';
     } else if (type === '1h') {
        start = getKstString(-1);
     } else if (type === '3h') {
        start = getKstString(-3);
     } else if (type === '6h') {
        start = getKstString(-6);
     }
     fetchData(start, now);
  };

  const formatTm = (dateStr: string, timeStr: string) => {
    if (!dateStr || !timeStr) return '-';
    const yyyy = dateStr.substring(0, 4);
    const mm = dateStr.substring(4, 6);
    const dd = dateStr.substring(6, 8);
    const hh = timeStr.substring(0, 2);
    const min = timeStr.substring(2, 4);
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  };

  const formatTimeOnly = (tm: string | null) => {
    if (!tm) return '-';
    // Already formatted e.g. "HH:mm"
    if (tm.includes(':')) return tm;
    // Handle HHMM (daily data) or YYYYMMDDHHMM (hourly fallback)
    if (tm.length === 4) {
      return `${tm.substring(0, 2)}:${tm.substring(2, 4)}`;
    }
    if (tm.length >= 12) {
      return `${tm.substring(8, 10)}:${tm.substring(10, 12)}`;
    }
    return tm;
  };

  const formatDateLabel = (dateStr: string) => {
    if (!dateStr) return '';
    const yyyy = dateStr.substring(0, 4);
    const mm = dateStr.substring(4, 6);
    const dd = dateStr.substring(6, 8);
    return `${yyyy}.${mm}.${dd}`;
  };

  const handleApplyCustomPeriod = () => {
    setPrecipPeriodPreset('custom');
    fetchData(periodStart, periodEnd);
  };

  const handleGlobalRefresh = () => {
    fetchData(periodStart, periodEnd);
    fetchWarnings();
    fetchSituation();
  };

  const formatDateTimeFull = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    return `${y}.${m}.${d} ${h}:${min}`;
  };

  const formatTimeOnlyShort = (date: Date) => {
    const h = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    return `${h}:${min}`;
  };

  const parseCompact = (s: string) => {
    if (s.length < 12) return null;
    const y = parseInt(s.substring(0, 4));
    const m = parseInt(s.substring(4, 6)) - 1;
    const d = parseInt(s.substring(6, 8));
    const h = parseInt(s.substring(8, 10));
    const min = parseInt(s.substring(10, 12));
    return new Date(y, m, d, h, min);
  };

  const toCompact = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    return `${y}${m}${d}${h}${min}`;
  };

  const toInputFormat = (s: string) => {
    if (s.length < 12) return "";
    return `${s.substring(0, 4)}-${s.substring(4, 6)}-${s.substring(6, 8)}T${s.substring(8, 10)}:${s.substring(10, 12)}`;
  };

  const fromInputFormat = (s: string) => {
    return s.replace(/[-T:]/g, "");
  };

  const getReadablePeriod = (start: string, end: string) => {
    const sDate = parseCompact(start);
    const eDate = parseCompact(end);
    if (!sDate || !eDate) return "기간 설정 오류";

    const sLabel = formatDateTimeFull(sDate);
    const isSameDay = sDate.getFullYear() === eDate.getFullYear() && 
                      sDate.getMonth() === eDate.getMonth() && 
                      sDate.getDate() === eDate.getDate();
    
    const eLabel = isSameDay ? formatTimeOnlyShort(eDate) : formatDateTimeFull(eDate);
    return `${sLabel} → ${eLabel}`;
  };

  const renderTemp = (value: number | null | undefined, time?: string | null, labelIfMissing: string = "자료 없음") => {
    const n = Number(value);
    const isValid = value !== null && value !== undefined && Number.isFinite(n) && n >= -50 && n <= 50;
    
    if (!isValid) return <span className="text-xs font-bold text-slate-300">{labelIfMissing}</span>;
    return (
      <div className="flex flex-col items-center">
        <div className="flex items-baseline justify-center">
          <span className="text-2xl font-black tabular-nums">{n.toFixed(1)}</span>
          <span className="text-[10px] font-bold opacity-50 ml-0.5">℃</span>
        </div>
        {time && (
          <span className="text-[9px] font-semibold opacity-40 mt-1">{formatTimeOnly(time)}</span>
        )}
      </div>
    );
  };

  const rainTopItems = precipData?.rainfall?.top5 ?? precipData?.rainfall?.top3 ?? [];
  const snowTopItems = precipData?.snowfall?.top5 ?? precipData?.snowfall?.top3 ?? [];

  const DEFAULT_RAIN_KEY_STATIONS: PrecipitationRankItem[] = [
    { name: "대구", stn: "143", amount: 0, label: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false },
    { name: "안동", stn: "136", amount: 0, label: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false },
    { name: "포항", stn: "138", amount: 0, label: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false }
  ];

  const DEFAULT_SNOW_KEY_STATIONS: PrecipitationRankItem[] = [
    { name: "대구", stn: "143", snowfallAmount: 0, snowfallLabel: "없음", snowDepth: 0, snowDepthLabel: "없음", dailySnowfall: 0, dailySnowfallLabel: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false },
    { name: "안동", stn: "136", snowfallAmount: 0, snowfallLabel: "없음", snowDepth: 0, snowDepthLabel: "없음", dailySnowfall: 0, dailySnowfallLabel: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false },
    { name: "포항", stn: "138", snowfallAmount: 0, snowfallLabel: "없음", snowDepth: 0, snowDepthLabel: "없음", dailySnowfall: 0, dailySnowfallLabel: "없음", status: "none", lastObservedAtLabel: "자료 없음", isInTop5: false }
  ];

  const rainKeyStations = (precipData?.rainfall?.keyStations?.length ? precipData.rainfall.keyStations : DEFAULT_RAIN_KEY_STATIONS).map(stn => ({
    ...stn,
    isInTop5: rainTopItems.some(top => top.stn === stn.stn)
  }));
  const snowKeyStations = (precipData?.snowfall?.keyStations?.length ? precipData.snowfall.keyStations : DEFAULT_SNOW_KEY_STATIONS).map(stn => ({
    ...stn,
    isInTop5: snowTopItems.some(top => top.stn === stn.stn)
  }));

  const rainSummary = precipData?.rainfall?.summary || "선택 기간 중 대구·경북에서 관측된 강수는 없습니다.";
  const snowSummary = precipData?.snowfall?.summary || "선택 기간 중 대구·경북에서 관측된 신적설은 없습니다.";

  // Warnings sorting logic
  const PRIORITY_WARNING_KEYWORDS = ["호우", "한파", "건조", "태풍", "대설", "황사", "폭염"];
  const allWarnings = warningsData?.warnings.items || [];
  
  const sortedWarnings = [...allWarnings].sort((a, b) => {
    const isAPriority = PRIORITY_WARNING_KEYWORDS.some(k => (a.warningType || "").includes(k));
    const isBPriority = PRIORITY_WARNING_KEYWORDS.some(k => (b.warningType || "").includes(k));
    
    if (isAPriority !== isBPriority) {
      return isAPriority ? -1 : 1;
    }
    
    return (a.warningType || "").localeCompare(b.warningType || "", "ko");
  });

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 font-sans selection:bg-blue-100 pb-20">
      {/* A. 상단 헤더 / 상태 바 */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-6 h-20 flex items-center justify-between">
          <div className="flex flex-col gap-0.5">
            <h1 className="text-xl font-black tracking-tight text-slate-900">
              대구·경북 실시간 날씨 대시보드
            </h1>
            <div className="flex items-center gap-2 mt-1">
              <Badge variant="info">최종 갱신 {data?.base.updatedAtLabel || '-'}</Badge>
              <Badge>예보 {data?.base.baseTime?.substring(0, 2)}:00</Badge>
              <Badge>관측 {data?.base.updatedAtLabel.split(' ')[1]?.substring(0, 5) || '-'}</Badge>
              {precipData && (
                <Badge variant={precipData.didUseMock ? 'warning' : 'success'}>
                  {precipData.didUseMock ? '테스트 데이터' : '실제 관측자료'}
                </Badge>
              )}
            </div>
          </div>
          <button 
            onClick={handleGlobalRefresh}
            disabled={loading}
            className="flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-full transition-all text-sm font-bold shadow-xl shadow-slate-900/10"
          >
            <RefreshCcw size={16} className={loading ? 'animate-spin' : ''} />
            {loading ? '갱신 중...' : '업데이트'}
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-10">
        {/* B. 예보·특보 종합 섹션 */}
        <section className="mb-12">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* 대구·경북 예보종합 */}
            <Card title="대구·경북 예보종합" className="lg:col-span-2">
              <div className="relative">
                {situationLoading && (
                  <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] z-10 flex items-center justify-center">
                    <RefreshCcw size={24} className="animate-spin text-blue-500" />
                  </div>
                )}
                {situationData?.weatherSituation ? (
                  <div className="space-y-4">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-0.5 rounded tracking-widest">{situationData.weatherSituation.stnName} 발표</span>
                      <span className="text-[10px] font-bold text-slate-400">{situationData.weatherSituation.issuedAtLabel}</span>
                    </div>
                    <div className="text-[15px] text-slate-700 leading-[1.8] font-medium whitespace-pre-wrap max-h-[400px] overflow-y-auto scrollbar-thin pr-2">
                      {situationData.weatherSituation.situationText || "기상개황 정보를 불러올 수 없습니다."}
                    </div>
                  </div>
                ) : (
                  <div className="py-12 text-center text-slate-300 italic font-medium">기상개황 수신 중...</div>
                )}
              </div>
            </Card>

            {/* 대구·경북 기상특보 */}
            <Card 
              title="대구·경북 기상특보" 
              headerExtra={
                <div className="flex gap-1.5">
                  {warningsData?.warnings.counts && warningsData.warnings.counts.total > 0 ? (
                    <>
                      {warningsData.warnings.counts.active > 0 && <Badge variant="error">{warningsData.warnings.counts.active}건 발효 중</Badge>}
                      {warningsData.warnings.counts.preliminary > 0 && <Badge variant="warning">예비특보 {warningsData.warnings.counts.preliminary}건</Badge>}
                    </>
                  ) : (
                    <Badge variant="default">발효 중 없음</Badge>
                  )}
                </div>
              }
            >
              <div className="relative min-h-[200px]">
                {warningsLoading && (
                  <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] z-10 flex items-center justify-center">
                    <RefreshCcw size={20} className="animate-spin text-red-500" />
                  </div>
                )}
                
                {warningsData?.warnings.items.length ? (
                  <div className="space-y-8">
                    {/* 발효 중 특보 섹션 */}
                    {warningsData.warnings.activeWarnings && warningsData.warnings.activeWarnings.length > 0 && (
                      <div className="space-y-4">
                        <div className="flex items-center gap-2 mb-2">
                          <div className="h-4 w-1 bg-red-600 rounded-full"></div>
                          <span className="text-xs font-black text-slate-800">발효 중 특보</span>
                        </div>
                        <div className="space-y-3">
                          {warningsData.warnings.activeWarnings.map((item, idx) => (
                            <div key={`active-${idx}`} className={`p-4 rounded-2xl border transition-all ${item.severity === 'warning' ? 'bg-red-50/50 border-red-100' : 'bg-amber-50/50 border-amber-100'}`}>
                              <div className="flex items-center justify-between mb-2">
                                <span className={`text-[10px] font-black px-2 py-0.5 rounded ${item.severity === 'warning' ? 'bg-red-600 text-white' : 'bg-amber-500 text-white'}`}>
                                  {item.warningName}
                                </span>
                                <span className="text-[9px] font-bold text-slate-400">{item.command}</span>
                              </div>
                              <div className="space-y-2">
                                {item.displayRegionGroups?.length ? item.displayRegionGroups.map(g => (
                                  <div key={g.key} className="flex flex-col">
                                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-tighter">{g.label}</span>
                                    <span className="text-xs font-bold text-slate-700 leading-tight">{g.regions.join('·')}</span>
                                  </div>
                                )) : (
                                  <span className="text-xs font-bold text-slate-700">{item.region}</span>
                                )}
                              </div>
                              <div className="mt-2 pt-2 border-t border-slate-100/50 flex justify-between items-center bg-slate-50/50 -mx-4 -mb-4 px-4 py-2 rounded-b-2xl">
                                <span className="text-[8px] font-bold text-slate-400">발표: {item.issuedAtLabel}</span>
                                {item.effectiveAtLabel && <span className="text-[8px] font-bold text-slate-400">발효: {item.effectiveAtLabel}</span>}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 예비특보 섹션 */}
                    {warningsData.warnings.preliminaryWarnings && warningsData.warnings.preliminaryWarnings.length > 0 && (
                      <div className="space-y-4">
                        <div className="flex items-center gap-2 mb-2">
                          <div className="h-4 w-1 bg-amber-500 rounded-full"></div>
                          <span className="text-xs font-black text-slate-800">예비특보</span>
                        </div>
                        <div className="space-y-3">
                          {warningsData.warnings.preliminaryWarnings.map((item, idx) => (
                            <div key={`pre-${idx}`} className="p-4 rounded-2xl border border-slate-200 bg-white shadow-sm">
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                  {item.warningName}
                                </span>
                                <span className="text-[9px] font-black text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded italic">예비</span>
                              </div>
                              <div className="space-y-2">
                                {item.displayRegionGroups?.length ? item.displayRegionGroups.map(g => (
                                  <div key={g.key} className="flex flex-col">
                                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-tighter">{g.label}</span>
                                    <span className="text-xs font-bold text-slate-700 leading-tight">{g.regions.join('·')}</span>
                                  </div>
                                )) : (
                                  <span className="text-xs font-bold text-slate-700">{item.region}</span>
                                )}
                              </div>
                              <div className="mt-2 pt-2 border-t border-slate-100 flex justify-between items-center">
                                <div className="flex flex-col">
                                  <span className="text-[8px] font-black text-slate-300 uppercase tracking-tighter">발표시각</span>
                                  <span className="text-[9px] font-bold text-slate-500">{item.issuedAtLabel}</span>
                                </div>
                                {item.effectiveAtLabel && (
                                  <div className="flex flex-col items-end">
                                    <span className="text-[8px] font-black text-amber-400 uppercase tracking-tighter">발효예상</span>
                                    <span className="text-[9px] font-bold text-amber-600">{item.effectiveAtLabel}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="py-12 flex flex-col items-center justify-center text-slate-300">
                    <AlertCircle size={32} className="mb-2 opacity-20" />
                    <p className="text-sm font-medium italic text-center px-6 leading-relaxed">
                      현재 대구·경북에 발효 중인<br />기상특보와 예비특보는 없습니다.
                    </p>
                  </div>
                )}
              </div>
            </Card>
          </div>
        </section>

        {/* C. 기온 요약 섹션 */}
        <section className="mb-12">
          <SectionHeader title="기온 요약" icon={Calendar} />
          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[700px] border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    <th className="py-4 px-6 text-center font-black text-slate-800 w-32 sticky left-0 bg-slate-50 border-r border-slate-200">구분</th>
                    {situationData?.weatherSituation?.temperatureTable?.columns.map(col => (
                      <th key={col.key} className="py-4 px-4 text-center font-black text-slate-600">
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {situationData?.weatherSituation?.temperatureTable?.rows.map((row, rIdx) => (
                    <tr key={row.key} className={rIdx === 0 ? "border-b border-slate-100" : ""}>
                      <th className="py-5 px-6 text-center font-black text-slate-900 sticky left-0 bg-white border-r border-slate-100 italic">
                        {row.label}
                      </th>
                      {row.values.map((val, vIdx) => (
                        <td key={vIdx} className={`py-5 px-4 text-center tabular-nums font-bold ${val === '-' || val === '자료없음' ? 'text-slate-300' : 'text-slate-700'}`}>
                          {val}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-8 py-3 bg-slate-50 border-t border-slate-100 flex items-center gap-2">
              <Info size={12} className="text-slate-400" />
              <p className="text-[10px] text-slate-400 font-bold">기온 요약은 기상청 날씨누리 단기예보 표 기준입니다.</p>
            </div>
          </Card>
        </section>

        {/* D. 대표 지점 기온 섹션 */}
        <section className="mb-12">
          <SectionHeader title="대표 지점 기온" icon={MapPin} />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <AnimatePresence mode="wait">
              {loading ? Array(3).fill(0).map((_, i) => <div key={i} className="h-64 bg-slate-100 rounded-[32px] animate-pulse"></div>) : 
                data?.locations.map((loc, idx) => (
                  <motion.div
                    key={loc.name}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: idx * 0.1 }}
                    className="bg-white border border-slate-200 rounded-[32px] p-6 hover:border-blue-400/50 hover:shadow-xl transition-all group"
                  >
                    <div className="flex justify-between items-start mb-6">
                      <h3 className="text-2xl font-black text-slate-900 group-hover:text-blue-600 transition-colors">{loc.name}</h3>
                      <div className="flex flex-col gap-1 items-end">
                        <Badge variant={loc.status.forecast === 'ok' ? 'success' : 'default'}>예보 {loc.status.forecast === 'ok' ? 'OK' : 'NODATA'}</Badge>
                        <Badge variant={loc.status.observation === 'ok' ? 'success' : 'info'}>관측 {loc.status.observation === 'ok' ? '공식' : '임시'}</Badge>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mb-4">
                      {/* 예상 낮 최고 */}
                      <div className="p-4 bg-slate-900 text-white rounded-2xl shadow-lg shadow-slate-900/10 group-hover:bg-blue-600 transition-colors text-center flex flex-col justify-center">
                        <p className="text-[9px] font-black text-slate-400 group-hover:text-blue-100 uppercase tracking-widest mb-1.5 line-clamp-1">예상 낮 최고</p>
                        {renderTemp(loc.forecastTmax)}
                      </div>

                      {/* 오늘 낮 최고 */}
                      {(() => {
                        const now = new Date(new Date().getTime() + 9 * 60 * 60 * 1000);
                        const kstHour = now.getUTCHours();
                        const isNoonPassed = kstHour >= 9;
                        const missingLabel = isNoonPassed ? "자료 없음" : "갱신 대기 (09:00~)";
                        return (
                          <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100 text-center flex flex-col justify-center">
                            <p className="text-[9px] font-bold text-emerald-600 uppercase mb-1.5 line-clamp-1">오늘 낮 최고</p>
                            <div className="text-emerald-900">
                              {renderTemp(loc.daytimeTmax, loc.daytimeTmaxTime, missingLabel)}
                            </div>
                          </div>
                        );
                      })()}

                      {/* 오늘 아침 최저 */}
                      <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100 text-center flex flex-col justify-center">
                        <p className="text-[9px] font-bold text-indigo-600 uppercase mb-1.5 line-clamp-1">오늘 아침 최저</p>
                        <div className="text-indigo-900">
                          {renderTemp(loc.morningTmin, loc.morningTminTime)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-[9px] font-bold text-slate-400">
                      <span>{loc.observationSourceLabel} · STN {loc.stn}</span>
                      <span className="italic opacity-70">관측 주기: 1시간</span>
                    </div>
                  </motion.div>
                ))
              }
            </AnimatePresence>
          </div>
        </section>

        {/* E. 강우·적설 섹션 */}
        <section className="mb-12">
          <SectionHeader title="강우·적설" icon={CloudRain} />
          
          <div className="mb-8 p-8 bg-white border border-slate-200 rounded-[32px] shadow-sm">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div className="flex flex-col gap-2">
                <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Clock size={12} /> 조회 기간
                </h3>
                <div className="flex items-center gap-3">
                  <span className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                    <span className="text-blue-600 opacity-50">🕒</span> {getReadablePeriod(periodStart, periodEnd)}
                  </span>
                </div>
              </div>
              
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex bg-slate-100 p-1.5 rounded-2xl gap-1">
                  {(['today', '1h', '3h', '6h'] as const).map(p => (
                    <button
                      key={p}
                      onClick={() => handlePeriodQuickSelect(p)}
                      className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${precipPeriodPreset === p ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                      {p === 'today' ? '오늘' : p === '1h' ? '1시간' : p === '3h' ? '3시간' : '6시간'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-8 pt-8 border-t border-slate-50 flex flex-wrap items-end gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-[9px] font-black text-slate-400 uppercase tracking-wider ml-1">시작 시점</label>
                <input 
                  type="datetime-local" 
                  value={toInputFormat(periodStart)} 
                  onChange={(e) => setPeriodStart(fromInputFormat(e.target.value))}
                  className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all outline-none"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-[9px] font-black text-slate-400 uppercase tracking-wider ml-1">종료 시점</label>
                <input 
                  type="datetime-local" 
                  value={toInputFormat(periodEnd)} 
                  onChange={(e) => setPeriodEnd(fromInputFormat(e.target.value))}
                  className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all outline-none"
                />
              </div>
              <button 
                onClick={handleApplyCustomPeriod}
                className="h-[42px] px-8 bg-slate-900 text-white rounded-2xl text-xs font-black hover:bg-slate-800 transition-all shadow-xl shadow-slate-900/10 active:scale-95"
              >
                조회 범위 적용
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* 강우량 TOP 5 */}
            <Card title="강우량 TOP 5" className="flex flex-col">
              <div className="relative">
                {precipLoading && (
                  <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] z-10 flex items-center justify-center">
                    <RefreshCcw size={20} className="animate-spin text-blue-500" />
                  </div>
                )}
                {rainTopItems.length > 0 ? (
                  <div className="space-y-4 mb-8">
                    {rainTopItems.map((p, idx) => (
                      <div key={idx} className="flex items-center justify-between p-3 bg-slate-50 rounded-2xl border border-slate-100 group">
                        <div className="flex items-center gap-3">
                          <span className="w-6 h-6 rounded-lg bg-blue-600 text-white flex items-center justify-center text-[10px] font-black italic">
                            {p.rank}
                          </span>
                          <span className="text-sm font-black text-slate-900 group-hover:text-blue-600 transition-colors">{p.name}</span>
                        </div>
                        <span className="text-base font-black text-blue-600 tabular-nums">{p.label}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-10 text-center text-slate-400 font-bold italic text-xs border border-dashed border-slate-100 rounded-2xl mb-8">
                    선택 기간 중 대구·경북에서 관측된 강수는 없습니다.
                  </div>
                )}
                <div className="mt-6">
                  <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">주요 기준지점</h4>
                  <div className="grid grid-cols-3 gap-2">
                    {rainKeyStations.map(p => (
                      <div key={p.stn} className="p-2 bg-white border border-slate-100 rounded-xl text-center">
                        <p className="text-[10px] font-black text-slate-700">{p.name}</p>
                        <p className={`text-[11px] font-black ${p.amount ? 'text-blue-600' : 'text-slate-300'}`}>{p.label}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>

            {/* 강설·적설 TOP 5 */}
            <Card title="강설·적설 TOP 5" className="flex flex-col">
              <div className="relative">
                {precipLoading && (
                  <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] z-10 flex items-center justify-center">
                    <RefreshCcw size={20} className="animate-spin text-indigo-500" />
                  </div>
                )}
                {snowTopItems.length > 0 ? (
                  <div className="space-y-4 mb-8">
                    {snowTopItems.map((p, idx) => (
                      <div key={idx} className="flex items-center justify-between p-3 bg-slate-50 rounded-2xl border border-slate-100 group">
                        <div className="flex items-center gap-3">
                          <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white flex items-center justify-center text-[10px] font-black italic">
                            {p.rank}
                          </span>
                          <span className="text-sm font-black text-slate-900 group-hover:text-indigo-600 transition-colors">{p.name}</span>
                        </div>
                        <div className="text-right">
                          <p className="text-base font-black text-indigo-600 tabular-nums">{p.snowfallLabel}</p>
                          <p className="text-[8px] font-bold text-slate-400">적설 {p.snowDepthLabel}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-10 text-center text-slate-400 font-bold italic text-xs border border-dashed border-slate-100 rounded-2xl mb-8">
                    선택 기간 중 대구·경북에서 관측된 강설은 없습니다.
                  </div>
                )}
                <div className="mt-6">
                  <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">주요 기준지점</h4>
                  <div className="grid grid-cols-3 gap-2">
                    {snowKeyStations.map(p => (
                      <div key={p.stn} className="p-2 bg-white border border-slate-100 rounded-xl text-center">
                        <p className="text-[10px] font-black text-slate-700">{p.name}</p>
                        <p className={`text-[11px] font-black ${p.snowfallAmount ? 'text-indigo-600' : 'text-slate-300'}`}>{p.snowfallLabel}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          </div>
        </section>

        {/* F. 자료 기준 안내 섹션 */}
        <section className="mt-16 pt-12 border-t border-slate-200">
          <div className="max-w-3xl">
            <h3 className="text-sm font-black text-slate-900 mb-6 flex items-center gap-2">
              <Database size={16} className="text-slate-400" /> 자료 기준 안내
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-12 gap-y-6">
              <div className="space-y-2">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">예보 자료</p>
                <p className="text-xs font-semibold text-slate-600 leading-relaxed">기상청 APIHub 단기예보 및 날씨누리 통보문 기준</p>
              </div>
              <div className="space-y-2">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">관측 자료</p>
                <p className="text-xs font-semibold text-slate-600 leading-relaxed">기상청 ASOS(공식) 및 AWS(실시간 임시) 데이터 병행 사용</p>
              </div>
              <div className="space-y-2">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">강수·적설</p>
                <p className="text-xs font-semibold text-slate-600 leading-relaxed">선택 기간 기준 자동 산출 (1시간/3시간/6시간/당일)</p>
              </div>
              <div className="space-y-2">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">특보 기준</p>
                <p className="text-xs font-semibold text-slate-600 leading-relaxed">기상청 발효 중인 대구·경북 관련 모든 특보 실시간 모니터링</p>
              </div>
            </div>
            <div className="mt-8 pt-6 border-t border-slate-100">
              <a 
                href="/api/weather/raw-audit?type=dashboard" 
                target="_blank" 
                className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-blue-400 transition-colors italic"
              >
                <ExternalLink size={12} /> 시스템 감사 데이터 확인 (Admin only)
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="max-w-6xl mx-auto px-6 py-12 text-center border-t border-slate-100 mt-20">
        <p className="text-[10px] font-black text-slate-300 uppercase tracking-[0.3em]">
          © 2026 KMA Weather Briefing Dashboard · Daegu & Gyeongbuk
        </p>
      </footer>
    </div>
  );
}
