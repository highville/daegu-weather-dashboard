import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import iconv from "iconv-lite";
import { XMLParser } from "fast-xml-parser";
import * as cheerio from "cheerio";
import { warningRegions } from "./src/data/warningRegions.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Middleware
  app.use(express.json());

  // Constants & Data
  const forecastRegionMap = {
    daegu: { name: "대구", regId: "11H10701" },
    andong: { name: "안동", regId: "11H10501" },
    pohang: { name: "포항", regId: "11H10201" }
  };

  const { daeguGyeongbukAsosStations } = await import("./src/data/daeguGyeongbukAsosStations.ts");

  // KMA API Helper Functions
  function isBrokenKorean(text: string) {
    if (!text) return true;
    // Standard signals of bad character encoding conversion
    return text.includes("\ufffd");
  }

  async function fetchKmaText(url: string) {
    const response = await fetch(url, {
      headers: {
        "Accept": "text/plain, */*"
      },
      cache: "no-store"
    });

    if (!response.ok) {
      throw new Error(`KMA API request failed: ${response.status}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Try CP949 first as most KMA text APIs use it
    let decoded = iconv.decode(buffer, "cp949");

    if (isBrokenKorean(decoded)) {
      const eucKrDecoded = iconv.decode(buffer, "euc-kr");
      if (!isBrokenKorean(eucKrDecoded)) {
        decoded = eucKrDecoded;
      }
    }

    return decoded;
  }

  // Timeout-wrapped fetch
  const fetchWithTimeout = async (url: string, timeoutMs: number = 8000) => {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(id);
      if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
      
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      let decoded = iconv.decode(buffer, "cp949");
      if (isBrokenKorean(decoded)) {
        decoded = iconv.decode(buffer, "euc-kr");
      }
      return decoded;
    } catch (err) {
      clearTimeout(id);
      throw err;
    }
  };

  function pad2(value: number) {
    return String(value).padStart(2, "0");
  }

  function normalizeTempRange(value: string | undefined | null) {
    const raw = String(value || "").trim();

    if (!raw || raw === "-") return "자료 없음";

    const text = raw
      .replace(/\s*~\s*/g, "~")
      .replace(/\s+/g, " ")
      .trim();

    if (text.includes("℃")) return text;

    return `${text}℃`;
  }

  function buildTempSummaryText(columns: any[]) {
    if (!columns || columns.length === 0) return "";
    const lines = ["[기온 요약]"];
    for (const col of columns) {
      lines.push(`- ${col.label}: 최저 ${col.minTempLabel} / 최고 ${col.maxTempLabel}`);
    }
    return lines.join("\n");
  }

  async function fetchAndParseTempTable(includeDiagnostics = false) {
    const sourceUrl = "https://www.weather.go.kr/w/forecast/overall/short-term.do?stnId=143";
    const diagnostics: any = {
      sourceUrl,
      fetchStatus: 0,
      contentType: null,
      htmlLength: 0,
      title: "",
      containsServiceErrorPage: false,
      containsTempTable: false,
      tableFound: false,
      headerCells: [],
      minRowCells: [],
      maxRowCells: [],
      parsedColumns: [],
      tempSummaryText: "",
      failureStep: "ok"
    };

    try {
      const response = await fetch(sourceUrl, {
        cache: "no-store",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
          "Referer": sourceUrl,
          "Cache-Control": "no-cache",
          "Pragma": "no-cache"
        }
      });
      
      diagnostics.fetchStatus = response.status;
      diagnostics.contentType = response.headers.get("content-type");

      if (!response.ok) {
        diagnostics.failureStep = "fetch_failed";
        diagnostics.reason = `HTTP fetch failed: ${response.status}`;
        return includeDiagnostics ? diagnostics : null;
      }
      
      const buffer = await response.arrayBuffer();
      const nodeBuffer = Buffer.from(buffer);
      diagnostics.htmlLength = nodeBuffer.length;

      let html = nodeBuffer.toString("utf-8");
      if (isBrokenKorean(html)) {
        html = iconv.decode(nodeBuffer, "cp949");
      }

      const $ = cheerio.load(html);
      diagnostics.title = $("title").text().trim();
      
      const allText = html.replace(/\s+/g, " ");
      const bodyText = $("body").text().replace(/\s+/g, " ").trim();
      
      diagnostics.containsTempTable = allText.includes("table-col whitespaced") && 
                                     allText.includes("평년(오늘)") && 
                                     allText.includes("최저기온") && 
                                     allText.includes("최고기온");

      const hasServiceErrorPhrase = bodyText.includes("서비스 이용에 불편을 드려 죄송합니다");
      diagnostics.containsServiceErrorPage = hasServiceErrorPhrase && !diagnostics.containsTempTable;

      if (diagnostics.containsServiceErrorPage) {
        diagnostics.failureStep = "service_error_page";
        diagnostics.reason = "weather.go.kr returned service error page";
        return includeDiagnostics ? diagnostics : null;
      }

      const table = $("table.table-col.whitespaced").filter((_, el) => {
        const text = $(el).text();
        return text.includes("평년(오늘)") && text.includes("최저기온") && text.includes("최고기온");
      }).first();

      if (table.length === 0) {
        diagnostics.failureStep = "table_not_found";
        diagnostics.reason = "Target temperature table not found in HTML";
        return includeDiagnostics ? diagnostics : null;
      }

      diagnostics.tableFound = true;

      const headerCells = table.find("thead th").map((_, th) => $(th).text().replace(/\s+/g, " ").trim()).get();
      diagnostics.headerCells = headerCells;

      const minRow = table.find("tbody tr").filter((_, tr) => $(tr).text().includes("최저기온")).first();
      const maxRow = table.find("tbody tr").filter((_, tr) => $(tr).text().includes("최고기온")).first();

      const minRowCells = minRow.find("td").map((_, td) => $(td).text().replace(/\s+/g, " ").trim()).get();
      const maxRowCells = maxRow.find("td").map((_, td) => $(td).text().replace(/\s+/g, " ").trim()).get();

      diagnostics.minRowCells = minRowCells;
      diagnostics.maxRowCells = maxRowCells;

      const parsedColumns: any[] = [];
      headerCells.forEach((header, headerIndex) => {
        if (headerIndex === 0) return; // "예보요소"
        const dataIndex = headerIndex - 1;

        let key = "";
        let label = "";

        if (header.includes("평년")) { key = "normal"; label = "평년(오늘)"; }
        else if (header.includes("어제")) { key = "yesterday"; label = "어제"; }
        else if (header.includes("오늘")) { key = "today"; label = "오늘"; }
        else if (header.includes("내일")) { key = "tomorrow"; label = "내일"; }
        else if (header.includes("모레")) { key = "dayAfterTomorrow"; label = "모레"; }
        else if (header.includes("글피")) { key = "threeDaysLater"; label = "글피"; }

        if (key) {
          parsedColumns.push({
            key,
            label,
            minTempLabel: normalizeTempRange(minRowCells[dataIndex]),
            maxTempLabel: normalizeTempRange(maxRowCells[dataIndex])
          });
        }
      });

      diagnostics.parsedColumns = parsedColumns;
      diagnostics.tempSummaryText = buildTempSummaryText(parsedColumns);

      const temperatureTable = parsedColumns.length
        ? {
            columns: parsedColumns.map(col => ({
              key: col.key,
              label: col.label
            })),
            rows: [
              {
                key: "min",
                label: "최저기온",
                values: parsedColumns.map(col => col.minTempLabel)
              },
              {
                key: "max",
                label: "최고기온",
                values: parsedColumns.map(col => col.maxTempLabel)
              }
            ]
          }
        : null;

      diagnostics.temperatureTable = temperatureTable;

      return includeDiagnostics ? diagnostics : diagnostics;
    } catch (err) {
      console.error("fetchAndParseTempTable error:", err);
      diagnostics.failureStep = "unexpected_error";
      diagnostics.reason = String(err);
      return includeDiagnostics ? diagnostics : null;
    }
  }

  async function fetchWeatherNuriCookieFree() {
    const url = "https://www.weather.go.kr/w/forecast/overall/short-term.do?stnId=143";
    const diagnostics: any = {
      type: "weather-nuri-cookie-free",
      sourceUrl: url,
      fetchStatus: 0,
      contentType: null,
      htmlLength: 0,
      title: "",
      containsServiceErrorPage: false,
      containsTempTable: false,
      contains: {
        normal: false,
        yesterday: false,
        today: false,
        tomorrow: false,
        minTemp: false,
        maxTemp: false,
        exampleValue: false
      },
      tableCount: 0,
      candidateTableCount: 0,
      tableTextSamples: [],
      bodyTextSample: "",
      scriptSrcSamples: [],
      linkHrefSamples: [],
      verdict: ""
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
          "Referer": url,
          "Cache-Control": "no-cache",
          "Pragma": "no-cache"
        },
        cache: "no-store"
      });

      clearTimeout(timeoutId);
      diagnostics.fetchStatus = response.status;
      diagnostics.contentType = response.headers.get("content-type");

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      diagnostics.htmlLength = buffer.length;

      let html = buffer.toString("utf-8");
      if (isBrokenKorean(html)) {
        html = iconv.decode(buffer, "cp949");
      }

      const $ = cheerio.load(html);
      diagnostics.title = $("title").text().trim();

      const bodyText = $("body").text().replace(/\s+/g, " ").trim();
      diagnostics.bodyTextSample = bodyText.slice(0, 3000);

      const hasServiceErrorPhrase = bodyText.includes("서비스 이용에 불편을 드려 죄송합니다");
      
      const allText = html.replace(/\s+/g, " ");
      diagnostics.contains = {
        normal: allText.includes("평년"),
        yesterday: allText.includes("어제"),
        today: allText.includes("오늘"),
        tomorrow: allText.includes("내일"),
        minTemp: allText.includes("최저기온"),
        maxTemp: allText.includes("최고기온"),
        exampleValue: ["20.3", "24.6", "6.0", "12.9"].some(v => allText.includes(v))
      };

      diagnostics.containsTempTable = allText.includes("table-col whitespaced") && 
                                     allText.includes("평년(오늘)") && 
                                     allText.includes("최저기온") && 
                                     allText.includes("최고기온");

      diagnostics.containsServiceErrorPage = hasServiceErrorPhrase && !diagnostics.containsTempTable;

      const tables = $("table");
      diagnostics.tableCount = tables.length;

      const candidateTables = tables.filter((_, el) => {
        const text = $(el).text();
        return ["평년", "최저기온", "최고기온", "어제", "오늘", "내일"].some(k => text.includes(k));
      });
      diagnostics.candidateTableCount = candidateTables.length;

      diagnostics.tableTextSamples = tables.slice(0, 10).map((_, el) => $(el).text().replace(/\s+/g, " ").trim().slice(0, 1000)).get();
      diagnostics.scriptSrcSamples = $("script[src]").slice(0, 20).map((_, el) => $(el).attr("src")).get();
      diagnostics.linkHrefSamples = $("link[href]").slice(0, 20).map((_, el) => $(el).attr("href")).get();

      if (diagnostics.containsTempTable) {
        diagnostics.verdict = "cookie_free_fetch_success";
      } else if (diagnostics.containsServiceErrorPage) {
        diagnostics.verdict = "cookie_free_fetch_failed_service_error_page";
      } else {
        diagnostics.verdict = "cookie_free_fetch_failed_other";
      }

    } catch (err: any) {
      clearTimeout(timeoutId);
      diagnostics.verdict = "cookie_free_fetch_failed_other";
      diagnostics.reason = String(err);
    }

    return diagnostics;
  }

  function getKstNow() {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);

    const year = kst.getUTCFullYear();
    const month = pad2(kst.getUTCMonth() + 1);
    const day = pad2(kst.getUTCDate());
    const hour = pad2(kst.getUTCHours());
    const minute = pad2(kst.getUTCMinutes());
    const second = pad2(kst.getUTCSeconds());

    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
      ymd: `${year}${month}${day}`,
      hourNumber: Number(hour),
      iso: `${year}-${month}-${day}T${hour}:${minute}:${second}+09:00`,
      label: `${year}-${month}-${day} ${hour}:${minute}:${second} KST`
    };
  }

  const isValidYmdhm = (value: string) => {
    const raw = String(value || "").trim();
    if (!/^\d{12}$/.test(raw)) return false;
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(4, 6));
    const day = Number(raw.slice(6, 8));
    const hour = Number(raw.slice(8, 10));
    const minute = Number(raw.slice(10, 12));
    if (year < 2000 || year > 2100) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > 31) return false;
    if (hour < 0 || hour > 23) return false;
    if (minute < 0 || minute > 59) return false;
    return true;
  };

  const formatYmdhm = (value: string) => {
    if (!isValidYmdhm(value)) return null;
    const raw = String(value).trim();
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
  };

  const formatDateLabel = (tm: string) => formatYmdhm(tm) || tm;

  const getTargetForecastDateByKST = (kstNow: ReturnType<typeof getKstNow>) => {
    if (kstNow.hourNumber < 12) {
      return {
        date: kstNow.ymd,
        label: "오늘",
        reason: "오전 조회이므로 오늘 예상 낮 최고기온 표시"
      };
    } else {
      const tomorrowDate = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 + 86400000);
      const y = tomorrowDate.getUTCFullYear();
      const m = pad2(tomorrowDate.getUTCMonth() + 1);
      const d = pad2(tomorrowDate.getUTCDate());
      return {
        date: `${y}${m}${d}`,
        label: "내일",
        reason: "오후 조회이므로 내일 예상 낮 최고기온 표시"
      };
    }
  };

  // Land Forecast Helpers
  function parseLandForecastRows(rawText: string) {
    return rawText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .filter(line => !line.startsWith("#"))
      .filter(line => /^[0-9A-Z]/.test(line))
      .map(line => {
        const cols = line.split(/\s+/);
        if (cols.length < 13) return null;
        return {
          rawLine: line,
          REG_ID: cols[0],
          TM_FC: cols[1],
          TM_EF: cols[2],
          MOD: cols[3],
          NE: cols[4],
          STN: cols[5],
          TA: cols[12]
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }

  function isValidForecastTemp(value: any) {
    const raw = String(value || "").trim();
    if (raw === "" || raw === "-99" || raw === "-99.0" || raw === "-9" || raw === "-9.0") {
      return false;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n > -80 && n < 80;
  }

  const fetchExpectedHighs = async (targetYmd: string) => {
    const authKey = process.env.KMA_AUTH_KEY;
    const targetTmEf = `${targetYmd}1200`;
    
    const tryFetch = async (apiUrl: string) => {
      const url = new URL(apiUrl);
      url.searchParams.set("disp", "0");
      url.searchParams.set("help", "1");
      url.searchParams.set("authKey", authKey!);
      
      const now = new Date(new Date().getTime() + 9 * 60 * 60 * 1000);
      const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const tmfc2 = `${now.getUTCFullYear()}${pad2(now.getUTCMonth()+1)}${pad2(now.getUTCDate())}${pad2(now.getUTCHours())}00`;
      const tmfc1 = `${yesterday.getUTCFullYear()}${pad2(yesterday.getUTCMonth()+1)}${pad2(yesterday.getUTCDate())}${pad2(yesterday.getUTCHours())}00`;
      
      url.searchParams.set("tmfc1", tmfc1);
      url.searchParams.set("tmfc2", tmfc2);

      const text = await fetchKmaText(url.toString());
      return parseLandForecastRows(text);
    };

    let rows: any[] = [];
    let apiUsed = "fct_afs_dl2.php";
    try {
      rows = await tryFetch("https://apihub.kma.go.kr/api/typ01/url/fct_afs_dl2.php");
    } catch (err) {
      console.warn("[weather-api] fct_afs_dl2 failed, falling back to fct_afs_dl", err);
      apiUsed = "fct_afs_dl.php (fallback)";
      try {
        rows = await tryFetch("https://apihub.kma.go.kr/api/typ01/url/fct_afs_dl.php");
      } catch (err2) {
        console.error("[weather-api] Land forecast fetch failed", err2);
      }
    }

    if (rows.length === 0) return { apiUsed, latestTmFc: null, targetTmEf, results: null };

    const tmFcList = rows.map(r => Number(r.TM_FC));
    const latestTmFc = Math.max(...tmFcList).toString();
    const latestRows = rows.filter(r => r.TM_FC === latestTmFc);

    const cityResults = Object.entries(forecastRegionMap).map(([key, config]) => {
      const row = latestRows.find(r => r.REG_ID === config.regId && r.TM_EF === targetTmEf && isValidForecastTemp(r.TA));
      if (!row) {
        return { name: config.name, regId: config.regId, value: null, label: "자료 없음", matched: false };
      }
      const val = Number(row.TA);
      return {
        name: config.name,
        regId: config.regId,
        value: val,
        label: `${val}℃`,
        matched: true,
        tmFc: row.TM_FC,
        tmEf: row.TM_EF,
        tmFcLabel: formatYmdhm(row.TM_FC),
        tmEfLabel: formatYmdhm(row.TM_EF),
        source: apiUsed
      };
    });

    return { apiUsed, latestTmFc, targetTmEf, results: cityResults };
  };

  function extractRainfallText(text: string | null) {
    if (!text) return null;
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex(line =>
      line.includes("예상 강수량") || line.includes("예상 적설")
    );
    if (start === -1) return null;
    const result = [];
    for (let i = start; i < lines.length; i++) {
      const line = lines[i].trim();
      if (i > start && (line.startsWith("○") || line.startsWith("□"))) break;
      result.push(line);
    }
    return result.join("\n").trim();
  }

  function extractHeadline(text: string | null) {
    if (!text) return null;
    const lines = text.split(/\r?\n/);
    const summaryLine = lines.find(l => l.trim().startsWith("□"));
    if (summaryLine) {
      let headline = summaryLine.replace(/[□\(\)\s]*종합[□\(\)\s]*/, "").replace(/^□\s*/, "").trim();
      if (headline.length > 100) headline = headline.substring(0, 97) + "...";
      return headline;
    }
    const firstLine = lines.find(l => l.trim().length > 0) || "";
    let headline = firstLine.trim();
    if (headline.length > 100) headline = headline.substring(0, 97) + "...";
    return headline;
  }

  const getBaseTimeCandidates = (kstNow: ReturnType<typeof getKstNow>) => {
    const hours = [2, 5, 8, 11, 14, 17, 20, 23];
    const currentHour = kstNow.hourNumber;
    const currentMinute = Number(kstNow.minute);

    let latestIdx = -1;
    // 20-minute buffer: e.g., 14:00~14:19 uses 11:00. 14:20+ uses 14:00.
    for (let i = 0; i < hours.length; i++) {
      if (currentHour > hours[i] || (currentHour === hours[i] && currentMinute >= 20)) {
        latestIdx = i;
      }
    }

    const candidates: { baseDate: string; baseTime: string }[] = [];
    
    if (latestIdx === -1) {
      // Before 02:20 today, use yesterday's cycles
      const yesterdayDate = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 - 86400000);
      const y = yesterdayDate.getUTCFullYear();
      const m = pad2(yesterdayDate.getUTCMonth() + 1);
      const d = pad2(yesterdayDate.getUTCDate());
      const yDate = `${y}${m}${d}`;
      candidates.push({ baseDate: yDate, baseTime: "2300" });
      candidates.push({ baseDate: yDate, baseTime: "2000" });
      candidates.push({ baseDate: yDate, baseTime: "1700" });
      candidates.push({ baseDate: yDate, baseTime: "1400" });
    } else {
      const todayDate = kstNow.ymd;
      // Push from current down
      for (let i = latestIdx; i >= 0; i--) {
        candidates.push({ baseDate: todayDate, baseTime: `${String(hours[i]).padStart(2, '0')}00` });
      }
      // If needed more, go to yesterday
      const yesterdayDate = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 - 86400000);
      const y = yesterdayDate.getUTCFullYear();
      const m = pad2(yesterdayDate.getUTCMonth() + 1);
      const d = pad2(yesterdayDate.getUTCDate());
      const yDate = `${y}${m}${d}`;
      candidates.push({ baseDate: yDate, baseTime: "2300" });
      candidates.push({ baseDate: yDate, baseTime: "2000" });
    }

    return candidates.slice(0, 5); 
  };

  async function buildWeatherSituation(authKey: string) {
    try {
      const sitUrl = new URL("https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstMsgService/getWthrSituation");
      sitUrl.searchParams.set("pageNo", "1");
      sitUrl.searchParams.set("numOfRows", "10");
      sitUrl.searchParams.set("dataType", "XML");
      sitUrl.searchParams.set("stnId", "143");
      sitUrl.searchParams.set("authKey", authKey);

      const sitRes = await fetch(sitUrl.toString());
      if (!sitRes.ok) throw new Error(`Situation API failed: ${sitRes.status}`);
      
      const sitXml = await sitRes.text();
      const p = new XMLParser({ ignoreAttributes: false, trimValues: true, removeNSPrefix: true }).parse(sitXml);
      const items = p?.response?.body?.items?.item;
      const item = Array.isArray(items) ? items.sort((a: any, b: any) => String(b.tmFc || b.tmfc).localeCompare(String(a.tmFc || a.tmfc)))[0] : items;
      
      if (!item) return null;

      const sitText = String(item.wfSv1 || item.wfSv || item.wf || item.weather || "");
      const tempSumObj = await fetchAndParseTempTable();
      const tempSumText = tempSumObj?.tempSummaryText || "";
      const temperatureTable = tempSumObj?.temperatureTable || null;
      const dispSitText = [sitText, tempSumText].filter(Boolean).join("\n\n");
      const tmFc = String(item.tmFc || item.tmfc || "");

      return {
        status: "ok",
        stnId: "143",
        stnName: "대구·경북",
        issuedAt: tmFc,
        issuedAtLabel: formatYmdhm(tmFc),
        periodTitle: "오늘~글피",
        situationText: sitText,
        tempSummaryText: tempSumText,
        displaySituationText: dispSitText,
        temperatureTable,
        headline: extractHeadline(sitText),
        rainfallText: extractRainfallText(sitText),
        warningText: String(item.wn || "") || null,
        preWarningText: String(item.wr || "") || null
      };
    } catch (e) {
      console.error("buildWeatherSituation failed", e);
      return null;
    }
  }

  function isValidAmount(value: any) {
    const n = Number(value);
    if (!Number.isFinite(n)) return false;
    // KMA missing value codes
    if (n === -9 || n === -9.0 || n === -99 || n === -99.0 || n === -999 || n === -999.0) return false;
    if (n < 0) return false;
    return true;
  }

  function toAmount(value: any) {
    return isValidAmount(value) ? Number(value) : 0;
  }

  async function buildPrecipitationSummary(authKey: string, start?: string, end?: string) {
    const kstNow = getKstNow();
    const todayYmd = kstNow.ymd;
    const defaultStart = todayYmd + "0000";
    
    let tm2Hour = kstNow.hourNumber;
    if (Number(kstNow.minute) < 10) tm2Hour -= 1;
    let tm2DateStr = todayYmd;
    if (tm2Hour < 0) {
      const yesterday = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 - 86400000);
      tm2DateStr = `${yesterday.getUTCFullYear()}${pad2(yesterday.getUTCMonth() + 1)}${pad2(yesterday.getUTCDate())}`;
      tm2Hour = 23;
    }
    const defaultEnd = `${tm2DateStr}${pad2(tm2Hour)}00`;

    const tm1 = start || defaultStart;
    const tm2 = end || defaultEnd;

    const isDefaultToday = tm1 === defaultStart;
    const { daeguGyeongbukAsosStations } = await import("./src/data/daeguGyeongbukAsosStations.ts");
    const stationMap = new Map(daeguGyeongbukAsosStations.map(s => [s.stn, s.name]));

    const formatDateLabel = (tm: string) => {
      if (!tm || tm.length < 12) return tm;
      return `${tm.substring(0, 4)}-${tm.substring(4, 6)}-${tm.substring(6, 8)} ${tm.substring(8, 10)}:${tm.substring(10, 12)}`;
    };

    try {
      let results: any[] = [];
      let yeongjuAudit: any = null;
      let foreign83Audit: any[] = [];
      const YEONGJU_STN = "272"; // Correct STN for Yeongju
      const MOOKPO_STN = "165";
      const CHEONGJU_STN = "131";

      if (isDefaultToday) {
        const url = new URL("https://apihub.kma.go.kr/api/typ01/url/kma_sfctm2.php");
        url.searchParams.set("tm", tm2);
        url.searchParams.set("stn", "0");
        url.searchParams.set("help", "1");
        url.searchParams.set("authKey", authKey);

        const rawText = await fetchWithTimeout(url.toString(), 15000);
        const allRows = parseSfctmRows(rawText);
        
        // Audit 8.3mm across all stations to find culprits
        foreign83Audit = allRows
          .filter(r => toAmount(r.RN_DAY) === 8.3)
          .map(r => ({ stn: r.STN, rnDay: r.RN_DAY }));

        // Debug Yeongju explicitly
        const yeongjuRows = allRows.filter(r => r.STN === YEONGJU_STN || r.STN === CHEONGJU_STN);
        yeongjuAudit = {
          currentStationMap: Array.from(stationMap.entries()).filter(([k, v]) => v === "영주").map(([k, v]) => ({ stn: k, name: v })),
          rows: yeongjuRows.map(r => ({
            stn: r.STN,
            tm: r.TM,
            rnDay: r.RN_DAY,
            amount: toAmount(r.RN_DAY),
            source: r.STN === YEONGJU_STN ? "REAL_YEONGJU" : (r.STN === CHEONGJU_STN ? "CHEONGJU_ID_MISMATCH" : "UNKNOWN")
          }))
        };

        results = daeguGyeongbukAsosStations.map(station => {
          const row = allRows.find(r => r.STN === station.stn);
          if (!row) {
            return { name: station.name, stn: station.stn, status: "none", amount: 0, label: "자료 없음", lastObservedAtLabel: tm2.substring(8, 10) + ":" + tm2.substring(10, 12), snowfallAmount: 0, dailySnowfall: 0, snowDepth: 0, snowDepthLabel: "없음" };
          }
          
          const rain = toAmount(row.RN_DAY);
          const snow3hr = toAmount(row.SD_HR3);
          const snowDay = toAmount(row.SD_DAY);
          const snowTot = toAmount(row.SD_TOT);

          return {
            name: station.name,
            stn: station.stn,
            amount: rain,
            label: rain > 0 ? `${rain.toFixed(1)} mm` : "없음",
            rawAmount: row.RN_DAY,
            sourceField: "RN_DAY",
            snowfallAmount: snow3hr,
            snowfallLabel: snow3hr > 0 ? `${snow3hr.toFixed(1)} cm` : "없음",
            dailySnowfall: snowDay,
            dailySnowfallLabel: snowDay > 0 ? `${snowDay.toFixed(1)} cm` : "없음",
            snowDepth: snowTot,
            snowDepthLabel: snowTot > 0 ? `${snowTot.toFixed(1)} cm` : "없음",
            lastObservedAtLabel: tm2.substring(8, 10) + ":" + tm2.substring(10, 12),
            status: rain > 0 || snow3hr > 0 || snowDay > 0 || snowTot > 0 ? "observed" : "none"
          };
        });
      } else {
        const promises = daeguGyeongbukAsosStations.map(async station => {
          try {
            const url = new URL("https://apihub.kma.go.kr/api/typ01/url/kma_sfctm3.php");
            url.searchParams.set("tm1", tm1);
            url.searchParams.set("tm2", tm2);
            url.searchParams.set("stn", station.stn);
            url.searchParams.set("help", "1");
            url.searchParams.set("authKey", authKey);

            const rawText = await fetchWithTimeout(url.toString(), 8000);
            const rows = parseSfctmRows(rawText);

            if (rows.length === 0) {
              return { name: station.name, stn: station.stn, status: "none", amount: 0, label: "없음", lastObservedAtLabel: tm2.substring(8, 10) + ":" + tm2.substring(10, 12), snowfallAmount: 0, dailySnowfall: 0, snowDepth: 0, snowDepthLabel: "없음" };
            }

            const rainSum = rows.reduce((acc, r) => acc + toAmount(r.RN), 0);
            const snow3hrMax = Math.max(...rows.map(r => toAmount(r.SD_HR3)));
            
            const lastRow = rows[rows.length - 1];
            const snowDayLast = toAmount(lastRow.SD_DAY);
            const snowTotLast = toAmount(lastRow.SD_TOT);

            return {
              name: station.name,
              stn: station.stn,
              amount: Math.round(rainSum * 10) / 10,
              label: rainSum > 0 ? `${rainSum.toFixed(1)} mm` : "없음",
              sourceField: "RN_SUM",
              snowfallAmount: snow3hrMax,
              snowfallLabel: snow3hrMax > 0 ? `${snow3hrMax.toFixed(1)} cm` : "없음",
              dailySnowfall: snowDayLast,
              dailySnowfallLabel: snowDayLast > 0 ? `${snowDayLast.toFixed(1)} cm` : "없음",
              snowDepth: snowTotLast,
              snowDepthLabel: snowTotLast > 0 ? `${snowTotLast.toFixed(1)} cm` : "없음",
              lastObservedAtLabel: tm2.substring(8, 10) + ":" + tm2.substring(10, 12),
              status: rainSum > 0 || snow3hrMax > 0 || snowDayLast > 0 || snowTotLast > 0 ? "observed" : "none"
            };
          } catch (err) {
            return { name: station.name, stn: station.stn, status: "error", amount: 0, label: "조회 실패", lastObservedAtLabel: "실패" };
          }
        });

        const settled = await Promise.allSettled(promises);
        results = settled.map((s, idx) => s.status === "fulfilled" ? s.value : { 
          name: daeguGyeongbukAsosStations[idx].name, 
          stn: daeguGyeongbukAsosStations[idx].stn, 
          status: "error", 
          label: "조회 실패",
          lastObservedAtLabel: "실패"
        });
      }

      const rainTop5 = [...results]
        .filter(r => r.amount > 0)
        .sort((a, b) => {
          if (b.amount !== a.amount) return b.amount - a.amount;
          return a.name.localeCompare(b.name, "ko");
        })
        .slice(0, 5)
        .map((r, i) => {
           // Final sanity check for TOP 5 items
           const expectedName = stationMap.get(r.stn);
           if (r.name !== expectedName) {
             console.error(`CRITICAL DATA MISMATCH: Station ${r.stn} name is ${r.name}, but expected ${expectedName}`);
           }
           if (r.amount === 8.3 && ![YEONGJU_STN, "143", "136", "138"].includes(r.stn)) {
              if (!stationMap.has(r.stn)) {
                 console.error(`CRITICAL SECURITY FAILURE: Non-DG station ${r.stn} (${r.name}) with 8.3mm passed into TOP 5`);
              }
           }
           return { rank: i + 1, ...r };
        });

      const snowTop5 = [...results]
        .filter(r => r.snowfallAmount > 0 || r.snowDepth > 0 || r.dailySnowfall > 0)
        .sort((a, b) => {
          const bVal = Math.max(b.snowfallAmount || 0, b.dailySnowfall || 0);
          const aVal = Math.max(a.snowfallAmount || 0, a.dailySnowfall || 0);
          if (bVal !== aVal) return bVal - aVal;
          if (b.snowDepth !== a.snowDepth) return (b.snowDepth || 0) - (a.snowDepth || 0);
          return a.name.localeCompare(b.name, "ko");
        })
        .slice(0, 5)
        .map((r, i) => ({ rank: i + 1, ...r }));

      const keyStnIds = ["143", "136", "138"];
      const keyStationsRaw = keyStnIds.map(sid => {
        const res = results.find(r => r.stn === sid);
        if (res) return res;
        return { name: sid === "143" ? "대구" : sid === "136" ? "안동" : "포항", stn: sid, status: "no_data", amount: 0, label: "자료 없음", lastObservedAtLabel: tm2.substring(8, 10) + ":" + tm2.substring(10, 12) };
      });

      const startLabel = formatDateLabel(tm1);
      const endLabel = formatDateLabel(tm2);

      return {
        base: { updatedAt: kstNow.iso, updatedAtLabel: kstNow.label, source: "KMA APIHub ASOS (SFCTM)" },
        period: { 
          start: tm1, 
          end: tm2, 
          startLabel, 
          endLabel, 
          label: `${startLabel} ~ ${endLabel} KST`
        },
        dataMode: "real",
        results,
        rainfall: {
          status: "ok",
          summary: rainTop5.length > 0 
            ? `선택 기간 중 강우량이 가장 많은 곳은 ${rainTop5[0].name} ${rainTop5[0].label}입니다.`
            : `선택 기간 중 대구·경북 ASOS 주요 지점에서 관측된 강우는 없습니다.`,
          top3: rainTop5.slice(0, 3),
          top5: rainTop5,
          keyStations: keyStationsRaw
        },
        snowfall: {
          status: "ok",
          summary: snowTop5.length > 0
            ? `선택 기간 중 강설이 가장 많은 곳은 ${snowTop5[0].name} ${snowTop5[0].snowfallLabel}입니다.`
            : `선택 기간 중 대구·경북 ASOS 주요 지점에서 관측된 강설은 없습니다.`,
          top3: snowTop5.slice(0, 3),
          top5: snowTop5,
          keyStations: keyStationsRaw
        },
        yeongjuDebug: yeongjuAudit,
        foreign83Debug: {
          allFound: foreign83Audit,
          includedInTop5: rainTop5.filter(x => x.amount === 8.3).map(x => ({ stn: x.stn, name: x.name }))
        }
      };
    } catch (error) {
      console.error("buildPrecipitationSummary failed", error);
      return null;
    }
  }

    const isValidTemperature = (value: any) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return false;
      if (n === -9 || n === -9.0 || n === -99 || n === -99.0 || n === -999 || n === -999.0) return false;
      if (n < -50 || n > 50) return false;
      return true;
    };

    const formatKmaHm = (value: any) => {
      const raw = String(value || "").trim();
      if (!raw || raw === "-9" || raw === "-99" || raw === "-999" || raw === "-9999") return "";
      const padded = raw.padStart(4, "0");
      if (padded.length > 4) return "";
      const hh = padded.slice(0, 2);
      const mm = padded.slice(2, 4);
      if (Number(hh) > 23 || Number(mm) > 59) return "";
      return `${hh}:${mm}`;
    };

    const getObservationTargets = (kstNow: any) => {
      const observedDate = kstNow.ymd;
      const today0300 = observedDate + "0300";
      
      let tm2Hour = kstNow.hourNumber;
      if (Number(kstNow.minute) < 10) tm2Hour -= 1;
      let tm2DateStr = observedDate;
      if (tm2Hour < 0) {
        const yesterday = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 - 86400000);
        tm2DateStr = `${yesterday.getUTCFullYear()}${pad2(yesterday.getUTCMonth() + 1)}${pad2(yesterday.getUTCDate())}`;
        tm2Hour = 23;
      }
      const tm2 = `${tm2DateStr}${pad2(tm2Hour)}00`;
      return { observedDate, tm1: today0300, tm2 };
    };

    const fetchObservationForCity = async (loc: {name: string, stn: string}, observedDate: string, tm1: string, tm2: string, authKey: string) => {
      let result = {
        name: loc.name,
        stn: loc.stn,
        actualTmax: null as number | null,
        actualTmaxTime: null as string | null,
        actualTmin: null as number | null,
        actualTminTime: null as string | null,
        observationSource: "none",
        observationSourceLabel: "관측 자료 없음",
        observationStatus: "no_data",
        daytimeTmax: null as number | null,
        daytimeTmaxTime: null as string | null,
        daytimeTmaxSourceField: "none",
        morningTmin: null as number | null,
        morningTminTime: null as string | null,
        morningTminSourceField: "none",
        fallbackUsed: false,
        diagnostics: {
          apiUsed: "none",
          rawLineSample: null as string | null,
          rawPartsLength: 0,
          rawFields: {} as any,
          parsedIndexMap: {
            TM: 0, STN: 1, TA_AVG: 10, TA_MAX: 11, TA_MAX_TM: 12, TA_MIN: 13, TA_MIN_TM: 14
          }
        }
      };

      try {
        // 1. Primary: Daily Period Data (kma_sfcdd3.php - Space separated fixed-width)
        const dailyUrl = new URL("https://apihub.kma.go.kr/api/typ01/url/kma_sfcdd3.php");
        dailyUrl.searchParams.set("tm1", observedDate);
        dailyUrl.searchParams.set("tm2", observedDate);
        dailyUrl.searchParams.set("stn", loc.stn);
        dailyUrl.searchParams.set("help", "1");
        dailyUrl.searchParams.set("authKey", authKey);
        
        result.diagnostics.apiUsed = "kma_sfcdd3.php";
        const text = await fetchKmaText(dailyUrl.toString());
        const allLines = text.split("\n").map(l => l.trim()).filter(l => l !== "");
        
        // Find data row: starts with 8 digits date followed by space and station number
        const dataRow = allLines.find(l => !l.startsWith("#") && /^\d{8}\s+\d+/.test(l));
        
        if (dataRow) {
          result.diagnostics.rawLineSample = dataRow;
          const parts = dataRow.split(/\s+/);
          result.diagnostics.rawPartsLength = parts.length;

          if (parts.length >= 15) {
            const rawTaMax = parts[11];
            const rawTaMaxTm = parts[12];
            const rawTaMin = parts[13];
            const rawTaMinTime = parts[14];

            result.diagnostics.rawFields = {
              TA_AVG: parts[10],
              TA_MAX: rawTaMax,
              TA_MAX_TM: rawTaMaxTm,
              TA_MIN: rawTaMin,
              TA_MIN_TM: rawTaMinTime
            };

            if (isValidTemperature(rawTaMax)) {
              result.daytimeTmax = Number(rawTaMax);
              result.daytimeTmaxTime = formatKmaHm(rawTaMaxTm);
              result.daytimeTmaxSourceField = "TA_MAX";
              result.actualTmax = result.daytimeTmax;
              result.actualTmaxTime = result.daytimeTmaxTime;
            }

            if (isValidTemperature(rawTaMin)) {
              result.morningTmin = Number(rawTaMin);
              result.morningTminTime = formatKmaHm(rawTaMinTime);
              result.morningTminSourceField = "TA_MIN";
              result.actualTmin = result.morningTmin;
              result.actualTminTime = result.morningTminTime;
            }

            if (result.daytimeTmax !== null || result.morningTmin !== null) {
              result.observationSourceLabel = "ASOS 일자료 기준";
              result.observationStatus = "ok";
              return result;
            }
          }
        }
      } catch (e) {
        console.error(`[${loc.name}] sfcdd3 fetch error`, e);
      }

      // 2. Fallback: Hourly (kma_sfctm3.php)
      if (result.observationStatus !== "ok") {
        try {
          const hourlyUrl = new URL("https://apihub.kma.go.kr/api/typ01/url/kma_sfctm3.php");
          hourlyUrl.searchParams.set("tm1", tm1);
          hourlyUrl.searchParams.set("tm2", tm2);
          hourlyUrl.searchParams.set("stn", loc.stn);
          hourlyUrl.searchParams.set("authKey", authKey);
          
          result.diagnostics.apiUsed = "kma_sfctm3.php (fallback)";
          const hText = await fetchKmaText(hourlyUrl.toString());
          const hLines = hText.split("\n").filter(l => !l.startsWith("#") && l.trim() !== "");
          const obsData = hLines.map(line => {
            const cols = line.trim().split(/\s+/);
            if (cols.length < 12) return null;
            const ta = parseFloat(cols[11]);
            return isValidTemperature(ta) ? { tm: cols[0], ta } : null;
          }).filter((d): d is {tm: string, ta: number} => d !== null);

          if (obsData.length > 0) {
            const morningRows = obsData.filter(d => {
              const h = Number(d.tm.substring(8, 10));
              return h >= 3 && h <= 9;
            });
            if (morningRows.length > 0) {
              const minO = morningRows.reduce((a, b) => a.ta < b.ta ? a : b);
              result.morningTmin = minO.ta;
              result.morningTminTime = formatKmaHm(minO.tm.substring(8, 12));
              result.morningTminSourceField = "TA";
            }

            const daytimeRows = obsData.filter(d => Number(d.tm.substring(8, 10)) >= 9);
            if (daytimeRows.length > 0) {
              const maxO = daytimeRows.reduce((a, b) => a.ta > b.ta ? a : b);
              result.daytimeTmax = maxO.ta;
              result.daytimeTmaxTime = formatKmaHm(maxO.tm.substring(8, 12));
              result.daytimeTmaxSourceField = "TA";
            }

            result.observationSourceLabel = "ASOS 시간자료 기준";
            result.observationStatus = "ok";
            result.fallbackUsed = true;
          }
        } catch (e) {
          console.error(`[${loc.name}] Hourly fallback error`, e);
        }
      }

      return result;
    };


  // API Route: Get Weather Dashboard Summary (Forecast + Observation)
  app.get("/api/weather/dashboard-summary", async (req, res) => {
    const kstNow = getKstNow();
    const { precipStart, precipEnd } = req.query;
    const authKey = process.env.KMA_AUTH_KEY;
    if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

    const targets = getObservationTargets(kstNow);
    const forecastTarget = getTargetForecastDateByKST(kstNow);
    const forecastData = await fetchExpectedHighs(forecastTarget.date);

    const locations = [
      { name: "대구", stn: "143" },
      { name: "안동", stn: "136" },
      { name: "포항", stn: "138" },
    ];

    try {
      const observationResults = await Promise.all(locations.map(loc => 
        fetchObservationForCity(loc, targets.observedDate, targets.tm1, targets.tm2, authKey)
      ));

      const results = locations.map((loc, idx) => {
        const o = observationResults[idx];
        const f = forecastData.results?.find(fr => fr.name === loc.name);
        
        return {
          name: loc.name,
          stn: loc.stn,
          forecastTmax: f?.value ?? null,
          forecastTmaxDate: f?.tmEf?.substring(0, 8) ?? null,
          forecastTmaxTime: f?.tmEf?.substring(8, 12) ?? null,
          actualTmax: o.actualTmax,
          actualTmaxTime: o.actualTmaxTime,
          actualTmin: o.actualTmin,
          actualTminTime: o.actualTminTime,
          
          daytimeTmax: o.daytimeTmax,
          daytimeTmaxTime: o.daytimeTmaxTime,
          daytimeTmaxSourceField: o.daytimeTmaxSourceField,
          morningTmin: o.morningTmin,
          morningTminTime: o.morningTminTime,
          morningTminSourceField: o.morningTminSourceField,
          representativeTempSourceLabel: o.observationSourceLabel,
          representativeTempStatus: o.observationStatus,
          fallbackUsed: o.fallbackUsed,

          observationSource: o.observationSource,
          observationSourceLabel: o.observationSourceLabel,
          unit: "℃",
          status: {
            forecast: f?.matched ? "ok" : "no_data",
            observation: o.observationStatus
          },
          forecastInfo: f ? {
            tmFc: f.tmFc,
            tmEf: f.tmEf,
            tmFcLabel: f.tmFcLabel,
            tmEfLabel: f.tmEfLabel,
            source: f.source
          } : null
        };
      });

      const anyProvisional = results.some(r => r.observationSource === "hourly_fallback");

      // Also fetch situation to include in dashboard summary
      const weatherSituation = await buildWeatherSituation(authKey);

      // Fetch Precipitation Summary
      const precipitationSummary = await buildPrecipitationSummary(authKey, precipStart as string, precipEnd as string);

      return res.json({
        base: {
          baseDate: forecastData.latestTmFc?.substring(0, 8) ?? null,
          baseTime: forecastData.latestTmFc?.substring(8, 12) ?? null,
          updatedAt: kstNow.iso,
          updatedAtLabel: kstNow.label,
          source: {
            forecast: forecastData.apiUsed,
            observation: anyProvisional ? "KMA APIHub ASOS (Hourly Fallback Mixed)" : "KMA APIHub ASOS kma_sfcdd"
          }
        },
        forecastTarget,
        observationTarget: {
          date: targets.observedDate,
          label: "오늘",
          note: anyProvisional 
            ? "일부 지역은 당일 일자료 미반영으로 시간자료 기준 임시값 표시" 
            : "오늘 일 최고·최저 기온 기상청 일자료 공식값 기준"
        },
        locations: results,
        weatherSituation,
        precipitationSummary
      });

    } catch (error) {
      console.error("Dashboard API Error:", error);
      return res.status(503).json({ error: "기상청 서비스 통신 중 오류가 발생했습니다." });
    }
  });

  // Keep old route for backward compatibility but redirect to summary logic or just keep as is
  app.get("/api/weather/today-tmax", async (req, res) => {
    // For legacy support, we can just call the same logic
    req.url = "/api/weather/dashboard-summary";
    return app._router.handle(req, res, () => {});
  });

  // SFCTM Parsing Helpers
  function toValidNumber(value: any): number | null {
    if (value === null || value === undefined) return null;
    const raw = String(value).trim();
    if (
      raw === "" ||
      raw === "-" ||
      raw === "-9" ||
      raw === "-9.0" ||
      raw === "-99" ||
      raw === "-99.0" ||
      raw === "-999" ||
      raw === "-999.0"
    ) {
      return null;
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return n;
  }

  function selectRepresentativeTemperatureFields(rawObservation: any, existingLocation: any) {
    const dytm = toValidNumber(rawObservation?.DYTM_TMX);
    const daytimeTmax = dytm !== null
      ? dytm
      : toValidNumber(existingLocation?.actualTmax);

    const mrng = toValidNumber(rawObservation?.MRNG_TMN);
    const morningTmin = mrng !== null
      ? mrng
      : toValidNumber(existingLocation?.actualTmin);

    return {
      daytimeTmax,
      daytimeTmaxTime: dytm !== null ? formatKmaHm(rawObservation.DYTM_TMX_TM) : existingLocation?.actualTmaxTime,
      daytimeTmaxSourceField: dytm !== null ? "DYTM_TMX" : (toValidNumber(existingLocation?.actualTmax) !== null ? "actualTmax_fallback" : "none"),

      morningTmin,
      morningTminTime: mrng !== null ? formatKmaHm(rawObservation.MRNG_TMN_TM) : existingLocation?.actualTminTime,
      morningTminSourceField: mrng !== null ? "MRNG_TMN" : (toValidNumber(existingLocation?.actualTmin) !== null ? "actualTmin_fallback" : "none"),

      fallbackUsed: dytm === null || mrng === null
    };
  }

  function parseSfctmRows(rawText: string) {
    return rawText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => {
        if (!line || line.startsWith("#")) return false;
        // Check if starts with 12 digit date followed by whitespace and then station number
        return /^\d{12}\s+\d+/.test(line);
      })
      .map(line => {
        const cols = line.split(/\s+/);
        if (cols.length < 22) return null;
        return {
          TM: cols[0],
          STN: cols[1],
          TA: cols[11],
          RN: cols[15],
          RN_DAY: cols[16],
          SD_HR3: cols[19],
          SD_DAY: cols[20],
          SD_TOT: cols[21],
          DYTM_TMX: cols[23],
          DYTM_TMX_TM: cols[24],
          MRNG_TMN: cols[25],
          MRNG_TMN_TM: cols[26]
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
  }


  // API Route: Weather Situation (Daegu/Gyeongbuk)
  app.get("/api/weather/situation", async (req, res) => {
    const authKey = process.env.KMA_AUTH_KEY;
    if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

    try {
      const weatherSituation = await buildWeatherSituation(authKey);

      if (!weatherSituation) {
        return res.json({
          weatherSituation: {
            status: "no_data",
            stnId: "143",
            stnName: "대구·경북"
          }
        });
      }

      return res.json({
        weatherSituation: {
          ...weatherSituation,
          source: "KMA APIHub VilageFcstMsgService/getWthrSituation",
          updatedAt: getKstNow().iso,
          updatedAtLabel: getKstNow().label
        }
      });
    } catch (err) {
      console.error("Situation fetch error:", err);
      return res.status(500).json({ error: "기상개황 정보를 불러오지 못했습니다." });
    }
  });

  // API Route: Precipitation and Snowfall Summary
  app.get("/api/weather/precipitation-summary", async (req, res) => {
    const { start, end } = req.query;
    const authKey = process.env.KMA_AUTH_KEY;
    if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

    try {
      const summary = await buildPrecipitationSummary(authKey, start as string, end as string);
      if (!summary) return res.status(500).json({ error: "Failed to build precipitation summary" });
      return res.json(summary);
    } catch (error) {
      console.error("Regional Precip Error:", error);
      return res.status(500).json({ error: "실시간 강우·적설 데이터를 불러오지 못했습니다." });
    }
  });

  // Weather Warning Helpers
  const warningRegionMap: Record<string, any> = {};
  warningRegions.forEach(r => {
    warningRegionMap[r.regId] = r;
  });

  const normalizeWarningType = (wrn: string) => {
    const value = String(wrn || "").trim();
    const map: Record<string, string> = {
      W: "강풍", R: "호우", C: "한파", D: "건조", O: "폭풍해일",
      N: "지진해일", V: "풍랑", T: "태풍", S: "대설", Y: "황사", H: "폭염", F: "안개"
    };
    return map[value] || value;
  };

  const normalizeWarningLevel = (lvl: string) => {
    const value = String(lvl || "").trim();
    if (value === "주의" || value === "주의보" || value === "2") return "주의보";
    if (value === "경보" || value === "3") return "경보";
    if (value === "예비" || value === "1") return "예비특보";
    return value;
  };

  const normalizeCommand = (cmd: string) => {
    const value = String(cmd || "").trim();
    const map: Record<string, string> = {
      "1": "발표", "2": "대치", "3": "해제", "4": "대치해제", "5": "연장", "6": "변경", "7": "변경해제"
    };
    return map[value] || value;
  };

  const makeWarningName = (wrn: string, lvl: string) => {
    const type = normalizeWarningType(wrn);
    const level = normalizeWarningLevel(lvl);
    if (!type || !level) return "특보";
    if (level === "예비특보") return `${type}예비특보`;
    return `${type}${level}`;
  };

  const getSeverity = (lvl: string) => {
    const level = normalizeWarningLevel(lvl);
    if (level === "경보") return "warning";
    if (level === "주의보") return "advisory";
    if (level === "예비특보") return "preliminary";
    return "unknown";
  };

  const getNormalizedRegion = (name: string) => {
    const n = String(name || "").trim();
    if (n.includes("대구")) return "대구광역시";
    if (n.includes("울릉") || n.includes("독도")) return "울릉도·독도";
    return n;
  };

  const getNormalizedRegionUpper = (item: any): string => {
    if (item.regionUpper === "대구·경북") return "대구·경북";
    const text = String(item.regionUpper || "").trim();
    const region = getNormalizedRegion(item.region);
    
    if (text.includes("대구") || text.includes("경상북도") || text.includes("경북") || text.includes("동해남부") || region === "대구광역시" || region === "울릉도·독도") {
      return "대구·경북";
    }
    return text || "대구·경북";
  };

  const simplifyDisplayRegionLabel = (label: string) => {
    if (!label) return "";
    let text = String(label).trim();

    // Preserve special cases
    if (text.includes("대구") && text.includes("군위 제외")) return "대구(군위 제외)";
    if (text.includes("먼바다") || text.includes("앞바다") || text.includes("연안바다")) return text;
    if (text.includes("울릉도") || text.includes("독도")) return text;

    text = text
      .replace(/광역시/g, "")
      .replace(/특별시/g, "")
      .replace(/특별자치시/g, "")
      .replace(/특별자치도/g, "")
      .replace(/자치도/g, "")
      .replace(/경상북도/g, "경북")
      .replace(/경상남도/g, "경남")
      .replace(/충청북도/g, "충북")
      .replace(/충청남도/g, "충남")
      .replace(/전라북도/g, "전북")
      .replace(/전라남도/g, "전남");

    // Remove 시/군/구 suffixes only if it's not a special case
    text = text
      .replace(/([가-힣]{2,})시$/g, "$1")
      .replace(/([가-힣]{2,})군$/g, "$1")
      .replace(/([가-힣]{2,})구$/g, "$1");

    return text.trim();
  };

  const expandGyeongbukParenthesizedRegion = (label: string) => {
    if (!label) return null;
    const text = String(label).trim();
    const match = text.match(/^(경상북도|경북)\s*\(([^)]+)\)$/);
    if (!match) return null;

    return match[2]
      .split(/[,·]/)
      .map(item => item.trim())
      .filter(Boolean)
      .map(item => simplifyDisplayRegionLabel(item));
  };

  const getRegionGroupKey = (label: string) => {
    const text = String(label).trim();
    if (text.includes("대구")) return "daegu";
    if (text.includes("먼바다") || text.includes("앞바다") || text.includes("연안바다") || text.includes("해역")) return "sea";
    return "gyeongbuk";
  };

  const getRegionGroupLabel = (key: string) => {
    if (key === "daegu") return "대구";
    if (key === "sea") return "해상";
    return "경북";
  };

  const TM_EF_PRECIS_MAP: Record<string, string> = {
    "0259": "새벽(00~03시)",
    "0559": "새벽(03~06시)",
    "0859": "아침(06~09시)",
    "1159": "오전(09~12시)",
    "1459": "낮(12~15시)",
    "1759": "늦은 오후(15~18시)",
    "2059": "저녁(18~21시)",
    "2359": "밤(21~24시)",
    "1158": "오전(06~12시)",
    "1758": "오후(12~18시)",
    "0558": "새벽(00~06시)",
    "2358": "밤(18~24시)",
    "1458": "오후(12~18시)"
  };

  const GYEONGBUK_REGION_ORDER = [
    "구미", "영천", "경산", "청도", "고령", "성주", "칠곡", "김천", "상주", "문경", 
    "예천", "안동", "영주", "의성", "청송", "영양", "봉화", "울릉도.독도", "영덕", 
    "울진", "포항", "경주", "경북북동산지"
  ];

  const ALLOWED_DG_GB_SEA_REG_IDS = new Set([
    "S1131200", // 경북남부앞바다
    "S1131300", // 경북북부앞바다
    "S1132210", // 동해남부북쪽안쪽먼바다
    "S1132220"  // 동해남부북쪽바깥먼바다
  ]);

  const ALLOWED_DG_GB_SEA_NAMES = new Set([
    "경북남부앞바다",
    "경북북부앞바다",
    "동해남부북쪽안쪽먼바다",
    "동해남부북쪽바깥먼바다"
  ]);

  const BLOCKED_SEA_KEYWORDS = [
    "서해", "남해", "제주", "전남", "전북", "충남", "인천", "경기", 
    "울산앞바다", "부산앞바다", "동해남부남쪽"
  ];

  const isBlockedSeaRegion = (regKo: string) => {
    const text = String(regKo || "");
    return BLOCKED_SEA_KEYWORDS.some(keyword => text.includes(keyword));
  };

  const formatTmEfWithPrecis = (tmEf: string) => {
    if (!tmEf || tmEf.length < 12) return tmEf;
    const datePart = `${tmEf.slice(0, 4)}-${tmEf.slice(4, 6)}-${tmEf.slice(6, 8)}`;
    const timePart = tmEf.slice(8, 12);
    const precis = TM_EF_PRECIS_MAP[timePart];
    return precis ? `${datePart} ${precis}` : formatYmdhm(tmEf);
  };

  const simplifyWarningRegionName = (name: string) => {
    let text = String(name || "").trim();
    if (!text) return "";

    if (text.includes("울릉도") || text.includes("독도")) {
      return "울릉도.독도";
    }
    if (text.includes("먼바다") || text.includes("앞바다") || text.includes("연안바다")) {
      return text;
    }
    if (text.includes("경북북동산지")) {
      return "경북북동산지";
    }

    text = text
      .replace(/광역시/g, "")
      .replace(/특별시/g, "")
      .replace(/특별자치시/g, "")
      .replace(/특별자치도/g, "")
      .replace(/자치도/g, "")
      .replace(/시평지$/g, "")
      .replace(/군평지$/g, "")
      .replace(/시$/g, "")
      .replace(/군$/g, "")
      .replace(/구$/g, "");

    return text.trim();
  };

  const classifyWarningRegion = (row: any) => {
    const regId = String(row.REG_ID || "").trim();
    const regKo = String(row.REG_KO || "").trim();

    if (regId === "L1070100") {
      return { group: "daeguCore", displayName: "대구" };
    }
    if (regId === "L1070200") {
      return { group: "daeguGunwi", displayName: "군위" };
    }
    if (regId === "L1072100" || regKo.includes("울릉도") || regKo.includes("독도")) {
      return { group: "gyeongbuk", displayName: "울릉도.독도" };
    }
    if (regId === "L1075020" || regKo.includes("경북북동산지")) {
      return { group: "gyeongbuk", displayName: "경북북동산지" };
    }
    if (regId.startsWith("L107")) {
      return { group: "gyeongbuk", displayName: simplifyWarningRegionName(regKo) };
    }
    if (regId.startsWith("S")) {
      if (isBlockedSeaRegion(regKo)) return null;
      if (ALLOWED_DG_GB_SEA_REG_IDS.has(regId) || ALLOWED_DG_GB_SEA_NAMES.has(regKo)) {
        return { group: "sea", displayName: regKo };
      }
    }
    return null;
  };

  const sortGyeongbukRegions = (regions: string[]) => {
    return [...regions].sort((a, b) => {
      const aIdx = GYEONGBUK_REGION_ORDER.indexOf(a);
      const bIdx = GYEONGBUK_REGION_ORDER.indexOf(b);
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      if (aIdx !== -1) return -1;
      if (bIdx !== -1) return 1;
      return a.localeCompare(b, "ko");
    });
  };

  const buildDaeguDisplayRegion = (hasDaeguCore: boolean, hasGunwi: boolean) => {
    if (hasDaeguCore && hasGunwi) return "대구";
    if (hasDaeguCore && !hasGunwi) return "대구(군위 제외)";
    if (!hasDaeguCore && hasGunwi) return "대구 군위";
    return null;
  };

  const parseNowWarningRows = (rawText: string) => {
    if (!rawText) return [];
    return rawText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => {
        if (!line || line.startsWith("#")) return false;
        if (!line.includes(",")) return false;
        const normalizedLine = line.replace(/=$/, "").trim();
        return /^[LS]\d{7}/.test(normalizedLine);
      })
      .map(line => {
        const cols = line.split(",").map(v => v.replace(/=$/, "").trim());
        if (cols.length < 9) return null;
        const [REG_UP, REG_UP_KO, REG_ID, REG_KO, TM_FC, TM_EF, WRN, LVL, CMD, ED_TM] = cols;
        return {
          REG_UP, REG_UP_KO, REG_ID, REG_KO, TM_FC, TM_EF, WRN, LVL, CMD, ED_TM, rawLine: line
        };
      })
      .filter((row): row is any => row !== null);
  };

  const isDaeguGyeongbukRow = (row: any) => {
    const region = warningRegionMap[row.REG_ID];
    if (region) {
      return (
        row.REG_ID === "L1070100" ||
        row.REG_ID === "L1070200" ||
        region.regUp === "L1140000" ||
        row.REG_ID === "L1070000" ||
        region.regUp === "L1070000" ||
        row.REG_ID === "L1072100" ||
        region.regUp === "L1600000"
      );
    }
    if (row.REG_ID?.startsWith("S113")) return true;
    if (row.REG_UP_KO?.includes("동해남부전해상")) return true;

    const text = `${row.REG_UP_KO || ""} ${row.REG_KO || ""}`;
    const dgKeywords = [
      "대구", "경상북도", "경북", "구미", "칠곡", "김천", "상주", "문경", "예천", "안동", "영주", "의성",
      "포항", "경주", "영천", "경산", "청도", "고령", "성주", "청송", "영양", "봉화", "울진", "영덕",
      "울릉", "독도"
    ];
    return dgKeywords.some(kw => text.includes(kw));
  };

  const isActiveCommand = (cmd: string) => {
    const inactive = ["3", "4", "7", "해제", "대치해제", "변경해제"];
    return !inactive.includes(cmd);
  };

  const extractDaeguGyeongbukRegions = (regionText: string) => {
    const results: string[] = [];

    const daeguMatches = regionText.match(/대구(?:광역시)?(?:\([^)]*\))?/g);
    if (daeguMatches) results.push(...daeguMatches);

    const gyeongbukMatches = regionText.match(/경상북도\([^)]*\)/g);
    if (gyeongbukMatches) results.push(...gyeongbukMatches);

    const shortGyeongbukMatches = regionText.match(/경북\([^)]*\)/g);
    if (shortGyeongbukMatches) results.push(...shortGyeongbukMatches);

    const islandMatches = regionText.match(/울릉도[·.]?독도|울릉도|독도/g);
    if (islandMatches) results.push(...islandMatches);

    const seaKeywords = [
      "경북북부앞바다", "경북남부앞바다", "경북앞바다", "경북동해안", "동해남부",
      "동해남부앞바다", "동해남부북쪽먼바다", "동해남부남쪽먼바다"
    ];
    seaKeywords.forEach(kw => { if (regionText.includes(kw)) results.push(kw); });

    if (results.length === 0) {
      const cities = ["구미", "칠곡", "김천", "상주", "문경", "예천", "안동", "영주", "의성", "포항", "경주", "영천", "경산", "청도", "고령", "성주", "청송", "영양", "봉화", "울진", "영덕"];
      const foundCities = cities.filter(c => regionText.includes(c));
      if (foundCities.length > 0) {
        results.push(`경상북도(${foundCities.join(", ")})`);
      }
    }

    return [...new Set(results)];
  };

  const isPreliminaryWarning = (warning: any) => {
    const fields = [
      warning.warningType,
      warning.warningLevel,
      warning.warningName,
      warning.status,
      warning.action,
      warning.command,
      warning.title,
      warning.rawText,
      warning.sourceText,
      warning.originalText,
      warning.region
    ]
      .filter(Boolean)
      .map(value => String(value));

    return fields.some(text =>
      text.includes("예비특보") ||
      text.includes("예비") ||
      text.toLowerCase().includes("preliminary")
    );
  };

  const sortWarningsForDisplay = (warnings: any[]) => {
    const PRIORITY_WARNING_KEYWORDS = [
      "호우",
      "한파",
      "건조",
      "태풍",
      "대설",
      "황사",
      "폭염"
    ];

    function isPriorityWarning(warning: any) {
      const type = String(warning.warningType || "");
      return PRIORITY_WARNING_KEYWORDS.some(keyword => type.includes(keyword));
    }

    return [...warnings].sort((a, b) => {
      const aPriority = isPriorityWarning(a) ? 0 : 1;
      const bPriority = isPriorityWarning(b) ? 0 : 1;

      if (aPriority !== bPriority) {
        return aPriority - bPriority;
      }

      return String(a.warningType || "").localeCompare(
        String(b.warningType || ""),
        "ko"
      );
    });
  };

  const parseWarningText = (rawText: string) => {
    const items: any[] = [];
    const cleanText = rawText.replace(/<[^>]*>/g, "\n");
    const lines = cleanText.split("\n").map(l => l.trim()).filter(l => l !== "");

    let issuedAt = "";
    let issuedAtLabel: string | null = null;
    let effectiveAt = "";
    let effectiveAtLabel: string | null = null;

    const extractTm = (line: string) => {
      const clean = line.replace(/\([^)]*\)/g, "").replace("이후", "").replace("발표", "").trim();
      let match = clean.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(\d{1,2}):(\d{1,2})/);
      if (!match) match = clean.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(\d{1,2})시\s*(\d{1,2})분/);
      if (!match) match = clean.match(/(\d{4})-(\d{2})-(\d{2})\s*(\d{2}):(\d{2})/);

      if (match) {
        const [_, y, m, d, hh, mm] = match;
        const ymdhm = y + m.padStart(2, '0') + d.padStart(2, '0') + hh.padStart(2, '0') + mm.padStart(2, '0');
        const lbl = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')} ${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
        return { ymdhm, lbl };
      }
      return null;
    };

    lines.forEach(line => {
      if (line.includes("발표시각")) {
        const res = extractTm(line);
        if (res) { issuedAt = res.ymdhm; issuedAtLabel = res.lbl; }
      }
      if (line.includes("발효시각") || (line.includes("발효") && line.includes(":") && !issuedAt)) {
        const res = extractTm(line);
        if (res) { effectiveAt = res.ymdhm; effectiveAtLabel = res.lbl; }
      }
    });

    lines.forEach(line => {
      const warningLineRegex = /(?:o\s*)?([가-힣]+(?:주의보|경보))\s*[:：]\s*([^o<]+)/g;
      let m;
      while ((m = warningLineRegex.exec(line)) !== null) {
        const warningName = m[1].trim();
        const regionPart = m[2].trim().split(/<|o|예비특보|참고사항/)[0].trim();
        const dgRegions = extractDaeguGyeongbukRegions(regionPart);
        dgRegions.forEach(reg => {
          const warningLevel = warningName.endsWith("경보") ? "경보" : "주의보";
          const warningType = warningName.replace(/주의보|경보/g, "").trim();
          items.push({
            warningName,
            warningType,
            warningLevel,
            command: "발표",
            region: reg,
            regionUpper: "대구·경북",
            issuedAt,
            issuedAtLabel,
            effectiveAt,
            effectiveAtLabel,
            severity: getSeverity(warningLevel === "경보" ? "3" : "2"),
            status: "active",
            sourceApi: "raw_text_parsing"
          });
        });
      }
    });

    return items;
  };
  app.get("/api/weather/warnings", async (req, res) => {
    const authKey = process.env.KMA_AUTH_KEY;
    if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

    const kstNow = getKstNow();
    
    try {
      // 1. Primary: wrn_now_data_new.php
      const primaryUrl = new URL("https://apihub.kma.go.kr/api/typ01/url/wrn_now_data_new.php");
      primaryUrl.searchParams.set("fe", "f");
      primaryUrl.searchParams.set("disp", "0");
      primaryUrl.searchParams.set("help", "1");
      primaryUrl.searchParams.set("authKey", authKey);
      
      let rawText = "";
      try {
        rawText = await fetchKmaText(primaryUrl.toString());
      } catch (err) {
        console.warn("[weather-api] Primary warnings API failed, trying fallback", err);
        const fallbackUrl = new URL("https://apihub.kma.go.kr/api/typ01/url/wrn_now_data.php");
        fallbackUrl.searchParams.set("fe", "f");
        fallbackUrl.searchParams.set("disp", "0");
        fallbackUrl.searchParams.set("help", "1");
        fallbackUrl.searchParams.set("authKey", authKey);
        rawText = await fetchKmaText(fallbackUrl.toString());
      }

      const rows = parseNowWarningRows(rawText);
      
      // Filter indices for Daegu/Gyeongbuk and exclude Jeju/others
      const filteredRows = rows.filter(row => classifyWarningRegion(row) !== null);

      // Grouping logic
      const groupedMap = new Map<string, any>();

      filteredRows.forEach(row => {
        const regionalInfo = classifyWarningRegion(row);
        if (!regionalInfo) return;

        const isPrelim = normalizeWarningLevel(row.LVL) === "예비특보";
        const isActive = !isPrelim && !row.CMD.includes("해제");
        
        if (!isPrelim && !isActive) return;

        const section = isPrelim ? "preliminary" : "active";
        const wrn = normalizeWarningType(row.WRN);
        const lvl = normalizeWarningLevel(row.LVL);
        const groupKey = `${section}:${wrn}:${lvl}`;

        if (!groupedMap.has(groupKey)) {
          groupedMap.set(groupKey, {
            key: groupKey,
            section,
            wrn,
            lvl,
            warningName: makeWarningName(row.WRN, row.LVL),
            warningType: wrn,
            warningLevel: lvl,
            command: normalizeCommand(row.CMD),
            tmFcList: new Set<string>(),
            tmEfList: new Set<string>(),
            hasDaeguCore: false,
            hasGunwi: false,
            regionGroups: {
              gyeongbuk: new Set<string>(),
              sea: new Set<string>()
            },
            severity: getSeverity(row.LVL),
            status: "active",
            sourceApi: "wrn_now_data_new"
          });
        }

        const group = groupedMap.get(groupKey);
        group.tmFcList.add(row.TM_FC);
        group.tmEfList.add(row.TM_EF);

        if (regionalInfo.group === "daeguCore") group.hasDaeguCore = true;
        else if (regionalInfo.group === "daeguGunwi") group.hasGunwi = true;
        else if (regionalInfo.group === "gyeongbuk") group.regionGroups.gyeongbuk.add(regionalInfo.displayName);
        else if (regionalInfo.group === "sea") group.regionGroups.sea.add(regionalInfo.displayName);
      });

      const finalItems = Array.from(groupedMap.values()).map(group => {
        const displayRegionGroups = [];
        const gyeongbukRegions = sortGyeongbukRegions(Array.from(group.regionGroups.gyeongbuk));
        const seaRegions = Array.from(group.regionGroups.sea).sort();
        const daeguDisplay = buildDaeguDisplayRegion(group.hasDaeguCore, group.hasGunwi);

        if (gyeongbukRegions.length > 0) {
          displayRegionGroups.push({
            key: "gyeongbuk",
            label: "경북",
            regions: gyeongbukRegions
          });
        }

        if (daeguDisplay) {
          displayRegionGroups.push({
            key: "daegu",
            label: "대구",
            regions: [daeguDisplay]
          });
        }

        if (seaRegions.length > 0) {
          displayRegionGroups.push({
            key: "sea",
            label: "해상",
            regions: seaRegions
          });
        }

        const tmFcArr = Array.from(group.tmFcList).sort() as string[];
        const tmEfArr = Array.from(group.tmEfList).sort() as string[];

        const issuedAtLabel = tmFcArr.length === 1 ? formatYmdhm(tmFcArr[0]) : "지역별 발표시각 상이";
        const effectiveAtLabel = tmEfArr.length === 1 
          ? (group.section === "preliminary" ? formatTmEfWithPrecis(tmEfArr[0]) : formatYmdhm(tmEfArr[0])) 
          : (group.section === "preliminary" ? "지역별 발효예상 상이" : "지역별 발효시각 상이");

        return {
          ...group,
          tmFcList: undefined,
          tmEfList: undefined,
          regionGroups: undefined,
          displayRegionGroups,
          issuedAt: tmFcArr[tmFcArr.length - 1],
          issuedAtLabel,
          effectiveAt: tmEfArr[0],
          effectiveAtLabel
        };
      });

      const getSortScore = (item: any) => {
        let score = 0;
        if (item.warningLevel === "경보") score += 30;
        else if (item.warningLevel === "주의보") score += 20;
        else if (item.warningLevel === "예비특보") score += 10;

        const typeWeights: Record<string, number> = {
          "태풍": 100, "호우": 90, "대설": 85, "강풍": 80, "풍랑": 75,
          "폭염": 70, "한파": 70, "건조": 60, "황사": 50, "안개": 40, "해일": 30
        };
        score += (typeWeights[item.warningType] || 0);
        return score;
      };

      const sortLogic = (a: any, b: any) => getSortScore(b) - getSortScore(a) || (b.issuedAt || "").localeCompare(a.issuedAt || "");
      
      const activeWarnings = finalItems.filter(i => i.section === "active").sort(sortLogic);
      const preliminaryWarnings = finalItems.filter(i => i.section === "preliminary").sort(sortLogic);

      let summary = "";
      if (activeWarnings.length > 0 && preliminaryWarnings.length > 0) {
        summary = `발효 중 ${activeWarnings.length}건 · 예비특보 ${preliminaryWarnings.length}건`;
      } else if (activeWarnings.length > 0) {
        summary = `발효 중 ${activeWarnings.length}건`;
      } else if (preliminaryWarnings.length > 0) {
        summary = `예비특보 ${preliminaryWarnings.length}건`;
      } else {
        summary = "현재 대구·경북에 발효 중인 기상특보와 예비특보는 없습니다.";
      }

      return res.json({
        warnings: {
          updatedAt: kstNow.iso,
          updatedAtLabel: kstNow.label,
          source: "KMA APIHub wrn_now_data_new",
          status: finalItems.length > 0 ? "active" : "none",
          summary,
          items: [...activeWarnings, ...preliminaryWarnings],
          activeWarnings,
          preliminaryWarnings,
          counts: {
            active: activeWarnings.length,
            preliminary: preliminaryWarnings.length,
            total: finalItems.length
          }
        }
      });
    } catch (e) {
      console.error("Warnings fetch error:", e);
      return res.status(503).json({ error: "Warnings fetch failed" });
    }
  });

  // API Route: Weather Raw Audit
  app.get("/api/weather/raw-audit", async (req, res) => {
    const authKey = process.env.KMA_AUTH_KEY;
    const { type } = req.query;

    if (type === "temp-table") {
      const data = await fetchAndParseTempTable(true);
      return res.json({
        type: "temp-table",
        sourceUrl: "https://www.weather.go.kr/w/forecast/overall/short-term.do?stnId=143",
        tableFound: !!(data && data.tableFound),
        temperatureTable: data?.temperatureTable || null,
        diagnostics: data
      });
    }

    if (type === "weather-nuri-cookie-free") {
      const diagnostics = await fetchWeatherNuriCookieFree();
      return res.json({
        type: "weather-nuri-cookie-free",
        diagnostics
      });
    }

    if (type === "forecast-temp") {
      const kstNow = getKstNow();
      const target = getTargetForecastDateByKST(kstNow);
      const data = await fetchExpectedHighs(target.date);
      
      return res.json({
        type: "forecast-temp",
        apiUsed: data.apiUsed,
        latestTmFc: data.latestTmFc,
        targetYmd: target.date,
        targetTmEf: data.targetTmEf,
        cityMappings: data.results,
        pohangDebug: {
          regId: forecastRegionMap.pohang.regId,
          targetRow: data.results?.find(r => r.name === "포항")
        }
      });
    }

    if (type === "land-fcst") {
      if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });
      
      const testRegIds = [
        { name: "대구", id: "11H10701" },
        { name: "안동", id: "11H10501" },
        { name: "포항", id: "11H10201" }
      ];

      try {
        const results = await Promise.all(testRegIds.map(async (reg) => {
          const url = new URL("https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstMsgService/getLandFcst");
          url.searchParams.set("pageNo", "1");
          url.searchParams.set("numOfRows", "100");
          url.searchParams.set("dataType", "JSON");
          url.searchParams.set("regId", reg.id);
          url.searchParams.set("authKey", authKey);

          try {
            const response = await fetch(url.toString());
            const data = await response.json() as any;
            
            const resultCode = data?.response?.header?.resultCode;
            const resultMsg = data?.response?.header?.resultMsg;

            if (resultCode !== "00") {
              return {
                regId: reg.id,
                regionName: reg.name,
                status: "error",
                resultCode,
                resultMsg
              };
            }

            const items = data?.response?.body?.items?.item;
            const itemList = Array.isArray(items) ? items : (items ? [items] : []);
            
            const allKeys = itemList.length > 0 ? Object.keys(itemList[0]) : [];
            const sampleItems = itemList.slice(0, 5).map((it: any) => {
              const entry: any = { keys: Object.keys(it) };
              const interesting = ["tmFc", "regId", "numEf", "ta", "wf", "taMin", "taMax", "minTa", "maxTa"];
              interesting.forEach(k => {
                if (it[k] !== undefined) entry[k] = it[k];
              });
              return entry;
            });

            const tempFieldsSearch = ["ta", "min", "max", "temp"];
            const possibleTempFields = allKeys.filter(k => 
              tempFieldsSearch.some(term => k.toLowerCase().includes(term))
            );

            return {
              regId: reg.id,
              regionName: reg.name,
              resultCode,
              resultMsg,
              itemCount: itemList.length,
              itemKeys: allKeys,
              sampleItems,
              latestTmFc: itemList[0]?.tmFc || null,
              detectedFields: {
                hasTmFc: allKeys.some(k => k.toLowerCase() === "tmfc"),
                hasRegId: allKeys.some(k => k.toLowerCase() === "regid"),
                hasTa: allKeys.some(k => k.toLowerCase() === "ta"),
                hasMinMaxFields: allKeys.some(k => k.toLowerCase().includes("min") || k.toLowerCase().includes("max")),
                possibleTempFields
              }
            };
          } catch (err) {
            return {
              regId: reg.id,
              regionName: reg.name,
              status: "error",
              error: String(err)
            };
          }
        }));

        return res.json({
          type: "land-fcst",
          endpoint: "VilageFcstMsgService/getLandFcst",
          requestMode: "regId",
          testedRegIds: testRegIds.map(r => r.id),
          results
        });
      } catch (err) {
        return res.status(500).json({ error: "Promise.all failed", detail: String(err) });
      }
    }

    if (type === "precipitation" || type === "rain-snow") {
      const authKey = process.env.KMA_AUTH_KEY;
      if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

      const kstNow = getKstNow();
      let tm2Hour = kstNow.hourNumber;
      if (Number(kstNow.minute) < 10) tm2Hour -= 1;
      let tm2DateStr = kstNow.ymd;
      if (tm2Hour < 0) {
        const yesterday = new Date(new Date().getTime() + 9 * 60 * 60 * 1000 - 86400000);
        tm2DateStr = `${yesterday.getUTCFullYear()}${pad2(yesterday.getUTCMonth() + 1)}${pad2(yesterday.getUTCDate())}`;
        tm2Hour = 23;
      }
      const tm2 = `${tm2DateStr}${pad2(tm2Hour)}00`;

      // Use the helper to get clean data
      const summary = await buildPrecipitationSummary(authKey, undefined, undefined);

      return res.json({
        type: "precipitation",
        api: "kma_sfctm2.php",
        method: "STN filtered first, RN_DAY / SD_DAY / SD_TOT",
        tm: tm2,
        parsedIndexMap: {
          TM: 0, STN: 1, RN: 15, RN_DAY: 16, SD_HR3: 19, SD_DAY: 20, SD_TOT: 21
        },
        rainfall: summary?.rainfall,
        snowfall: summary?.snowfall,
        yeongjuDebug: summary?.yeongjuDebug,
        foreign83Debug: summary?.foreign83Debug,
        results: summary?.results
      });
    }

    if (type === "warning") {
        const primaryUrl = new URL("https://apihub.kma.go.kr/api/typ01/url/wrn_now_data_new.php");
        primaryUrl.searchParams.set("fe", "f");
        primaryUrl.searchParams.set("disp", "0");
        primaryUrl.searchParams.set("help", "1");
        primaryUrl.searchParams.set("authKey", authKey!);
        
        let primaryText = "";
        try {
          primaryText = await fetchKmaText(primaryUrl.toString());
        } catch (e) {
          primaryText = "Primary API failed";
        }

        const allRows = parseNowWarningRows(primaryText);
        
        const warningGroups: any[] = [];
        const groupMap = new Map<string, any>();

        const includedSeaRows: any[] = [];
        const excludedSeaRows: any[] = [];

        allRows.forEach(row => {
           const regionalInfo = classifyWarningRegion(row);
           
           if (String(row.REG_ID || "").startsWith("S")) {
             if (regionalInfo && regionalInfo.group === "sea") {
               includedSeaRows.push({ regId: row.REG_ID, regKo: row.REG_KO, wrn: row.WRN, lvl: row.LVL });
             } else {
               let reason = "not_in_dg_gb_sea_allowlist";
               if (isBlockedSeaRegion(row.REG_KO)) reason = "blocked_sea_keyword_detected";
               excludedSeaRows.push({ regId: row.REG_ID, regKo: row.REG_KO, wrn: row.WRN, lvl: row.LVL, reason });
             }
           }

           if (!regionalInfo) return;

           const section = normalizeWarningLevel(row.LVL) === "예비특보" ? "preliminary" : "active";
           if (section === "active" && row.CMD.includes("해제")) return;

           const groupKey = `${section}:${normalizeWarningType(row.WRN)}:${normalizeWarningLevel(row.LVL)}`;
           if (!groupMap.has(groupKey)) {
             groupMap.set(groupKey, {
               warningType: makeWarningName(row.WRN, row.LVL),
               wrn: normalizeWarningType(row.WRN),
               lvl: normalizeWarningLevel(row.LVL),
               section,
               hasDaeguCore: false,
               hasGunwi: false,
               daeguDisplay: null,
               regionGroupsMap: {
                 gyeongbuk: new Set(),
                 sea: new Set()
               },
               rawRegIds: []
             });
             warningGroups.push(groupMap.get(groupKey));
           }

           const group = groupMap.get(groupKey);
           group.rawRegIds.push(row.REG_ID);

           if (regionalInfo.group === "daeguCore") group.hasDaeguCore = true;
           else if (regionalInfo.group === "daeguGunwi") group.hasGunwi = true;
           else if (regionalInfo.group === "gyeongbuk") group.regionGroupsMap.gyeongbuk.add(regionalInfo.displayName);
           else if (regionalInfo.group === "sea") group.regionGroupsMap.sea.add(regionalInfo.displayName);
        });

        const activeWarnings = warningGroups.filter(g => g.section === "active").map(g => {
          g.daeguDisplay = buildDaeguDisplayRegion(g.hasDaeguCore, g.hasGunwi);
          g.displayRegionGroups = [
            { key: "gyeongbuk", label: "경북", regions: sortGyeongbukRegions(Array.from(g.regionGroupsMap.gyeongbuk)) },
            { key: "daegu", label: "대구", regions: g.daeguDisplay ? [g.daeguDisplay] : [] },
            { key: "sea", label: "해상", regions: Array.from(g.regionGroupsMap.sea).sort() }
          ].filter(rg => rg.regions.length > 0);
          delete g.regionGroupsMap;
          return g;
        });

        const preliminaryWarnings = warningGroups.filter(g => g.section === "preliminary").map(g => {
          g.daeguDisplay = buildDaeguDisplayRegion(g.hasDaeguCore, g.hasGunwi);
          g.displayRegionGroups = [
            { key: "gyeongbuk", label: "경북", regions: sortGyeongbukRegions(Array.from(g.regionGroupsMap.gyeongbuk)) },
            { key: "daegu", label: "대구", regions: g.daeguDisplay ? [g.daeguDisplay] : [] },
            { key: "sea", label: "해상", regions: Array.from(g.regionGroupsMap.sea).sort() }
          ].filter(rg => rg.regions.length > 0);
          delete g.regionGroupsMap;
          return g;
        });

        return res.json({
           type: "warning",
           source: "wrn_now_data_new.php",
           encoding: {
             used: "cp949",
             hasBrokenText: isBrokenKorean(primaryText)
           },
           parsedRows: allRows.slice(0, 10),
           seaWarningFilter: {
             allowedSeaRegIds: Array.from(ALLOWED_DG_GB_SEA_REG_IDS),
             allowedSeaNames: Array.from(ALLOWED_DG_GB_SEA_NAMES),
             includedSeaRows,
             excludedSeaRows
           },
           activeWarnings,
           preliminaryWarnings,
           daeguGunwiRuleTests: [
             { case: "daegu_only", hasDaeguCore: true, hasGunwi: false, expected: "대구(군위 제외)", result: buildDaeguDisplayRegion(true, false) },
             { case: "daegu_and_gunwi", hasDaeguCore: true, hasGunwi: true, expected: "대구", result: buildDaeguDisplayRegion(true, true) },
             { case: "gunwi_only", hasDaeguCore: false, hasGunwi: true, expected: "대구 군위", result: buildDaeguDisplayRegion(false, true) }
           ],
           counts: {
             active: activeWarnings.length,
             preliminary: preliminaryWarnings.length,
             total: activeWarnings.length + preliminaryWarnings.length
           }
        });
    }

    if (type === "weather-situation") {
        const url = new URL("https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstMsgService/getWthrSituation");
        url.searchParams.set("pageNo", "1");
        url.searchParams.set("numOfRows", "10");
        url.searchParams.set("dataType", "XML");
        url.searchParams.set("stnId", "143");
        url.searchParams.set("authKey", authKey!);

        const response = await fetch(url.toString());
        const xmlText = await response.text();
        const parser = new XMLParser({ ignoreAttributes: false, trimValues: true });
        const parsed = parser.parse(xmlText);
        const items = parsed?.response?.body?.items?.item;
        const item = Array.isArray(items) ? items[0] : items;

        return res.json({
            type: "weather-situation",
            endpoint: "VilageFcstMsgService/getWthrSituation",
            stnId: "143",
            stnName: "대구·경북",
            raw: parsed,
            latestItem: item ? {
                tmFc: item.tmFc || item.tmfc,
                wfSv1Sample: String(item.wfSv1 || item.wfSv || "").substring(0, 100),
                wn: item.wn,
                wr: item.wr
            } : null
        });
    }

    if (type === "representative-temp") {
      const kstNow = getKstNow();
      if (!authKey) return res.status(500).json({ error: "KMA_AUTH_KEY missing" });

      const targets = getObservationTargets(kstNow);
      const forecastTarget = getTargetForecastDateByKST(kstNow);
      const forecastData = await fetchExpectedHighs(forecastTarget.date);

      const locationsList = [
        { name: "대구", stn: "143" },
        { name: "안동", stn: "136" },
        { name: "포항", stn: "138" },
      ];

      const results = await Promise.all(locationsList.map(async loc => {
        const obs = await fetchObservationForCity(loc, targets.observedDate, targets.tm1, targets.tm2, authKey!);
        const f = forecastData.results?.find(fr => fr.name === loc.name);
        return {
          name: loc.name,
          stn: loc.stn,
          request: {
            tm1: targets.observedDate,
            tm2: targets.observedDate,
            stn: loc.stn
          },
          rawLineSample: obs.diagnostics.rawLineSample,
          rawPartsLength: obs.diagnostics.rawPartsLength,
          parsedIndexMap: obs.diagnostics.parsedIndexMap,
          rawFields: obs.diagnostics.rawFields,
          daytimeTmax: obs.daytimeTmax,
          daytimeTmaxTime: obs.daytimeTmaxTime,
          morningTmin: obs.morningTmin,
          morningTminTime: obs.morningTminTime,
          status: obs.observationStatus
        };
      }));

      return res.json({
        type: "representative-temp",
        api: "kma_sfcdd3.php",
        method: "ASOS daily period TA_MAX / TA_MIN, whitespace split",
        date: kstNow.ymd,
        updatedAt: kstNow.iso,
        tm1: targets.tm1,
        tm2: targets.tm2,
        observationTarget: targets,
        locations: results
      });
    }

    return res.status(400).json({ error: "Invalid type" });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
