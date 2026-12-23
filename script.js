// =========================================================================
// 2026-FGR-PUAS 建案房型分析系統 - 核心邏輯腳本 (script.js)
// 規範對齊：
// 1. 新版高價住宅分流（115.12.18 央行新制：北市 8,000／新北 7,000／他縣市 5,000 萬，採含車位整筆買賣總價判定）
// 2. 面積換算以「建物明細表（-1 專有 + -2 共有扣車位）」為主基準
// 3. 銷售起點採實價登錄網站申報銷售期間起始日（如 115/05/18）
// 4. 統一輸出《區域建案比較表》（17 欄）與《建案房型分析》（15 欄）
// =========================================================================

const state = {
 rawSheets: {
 cases: [],
 bldg: [],
 park: [],
 land: []
 },
 loadedFiles: [],
 cleanedTx: [],
 unitAudit: { priceUnit: "—", areaUnit: "—", isOptimalUnit: true },
 projectMeta: {
 projName: "",
 reportDate: new Date().toISOString().slice(0, 10),
 projLocation: "",
 projLandArea: "",
 projPermit: "",
 projStructure: "",
 projFloors: "",
 projPublicRatio: "",
 projParkingType: "",
 projTotalUnits: 0,
 projParkingCount: "",
 projParkingRatio: "",
 projSalesStartLabel: "",
 projSalesPeriodDisplay: "",
 projSalesStartDate: "",
 salesMonthMode: "fgr_last_tx",
 projCutoffDate: new Date().toISOString().slice(0, 10),
 projManualMonths: 4.44
 },
 step3FloorCount: 0,
 step3Exclude1F: true,
 txOverrides: {},
 unitConfigs: [],
 lastComputed: null
};

// =========================================================================
// 1. 通用工具函式（數值清洗、民國日期解析、格式化）
// =========================================================================

function parseNumber(val) {
 if (val === null || val === undefined) return 0;
 const cleaned = String(val)
 .replace(/平方公尺/g, "")
 .replace(/[,，\s坪萬元元%㎡²]/g, "")
 .trim();
 const n = parseFloat(cleaned);
 return Number.isFinite(n) ? n : 0;
}

function parseRocDate(str) {
 if (!str) return null;
 const s = String(str).trim();
 // 支援 115/09/30、115-09-30、2026/09/30
 let m = s.match(/^(\d{2,4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/);
 if (m) {
 let y = parseInt(m[1], 10);
 const mo = parseInt(m[2], 10);
 const d = parseInt(m[3], 10);
 if (y < 1911) y += 1911;
 const dt = new Date(y, mo - 1, d);
 return Number.isNaN(dt.getTime()) ? null : dt;
 }
 // 支援 7 碼連續民國日期（如 1150518）
 m = s.match(/^(\d{3})(\d{2})(\d{2})$/);
 if (m) {
 const y = parseInt(m[1], 10) + 1911;
 const mo = parseInt(m[2], 10);
 const d = parseInt(m[3], 10);
 const dt = new Date(y, mo - 1, d);
 return Number.isNaN(dt.getTime()) ? null : dt;
 }
 return null;
}

function formatDateYMD(dt) {
 if (!dt) return "—";
 const y = dt.getFullYear();
 const m = String(dt.getMonth() + 1).padStart(2, "0");
 const d = String(dt.getDate()).padStart(2, "0");
 return `${y}-${m}-${d}`;
}

function formatRocDateShort(dt) {
 if (!dt) return "—";
 const y = dt.getFullYear() - 1911;
 const m = String(dt.getMonth() + 1).padStart(2, "0");
 const d = String(dt.getDate()).padStart(2, "0");
 return `${y}/${m}/${d}`;
}

function formatRocDateChinese(dt) {
 if (!dt) return "—";
 const y = dt.getFullYear() - 1911;
 const m = String(dt.getMonth() + 1).padStart(2, "0");
 const d = String(dt.getDate()).padStart(2, "0");
 return `${y} 年 ${m} 月 ${d} 日`;
}

function formatInt(n) {
 if (!Number.isFinite(n)) return "—";
 return Math.round(n).toLocaleString("zh-TW");
}

function formatDec(n, digits = 2) {
 if (!Number.isFinite(n)) return "—";
 return n.toFixed(digits);
}

function extractUnitCode(dongHao) {
 if (!dongHao) return "未識別";
 const s = String(dongHao).trim();
 // 支援格式：A2-5F號 -> A2、A1棟15樓 -> A1、12F-A -> A、A戶 -> A
 let m = s.match(/^([A-Za-z]+\d*)\s*[-－]/);
 if (m) return m[1].toUpperCase();
 m = s.match(/^([A-Za-z]+\d*)\s*棟/);
 if (m) return m[1].toUpperCase();
 m = s.match(/\d+\s*[Ff樓]\s*[-－]\s*([A-Za-z]+\d*)/);
 if (m) return m[1].toUpperCase();
 m = s.match(/([A-Za-z]\d*)\s*戶/);
 if (m) return m[1].toUpperCase();
 m = s.match(/^([A-Za-z]\d+)/);
 if (m) return m[1].toUpperCase();
 return s.replace(/號$/, "");
}

function extractFloorNumber(floorStr, dongHao) {
 const s = String(floorStr || "");
 let m = s.match(/^(\d+)\s*\//);
 if (m) return parseInt(m[1], 10);
 const d = String(dongHao || "");
 m = d.match(/(\d+)\s*[Ff樓]/);
 if (m) return parseInt(m[1], 10);
 return null;
}

// 直接自實價登錄「樓別/樓高」欄位分母解析地上總層數（例如 "5/12" -> 12）
function extractTotalFloorsFromTx(txList) {
 const counts = {};
 (txList || []).forEach(t => {
 const s = String(t.floorInfo || "").trim();
 const m = s.match(/\/\s*(\d+)/);
 if (m) {
 const f = parseInt(m[1], 10);
 if (f > 0) counts[f] = (counts[f] || 0) + 1;
 }
 });
 const entries = Object.entries(counts);
 if (entries.length) {
 entries.sort((a, b) => b[1] - a[1] || parseInt(b[0], 10) - parseInt(a[0], 10));
 return parseInt(entries[0][0], 10);
 }
 return 0;
}

// 同步步驟 3 工具列 DOM 與 state（單一真實來源）
function syncStep3ToolbarToState() {
 const flInput = document.getElementById("step3TotalFloors");
 const ex1fEl = document.getElementById("chkExclude1F");
 if (flInput && flInput.value !== "") {
 const parsedFl = parseInt(flInput.value, 10);
 state.step3FloorCount = Number.isFinite(parsedFl) && parsedFl > 0 ? parsedFl : 0;
 }
 if (ex1fEl) {
 state.step3Exclude1F = Boolean(ex1fEl.checked);
 }
}

function applyStep3ToolbarFromState() {
 const flInput = document.getElementById("step3TotalFloors");
 const ex1fEl = document.getElementById("chkExclude1F");
 if (flInput) flInput.value = state.step3FloorCount > 0 ? state.step3FloorCount : "";
 if (ex1fEl) ex1fEl.checked = Boolean(state.step3Exclude1F);
}

function setStep3ToolbarMsg(msg) {
 const el = document.getElementById("step3ToolbarMsg");
 if (el) el.textContent = msg || "";
}

// 取得目前地上總層數：優先以步驟 3 輸入 / state，其次實登「樓別/樓高」欄位，最後步驟 2 樓層規劃
function getEffectiveTotalFloors() {
 const inputEl = document.getElementById("step3TotalFloors");
 const fromInput = inputEl ? parseInt(inputEl.value, 10) : 0;
 if (fromInput > 0) {
 state.step3FloorCount = fromInput;
 return fromInput;
 }
 if (state.step3FloorCount > 0) return state.step3FloorCount;
 const fromTx = extractTotalFloorsFromTx(state.cleanedTx);
 if (fromTx > 0) return fromTx;
 const metaFl = String(state.projectMeta.projFloors || "").match(/地上\s*(\d+)\s*層/);
 return metaFl ? parseInt(metaFl[1], 10) : 0;
}

function getEffectiveExclude1F() {
 const ex1fEl = document.getElementById("chkExclude1F");
 if (ex1fEl) state.step3Exclude1F = Boolean(ex1fEl.checked);
 return Boolean(state.step3Exclude1F);
}

function getStdFloorRange(totalFloors, exclude1F) {
 return totalFloors > 0 ? `${exclude1F ? 2 : 1}～${totalFloors}F` : "待確認";
}

// 解析樓層集合字串（支援單區間 "2～12F"、多區間/跳層 "3～5F、15F"、以及排除語法 "2～12F(不含4F)" / "不含4、14F" / "扣4~6F"）
function expandFloorTokensToSet(expr) {
 const set = new Set();
 // 先將分隔符與「F/樓層」正規化，保留空白作為區間切分界線，避免 "3～5F 15F" 黏合
 const cleaned = String(expr || "")
 .replace(/([~～\-－至])\s+/g, "$1")
 .replace(/\s+([~～\-－至])/g, "$1")
 .replace(/[FＦｆ樓層]+/gi, ",")
 .trim();
 if (!cleaned) return set;
 cleaned.split(/[、,，;；+＋\/／\s]+/).forEach(tok => {
 if (!tok) return;
 const rm = tok.match(/^(\d+)[~～\-－至](\d+)$/);
 if (rm) {
 const a = parseInt(rm[1], 10);
 const b = parseInt(rm[2], 10);
 if (b >= a && a >= 1 && b - a <= 200) {
 for (let f = a; f <= b; f++) set.add(f);
 }
 return;
 }
 const sm = tok.match(/^(\d+)$/);
 if (sm) {
 const f = parseInt(sm[1], 10);
 if (f >= 1) set.add(f);
 }
 });
 return set;
}

function parseFloorSpanCount(floorRangeStr) {
 const raw = String(floorRangeStr || "").replace(/[（]/g, "(").replace(/[）]/g, ")").trim();
 if (!raw || raw.includes("待確認")) return null;

 // 切出排除片段（例如 "不含4F"、"扣4、14F"、"排除4~5F"、"無4F"）
 const excludeSet = new Set();
 const excludePattern = /(?:不含|排除|扣除|扣|除去|除|無)\s*([0-9~～\-－至、,，;；+＋FfＦｆ樓層\s]+)/g;
 let mainPart = raw;
 let em;
 while ((em = excludePattern.exec(raw)) !== null) {
 expandFloorTokensToSet(em[1]).forEach(f => excludeSet.add(f));
 }
 // 清除排除子句與括號備註（例如 "(標準層)"）
 mainPart = mainPart.replace(excludePattern, " ").replace(/\([^)]*\)/g, " ").replace(/[()]/g, " ").trim();

 const includedSet = expandFloorTokensToSet(mainPart);
 if (includedSet.size === 0) return null;
 excludeSet.forEach(f => includedSet.delete(f));
 return includedSet.size;
}

function isStdFloorRangeValue(floorRangeStr, totalFloors) {
 const s = String(floorRangeStr || "").replace(/[FＦｆ樓層\s]/gi, "");
 if (!s || s === "待確認") return true;
 if (!(totalFloors > 0)) return false;
 const reStd = new RegExp(`^[12][~～\\-－至]${totalFloors}$`);
 return reStd.test(s);
}

function calcUnitSupplyByFloors(codesStr, floorRangeStr, totalFloors, exclude1F) {
 const codeCount = parseCodeList(codesStr).length;
 if (codeCount === 0) return null; // 無對應實登戶別之特殊戶（如 1F A1/A2 獨立戶），不自動覆寫
 const customSpan = parseFloorSpanCount(floorRangeStr);
 if (customSpan !== null) {
 return customSpan * codeCount;
 }
 if (totalFloors > 0) {
 const perCode = Math.max(1, totalFloors - (exclude1F ? 1 : 0));
 return perCode * codeCount;
 }
 return null;
}

// 由實登備註自動偵測露臺面積（支援坪、平方公尺、㎡、m²）
function extractTerraceAreaFromRemark(remarkStr) {
 const s = String(remarkStr || "");
 if (!s) return 0;
 const m = s.match(/露[臺台](?:面積)?(?:約)?\s*([\d.]+)\s*(坪|平方公尺|㎡|m²|m2)/i);
 if (!m) return 0;
 const val = parseFloat(m[1]);
 if (!Number.isFinite(val) || val <= 0) return 0;
 return /(平方公尺|㎡|m²|m2)/i.test(m[2]) ? val * SQM_TO_PING : val;
}

function escapeHtml(str) {
 return String(str ?? "")
 .replace(/&/g, "&amp;")
 .replace(/</g, "&lt;")
 .replace(/>/g, "&gt;")
 .replace(/"/g, "&quot;");
}

const SQM_TO_PING = 0.3025; // 台灣地政法定換算：1 平方公尺 (M²) = 0.3025 坪

function getFieldWithHeader(row, candidates) {
 const keys = Object.keys(row);
 for (const cand of candidates) {
 if (row[cand] !== undefined) return { value: row[cand], header: cand };
 const normCand = cand.replace(/\s+/g, "");
 const found = keys.find(k => k.replace(/\s+/g, "") === normCand);
 if (found) return { value: row[found], header: found };
 }
 return { value: "", header: "" };
}

function getField(row, candidates) {
 return getFieldWithHeader(row, candidates).value;
}

// 自動辨識金額單位（元 / 萬元），統一換算為「萬元」
function parsePriceToWan(val, headerName = "", yuanThreshold = 100000) {
 const num = parseNumber(val);
 if (!num) return { wan: 0, unit: null };
 const h = String(headerName ?? "").replace(/[\s\u3000]+/g, "");
 const s = String(val ?? "").trim();

 if (h.includes("萬") || s.includes("萬")) {
 return { wan: num, unit: "萬元" };
 }
 if (h.includes("元") || s.includes("元")) {
 return { wan: num / 10000, unit: "元" };
 }
 if (num >= yuanThreshold) {
 return { wan: num / 10000, unit: "元" };
 }
 return { wan: num, unit: "萬元" };
}

// 自動辨識面積單位（M² / 平方公尺 / ㎡ / 坪），統一換算為「坪」
function parseAreaToPing(val, headerName = "", defaultUnit = null) {
 const num = parseNumber(val);
 if (!num) return { ping: 0, rawArea: 0, unit: null };
 const h = String(headerName ?? "").replace(/[\s\u3000]+/g, "").toLowerCase();
 const s = String(val ?? "").trim().toLowerCase();

 if (h.includes("坪") || s.includes("坪")) {
 return { ping: num, rawArea: num, unit: "坪" };
 }
 if (/(平方公尺|m2|m²|㎡)/i.test(h) || /(平方公尺|m2|m²|㎡)/i.test(s)) {
 return { ping: num * SQM_TO_PING, rawArea: num, unit: "M²" };
 }
 if (defaultUnit === "M²") {
 return { ping: num * SQM_TO_PING, rawArea: num, unit: "M²" };
 }
 return { ping: num, rawArea: num, unit: "坪" };
}

// =========================================================================
// 2. 檔案匯入（.xls / .xlsx / .csv 自動識別四表與智慧表頭列偵測）
// =========================================================================

function normalizeHeaderCell(val) {
 return String(val ?? "").replace(/[\s\u3000]+/g, "").trim();
}

function normalizeCaseId(rawVal) {
 const s = String(rawVal ?? "").replace(/[\s\u3000]+/g, "").trim();
 if (!s) return "";
 // 拆出連字號前主鍵（支援半形 -、全形 －、底線 _），例如 "01-1" -> "1"、"1－2" -> "1"
 const prefix = s.split(/[-－–—_]/)[0].trim();
 if (/^\d+$/.test(prefix)) return String(parseInt(prefix, 10));
 return prefix;
}

function splitSeqParts(rawSeq) {
 const s = String(rawSeq ?? "").replace(/[\s\u3000]+/g, "").trim();
 if (!s) return { id: "", sub: "1" };
 const parts = s.split(/[-－–—_]/);
 const id = normalizeCaseId(parts[0]);
 const subRaw = (parts[1] || "1").trim();
 const sub = /^\d+$/.test(subRaw) ? String(parseInt(subRaw, 10)) : subRaw;
 return { id, sub };
}

function detectSheetRole(name, headers) {
 const n = normalizeHeaderCell(name).toLowerCase();
 const h = (headers || []).map(normalizeHeaderCell).join("|");
 if (h.includes("棟及號") || h.includes("總價(萬元)") || h.includes("總價(元)") || (h.includes("編號") && h.includes("交易日期"))) return "cases";
 if (h.includes("車位類別") || h.includes("車位面積") || h.includes("車位價格")) return "park";
 if (h.includes("建物交易面積") || h.includes("建物分層") || h.includes("建物面積")) return "bldg";
 if (h.includes("土地位置") || h.includes("土地交易面積") || h.includes("使用分區")) return "land";
 if (n.includes("案件列表")) return "cases";
 if (n.includes("車位")) return "park";
 if (n.includes("建物")) return "bldg";
 if (n.includes("土地")) return "land";
 return null;
}

function parseWorksheetSmart(ws, sourceName) {
 // 以二維陣列讀取（raw: false 保留 115/09/07 與 1-1 原始文字），自動搜尋真正表頭列（略過內政部實登第 1 列查詢摘要橫幅）
 const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
 if (!matrix.length) return null;

 let headerRowIdx = -1;
 let detectedRole = null;
 const maxScan = Math.min(15, matrix.length);

 for (let r = 0; r < maxScan; r++) {
 const rowCells = (matrix[r] || []).map(normalizeHeaderCell);
 if (!rowCells.some(Boolean)) continue;
 const role = detectSheetRole(sourceName, rowCells);
 const hasKeyCol = rowCells.includes("編號") || rowCells.includes("序號");
 if (role && hasKeyCol) {
 headerRowIdx = r;
 detectedRole = role;
 break;
 }
 }

 // 若前 15 列未命中明顯關鍵字，退回第 0 列嘗試辨識
 if (headerRowIdx === -1) {
 headerRowIdx = 0;
 detectedRole = detectSheetRole(sourceName, (matrix[0] || []).map(normalizeHeaderCell));
 }
 if (!detectedRole) return null;

 const headers = (matrix[headerRowIdx] || []).map((cell, idx) => {
 const clean = normalizeHeaderCell(cell);
 return clean || `__COL_${idx}`;
 });

 const rows = [];
 for (let r = headerRowIdx + 1; r < matrix.length; r++) {
 const arr = matrix[r] || [];
 if (!arr.some(v => String(v ?? "").trim() !== "")) continue;
 const obj = {};
 headers.forEach((h, idx) => {
 obj[h] = arr[idx] !== undefined ? String(arr[idx]).trim() : "";
 });
 // 略過重複表頭列或無效彙總列
 const keyVal = obj["編號"] || obj["序號"] || "";
 if (keyVal === "編號" || keyVal === "序號") continue;
 rows.push(obj);
 }

 return { role: detectedRole, rows, headerRowIdx };
}

function getFirstCaseProjectName(cases) {
 if (!Array.isArray(cases) || !cases.length) return "";
 const firstVal = String(getField(cases[0], ["建案名稱"])).trim();
 if (firstVal) return firstVal;
 const fallbackRow = cases.find(r => String(getField(r, ["建案名稱"])).trim() !== "");
 return fallbackRow ? String(getField(fallbackRow, ["建案名稱"])).trim() : "";
}

async function handleFiles(fileList) {
 const files = Array.from(fileList || []);
 if (!files.length) return;

 let casesUpdated = false;

 for (const file of files) {
 const ext = file.name.split(".").pop().toLowerCase();
 const buf = await file.arrayBuffer();
 if (ext === "xlsx" || ext === "xls") {
 const wb = XLSX.read(buf, { type: "array" });
 wb.SheetNames.forEach(sheetName => {
 const parsed = parseWorksheetSmart(wb.Sheets[sheetName], sheetName);
 if (parsed && parsed.rows.length) {
 state.rawSheets[parsed.role] = parsed.rows;
 if (parsed.role === "cases") casesUpdated = true;
 const tag = `${file.name} [${sheetName}]`;
 if (!state.loadedFiles.includes(tag)) {
 state.loadedFiles.push(tag);
 }
 }
 });
 } else if (ext === "csv") {
 let text = new TextDecoder("utf-8").decode(buf);
 if (text.includes("\uFFFD")) {
 try { text = new TextDecoder("big5").decode(buf); } catch (_) {}
 }
 const wb = XLSX.read(text, { type: "string" });
 const parsed = parseWorksheetSmart(wb.Sheets[wb.SheetNames[0]], file.name);
 if (parsed && parsed.rows.length) {
 state.rawSheets[parsed.role] = parsed.rows;
 if (parsed.role === "cases") casesUpdated = true;
 if (!state.loadedFiles.includes(file.name)) {
 state.loadedFiles.push(file.name);
 }
 }
 }
 }

 if (casesUpdated) {
 state.txOverrides = {};
 const firstProjName = getFirstCaseProjectName(state.rawSheets.cases);
 document.getElementById("filterProjectName").value = firstProjName;
 state.projectMeta.projName = firstProjName;
 document.getElementById("projName").value = firstProjName;
 }

 renderFileTags();
 runDataCleaning(true);
}

function renderFileTags() {
 const box = document.getElementById("loadedFileTags");
 box.innerHTML = state.loadedFiles
 .map(f => `<span class="file-tag">✓ ${escapeHtml(f)}</span>`)
 .join("");
}

// =========================================================================
// 3. FGR 實價登錄 12 項清洗引擎（四表主鍵關聯 + 建物明細表為主 + 新版含車位分流）
// =========================================================================

function runDataCleaning(autoInitUnits = false, preserveStep3Floor = false) {
 const cases = state.rawSheets.cases || [];
 const land = state.rawSheets.land || [];
 const bldg = state.rawSheets.bldg || [];
 const park = state.rawSheets.park || [];

 const filterProj = document.getElementById("filterProjectName").value.trim();
 const threshold = parseNumber(document.getElementById("cityThreshold").value) || 8000;
 const excludeCancel = document.getElementById("chkExcludeCancel").checked;
 const excludeCommercial = document.getElementById("chkExcludeCommercial").checked;

 // 先偵測整批匯入資料的預設面積單位（支援 總面積(平方公尺) / 總面積(M²) vs 總面積(坪)）
 let batchAreaUnit = null;
 if (cases.length > 0) {
 const caseKeys = Object.keys(cases[0]).map(normalizeHeaderCell);
 if (caseKeys.some(k => /總面積.*(平方公尺|m2|m²|㎡)/i.test(k))) batchAreaUnit = "M²";
 else if (caseKeys.some(k => /總面積.*坪/i.test(k))) batchAreaUnit = "坪";
 }
 if (!batchAreaUnit) {
 const probeRows = [...bldg.slice(0, 5), ...park.slice(0, 5), ...land.slice(0, 5)];
 for (const r of probeRows) {
 const txt = Object.values(r).join(" ");
 if (/(平方公尺|m2|m²|㎡)/i.test(txt)) { batchAreaUnit = "M²"; break; }
 if (txt.includes("坪")) { batchAreaUnit = "坪"; break; }
 }
 }

 const detectedCasePriceUnits = new Set();
 const detectedAreaUnits = new Set();

 // 關聯 1：彙總土地明細（案件列表「編號」 ↔ 土地表「序號」前綴，自動換算 M² → 坪）
 const landMap = {};
 land.forEach(row => {
 const { id } = splitSeqParts(getField(row, ["序號", "編號"]));
 if (!id) return;
 if (!landMap[id]) landMap[id] = { area: 0, count: 0, zones: [] };
 const areaField = getFieldWithHeader(row, ["土地交易面積(平方公尺)", "土地交易面積(坪)", "土地交易面積", "土地面積"]);
 const parsedArea = parseAreaToPing(areaField.value, areaField.header, batchAreaUnit);
 if (parsedArea.unit) detectedAreaUnits.add(parsedArea.unit);
 const zone = String(getField(row, ["使用分區或編定", "使用分區"])).trim();
 landMap[id].area += parsedArea.ping;
 landMap[id].count += 1;
 if (zone && !landMap[id].zones.includes(zone)) landMap[id].zones.push(zone);
 });

 // 關聯 2：彙總車位明細（案件列表「編號」 ↔ 車位表「序號」前綴，自動換算 元 → 萬元、M² → 坪）
 const parkMap = {};
 park.forEach(row => {
 const { id } = splitSeqParts(getField(row, ["序號", "編號"]));
 if (!id) return;
 if (!parkMap[id]) parkMap[id] = { area: 0, priceWan: 0, count: 0, floors: [], types: [] };
 const areaField = getFieldWithHeader(row, ["車位面積(平方公尺)", "車位面積(坪)", "車位面積"]);
 const parsedArea = parseAreaToPing(areaField.value, areaField.header, batchAreaUnit);
 if (parsedArea.unit) detectedAreaUnits.add(parsedArea.unit);

 const priceField = getFieldWithHeader(row, ["車位價格(元)", "車位價格(萬元)", "車位價格"]);
 const parsedPrice = parsePriceToWan(priceField.value, priceField.header, 100000);

 parkMap[id].area += parsedArea.ping;
 parkMap[id].priceWan += parsedPrice.wan;
 parkMap[id].count += 1;
 const fl = String(getField(row, ["所在樓層"])).trim();
 const tp = String(getField(row, ["車位類別"])).trim();
 if (fl) parkMap[id].floors.push(fl);
 if (tp) parkMap[id].types.push(tp);
 });

 // 關聯 3：彙總建物明細（案件列表「編號」 ↔ 建物表「序號」前綴；-1 為專有面積，-2 以上為共有面積含車位，自動換算 M² → 坪）
 const bldgMap = {};
 bldg.forEach(row => {
 const { id, sub } = splitSeqParts(getField(row, ["序號", "編號"]));
 if (!id) return;
 if (!bldgMap[id]) bldgMap[id] = { privArea: 0, pubAreaRaw: 0, count: 0 };
 const areaField = getFieldWithHeader(row, ["建物交易面積(平方公尺)", "建物交易面積(坪)", "建物交易面積", "建物面積"]);
 const parsedArea = parseAreaToPing(areaField.value, areaField.header, batchAreaUnit);
 if (parsedArea.unit) detectedAreaUnits.add(parsedArea.unit);

 if (sub === "1") bldgMap[id].privArea += parsedArea.ping;
 else bldgMap[id].pubAreaRaw += parsedArea.ping;
 bldgMap[id].count += 1;
 });

 const cleaned = [];
 const detectedProjectNames = new Set();

 cases.forEach(row => {
 const rawId = String(getField(row, ["編號", "序號"])).trim();
 const id = normalizeCaseId(rawId);
 if (!id) return;
 const projName = String(getField(row, ["建案名稱"])).trim();
 if (projName) detectedProjectNames.add(projName);

 const address = String(getField(row, ["建物坐落"])).trim();
 const dongHao = String(getField(row, ["棟及號"])).trim();
 const txDateStr = String(getField(row, ["交易日期"])).trim();
 const txDate = parseRocDate(txDateStr);

 // 實登「總價(萬元)」與「車位總價(萬元)」固定以萬元為單位計算；使用者匯出選項（元 vs 萬元）反映在「單價」欄表頭
 const totalPriceField = getFieldWithHeader(row, ["總價(萬元)", "總價(元)", "總價"]);
 const totalPrice = parsePriceToWan(totalPriceField.value, totalPriceField.header, 500000).wan;

 const unitPriceHeaderField = getFieldWithHeader(row, ["單價(元/㎡)", "單價(元/m²)", "單價(元/M²)", "單價(元/平方公尺)", "單價(元/坪)", "單價(萬元/坪)", "單價(萬元/㎡)", "單價"]);
 let rawUnitPricePing = 0;
 if (unitPriceHeaderField.header) {
 const uHeader = unitPriceHeaderField.header;
 const rawUVal = parseNumber(unitPriceHeaderField.value);
 const isWan = uHeader.includes("萬");
 const isYuan = uHeader.includes("元");
 const isSqm = /(平方公尺|m2|m²|㎡)/i.test(uHeader);
 if (isWan) detectedCasePriceUnits.add("萬元");
 else if (isYuan) detectedCasePriceUnits.add("元");
 if (rawUVal > 0) {
 const wanPerUnit = isWan ? rawUVal : (isYuan ? rawUVal / 10000 : (rawUVal > 10000 ? rawUVal / 10000 : rawUVal));
 rawUnitPricePing = isSqm ? (wanPerUnit / SQM_TO_PING) : wanPerUnit;
 }
 }
 const txCountsStr = String(getField(row, ["交易筆棟數"])).trim();
 const parkCntMatch = txCountsStr.match(/車位[:：]\s*(\d+)/);
 const listParkCount = parkCntMatch ? parseInt(parkCntMatch[1], 10) : 0;

 const totalAreaField = getFieldWithHeader(row, ["總面積(㎡)", "總面積(m²)", "總面積(M²)", "總面積(m2)", "總面積(平方公尺)", "總面積(坪)", "總面積"]);
 const parsedTotalArea = parseAreaToPing(totalAreaField.value, totalAreaField.header, batchAreaUnit);
 if (parsedTotalArea.unit) detectedAreaUnits.add(parsedTotalArea.unit);
 const totalArea = parsedTotalArea.ping;

 const mainRatio = parseNumber(getField(row, ["主建物佔比(%)", "主建物佔比"]));
 const floorInfo = String(getField(row, ["樓別/樓高"])).trim();
 const layoutRaw = String(getField(row, ["建物格局"])).trim();

 const listParkField = getFieldWithHeader(row, ["車位總價(萬元)", "車位總價(元)", "車位總價"]);
 const listParkPrice = parsePriceToWan(listParkField.value, listParkField.header, 100000).wan;
 const mainUse = String(getField(row, ["主要用途"])).trim();
 const cancelInfo = String(getField(row, ["解約情形"])).trim();
 const remark = String(getField(row, ["備註"])).trim();

 const lInfo = landMap[id] || null;
 const pInfo = parkMap[id] || { area: 0, priceWan: 0, count: 0, floors: [], types: [] };
 const bInfo = bldgMap[id] || null;

 const parkPrice = pInfo.priceWan > 0 ? pInfo.priceWan : listParkPrice;
 const parkArea = pInfo.area;
 const parkCountFinal = pInfo.count > 0 ? pInfo.count : (listParkCount > 0 ? listParkCount : ((parkPrice > 0 || parkArea > 0) ? 1 : 0));

 const purePrice = totalPrice - parkPrice;
 const pureAreaList = Number((totalArea - parkArea).toFixed(4));
 const hasBldgDetail = Boolean(bInfo);
 const purePubArea = bInfo ? Math.max(0, bInfo.pubAreaRaw - parkArea) : 0;
 const pureAreaBldg = bInfo
 ? Number((bInfo.privArea + purePubArea).toFixed(4))
 : pureAreaList;
 const areaDiff = Number(Math.abs(pureAreaList - pureAreaBldg).toFixed(4));

 const pureUnitPriceBldg = pureAreaBldg > 0 ? purePrice / pureAreaBldg : 0;
 const pureUnitPriceList = pureAreaList > 0 ? purePrice / pureAreaList : 0;

 // 主建物 / 陽台拆算（下載檔無直接拆欄時，依 FGR 清洗規則第 6 條由主建物佔比與專有面積 -1 推算）
 const mainArea = mainRatio > 0 && pureAreaBldg > 0
 ? Number((pureAreaBldg * (mainRatio / 100)).toFixed(4))
 : null;
 const rawBalcony = (hasBldgDetail && mainArea !== null) ? (bInfo.privArea - mainArea) : null;
 const balconyArea = rawBalcony !== null ? Number(Math.max(0, Math.abs(rawBalcony) < 0.005 ? 0 : rawBalcony).toFixed(4)) : null;

 // 露臺面積：優先取使用者手動覆寫（state.txOverrides[id].terraceArea），其次由備註自動萃取
 const overrideObj = state.txOverrides && state.txOverrides[id];
 const autoTerrace = extractTerraceAreaFromRemark(remark);
 const terraceArea = (overrideObj && Number.isFinite(overrideObj.terraceArea))
 ? Math.max(0, overrideObj.terraceArea)
 : autoTerrace;
 const terraceUnitPrice = terraceArea > 0 && (pureAreaBldg + terraceArea) > 0
 ? purePrice / (pureAreaBldg + terraceArea)
 : null;

 // 剔除條件判斷
 const excludeReasons = [];
 if (filterProj && projName && !projName.includes(filterProj)) {
 excludeReasons.push("非目標建案");
 }
 if (excludeCancel && cancelInfo && cancelInfo.includes("解約")) {
 excludeReasons.push(`解約(${cancelInfo})`);
 }
 if (excludeCommercial && mainUse && !mainUse.includes("住") && !mainUse.includes("集合住宅")) {
 excludeReasons.push(`非住宅(${mainUse})`);
 }
 if (excludeCommercial && (layoutRaw.includes("店") || remark.includes("店面") || remark.includes("事務所"))) {
 excludeReasons.push("疑似店面/商用");
 }

 // 新版高價住宅分流（115.12.18 央行新制台央業字第1150044612號：北市 ≥8,000／新北 ≥7,000／他縣市 ≥5,000 萬，採含車位整筆買賣總價判定）
 const segment = totalPrice >= threshold ? "豪宅(B)" : "剛需(A)";

 cleaned.push({
 id,
 projName,
 address,
 dongHao,
 unitCode: extractUnitCode(dongHao),
 floorNum: extractFloorNumber(floorInfo, dongHao),
 floorInfo,
 txDateStr,
 txDate,
 totalPrice,
 totalArea,
 mainRatio,
 layoutRaw,
 parkPrice,
 parkArea,
 parkCount: parkCountFinal,
 parkFloors: [...new Set(pInfo.floors)].join("/"),
 hasLandDetail: Boolean(lInfo),
 landArea: lInfo ? Number(lInfo.area.toFixed(2)) : 0,
 landCount: lInfo ? lInfo.count : 0,
 hasBldgDetail,
 privArea: bInfo ? bInfo.privArea : 0,
 purePubArea,
 mainArea,
 balconyArea,
 terraceArea,
 terraceUnitPrice,
 rawUnitPricePing,
 purePrice,
 pureAreaBldg,
 pureAreaList,
 areaDiff,
 pureUnitPriceBldg,
 pureUnitPriceList,
 mainUse,
 cancelInfo,
 remark,
 segment,
 excluded: excludeReasons.length > 0,
 excludeReason: excludeReasons.join("；")
 });
 });

 state.cleanedTx = cleaned;

 // 地上總層數直接依據實價登錄「樓別/樓高」欄位之樓高數值為準（匯入 JSON 時保留已存檔設定）
 const txTotalFloors = extractTotalFloorsFromTx(cleaned);
 if (txTotalFloors > 0 && (!preserveStep3Floor || !(state.step3FloorCount > 0))) {
 state.step3FloorCount = txTotalFloors;
 }
 applyStep3ToolbarFromState();

 const priceUnitLabel = detectedCasePriceUnits.size ? [...detectedCasePriceUnits].join(" / ") : "萬元";
 const areaUnitLabel = detectedAreaUnits.size ? [...detectedAreaUnits].join(" / ") : "—";
 const isOptimalUnit = detectedCasePriceUnits.has("元") && detectedAreaUnits.has("M²")
 && !detectedCasePriceUnits.has("萬元") && !detectedAreaUnits.has("坪");
 state.unitAudit = { priceUnit: priceUnitLabel, areaUnit: areaUnitLabel, isOptimalUnit };

 if (!state.projectMeta.projName && cases.length > 0) {
 const firstProjName = getFirstCaseProjectName(cases);
 if (firstProjName) {
 state.projectMeta.projName = firstProjName;
 document.getElementById("projName").value = firstProjName;
 }
 }
 if (!state.projectMeta.projLocation && cleaned.length > 0 && cleaned[0].address) {
 state.projectMeta.projLocation = cleaned[0].address;
 document.getElementById("projLocation").value = cleaned[0].address;
 }

 renderCleanedPreview();

 if (autoInitUnits && state.unitConfigs.length === 0 && cleaned.length > 0) {
 autoBuildUnitConfigsFromTx();
 } else {
 renderUnitConfigTable();
 }

 computeAndRenderReport();
}

function renderCleanedPreview() {
 const tbody = document.querySelector("#cleanedPreviewTable tbody");
 const statsBox = document.getElementById("step1QuickStats");

 if (!state.cleanedTx.length) {
 tbody.innerHTML = `<tr><td colspan="14" class="empty-cell">尚未匯入實價登錄資料，請上傳檔案或點擊右上角「載入新濠信義範例驗證」。</td></tr>`;
 statsBox.innerHTML = "";
 return;
 }

 const valid = state.cleanedTx.filter(t => !t.excluded);
 const excluded = state.cleanedTx.filter(t => t.excluded);
 const withPark = valid.filter(t => t.parkPrice > 0 || t.parkArea > 0);
 const withBldg = valid.filter(t => t.hasBldgDetail);
 const withLand = valid.filter(t => t.hasLandDetail);

 const uAudit = state.unitAudit || { priceUnit: "—", areaUnit: "—", isOptimalUnit: false };
 const unitBadgeText = uAudit.isOptimalUnit
 ? `✓ 單位：元＋M²（高精度已換算）`
 : `單位：${uAudit.priceUnit}＋${uAudit.areaUnit}（已換算）`;

 statsBox.innerHTML = `
 <span class="badge ${uAudit.isOptimalUnit ? "badge-ok" : "badge-warn"}">${escapeHtml(unitBadgeText)}</span>
 <span class="badge badge-ok">有效住宅 ${valid.length} 筆</span>
 <span class="badge ${withBldg.length === valid.length ? "badge-ok" : "badge-warn"}">建物關聯 ${withBldg.length}/${valid.length}</span>
 <span class="badge ${withLand.length === valid.length ? "badge-ok" : "badge-warn"}">土地關聯 ${withLand.length}/${valid.length}</span>
 <span class="badge badge-err">已剔除 ${excluded.length} 筆</span>
 <span class="badge badge-caramel">含車位 ${withPark.length} 筆</span>
 `;

 tbody.innerHTML = state.cleanedTx.map(t => {
 const areaUsed = t.pureAreaBldg;
 const unitUsed = t.pureUnitPriceBldg;
 const statusBadge = t.excluded
 ? `<span class="badge badge-err">${escapeHtml(t.excludeReason)}</span>`
 : `<span class="badge badge-ok">有效</span>`;
 const segBadge = t.segment.includes("豪宅")
 ? `<span class="badge badge-warn">${t.segment}</span>`
 : `<span class="badge badge-caramel">${t.segment}</span>`;
 const parkText = (t.parkPrice > 0 || t.parkArea > 0)
 ? `${formatInt(t.parkPrice)}萬 / ${formatDec(t.parkArea)}坪`
 : "無車位";
 const diffText = t.areaDiff > 0 ? formatDec(t.areaDiff) : "0.00";

 return `
 <tr class="${t.excluded ? "row-excluded" : ""}">
 <td>${escapeHtml(t.id)}</td>
 <td>${statusBadge}</td>
 <td>${escapeHtml(t.dongHao)}</td>
 <td><strong>${escapeHtml(t.unitCode)}</strong></td>
 <td>${escapeHtml(t.txDateStr)}</td>
 <td>${escapeHtml(t.layoutRaw)}</td>
 <td class="num">${formatInt(t.totalPrice)}</td>
 <td class="num">${parkText}</td>
 <td class="num"><strong>${formatInt(t.purePrice)}</strong></td>
 <td class="num"><strong>${formatDec(areaUsed)}</strong></td>
 <td class="num">${diffText}</td>
 <td class="num"><strong>${formatDec(unitUsed)}</strong></td>
 <td>${segBadge}</td>
 <td class="remark-col">${escapeHtml(t.remark || "—")}</td>
 </tr>
 `;
 }).join("");
}

// =========================================================================
// 4. 591 / 樂居 / 實登銷售期間 文字智慧解析器
// =========================================================================

function parse591LejuText(text) {
 const hits = [];
 const t = text.replace(/\r/g, "\n");

 const setVal = (id, key, val, label) => {
 if (!val) return;
 const clean = val.trim();
 if (!clean) return;
 document.getElementById(id).value = clean;
 state.projectMeta[key] = clean;
 hits.push(`${label}：${clean.replace(/\n/g, " ")}`);
 };

 // 實價登錄銷售期間（例：銷售期間:1150518~1160517 或 115/05/18~116/05/17）
 let m = t.match(/銷售期間[：:\s]*(\d{3}[\/\-]?\d{2}[\/\-]?\d{2})\s*[~～\-－]\s*(\d{3}[\/\-]?\d{2}[\/\-]?\d{2})/);
 if (m) {
 const startRaw = m[1].replace(/[\/\-]/g, "");
 const endRaw = m[2].replace(/[\/\-]/g, "");
 const startDt = parseRocDate(startRaw);
 setVal("projSalesPeriodDisplay", "projSalesPeriodDisplay", `${startRaw}~${endRaw}`, "銷售期");
 if (startDt) {
 setVal("projSalesStartDate", "projSalesStartDate", formatDateYMD(startDt), "起售日期");
 setVal("projSalesStartLabel", "projSalesStartLabel", `${formatRocDateChinese(startDt)}\n（實登申報起售）`, "銷售起點");
 }
 }

 // 基地面積
 m = t.match(/基地面積[：:\s]*([\d,.]+)\s*坪/);
 if (m) setVal("projLandArea", "projLandArea", `${m[1]}坪`, "基地規模");

 // 建造執照
 m = t.match(/(?:建造執照|建照號碼|建照)[：:\s]*([0-9一二三四五六七八九十]+建字第?\s*\d+號?)/);
 if (m) setVal("projPermit", "projPermit", m[1].replace(/\s+/g, ""), "建照");

 // 結構工程
 m = t.match(/(?:結構工程|建築結構|主要結構)[：:\s]*([^\n]{2,20})/);
 if (m) {
 let s = m[1].replace(/（.*?）|\(.*?\)/g, "").trim();
 if (/RC|SRC|SC|鋼筋混凝土|鋼骨/i.test(s)) setVal("projStructure", "projStructure", s, "結構");
 }

 // 樓層規劃
 m = t.match(/地上\s*(\d+)\s*層[、,，\/\s]*地下\s*(\d+)\s*層/);
 if (m) {
 setVal("projFloors", "projFloors", `地上 ${m[1]} 層 / 地下 ${m[2]} 層`, "樓層規劃");
 } else {
 m = t.match(/(\d+)\s*[Ff層]\s*[\/／]\s*[Bb地下](\d+)/);
 if (m) setVal("projFloors", "projFloors", `地上 ${m[1]} 層 / 地下 ${m[2]} 層`, "樓層規劃");
 }

 // 公設比
 m = t.match(/公設比[：:\s]*([\d.]+(?:\s*[~～-]\s*[\d.]+)?)\s*%/);
 if (m) {
 const val = m[1].includes("~") || m[1].includes("～") ? `${m[1]}%` : `${parseFloat(m[1]).toFixed(2)}%`;
 setVal("projPublicRatio", "projPublicRatio", val, "公設比");
 }

 // 車位型式與數量
 const hasFlat = /平面式|坡道平面/.test(t);
 const hasMech = /機械式|坡道機械|倉儲/.test(t);
 if (hasFlat && hasMech) setVal("projParkingType", "projParkingType", "坡道平面＋機械", "車位型式");
 else if (hasFlat) setVal("projParkingType", "projParkingType", "坡道平面", "車位型式");
 else if (hasMech) setVal("projParkingType", "projParkingType", "機械車位", "車位型式");

 let parkCount = 0;
 const flatM = t.match(/平面式\s*(\d+)\s*個/);
 const mechM = t.match(/機械式\s*(\d+)\s*個/);
 if (flatM) parkCount += parseInt(flatM[1], 10);
 if (mechM) parkCount += parseInt(mechM[1], 10);
 if (!parkCount) {
 const totalParkM = t.match(/車位(?:總數|數量|規劃)[：:\s]*[^\n]*?(\d+)\s*個/);
 if (totalParkM) parkCount = parseInt(totalParkM[1], 10);
 }

 // 住宅總戶數（優先抓純住家戶數，排除店面）
 let totalUnits = 0;
 const homeM = t.match(/(\d+)\s*戶住家/);
 if (homeM) {
 totalUnits = parseInt(homeM[1], 10);
 } else {
 const allM = t.match(/(?:總戶數|棟戶規劃)[：:\s]*[^\n]*?(\d+)\s*戶/);
 if (allM) totalUnits = parseInt(allM[1], 10);
 }

 if (totalUnits > 0) {
 document.getElementById("projTotalUnits").value = totalUnits;
 state.projectMeta.projTotalUnits = totalUnits;
 hits.push(`住宅總戶數：${totalUnits} 戶`);
 }

 if (parkCount > 0) {
 document.getElementById("projParkingCount").value = parkCount;
 state.projectMeta.projParkingCount = parkCount;
 hits.push(`車位數：${parkCount} 個`);
 if (totalUnits > 0) {
 const ratio = `1:${(parkCount / totalUnits).toFixed(2).replace(/\.?0+$/, "")}`;
 setVal("projParkingRatio", "projParkingRatio", ratio, "車戶比");
 }
 } else {
 const ratioM = t.match(/車位配比[：:\s]*(1\s*:\s*[\d.]+)/);
 if (ratioM) setVal("projParkingRatio", "projParkingRatio", ratioM[1].replace(/\s+/g, ""), "車戶比");
 }

 // 基地地址（自動過濾 591 / 樂居複製貼上時混入的「查看地圖>」「導航」等按鈕文字）
 m = t.match(/(?:基地地址|建案地址|地址)[：:\s]*([^\n]{4,45})/);
 if (m) {
 const cleanAddr = m[1]
 .replace(/\s*[>＞»›↗→]*\s*(?:查看地圖|開啟地圖|看地圖|地圖導航|路線規劃|導航|街景|地圖)\s*[>＞»›↗→]*\s*/g, "")
 .replace(/[>＞»›↗→]+$/g, "")
 .trim();
 if (cleanAddr) setVal("projLocation", "projLocation", cleanAddr, "地段環境");
 }

 const msgEl = document.getElementById("parseResultMsg");
 if (hits.length) {
 msgEl.textContent = `成功萃取 ${hits.length} 項：${hits.join("｜")}`;
 } else {
 msgEl.textContent = "未偵測到標準 591 / 樂居 / 銷售期間標籤，請確認貼上內容或直接於下方表單手動填寫。";
 }

 computeAndRenderReport();
}

// =========================================================================
// 5. 戶型重構設定表
// =========================================================================

function autoBuildUnitConfigsFromTx() {
 const valid = state.cleanedTx.filter(t => !t.excluded);
 const totalFloors = getEffectiveTotalFloors();
 const exclude1F = getEffectiveExclude1F();
 if (totalFloors > 0) state.step3FloorCount = totalFloors;
 applyStep3ToolbarFromState();

 const byCode = {};
 valid.forEach(t => {
 if (!byCode[t.unitCode]) byCode[t.unitCode] = [];
 byCode[t.unitCode].push(t);
 });

 const stdFloorRange = getStdFloorRange(totalFloors, exclude1F);
 const stdSupplyPerCode = totalFloors > 0
 ? Math.max(1, totalFloors - (exclude1F ? 1 : 0))
 : null;

 state.unitConfigs = Object.entries(byCode)
 .sort((a, b) => {
 const avgA = a[1].reduce((s, x) => s + x.pureAreaBldg, 0) / a[1].length;
 const avgB = b[1].reduce((s, x) => s + x.pureAreaBldg, 0) / b[1].length;
 return avgA - avgB;
 })
 .map(([code, list]) => {
 const layout = list[0].layoutRaw || "待確認";
 return {
 name: `${code}戶`,
 codes: code,
 floorRange: stdFloorRange,
 areaOverride: "",
 roomType: layout,
 supplyCount: stdSupplyPerCode !== null ? stdSupplyPerCode : list.length,
 score: "",
 passScore: "",
 remark: "",
 customFloorRange: false,
 manualSupply: false
 };
 });

 setStep3ToolbarMsg(totalFloors > 0 ? `已依地上 ${totalFloors} 層（${exclude1F ? "已剔除 1F" : "含 1F"}）自動建立 ${state.unitConfigs.length} 組標準戶型。` : "");
 renderUnitConfigTable();
 computeAndRenderReport();
}

function recalcAllUnitsByFloors() {
 syncStep3ToolbarToState();
 const totalFloors = getEffectiveTotalFloors();
 const exclude1F = getEffectiveExclude1F();
 if (!(totalFloors > 0)) {
 alert("尚未偵測到地上總層數，請先匯入含「樓別/樓高」的實價登錄資料，或手動輸入地上總層數。");
 return;
 }
 const stdFloorRange = getStdFloorRange(totalFloors, exclude1F);
 const perCode = Math.max(1, totalFloors - (exclude1F ? 1 : 0));

 let updatedCount = 0;
 let protectedCount = 0;
 state.unitConfigs.forEach(u => {
 const codes = parseCodeList(u.codes);
 if (!codes.length) {
 protectedCount += 1;
 return; // 保護無對應實登戶別之特殊戶（如 1F 獨立戶）
 }
 // 向下相容舊 JSON：若未標記 customFloorRange，且樓層字串非標準全棟格式（如 "3～11F"、"1F"、"3～5F、15F"），亦視為自訂保護
 const inferredCustom = (u.customFloorRange === undefined)
 ? !isStdFloorRangeValue(u.floorRange, totalFloors)
 : Boolean(u.customFloorRange);
 if (inferredCustom || u.manualSupply || String(u.floorRange || "").trim().toUpperCase() === "1F") {
 if (inferredCustom) u.customFloorRange = true;
 protectedCount += 1;
 return;
 }
 u.floorRange = stdFloorRange;
 u.supplyCount = perCode * codes.length;
 u.customFloorRange = false;
 updatedCount += 1;
 });

 const skipText = protectedCount > 0 ? `；已保護略過 ${protectedCount} 列（特殊戶／自訂樓層／手動供給數）` : "";
 setStep3ToolbarMsg(`已依 ${totalFloors}F（${exclude1F ? "剔除 1F" : "含 1F"}）重算 ${updatedCount} 列${skipText}。`);
 renderUnitConfigTable();
 computeAndRenderReport();
}

function mergeSelectedUnitRows() {
 const checkedBoxes = Array.from(document.querySelectorAll('#unitConfigBody input[data-role="select-row"]:checked'));
 if (checkedBoxes.length < 2) {
 alert("請至少勾選 2 個欲合併的戶型列（例如同時勾選 A2戶 與 A6戶）。");
 return;
 }
 const idxs = checkedBoxes.map(cb => parseInt(cb.closest("tr").dataset.idx, 10)).sort((a, b) => a - b);
 const targets = idxs.map(i => state.unitConfigs[i]).filter(Boolean);

 const mergedCodes = [...new Set(targets.flatMap(u => parseCodeList(u.codes)))];
 const baseNames = mergedCodes.length
 ? mergedCodes.join("、") + "戶"
 : targets.map(u => String(u.name || "").replace(/戶$/, "")).filter(Boolean).join("、") + "戶";

 const totalFloors = getEffectiveTotalFloors();
 const exclude1F = getEffectiveExclude1F();
 const stdFloorRange = getStdFloorRange(totalFloors, exclude1F);

 // 保留樓層區間：全部相同時直接保留；若各列樓層區間不同，合併顯示並採各列供給數加總避免誤乘
 const uniqueRanges = [...new Set(targets.map(u => String(u.floorRange || "").trim()).filter(Boolean))];
 let finalFloorRange = stdFloorRange;
 let finalCustomFloor = false;
 let finalSupply = 0;
 let finalManualSupply = false;
 const fallbackSupply = targets.reduce((s, u) => s + (parseInt(u.supplyCount, 10) || 0), 0);
 const anyManualSupply = targets.some(u => Boolean(u.manualSupply));

 if (uniqueRanges.length === 1) {
 finalFloorRange = uniqueRanges[0];
 finalCustomFloor = targets.some(u => Boolean(u.customFloorRange)) || !isStdFloorRangeValue(finalFloorRange, totalFloors);
 const autoSupply = calcUnitSupplyByFloors(mergedCodes.join(","), finalFloorRange, totalFloors, exclude1F);
 if (!anyManualSupply && autoSupply !== null) {
 finalSupply = autoSupply;
 finalManualSupply = false;
 } else {
 finalSupply = fallbackSupply;
 finalManualSupply = anyManualSupply;
 }
 } else if (uniqueRanges.length > 1) {
 finalFloorRange = uniqueRanges.join("、");
 finalCustomFloor = true;
 finalSupply = fallbackSupply;
 finalManualSupply = true; // 不同區間不可直接套用 k × 統一層數，保留加總並鎖定保護
 } else {
 const autoSupply = calcUnitSupplyByFloors(mergedCodes.join(","), stdFloorRange, totalFloors, exclude1F);
 finalSupply = (!anyManualSupply && autoSupply !== null) ? autoSupply : fallbackSupply;
 finalManualSupply = anyManualSupply;
 }

 // 保留面積覆寫、房型判定、同列成對分數與備註（避免合併後遺失資料）
 const distinctAreas = [...new Set(targets.map(u => String(u.areaOverride || "").trim()).filter(Boolean))];
 const finalAreaOverride = distinctAreas.join("；");

 const distinctRooms = [...new Set(targets.map(u => String(u.roomType || "").trim()).filter(Boolean))];
 const finalRoomType = distinctRooms[0] || "待確認";

 const scoreSource = targets.find(u => String(u.score ?? "").trim() !== "");
 const finalScore = scoreSource ? String(scoreSource.score).trim() : "";
 const finalPassScore = scoreSource ? String(scoreSource.passScore ?? "").trim() : "";

 const remarkParts = [...new Set(targets.map(u => String(u.remark || "").trim()).filter(Boolean))];
 if (distinctRooms.length > 1) {
 remarkParts.push(`合併前原房型：${distinctRooms.join("／")}`);
 }
 const finalRemark = remarkParts.join("；");

 const merged = {
 name: baseNames,
 codes: mergedCodes.join(","),
 floorRange: finalFloorRange,
 areaOverride: finalAreaOverride,
 roomType: finalRoomType,
 supplyCount: finalSupply,
 score: finalScore,
 passScore: finalPassScore,
 remark: finalRemark,
 customFloorRange: finalCustomFloor,
 manualSupply: finalManualSupply
 };

 const firstIdx = idxs[0];
 state.unitConfigs = state.unitConfigs.filter((_, i) => !idxs.includes(i));
 state.unitConfigs.splice(firstIdx, 0, merged);

 const diffNote = uniqueRanges.length > 1 ? "（原各列樓層區間不同，供給數已改採加總並鎖定保護）" : "";
 setStep3ToolbarMsg(`已合併為「${baseNames}」（供給 ${finalSupply} 戶）${diffNote}。`);
 renderUnitConfigTable();
 computeAndRenderReport();
}

function renderUnitConfigTable() {
 const tbody = document.getElementById("unitConfigBody");
 const validTx = state.cleanedTx.filter(t => !t.excluded);

 if (!state.unitConfigs.length) {
 tbody.innerHTML = `<tr><td colspan="12" class="empty-cell">尚無戶型設定，請點擊「依實登戶別自動重組」或「＋ 新增戶型 / 特殊戶」。</td></tr>`;
 updateSupplyAndMappingChecks();
 return;
 }

 tbody.innerHTML = state.unitConfigs.map((u, idx) => {
 const codeList = parseCodeList(u.codes);
 const matched = validTx.filter(t => codeList.includes(t.unitCode));
 const flClass = u.customFloorRange ? "input-custom-flag" : "";
 const flTitle = u.customFloorRange ? "已標記為自訂樓層區間，全域重算時將保留不覆寫" : "標準全棟樓層區間";
 const supClass = u.manualSupply ? "input-custom-flag" : "";
 const supTitle = u.manualSupply ? "手動覆寫之供給戶數，編輯戶別／樓層或全域重算時將保留不覆寫" : "依樓層公式自動計算";
 return `
 <tr data-idx="${idx}">
 <td style="text-align:center;"><input type="checkbox" data-role="select-row" aria-label="選取合併" /></td>
 <td><input type="text" data-field="name" value="${escapeHtml(u.name)}" placeholder="例：A2、A6戶" /></td>
 <td><input type="text" data-field="codes" value="${escapeHtml(u.codes)}" placeholder="例：A2,A6" /></td>
 <td><input type="text" data-field="floorRange" class="${flClass}" title="${flTitle}" value="${escapeHtml(u.floorRange)}" placeholder="例：2～12F" /></td>
 <td><input type="text" data-field="areaOverride" value="${escapeHtml(u.areaOverride)}" placeholder="依建物明細自動帶入" /></td>
 <td><input type="text" data-field="roomType" value="${escapeHtml(u.roomType)}" placeholder="例：1+1房1廳1衛" /></td>
 <td><input type="number" min="0" step="1" data-field="supplyCount" class="${supClass}" title="${supTitle}" value="${escapeHtml(u.supplyCount)}" /></td>
 <td><input type="text" data-field="score" value="${escapeHtml(u.score)}" placeholder="例：80.3" /></td>
 <td><input type="text" data-field="passScore" value="${escapeHtml(u.passScore)}" placeholder="選填" /></td>
 <td class="num"><strong>${matched.length}</strong></td>
 <td><textarea rows="2" data-field="remark" placeholder="留空則自動摘要已售戶別">${escapeHtml(u.remark)}</textarea></td>
 <td><button class="btn-danger-sm" data-action="remove" type="button">刪除</button></td>
 </tr>
 `;
 }).join("");

 updateSupplyAndMappingChecks();
}

function parseCodeList(str) {
 return String(str || "")
 .split(/[,，、\s]+/)
 .map(s => s.trim().toUpperCase())
 .filter(Boolean);
}

function updateSupplyAndMappingChecks() {
 const validTx = state.cleanedTx.filter(t => !t.excluded);
 const assignedCodes = new Set();
 const duplicateCodes = new Set();
 let sumSupply = 0;

 state.unitConfigs.forEach(u => {
 sumSupply += parseInt(u.supplyCount, 10) || 0;
 parseCodeList(u.codes).forEach(c => {
 if (assignedCodes.has(c)) duplicateCodes.add(c);
 assignedCodes.add(c);
 });
 });

 const unmappedTx = validTx.filter(t => !assignedCodes.has(t.unitCode));
 const alertEl = document.getElementById("unmappedAlert");
 const msgs = [];
 if (unmappedTx.length) {
 const missingCodes = [...new Set(unmappedTx.map(t => t.unitCode))].join("、");
 msgs.push(`有 ${unmappedTx.length} 筆有效交易尚未對應至任何戶型（戶別代號：${missingCodes}），請補填至對應列之「對應實登戶別」欄。`);
 }
 if (duplicateCodes.size) {
 msgs.push(`戶別代號「${[...duplicateCodes].join("、")}」重複指派給多個戶型列，將導致已售戶數重複計分，請修正！`);
 }
 if (msgs.length) {
 alertEl.innerHTML = `<strong>⚠️ 戶型歸戶稽核提醒：</strong><br>${msgs.join("<br>")}`;
 alertEl.classList.remove("hidden");
 } else {
 alertEl.classList.add("hidden");
 }

 const totalUnits = parseInt(state.projectMeta.projTotalUnits, 10) || 0;
 const checkBox = document.getElementById("unitSupplyCheck");
 if (totalUnits > 0) {
 if (sumSupply === totalUnits) {
 checkBox.innerHTML = `<span class="badge badge-ok">✓ 總戶數分母 ${totalUnits} 戶（已全數配置完畢）</span>`;
 } else if (sumSupply < totalUnits) {
 checkBox.innerHTML = `<span class="badge badge-caramel">總戶數分母以步驟 2 設定為準：${totalUnits} 戶（目前已配置 ${sumSupply} 戶，尚餘 ${totalUnits - sumSupply} 戶待補齊）</span>`;
 } else {
 checkBox.innerHTML = `<span class="badge badge-err">⚠️ 已配置戶型供給加總 (${sumSupply} 戶) 已超過步驟 2 總戶數分母 (${totalUnits} 戶)</span>`;
 }
 } else {
 checkBox.innerHTML = `<span class="badge badge-warn">尚未於步驟 2 填寫總戶數，目前暫以已配置戶型加總 ${sumSupply} 戶為分母</span>`;
 }
}

// =========================================================================
// 6. 核心統計運算與除錯稽核引擎
// =========================================================================

function syncMetaFromInputs() {
 const fields = [
 "projName", "reportDate", "projLocation", "projLandArea", "projPermit",
 "projStructure", "projFloors", "projPublicRatio", "projParkingType",
 "projTotalUnits", "projParkingCount", "projParkingRatio",
 "projSalesStartLabel", "projSalesPeriodDisplay", "projSalesStartDate",
 "salesMonthMode", "projCutoffDate", "projManualMonths"
 ];
 fields.forEach(id => {
 const el = document.getElementById(id);
 if (!el) return;
 state.projectMeta[id] = el.type === "number" ? (el.value === "" ? "" : parseFloat(el.value)) : el.value;
 });
}

function updateMonthInputState(calculatedMonths) {
 const mode = state.projectMeta.salesMonthMode;
 const mInput = document.getElementById("projManualMonths");
 if (!mInput) return;
 if (mode === "manual") {
 mInput.readOnly = false;
 } else {
 mInput.readOnly = true;
 mInput.value = calculatedMonths;
 }
}

function calculateSalesMonths(validTx) {
 const mode = state.projectMeta.salesMonthMode;
 const startDt = state.projectMeta.projSalesStartDate ? new Date(state.projectMeta.projSalesStartDate + "T00:00:00") : null;
 const cutoffDt = state.projectMeta.projCutoffDate ? new Date(state.projectMeta.projCutoffDate + "T00:00:00") : null;

 const validDates = validTx.map(t => t.txDate).filter(Boolean).sort((a, b) => a - b);
 const firstTxDt = validDates.length ? validDates[0] : null;
 const lastTxDt = validDates.length ? validDates[validDates.length - 1] : null;

 let months = parseFloat(state.projectMeta.projManualMonths) || 1;
 let days = null;
 let note = "手動指定實質銷售月數";

 if (mode === "fgr_last_tx" && startDt && lastTxDt) {
 days = Math.round((lastTxDt - startDt) / 86400000);
 months = Math.max(1, Number((days / 30.4375).toFixed(2)));
 note = `FGR 第12條標準（起售日 ${formatRocDateShort(startDt)} → 最後有效實登日 ${formatRocDateShort(lastTxDt)}，共 ${days} 天 ＝ ${months} 月）`;
 } else if (mode === "to_cutoff" && startDt && cutoffDt) {
 days = Math.round((cutoffDt - startDt) / 86400000);
 months = Math.max(1, Number((days / 30.4375).toFixed(2)));
 note = `統計基準日口徑（起售日 ${formatRocDateShort(startDt)} → 統計基準日 ${formatRocDateShort(cutoffDt)}，共 ${days} 天 ＝ ${months} 月）`;
 }

 updateMonthInputState(months);
 return { months, days, note, firstTxDt, lastTxDt, startDt, cutoffDt };
}

// 固定單一標準算法：建物明細表為主（缺表自動備援）＋ 算術平均
function calcAvgUnitPrice(txList) {
 if (!txList.length) return null;
 return txList.reduce((s, t) => s + t.pureUnitPriceBldg, 0) / txList.length;
}

// 備查用面積加權均價（僅供KPI副標與註記參考）
function calcWeightedUnitPriceRef(txList) {
 if (!txList.length) return null;
 const sumP = txList.reduce((s, t) => s + t.purePrice, 0);
 const sumA = txList.reduce((s, t) => s + t.pureAreaBldg, 0);
 return sumA > 0 ? sumP / sumA : null;
}

function buildAutoRemark(u, matched, supply) {
 if (u.remark && u.remark.trim()) return u.remark.trim();
 if (!matched.length) return "尚無交易揭露。";
 const byCodeCount = {};
 let parkCount = 0;
 matched.forEach(t => {
 byCodeCount[t.unitCode] = (byCodeCount[t.unitCode] || 0) + 1;
 if (t.parkArea > 0 || t.parkPrice > 0) parkCount += 1;
 });
 const detail = Object.entries(byCodeCount).map(([c, n]) => `${c}售${n}`).join("、");
 const parkDesc = parkCount === 0 ? "皆無車位" : `其中${parkCount}戶含車位已剝離`;
 const remain = Math.max(0, supply - matched.length);
 return `已售${matched.length}戶（${detail}，${parkDesc}），餘${remain}戶待售。`;
}

function computeAndRenderReport() {
 syncMetaFromInputs();

 const validTx = state.cleanedTx.filter(t => !t.excluded);
 const strictAreaCheck = document.getElementById("chkStrictAreaCheck").checked;
 const threshold = parseNumber(document.getElementById("cityThreshold").value) || 8000;
 const { months, note: monthNote, firstTxDt, lastTxDt, startDt } = calculateSalesMonths(validTx);

 const meta = state.projectMeta;
 const sumUnitSupply = state.unitConfigs.reduce((s, u) => s + (parseInt(u.supplyCount, 10) || 0), 0);
 const totalUnits = parseInt(meta.projTotalUnits, 10) || sumUnitSupply || 0;

 // 審計除錯訊息收集
 const audits = [];
 let hasHardError = false;

 if (state.cleanedTx.length > 0 && state.unitAudit && !state.unitAudit.isOptimalUnit) {
 audits.push(`【實登匯出單位建議】偵測到本次匯入檔案採用「${state.unitAudit.priceUnit} / ${state.unitAudit.areaUnit}」單位（系統已自動換算為萬元與坪）；下次至內政部實價登錄網站下載時，建議改選「元」與「M²」並點選「匯出列表+明細」，可避免坪數分項進位尾差。`);
 }

 if (validTx.length > 0) {
 const missingBldg = validTx.filter(t => !t.hasBldgDetail);
 if (missingBldg.length > 0) {
 audits.push(`【缺少建物明細表】有 ${missingBldg.length} 筆交易未關聯到「建物」明細工作表，已暫以「案件列表總面積 − 車位面積」備援計算；請確認匯入檔已勾選「列表 + 明細」。`);
 }
 }

 if (parseInt(meta.projTotalUnits, 10) > 0 && sumUnitSupply > totalUnits) {
 hasHardError = true;
 audits.push(`【戶型供給超額】步驟 3 各戶型供給加總 (${sumUnitSupply} 戶) 大於步驟 2 設定之總戶數分母 (${totalUnits} 戶)，請確認各戶型供給數量或修正步驟 2 總戶數。`);
 }

 if (strictAreaCheck) {
 const abnormalDiffTx = validTx.filter(t => t.hasBldgDetail && t.areaDiff > 0.015);
 const roundingDiffTx = validTx.filter(t => t.hasBldgDetail && t.areaDiff > 0 && t.areaDiff <= 0.015);
 if (abnormalDiffTx.length) {
 hasHardError = true;
 audits.push(`【面積異常誤差警示】有 ${abnormalDiffTx.length} 筆交易之建物明細表與案件列表面積差大於 0.01 坪（編號：${abnormalDiffTx.map(t => t.id).join("、")}），請複查車位與共有面積拆分。`);
 } else if (roundingDiffTx.length) {
 audits.push(`【建物明細主基準套用】偵測到 ${roundingDiffTx.length} 筆交易與案件列表存在 ±0.01 坪平方公尺換算尾差（編號：${roundingDiffTx.map(t => t.id).join("、")}），系統已依規範全面採「建物明細表」為主基準精算純建物面積與單價。`);
 }
 }

 // 新版高價住宅分流檢查（115.12.18 央行新制，依含車位整筆買賣總價）
 const luxuryCount = validTx.filter(t => t.totalPrice >= threshold).length;
 const rigidCount = validTx.length - luxuryCount;
 let segmentLabel = "—";
 if (validTx.length > 0) {
 if (luxuryCount > 0 && rigidCount > 0) {
 segmentLabel = `跨類別（剛需 ${rigidCount} / 豪宅 ${luxuryCount}）`;
 audits.push(`【新版二元分流提示】本案同時包含含車位總價低於與達 ${formatInt(threshold)} 萬之交易，依 115.12.18 央行高價住宅標準建議拆分為類別 A（剛需）與類別 B（豪宅）分別統計。`);
 } else {
 segmentLabel = luxuryCount > 0 ? "豪宅" : "剛需";
 }
 // 跨版本門檻落差稽核（115.9.18 舊制門檻比 115.12.18 新制低 1,000 萬）
 const oldThreshold = threshold - 1000;
 const gapTx = validTx.filter(t => t.totalPrice >= oldThreshold && t.totalPrice < threshold);
 if (gapTx.length > 0) {
 audits.push(`【新舊法規分流落差提示】偵測到 ${gapTx.length} 筆交易之含車位總價落於 ${formatInt(oldThreshold)} ～ ${formatInt(threshold - 1)} 萬區間（編號：${gapTx.map(t => t.id).join("、")}），屬 115.9.18 舊制豪宅、115.12.18 新制非高價住宅；跨案比較歷史報表時請統一門檻基準（且實務仍須留意銀行鑑價是否達 ${formatInt(threshold)} 萬）。`);
 }
 }

 // 逐戶型運算
 const unitRows = state.unitConfigs.map(u => {
 const codes = parseCodeList(u.codes);
 const matched = validTx.filter(t => codes.includes(t.unitCode));
 const sold = matched.length;
 const supply = parseInt(u.supplyCount, 10) || 0;

 if (supply > 0 && sold > supply) {
 hasHardError = true;
 audits.push(`【邏輯衝突】戶型「${u.name}」已售戶數 (${sold}) 大於供給總戶數 (${supply})，請確認供給數量或剔除重售/解約紀錄。`);
 }

 // 面積區間（優先依建物明細表純建物面積帶入）
 let areaText = u.areaOverride ? u.areaOverride.trim() : "";
 if (!areaText) {
 if (matched.length) {
 const areas = matched.map(t => t.pureAreaBldg);
 const minA = Math.min(...areas);
 const maxA = Math.max(...areas);
 areaText = Math.abs(maxA - minA) < 0.005
 ? `${formatDec(minA)} 坪`
 : `${formatDec(minA)} ～ ${formatDec(maxA)} 坪`;
 } else {
 areaText = "待確認";
 }
 }

 const avgUnit = calcAvgUnitPrice(matched);
 const prices = matched.map(t => t.purePrice);
 let priceRangeText = "—";
 if (prices.length) {
 const minP = Math.min(...prices);
 const maxP = Math.max(...prices);
 priceRangeText = Math.abs(maxP - minP) < 1
 ? `${formatInt(minP)} 萬`
 : `${formatInt(minP)} ～ ${formatInt(maxP)} 萬`;
 }

 const soldRate = supply > 0 ? sold / supply : 0;
 const monthlyUnits = sold > 0 && months > 0 ? sold / months : 0;
 const depletSpeed = sold > 0 && months > 0 ? soldRate / months : 0;
 const unitShare = totalUnits > 0 ? supply / totalUnits : 0;

 // 單月集中完銷極端值檢核
 let extremeNote = "";
 if (sold > 0 && supply > 0 && sold === supply) {
 const uniqYM = new Set(matched.map(t => t.txDate ? `${t.txDate.getFullYear()}-${t.txDate.getMonth()}` : ""));
 if (uniqYM.size === 1) {
 extremeNote = "（單月完銷極端值：已採全案銷售期口徑平滑校正）";
 }
 }

 let scoreDisplay = u.score !== "" && u.score !== null && u.score !== undefined ? String(u.score).trim() : "—";
 const sNum = parseFloat(u.score);
 const pNum = parseFloat(u.passScore);
 if (Number.isFinite(sNum) && Number.isFinite(pNum) && pNum > 0) {
 scoreDisplay = `${sNum} / ${pNum} (${((sNum / pNum) * 100).toFixed(1)}%)`;
 }

 return {
 name: u.name || "未命名戶型",
 floorRange: u.floorRange || "—",
 areaText,
 roomType: u.roomType || "—",
 avgUnit,
 avgUnitText: avgUnit !== null ? `${formatDec(avgUnit)} 萬` : "—",
 priceRangeText,
 scoreDisplay,
 sold,
 supply,
 qtyText: `${sold}/${supply}`,
 soldRate,
 soldRateText: `${(soldRate * 100).toFixed(2)}%`,
 monthlyUnits,
 monthlyUnitsText: `${formatDec(monthlyUnits, 2)} 戶/月`,
 salesMonthsText: sold > 0 ? String(months) : "—",
 depletSpeed,
 depletSpeedText: `${(depletSpeed * 100).toFixed(2)}% / 月`,
 unitShare,
 unitShareText: `${(unitShare * 100).toFixed(2)}%`,
 ratioText: `${supply}/${totalUnits}戶`,
 remark: buildAutoRemark(u, matched, supply) + extremeNote
 };
 });

 // 全案彙總
 const totalSold = validTx.length;
 const totalSoldRate = totalUnits > 0 ? totalSold / totalUnits : 0;
 const totalMonthlyUnits = months > 0 ? totalSold / months : 0;
 const totalDepletSpeed = months > 0 ? totalSoldRate / months : 0;
 const overallAvgUnit = calcAvgUnitPrice(validTx);
 const weightedAvgUnit = calcWeightedUnitPriceRef(validTx);

 const allPurePrices = validTx.map(t => t.purePrice);
 const overallPriceRange = allPurePrices.length
 ? `${formatInt(Math.min(...allPurePrices))} ～ ${formatInt(Math.max(...allPurePrices))} 萬`
 : "—";

 const allPureAreas = validTx.map(t => t.pureAreaBldg);
 const overallAreaRange = allPureAreas.length
 ? `${formatDec(Math.min(...allPureAreas))} ～ ${formatDec(Math.max(...allPureAreas))} 坪`
 : "—";

 // 比較表 17 欄（完全比照 20261214 新濠信義建案分析表_區域建案比較表）
 const compareRows = [
 ["地段環境", meta.projLocation || "—"],
 ["基地規模", meta.projLandArea || "—"],
 ["建造執照", meta.projPermit || "—"],
 ["結構", meta.projStructure || "—"],
 ["樓層規劃", meta.projFloors || "—"],
 ["公設比", meta.projPublicRatio || "—"],
 ["車位型式", meta.projParkingType || "—"],
 ["車戶比", meta.projParkingRatio || "—"],
 ["銷售起點", meta.projSalesStartLabel || (startDt ? formatRocDateShort(startDt) : "—")],
 ["銷售期", meta.projSalesPeriodDisplay || "—"],
 ["總戶數", totalUnits > 0 ? `${totalUnits} 戶` : "—"],
 ["已售戶數", totalSold],
 ["全案去化率", totalUnits > 0 ? `${(totalSoldRate * 100).toFixed(2)}%` : "—"],
 ["全案去化速度", totalSold > 0 ? Number(totalMonthlyUnits.toFixed(5)) : 0],
 ["每坪單價", overallAvgUnit !== null ? `${formatDec(overallAvgUnit)} 萬` : "—"],
 ["總價帶", overallPriceRange],
 ["豪宅/剛需", segmentLabel]
 ];

 state.lastComputed = {
 projName: meta.projName || "未命名建案",
 reportDateCompact: (meta.reportDate || new Date().toISOString().slice(0, 10)).replace(/-/g, ""),
 compareRows,
 unitRows,
 totals: {
 totalUnits,
 totalSold,
 totalSoldRate,
 totalMonthlyUnits,
 totalDepletSpeed,
 months,
 monthNote,
 overallAvgUnit,
 weightedAvgUnit,
 overallPriceRange,
 overallAreaRange,
 segmentLabel,
 firstTxDt,
 lastTxDt
 }
 };

 renderAuditBanner(audits, hasHardError);
 renderReportTables();
}

function renderAuditBanner(audits, hasHardError) {
 const banner = document.getElementById("auditBanner");
 if (!audits.length) {
 banner.classList.add("hidden");
 banner.innerHTML = "";
 return;
 }
 banner.classList.remove("hidden");
 banner.classList.toggle("has-error", hasHardError);
 banner.innerHTML = `
 <strong>${hasHardError ? "⚠️ 研究除錯引擎偵測到邏輯衝突" : "ℹ️ 研究口徑與資料品質稽核"}</strong>
 <ul>${audits.map(a => `<li>${escapeHtml(a)}</li>`).join("")}</ul>
 `;
}

function renderReportTables() {
 const c = state.lastComputed;
 if (!c) return;

 document.getElementById("outputReportTitle").textContent = `${c.reportDateCompact} ${c.projName}建案分析表`;
 document.getElementById("compareProjectHeader").textContent = c.projName;

 const t = c.totals;
 document.getElementById("summaryKpiGrid").innerHTML = `
 <div class="kpi-card">
 <div class="kpi-label">已售 / 總戶數</div>
 <div class="kpi-value">${t.totalSold} / ${t.totalUnits} 戶</div>
 <div class="kpi-sub">剩餘 ${Math.max(0, t.totalUnits - t.totalSold)} 戶待售</div>
 </div>
 <div class="kpi-card">
 <div class="kpi-label">全案去化率</div>
 <div class="kpi-value">${(t.totalSoldRate * 100).toFixed(2)}%</div>
 <div class="kpi-sub">純住宅供給母體</div>
 </div>
 <div class="kpi-card">
 <div class="kpi-label">實質月銷速</div>
 <div class="kpi-value">${t.totalMonthlyUnits.toFixed(2)} 戶/月</div>
 <div class="kpi-sub">去化速度 ${(t.totalDepletSpeed * 100).toFixed(2)}% / 月</div>
 </div>
 <div class="kpi-card">
 <div class="kpi-label">純房屋均價（建物明細＋算術平均）</div>
 <div class="kpi-value">${t.overallAvgUnit !== null ? t.overallAvgUnit.toFixed(2) : "—"} 萬/坪</div>
 <div class="kpi-sub">加權均價 ${t.weightedAvgUnit !== null ? t.weightedAvgUnit.toFixed(2) : "—"} 萬/坪</div>
 </div>
 <div class="kpi-card">
 <div class="kpi-label">純總價區間（扣車位）</div>
 <div class="kpi-value" style="font-size:15px;padding-top:4px;">${escapeHtml(t.overallPriceRange)}</div>
 <div class="kpi-sub">新版分流：${escapeHtml(t.segmentLabel)}</div>
 </div>
 <div class="kpi-card">
 <div class="kpi-label">實質銷售月數 (M)</div>
 <div class="kpi-value">${t.months} 個月</div>
 <div class="kpi-sub">末筆有效實登 ${formatRocDateShort(t.lastTxDt)}</div>
 </div>
 `;

 // 表 1：區域建案比較表
 const cmpBody = document.querySelector("#outputCompareTable tbody");
 cmpBody.innerHTML = c.compareRows.map(([k, v]) => `
 <tr>
 <td>${escapeHtml(k)}</td>
 <td>${escapeHtml(String(v))}</td>
 </tr>
 `).join("");

 // 表 2：建案房型分析（15 欄 + 全案總計列）
 const unitBody = document.querySelector("#outputUnitTable tbody");
 const rowsHtml = c.unitRows.map(r => `
 <tr>
 <td><strong>${escapeHtml(r.name)}</strong></td>
 <td>${escapeHtml(r.floorRange)}</td>
 <td>${escapeHtml(r.areaText)}</td>
 <td>${escapeHtml(r.roomType)}</td>
 <td class="num">${escapeHtml(r.avgUnitText)}</td>
 <td>${escapeHtml(r.priceRangeText)}</td>
 <td class="num">${escapeHtml(r.scoreDisplay)}</td>
 <td class="num">${escapeHtml(r.qtyText)}</td>
 <td class="num">${escapeHtml(r.soldRateText)}</td>
 <td class="num nowrap-cell">${escapeHtml(r.monthlyUnitsText)}</td>
 <td class="num">${escapeHtml(r.salesMonthsText)}</td>
 <td class="num">${escapeHtml(r.depletSpeedText)}</td>
 <td class="num">${escapeHtml(r.unitShareText)}</td>
 <td class="num">${escapeHtml(r.ratioText)}</td>
 <td class="remark-col">${escapeHtml(r.remark)}</td>
 </tr>
 `).join("");

 const sumSupplyUnits = c.unitRows.reduce((s, r) => s + (parseInt(r.supply, 10) || 0), 0);
 const supplySharePct = t.totalUnits > 0 ? ((sumSupplyUnits / t.totalUnits) * 100).toFixed(2) + "%" : "—";
 const supplyRatioDisplay = t.totalUnits > 0 ? `${sumSupplyUnits}/${t.totalUnits}戶` : `${sumSupplyUnits}/—`;
 const unassignedUnits = t.totalUnits > 0 ? t.totalUnits - sumSupplyUnits : 0;
 const unassignedNote = unassignedUnits > 0
 ? `（已知配置${sumSupplyUnits}戶，尚有${unassignedUnits}戶未配置戶型，請比對圖面）`
 : (unassignedUnits < 0 ? `（注意：已配置${sumSupplyUnits}戶超過總戶數${t.totalUnits}戶，請複查）` : "");

 const totalRowHtml = `
 <tr class="total-row">
 <td>全案總計</td>
 <td>—</td>
 <td>${escapeHtml(t.overallAreaRange)}</td>
 <td>—</td>
 <td class="num">${t.overallAvgUnit !== null ? formatDec(t.overallAvgUnit) + " 萬" : "—"}</td>
 <td>${escapeHtml(t.overallPriceRange)}</td>
 <td class="num">—</td>
 <td class="num">${t.totalSold}/${t.totalUnits}</td>
 <td class="num">${(t.totalSoldRate * 100).toFixed(2)}%</td>
 <td class="num nowrap-cell">${formatDec(t.totalMonthlyUnits, 2)} 戶/月</td>
 <td class="num">${t.months}</td>
 <td class="num">${(t.totalDepletSpeed * 100).toFixed(2)}% / 月</td>
 <td class="num">${supplySharePct}</td>
 <td class="num">${supplyRatioDisplay}</td>
 <td class="remark-col">${t.totalUnits}戶純住宅${unassignedNote}。累計有效已售${t.totalSold}戶、餘${Math.max(0, t.totalUnits - t.totalSold)}戶；面積加權純單價 ${t.weightedAvgUnit !== null ? t.weightedAvgUnit.toFixed(2) : "—"} 萬/坪。</td>
 </tr>
 `;
 unitBody.innerHTML = rowsHtml + totalRowHtml;

 document.getElementById("reportFootnote").textContent =
 `口徑註記：${t.monthNote}｜高價住宅分流依 115.12.18 央行新制（台央業字第1150044612號，北市≥8,000／新北≥7,000／他縣市≥5,000萬，含車位總價判定）｜單價與面積固定採「建物明細表為主（缺表自動備援）＋ 算術平均」單一標準算法（原始匯入單位：${state.unitAudit.priceUnit} / ${state.unitAudit.areaUnit}）｜有效實登交易期間：${formatRocDateShort(t.firstTxDt)} ～ ${formatRocDateShort(t.lastTxDt)}｜比較表「全案去化速度」對應實質月銷速（戶/月），全案百分比去化速度為 ${(t.totalDepletSpeed * 100).toFixed(2)}% / 月。`;

 // 表 3：稽核附表（19 欄標準格式 + 合計／平均列）
 const auditBody = document.querySelector("#outputAuditTable tbody");
 const auditStats = buildAuditTableData();
 const rowsHtmlAudit = auditStats.rows.map(r => `
 <tr class="${r.tx.excluded ? "row-excluded" : ""}" data-tx-id="${escapeHtml(r.tx.id)}">
 <td>${escapeHtml(r.tx.id)}</td>
 <td><strong>${escapeHtml(r.unitCodeDisplay)}</strong></td>
 <td>${escapeHtml(r.tx.dongHao)}</td>
 <td>${escapeHtml(r.tx.txDateStr)}</td>
 <td class="num">${formatDec(r.tx.totalArea)}</td>
 <td class="num">${formatInt(r.tx.totalPrice)}</td>
 <td class="num"><strong>${formatDec(r.regUnitPrice)}</strong></td>
 <td class="num"><input type="number" min="0" step="0.01" class="input-terrace" data-role="terrace-input" value="${r.tx.terraceArea > 0 ? r.tx.terraceArea.toFixed(2) : ""}" placeholder="0.00" title="可直接輸入約定專用露臺面積（坪），即時重算含露臺平均單價" /></td>
 <td class="num">${r.tx.terraceUnitPrice !== null ? formatDec(r.tx.terraceUnitPrice) : "—"}</td>
 <td class="num">${r.tx.parkCount}</td>
 <td class="num">${r.tx.parkPrice > 0 ? formatInt(r.tx.parkPrice) : "0"}</td>
 <td class="num">${formatDec(r.tx.parkArea)}</td>
 <td class="num"><strong>${formatDec(r.tx.pureAreaBldg)}</strong></td>
 <td class="num">${r.tx.mainArea !== null ? formatDec(r.tx.mainArea) : "—"}</td>
 <td class="num">${r.tx.balconyArea !== null ? formatDec(r.tx.balconyArea) : "—"}</td>
 <td class="num">${r.tx.hasBldgDetail ? formatDec(r.tx.purePubArea) : "—"}</td>
 <td class="num"><strong>${formatInt(r.tx.purePrice)}</strong></td>
 <td class="num">${r.tx.mainRatio > 0 ? r.tx.mainRatio.toFixed(2) + "%" : "—"}</td>
 <td class="remark-col">${escapeHtml(r.noteText)}</td>
 </tr>
 `).join("");

 const s = auditStats.summary;
 const summaryRowAudit = auditStats.rows.length > 0 ? `
 <tr class="total-row">
 <td>合計 / 平均</td>
 <td>—</td>
 <td>有效 ${s.validCount} 戶</td>
 <td>${escapeHtml(s.dateRangeText)}</td>
 <td class="num">${formatDec(s.sumTotalArea)}</td>
 <td class="num">${formatInt(s.sumTotalPrice)}</td>
 <td class="num">${s.avgRegUnitPrice !== null ? formatDec(s.avgRegUnitPrice) : "—"}</td>
 <td class="num">${formatDec(s.sumTerraceArea)}</td>
 <td class="num">${s.avgTerraceUnitPrice !== null ? formatDec(s.avgTerraceUnitPrice) : "—"}</td>
 <td class="num">${s.sumParkCount}</td>
 <td class="num">${formatInt(s.sumParkPrice)}</td>
 <td class="num">${formatDec(s.sumParkArea)}</td>
 <td class="num">${formatDec(s.sumPureAreaBldg)}</td>
 <td class="num">${s.hasMainArea ? formatDec(s.sumMainArea) : "—"}</td>
 <td class="num">${s.hasBalconyArea ? formatDec(s.sumBalconyArea) : "—"}</td>
 <td class="num">${s.hasPubArea ? formatDec(s.sumPubArea) : "—"}</td>
 <td class="num">${formatInt(s.sumPurePrice)}</td>
 <td class="num">${s.weightedMainRatio !== null ? s.weightedMainRatio.toFixed(2) + "%" : "—"}</td>
 <td class="remark-col">${escapeHtml(s.summaryNote)}</td>
 </tr>
 ` : `<tr><td colspan="19" class="empty-cell">尚無實價登錄清洗資料。</td></tr>`;

 auditBody.innerHTML = rowsHtmlAudit + summaryRowAudit;

 const auditFoot = document.getElementById("auditFootnote");
 if (auditFoot) {
 auditFoot.textContent = auditStats.rows.length > 0
 ? `計算口徑：「合計 / 平均」列僅統計有效住宅交易（已排除解約／非住宅／非目標建案共 ${s.excludedCount} 筆）；面積與總價採加總（合計），實登單價採算術平均（${s.avgRegUnitPrice !== null ? formatDec(s.avgRegUnitPrice) : "—"} 萬/坪；面積加權純單價 ${s.weightedPureUnitPrice !== null ? formatDec(s.weightedPureUnitPrice) : "—"} 萬/坪），含露臺平均單價僅對露臺面積 > 0 交易平均（共 ${s.terraceTxCount} 筆），主建物佔比合計列採面積加權（主建物合計 ÷ 扣車建物面積合計${s.avgMainRatio !== null ? `；算術平均 ${s.avgMainRatio.toFixed(2)}%` : ""}）。主建物／陽台若原始檔未拆分，依方法論由「建物面積(扣車) × 主建物佔比(%)」及「專有面積(-1) − 主建物」推算。`
 : "";
 }
}

function buildAuditTableData() {
 const codeToGroup = {};
 state.unitConfigs.forEach(u => parseCodeList(u.codes).forEach(cd => { codeToGroup[cd] = u.name; }));

 const rows = state.cleanedTx.map(tx => {
 const regUnitPrice = tx.rawUnitPricePing > 0 ? tx.rawUnitPricePing : tx.pureUnitPriceBldg;
 const noteParts = [];
 if (tx.excluded) noteParts.push(`【已剔除：${tx.excludeReason}】`);
 if (!tx.excluded && !codeToGroup[tx.unitCode]) noteParts.push("【未歸戶】");
 if (tx.segment && tx.segment.includes("豪宅")) noteParts.push(`【高價住宅：${tx.segment}】`);
 if (tx.hasBldgDetail && tx.areaDiff > 0.015) noteParts.push(`【列表面積差 ${formatDec(tx.areaDiff)} 坪】`);
 if (tx.parkCount >= 2) noteParts.push(`【多車位 ${tx.parkCount} 個】`);
 if (tx.parkFloors) noteParts.push(`車位層：${tx.parkFloors}`);
 if (tx.terraceArea > 0 && !String(tx.remark || "").includes("露")) noteParts.push(`【露臺 ${formatDec(tx.terraceArea)} 坪】`);
 if (tx.remark) noteParts.push(tx.remark);
 const noteText = noteParts.length ? noteParts.join("；") : "—";

 return {
 tx,
 unitCodeDisplay: tx.unitCode || "—",
 regUnitPrice,
 noteText
 };
 });

 const validRows = rows.filter(r => !r.tx.excluded);
 const excludedCount = rows.length - validRows.length;
 const validDates = validRows.map(r => r.tx.txDate).filter(Boolean).sort((a, b) => a - b);
 const dateRangeText = validDates.length
 ? `${formatRocDateShort(validDates[0])} ～ ${formatRocDateShort(validDates[validDates.length - 1])}`
 : "—";

 const sumTotalArea = validRows.reduce((acc, r) => acc + r.tx.totalArea, 0);
 const sumTotalPrice = validRows.reduce((acc, r) => acc + r.tx.totalPrice, 0);
 const avgRegUnitPrice = validRows.length
 ? validRows.reduce((acc, r) => acc + r.regUnitPrice, 0) / validRows.length
 : null;

 const sumTerraceArea = validRows.reduce((acc, r) => acc + r.tx.terraceArea, 0);
 const terraceRows = validRows.filter(r => r.tx.terraceArea > 0 && r.tx.terraceUnitPrice !== null);
 const avgTerraceUnitPrice = terraceRows.length
 ? terraceRows.reduce((acc, r) => acc + r.tx.terraceUnitPrice, 0) / terraceRows.length
 : null;

 const sumParkCount = validRows.reduce((acc, r) => acc + r.tx.parkCount, 0);
 const sumParkPrice = validRows.reduce((acc, r) => acc + r.tx.parkPrice, 0);
 const sumParkArea = validRows.reduce((acc, r) => acc + r.tx.parkArea, 0);
 const sumPureAreaBldg = validRows.reduce((acc, r) => acc + r.tx.pureAreaBldg, 0);

 const mainRows = validRows.filter(r => r.tx.mainArea !== null);
 const hasMainArea = mainRows.length > 0;
 const sumMainArea = mainRows.reduce((acc, r) => acc + r.tx.mainArea, 0);
 const mainBldgDenom = mainRows.reduce((acc, r) => acc + r.tx.pureAreaBldg, 0);

 const balconyRows = validRows.filter(r => r.tx.balconyArea !== null);
 const hasBalconyArea = balconyRows.length > 0;
 const sumBalconyArea = balconyRows.reduce((acc, r) => acc + r.tx.balconyArea, 0);

 const pubRows = validRows.filter(r => r.tx.hasBldgDetail);
 const hasPubArea = pubRows.length > 0;
 const sumPubArea = pubRows.reduce((acc, r) => acc + r.tx.purePubArea, 0);

 const sumPurePrice = validRows.reduce((acc, r) => acc + r.tx.purePrice, 0);
 const weightedPureUnitPrice = sumPureAreaBldg > 0 ? sumPurePrice / sumPureAreaBldg : null;

 const ratioRows = validRows.filter(r => r.tx.mainRatio > 0);
 const avgMainRatio = ratioRows.length
 ? ratioRows.reduce((acc, r) => acc + r.tx.mainRatio, 0) / ratioRows.length
 : null;
 const weightedMainRatio = (hasMainArea && mainBldgDenom > 0)
 ? (sumMainArea / mainBldgDenom) * 100
 : null;

 const summaryNote = `僅計有效 ${validRows.length} 筆（排除 ${excludedCount} 筆）；單價採算術平均（加權純單價 ${weightedPureUnitPrice !== null ? formatDec(weightedPureUnitPrice) : "—"} 萬/坪）` +
 (terraceRows.length ? `；含露臺 ${terraceRows.length} 筆` : "") +
 (avgMainRatio !== null ? `；主建物佔比算術均 ${avgMainRatio.toFixed(2)}%` : "") + "。";

 return {
 rows,
 summary: {
 validCount: validRows.length,
 excludedCount,
 dateRangeText,
 sumTotalArea,
 sumTotalPrice,
 avgRegUnitPrice,
 sumTerraceArea,
 terraceTxCount: terraceRows.length,
 avgTerraceUnitPrice,
 sumParkCount,
 sumParkPrice,
 sumParkArea,
 sumPureAreaBldg,
 hasMainArea,
 sumMainArea,
 hasBalconyArea,
 sumBalconyArea,
 hasPubArea,
 sumPubArea,
 sumPurePrice,
 weightedPureUnitPrice,
 avgMainRatio,
 weightedMainRatio,
 summaryNote
 }
 };
}

// =========================================================================
// 7. 匯出 Excel (.xlsx)、CSV 與專案 JSON
// =========================================================================

function buildUnitExportRows(c) {
 const includeTotal = document.getElementById("chkExportTotalRow")?.checked;
 const rows = c.unitRows.map(r => [
 r.name, r.floorRange, r.areaText, r.roomType, r.avgUnitText,
 r.priceRangeText, r.scoreDisplay, r.qtyText, r.soldRateText,
 r.monthlyUnitsText,
 r.sold > 0 ? c.totals.months : "—",
 r.depletSpeedText, r.unitShareText, r.ratioText, r.remark
 ]);
 if (includeTotal) {
 const t = c.totals;
 const sumSupply = c.unitRows.reduce((s, r) => s + (parseInt(r.supply, 10) || 0), 0);
 const supplyShareText = t.totalUnits > 0 ? `${((sumSupply / t.totalUnits) * 100).toFixed(2)}%` : "—";
 const supplyRatioText = t.totalUnits > 0 ? `${sumSupply}/${t.totalUnits}戶` : `${sumSupply}/—`;
 const unassigned = t.totalUnits > 0 ? t.totalUnits - sumSupply : 0;
 const unassignedNote = unassigned > 0
 ? `（已知配置${sumSupply}戶，尚有${unassigned}戶未配置戶型，請比對圖面）`
 : (unassigned < 0 ? `（注意：已配置${sumSupply}戶超過總戶數${t.totalUnits}戶，請複查）` : "");
 rows.push([
 "全案總計", "—", t.overallAreaRange, "—",
 t.overallAvgUnit !== null ? `${formatDec(t.overallAvgUnit)} 萬` : "—",
 t.overallPriceRange, "—", `${t.totalSold}/${t.totalUnits}`,
 `${(t.totalSoldRate * 100).toFixed(2)}%`, `${formatDec(t.totalMonthlyUnits, 2)} 戶/月`,
 t.months, `${(t.totalDepletSpeed * 100).toFixed(2)}% / 月`, supplyShareText,
 supplyRatioText,
 `${t.totalUnits}戶純住宅${unassignedNote}。累計已售${t.totalSold}戶、餘${Math.max(0, t.totalUnits - t.totalSold)}戶；加權純均價${t.weightedAvgUnit !== null ? formatDec(t.weightedAvgUnit) : "—"}萬/坪。`
 ]);
 }
 return rows;
}

const UNIT_EXPORT_HEADERS = [
 "戶型", "樓層分佈", "建物面積\n(扣除車位)", "房型", "成交單價\n(萬/坪)",
 "總價區間", "房型分數", "房型數量\n(已售/戶數)", "去化率", "實質月銷速\n(戶/月)",
 "銷售月數", "去化速度\n(全案銷售期)", "房型占比\n(占總住宅比率)", "戶數/總戶數",
 "備註（個別戶別銷售狀態）"
];

// Excel 樣式與 16:9 自動換行／列高計算工具（對齊 2026-FGR-PUAS 咖啡棕米色票）
const EXCEL_THEME = {
 fontName: "微軟正黑體",
 espresso: "FF4B2E2B",
 caramel: "FFC08552",
 chestnut: "FF8C5A3C",
 cream: "FFFFF8F0",
 creamSoft: "FFFAF1E6",
 totalBg: "FFEFE0CE",
 warnBg: "FFFDF3E2",
 exclBg: "FFF6ECEA",
 exclText: "FF8C6B67",
 border: "FFE5D3BF",
 borderStrong: "FFC9AE94",
 white: "FFFFFFFF"
};

function estimateExcelDisplayWidth(text) {
 let w = 0;
 for (const ch of String(text ?? "")) {
 w += ch.charCodeAt(0) > 127 ? 2.05 : 1.05;
 }
 return w;
}

function calcExcelRowHeight(rowValues, colWidths, fontSize = 9, minH = 22, lineH = 13.5, pad = 8) {
 let maxLines = 1;
 const scale = fontSize / 9;
 colWidths.forEach((cw, idx) => {
 const raw = rowValues[idx];
 if (raw === null || raw === undefined || raw === "") return;
 const str = String(raw);
 const usable = Math.max(3.5, (cw - 1.2) / scale);
 let lines = 0;
 str.split("\n").forEach(part => {
 lines += Math.max(1, Math.ceil(estimateExcelDisplayWidth(part) / usable));
 });
 if (lines > maxLines) maxLines = lines;
 });
 return Math.ceil(Math.max(minH, maxLines * lineH * scale + pad));
}

function applyExcelPrintSetup(ws, landscape = true, fitHeight = 1) {
 ws.pageSetup = {
 orientation: landscape ? "landscape" : "portrait",
 paperSize: 9,
 fitToPage: true,
 fitToWidth: 1,
 fitToHeight: fitHeight,
 margins: { left: 0.25, right: 0.25, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 }
 };
 ws.pageSetup.printTitlesRow = "1:1";
 if (ws.views && ws.views.length) {
 ws.views[0].showGridLines = true;
 }
}

function buildAuditExportPayload() {
 const auditHeaders = [
 "編號", "戶型\n代碼", "戶別\n棟號", "交易\n日期", "總登記\n面積(坪)",
 "總價\n(含車,萬元)", "實登單價\n(萬/坪)", "露臺\n面積(坪)", "含露臺平均\n單價(萬/坪)",
 "車位\n數", "車位總價\n(萬元)", "車位\n面積(坪)", "建物面積\n(扣車,坪)",
 "主建物\n(坪)", "陽台\n(坪)", "共有部分\n(坪)", "純房屋總價\n(萬元)",
 "主建物\n佔比", "備註與特殊格局說明"
 ];
 const auditStats = buildAuditTableData();
 const ws3Rows = auditStats.rows.map(r => {
 const t = r.tx;
 return [
 t.id,
 r.unitCodeDisplay,
 t.dongHao,
 t.txDateStr,
 Number(t.totalArea.toFixed(2)),
 Math.round(t.totalPrice),
 Number(r.regUnitPrice.toFixed(2)),
 Number(t.terraceArea.toFixed(2)),
 t.terraceUnitPrice !== null ? Number(t.terraceUnitPrice.toFixed(2)) : "",
 t.parkCount,
 Math.round(t.parkPrice),
 Number(t.parkArea.toFixed(2)),
 Number(t.pureAreaBldg.toFixed(2)),
 t.mainArea !== null ? Number(t.mainArea.toFixed(2)) : "",
 t.balconyArea !== null ? Number(t.balconyArea.toFixed(2)) : "",
 t.hasBldgDetail ? Number(t.purePubArea.toFixed(2)) : "",
 Math.round(t.purePrice),
 t.mainRatio > 0 ? Number((t.mainRatio / 100).toFixed(4)) : "",
 r.noteText
 ];
 });
 if (auditStats.rows.length > 0) {
 const s = auditStats.summary;
 ws3Rows.push([
 "合計 /\n平均",
 "—",
 `有效 ${s.validCount} 戶`,
 String(s.dateRangeText || "").replace(" ～ ", "\n～ "),
 Number(s.sumTotalArea.toFixed(2)),
 Math.round(s.sumTotalPrice),
 s.avgRegUnitPrice !== null ? Number(s.avgRegUnitPrice.toFixed(2)) : "",
 Number(s.sumTerraceArea.toFixed(2)),
 s.avgTerraceUnitPrice !== null ? Number(s.avgTerraceUnitPrice.toFixed(2)) : "",
 s.sumParkCount,
 Math.round(s.sumParkPrice),
 Number(s.sumParkArea.toFixed(2)),
 Number(s.sumPureAreaBldg.toFixed(2)),
 s.hasMainArea ? Number(s.sumMainArea.toFixed(2)) : "",
 s.hasBalconyArea ? Number(s.sumBalconyArea.toFixed(2)) : "",
 s.hasPubArea ? Number(s.sumPubArea.toFixed(2)) : "",
 Math.round(s.sumPurePrice),
 s.weightedMainRatio !== null ? Number((s.weightedMainRatio / 100).toFixed(4)) : "",
 s.summaryNote
 ]);
 }
 return { auditHeaders, auditStats, ws3Rows };
}

function exportExcelReportFallbackXlsx(c) {
 const wb = XLSX.utils.book_new();
 const ws1 = XLSX.utils.aoa_to_sheet([["評估項目", c.projName], ...c.compareRows]);
 ws1["!cols"] = [{ wch: 20 }, { wch: 42 }];
 XLSX.utils.book_append_sheet(wb, ws1, "區域建案比較表");

 const ws2Rows = buildUnitExportRows(c);
 const ws2 = XLSX.utils.aoa_to_sheet([UNIT_EXPORT_HEADERS, ...ws2Rows]);
 ws2["!cols"] = [12, 9, 12, 11, 10, 12, 8, 10, 9, 11, 8, 11, 11, 10, 29].map(wch => ({ wch }));
 XLSX.utils.book_append_sheet(wb, ws2, "建案房型分析");

 const { auditHeaders, ws3Rows } = buildAuditExportPayload();
 const ws3 = XLSX.utils.aoa_to_sheet([auditHeaders.map(h => h.replace(/\n/g, "")), ...ws3Rows]);
 ws3["!cols"] = [6, 8, 10, 11, 9, 10, 9, 8, 10, 6, 9, 8, 10, 8, 7, 8, 10, 8, 25].map(wch => ({ wch }));
 XLSX.utils.book_append_sheet(wb, ws3, "實登清洗明細");

 XLSX.writeFile(wb, `${c.reportDateCompact} ${c.projName}建案分析表.xlsx`);
}

async function exportExcelReport() {
 const c = state.lastComputed;
 if (!c) return;

 // 若離線或 CDN 未載入 ExcelJS，自動退回 SheetJS 匯出以免按鈕失效
 if (typeof ExcelJS === "undefined") {
 exportExcelReportFallbackXlsx(c);
 return;
 }

 const T = EXCEL_THEME;
 const thinBorder = { style: "thin", color: { argb: T.border } };
 const strongBorder = { style: "thin", color: { argb: T.borderStrong } };
 const caramelMed = { style: "medium", color: { argb: T.caramel } };
 const chestnutMed = { style: "medium", color: { argb: T.chestnut } };

 const headerBorder = { left: thinBorder, right: thinBorder, top: strongBorder, bottom: caramelMed };
 const bodyBorder = { left: thinBorder, right: thinBorder, top: thinBorder, bottom: thinBorder };
 const labelBorder = { left: thinBorder, right: strongBorder, top: thinBorder, bottom: thinBorder };
 const totalBorder = { left: thinBorder, right: thinBorder, top: chestnutMed, bottom: chestnutMed };

 const makeFill = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
 const makeFont = (size, bold, color, strike = false) => ({
 name: T.fontName, size, bold, color: { argb: color }, strike
 });

 const wb = new ExcelJS.Workbook();
 wb.creator = "2026-FGR-PUAS";
 wb.created = new Date();

 // ---------------- Sheet 1: 區域建案比較表 (2 欄，總寬 62) ----------------
 const w1 = [20, 42];
 const ws1 = wb.addWorksheet("區域建案比較表", {
 views: [{ state: "frozen", ySplit: 1, showGridLines: true }]
 });
 ws1.columns = w1.map(width => ({ width }));

 const s1Header = ["評估項目", c.projName];
 const s1BoldItems = new Set(["總戶數", "已售戶數", "全案去化率", "全案去化速度", "每坪單價", "總價帶", "豪宅/剛需"]);
 const ws1Data = [s1Header, ...c.compareRows];

 ws1Data.forEach((vals, rIdx) => {
 const row = ws1.addRow(vals);
 const isHeader = rIdx === 0;
 vals.forEach((v, cIdx) => {
 const cell = row.getCell(cIdx + 1);
 cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
 if (isHeader) {
 cell.fill = makeFill(T.espresso);
 cell.font = makeFont(10, true, T.cream);
 cell.border = headerBorder;
 } else if (cIdx === 0) {
 cell.fill = makeFill(T.creamSoft);
 cell.font = makeFont(9.5, true, T.chestnut);
 cell.border = labelBorder;
 } else {
 cell.fill = makeFill(rIdx % 2 === 0 ? T.cream : T.white);
 cell.font = makeFont(9, s1BoldItems.has(vals[0]), T.espresso);
 cell.border = bodyBorder;
 if (vals[0] === "已售戶數" && typeof v === "number") cell.numFmt = "#,##0";
 else if (vals[0] === "全案去化速度" && typeof v === "number") cell.numFmt = "0.00000";
 }
 });
 row.height = calcExcelRowHeight(vals, w1, isHeader ? 10 : 9.5, isHeader ? 26 : 23, 15, 8);
 });
 applyExcelPrintSetup(ws1, false, 1);

 // ---------------- Sheet 2: 建案房型分析 (15 欄整數欄寬，總寬 173，適配 125% 16:9 筆電) ----------------
 const w2 = [12, 9, 12, 11, 10, 12, 8, 10, 9, 11, 8, 11, 11, 10, 29];
 const ws2 = wb.addWorksheet("建案房型分析", {
 views: [{ state: "frozen", ySplit: 1, showGridLines: true }]
 });
 ws2.columns = w2.map(width => ({ width }));

 const ws2BodyRows = buildUnitExportRows(c);
 const ws2All = [UNIT_EXPORT_HEADERS, ...ws2BodyRows];
 const s2SumSupply = c.unitRows.reduce((s, r) => s + (parseInt(r.supply, 10) || 0), 0);
 const s2SupplyMismatch = c.totals.totalUnits > 0 && s2SumSupply !== c.totals.totalUnits;

 ws2All.forEach((vals, rIdx) => {
 const row = ws2.addRow(vals);
 const isHeader = rIdx === 0;
 const isTotal = !isHeader && String(vals[0] || "").trim() === "全案總計";

 vals.forEach((v, cIdx) => {
 const cell = row.getCell(cIdx + 1);
 if (isHeader) {
 cell.fill = makeFill(T.espresso);
 cell.font = makeFont(9, true, T.cream);
 cell.border = headerBorder;
 cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
 } else if (isTotal) {
 const warnCell = s2SupplyMismatch && (cIdx === 12 || cIdx === 13);
 cell.fill = makeFill(warnCell ? T.warnBg : T.totalBg);
 cell.font = makeFont(9, true, warnCell ? T.chestnut : T.espresso);
 cell.border = totalBorder;
 cell.alignment = {
 horizontal: cIdx === 14 ? "left" : "center",
 vertical: "middle",
 wrapText: true
 };
 if (cIdx === 10 && typeof v === "number") cell.numFmt = "0.00";
 } else {
 cell.fill = makeFill(rIdx % 2 === 0 ? T.cream : T.white);
 cell.font = makeFont(9, cIdx === 0, T.espresso);
 cell.border = bodyBorder;
 cell.alignment = {
 horizontal: cIdx === 14 ? "left" : "center",
 vertical: "middle",
 wrapText: true
 };
 if (cIdx === 10 && typeof v === "number") cell.numFmt = "0.00";
 }
 });
 row.height = calcExcelRowHeight(vals, w2, 9, isHeader ? 52 : (isTotal ? 52 : 38), 14, 10);
 });
 ws2.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws2All.length, column: 15 } };
 applyExcelPrintSetup(ws2, true, 1);

 // ---------------- Sheet 3: 實登清洗明細 (19 欄整數欄寬，總寬 180，適配 125% 16:9 筆電) ----------------
 const w3 = [6, 8, 10, 11, 9, 10, 9, 8, 10, 6, 9, 8, 10, 8, 7, 8, 10, 8, 25];
 const ws3 = wb.addWorksheet("實登清洗明細", {
 views: [{ state: "frozen", ySplit: 1, showGridLines: true }]
 });
 ws3.columns = w3.map(width => ({ width }));

 const { auditHeaders, auditStats, ws3Rows } = buildAuditExportPayload();
 const numFmtByCol = {
 4: "#,##0.00", 5: "#,##0", 6: "#,##0.00", 7: "#,##0.00", 8: "#,##0.00",
 9: "#,##0", 10: "#,##0", 11: "#,##0.00", 12: "#,##0.00", 13: "#,##0.00",
 14: "#,##0.00", 15: "#,##0.00", 16: "#,##0", 17: "0.00%"
 };
 const boldDataCols = new Set([1, 6, 12, 16]);
 const ws3All = [auditHeaders, ...ws3Rows];

 ws3All.forEach((vals, rIdx) => {
 const row = ws3.addRow(vals);
 const isHeader = rIdx === 0;
 const isTotal = auditStats.rows.length > 0 && rIdx === ws3All.length - 1;
 const isExcluded = !isHeader && !isTotal && auditStats.rows[rIdx - 1]?.tx?.excluded;

 vals.forEach((v, cIdx) => {
 const cell = row.getCell(cIdx + 1);
 if (isHeader) {
 cell.fill = makeFill(T.espresso);
 cell.font = makeFont(9, true, T.cream);
 cell.border = headerBorder;
 cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
 } else if (isTotal) {
 cell.fill = makeFill(T.totalBg);
 cell.font = makeFont(9, true, T.espresso);
 cell.border = totalBorder;
 cell.alignment = {
 horizontal: cIdx === 18 ? "left" : "center",
 vertical: "middle",
 wrapText: true
 };
 if (numFmtByCol[cIdx] && typeof v === "number") cell.numFmt = numFmtByCol[cIdx];
 } else {
 cell.fill = makeFill(isExcluded ? T.exclBg : (rIdx % 2 === 0 ? T.cream : T.white));
 cell.font = makeFont(
 9,
 boldDataCols.has(cIdx) && !isExcluded,
 isExcluded ? T.exclText : T.espresso,
 Boolean(isExcluded)
 );
 cell.border = bodyBorder;
 cell.alignment = {
 horizontal: cIdx === 18 ? "left" : "center",
 vertical: "middle",
 wrapText: true
 };
 if (numFmtByCol[cIdx] && typeof v === "number") cell.numFmt = numFmtByCol[cIdx];
 }
 });
 row.height = calcExcelRowHeight(vals, w3, 9, isHeader ? 62 : (isTotal ? 76 : 35), 14, 8);
 });
 if (auditStats.rows.length > 0) {
 ws3.autoFilter = { from: { row: 1, column: 1 }, to: { row: auditStats.rows.length + 1, column: 19 } };
 }
 applyExcelPrintSetup(ws3, true, 1);

 const buffer = await wb.xlsx.writeBuffer();
 const blob = new Blob([buffer], {
 type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
 });
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = `${c.reportDateCompact} ${c.projName}建案分析表.xlsx`;
 a.click();
 URL.revokeObjectURL(url);
}

function downloadCsv(rows, filename) {
 const csvStr = rows
 .map(r => r.map(cell => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
 .join("\r\n");
 const blob = new Blob(["\uFEFF" + csvStr], { type: "text/csv;charset=utf-8;" });
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = filename;
 a.click();
 URL.revokeObjectURL(url);
}

function exportCsvCompare() {
 const c = state.lastComputed;
 if (!c) return;
 downloadCsv(
 [["評估項目", c.projName], ...c.compareRows],
 `${c.reportDateCompact}_${c.projName}建案分析表_區域建案比較表.csv`
 );
}

function exportCsvUnit() {
 const c = state.lastComputed;
 if (!c) return;
 downloadCsv(
 [UNIT_EXPORT_HEADERS, ...buildUnitExportRows(c)],
 `${c.reportDateCompact}_${c.projName}建案分析表_建案房型分析.csv`
 );
}

function exportProjectJson() {
 syncMetaFromInputs();
 syncStep3ToolbarToState();
 const payload = {
 system: "2026-FGR-PUAS",
 version: "1.6",
 regulationDate: "115.12.18",
 exportedAt: new Date().toISOString(),
 rawSheets: state.rawSheets,
 projectMeta: state.projectMeta,
 step3FloorCount: state.step3FloorCount,
 step3Exclude1F: state.step3Exclude1F,
 txOverrides: state.txOverrides,
 unitConfigs: state.unitConfigs
 };
 const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = `${(state.projectMeta.reportDate || "project").replace(/-/g, "")}_${state.projectMeta.projName || "建案"}_分析專案.json`;
 a.click();
 URL.revokeObjectURL(url);
}

function applyMetaToInputs() {
 Object.entries(state.projectMeta).forEach(([id, val]) => {
 const el = document.getElementById(id);
 if (el) el.value = val ?? "";
 });
}

// =========================================================================
// 8. 內建「新濠信義」驗證範例（完整含 40 筆建物明細 + 銷售期間 1150518~1160517）
// =========================================================================

function loadXinHaoDemo() {
 state.rawSheets = {
 cases: [
 { 編號: "1", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-5F號", 建案名稱: "新濠信義", 交易日期: "115/09/07", "總價(萬元)": "1,460", "總面積(坪)": "9.75", "樓別/樓高": "5/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "2", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-6F號", 建案名稱: "新濠信義", 交易日期: "115/09/10", "總價(萬元)": "1,475", "總面積(坪)": "9.75", "樓別/樓高": "6/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "3", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-2F號", 建案名稱: "新濠信義", 交易日期: "115/09/14", "總價(萬元)": "1,545", "總面積(坪)": "10.36", "樓別/樓高": "2/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "4", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-11F號", 建案名稱: "新濠信義", 交易日期: "115/09/18", "總價(萬元)": "1,620", "總面積(坪)": "9.75", "樓別/樓高": "11/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "5", "主建物佔比(%)": "58.10%", 建物坐落: "信義區崇德街", 棟及號: "A5-9F號", 建案名稱: "新濠信義", 交易日期: "115/09/30", "總價(萬元)": "4,191", "總面積(坪)": "33.95", "樓別/樓高": "9/12", 建物格局: "2房2廳2衛", "車位總價(萬元)": "395", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "6", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-8F號", 建案名稱: "新濠信義", 交易日期: "115/08/04", "總價(萬元)": "1,493", "總面積(坪)": "9.75", "樓別/樓高": "8/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "7", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-3F號", 建案名稱: "新濠信義", 交易日期: "115/08/08", "總價(萬元)": "1,539", "總面積(坪)": "10.36", "樓別/樓高": "3/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "8", "主建物佔比(%)": "58.10%", 建物坐落: "信義區崇德街", 棟及號: "A5-10F號", 建案名稱: "新濠信義", 交易日期: "115/08/11", "總價(萬元)": "4,231", "總面積(坪)": "33.95", "樓別/樓高": "10/12", 建物格局: "2房2廳2衛", "車位總價(萬元)": "395", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "9", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-10F號", 建案名稱: "新濠信義", 交易日期: "115/08/18", "總價(萬元)": "1,580", "總面積(坪)": "9.75", "樓別/樓高": "10/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "10", "主建物佔比(%)": "55.86%", 建物坐落: "信義區崇德街", 棟及號: "A7-11F號", 建案名稱: "新濠信義", 交易日期: "115/08/12", "總價(萬元)": "3,212", "總面積(坪)": "20.19", "樓別/樓高": "11/12", 建物格局: "2房2廳1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "11", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-5F號", 建案名稱: "新濠信義", 交易日期: "115/08/14", "總價(萬元)": "1,596", "總面積(坪)": "10.36", "樓別/樓高": "5/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "12", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-9F號", 建案名稱: "新濠信義", 交易日期: "115/08/16", "總價(萬元)": "1,560", "總面積(坪)": "9.75", "樓別/樓高": "9/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "13", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-7F號", 建案名稱: "新濠信義", 交易日期: "115/08/18", "總價(萬元)": "1,470", "總面積(坪)": "9.75", "樓別/樓高": "7/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "14", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-6F號", 建案名稱: "新濠信義", 交易日期: "115/08/19", "總價(萬元)": "1,627", "總面積(坪)": "10.36", "樓別/樓高": "6/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "15", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-4F號", 建案名稱: "新濠信義", 交易日期: "115/08/22", "總價(萬元)": "1,555", "總面積(坪)": "10.36", "樓別/樓高": "4/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "16", "主建物佔比(%)": "58.10%", 建物坐落: "信義區崇德街", 棟及號: "A5-7F號", 建案名稱: "新濠信義", 交易日期: "115/08/23", "總價(萬元)": "4,081", "總面積(坪)": "33.95", "樓別/樓高": "7/12", 建物格局: "2房2廳2衛", "車位總價(萬元)": "365", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "17", "主建物佔比(%)": "63.17%", 建物坐落: "信義區崇德街", 棟及號: "A6-10F號", 建案名稱: "新濠信義", 交易日期: "115/08/25", "總價(萬元)": "1,718", "總面積(坪)": "10.36", "樓別/樓高": "10/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "18", "主建物佔比(%)": "55.94%", 建物坐落: "信義區崇德街", 棟及號: "A1-6F號", 建案名稱: "新濠信義", 交易日期: "115/08/29", "總價(萬元)": "2,872", "總面積(坪)": "19.65", "樓別/樓高": "6/12", 建物格局: "2房2廳1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "19", "主建物佔比(%)": "55.86%", 建物坐落: "信義區崇德街", 棟及號: "A7-6F號", 建案名稱: "新濠信義", 交易日期: "115/07/24", "總價(萬元)": "2,990", "總面積(坪)": "20.19", "樓別/樓高": "6/12", 建物格局: "2房2廳1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" },
 { 編號: "20", "主建物佔比(%)": "63.21%", 建物坐落: "信義區崇德街", 棟及號: "A2-3F號", 建案名稱: "新濠信義", 交易日期: "115/07/27", "總價(萬元)": "1,410", "總面積(坪)": "9.75", "樓別/樓高": "3/12", 建物格局: "1房1衛", "車位總價(萬元)": "", 主要用途: "住家用", 解約情形: "", 備註: "" }
 ],
 bldg: [
 { 序號: "1-1", 建物交易面積: "6.16坪", 建物分層: "五層" },
 { 序號: "1-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "2-1", 建物交易面積: "6.16坪", 建物分層: "六層" },
 { 序號: "2-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "3-1", 建物交易面積: "6.54坪", 建物分層: "二層" },
 { 序號: "3-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "4-1", 建物交易面積: "6.16坪", 建物分層: "十一層" },
 { 序號: "4-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "5-1", 建物交易面積: "16.80坪", 建物分層: "九層" },
 { 序號: "5-2", 建物交易面積: "17.15坪", 建物分層: "" },
 { 序號: "6-1", 建物交易面積: "6.16坪", 建物分層: "八層" },
 { 序號: "6-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "7-1", 建物交易面積: "6.54坪", 建物分層: "三層" },
 { 序號: "7-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "8-1", 建物交易面積: "16.80坪", 建物分層: "十層" },
 { 序號: "8-2", 建物交易面積: "17.15坪", 建物分層: "" },
 { 序號: "9-1", 建物交易面積: "6.16坪", 建物分層: "十層" },
 { 序號: "9-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "10-1", 建物交易面積: "12.76坪", 建物分層: "十一層" },
 { 序號: "10-2", 建物交易面積: "7.43坪", 建物分層: "" },
 { 序號: "11-1", 建物交易面積: "6.54坪", 建物分層: "五層" },
 { 序號: "11-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "12-1", 建物交易面積: "6.16坪", 建物分層: "九層" },
 { 序號: "12-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "13-1", 建物交易面積: "6.16坪", 建物分層: "七層" },
 { 序號: "13-2", 建物交易面積: "3.59坪", 建物分層: "" },
 { 序號: "14-1", 建物交易面積: "6.54坪", 建物分層: "六層" },
 { 序號: "14-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "15-1", 建物交易面積: "6.54坪", 建物分層: "四層" },
 { 序號: "15-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "16-1", 建物交易面積: "16.80坪", 建物分層: "七層" },
 { 序號: "16-2", 建物交易面積: "17.15坪", 建物分層: "" },
 { 序號: "17-1", 建物交易面積: "6.54坪", 建物分層: "十層" },
 { 序號: "17-2", 建物交易面積: "3.81坪", 建物分層: "" },
 { 序號: "18-1", 建物交易面積: "12.42坪", 建物分層: "六層" },
 { 序號: "18-2", 建物交易面積: "7.23坪", 建物分層: "" },
 { 序號: "19-1", 建物交易面積: "12.76坪", 建物分層: "六層" },
 { 序號: "19-2", 建物交易面積: "7.43坪", 建物分層: "" },
 { 序號: "20-1", 建物交易面積: "6.16坪", 建物分層: "三層" },
 { 序號: "20-2", 建物交易面積: "3.59坪", 建物分層: "" }
 ],
 park: [
 { 序號: "5-1", 車位類別: "坡道平面", 車位價格: "3,950,000元", 車位面積: "7.37坪", 所在樓層: "地下三樓" },
 { 序號: "8-1", 車位類別: "坡道平面", 車位價格: "3,950,000元", 車位面積: "7.37坪", 所在樓層: "地下三樓" },
 { 序號: "16-1", 車位類別: "坡道平面", 車位價格: "3,650,000元", 車位面積: "7.37坪", 所在樓層: "地下三樓" }
 ],
 land: []
 };

 state.loadedFiles = [
 "範例：20261130 新濠信義實價登錄（案件列表 20 筆 + 建物明細 40 筆 + 車位明細 3 筆）"
 ];

 state.projectMeta = {
 projName: "新濠信義",
 reportDate: "2026-12-14",
 projLocation: "信義區崇德街\n（巷弄角地）",
 projLandArea: "192.08坪",
 projPermit: "114建字第0212號",
 projStructure: "RC鋼筋混凝土",
 projFloors: "地上 12 層 / 地下 3 層",
 projPublicRatio: "36.80%",
 projParkingType: "坡道平面",
 projTotalUnits: 68,
 projParkingCount: 27,
 projParkingRatio: "1:0.4",
 projSalesStartLabel: "115 年 05 月 18 日\n（實登申報起售）",
 projSalesPeriodDisplay: "1150518~1160517",
 projSalesStartDate: "2026-05-18",
 salesMonthMode: "fgr_last_tx",
 projCutoffDate: "2026-11-30",
 projManualMonths: 4.44
 };

 state.unitConfigs = [
 {
 name: "A2、A6戶",
 codes: "A2,A6",
 floorRange: "2～12F",
 areaOverride: "",
 roomType: "1房1廳1衛",
 supplyCount: 22,
 score: "23.8",
 passScore: "",
 remark: "A2(9.75坪)、A6(10.35坪，依建物明細表主基準)各11戶，全案最低總價門檻（分數採A2）。已售14戶（A2售8、A6售6，皆無車位），餘8戶待售。"
 },
 {
 name: "A1、A7戶",
 codes: "A1,A7",
 floorRange: "2～12F",
 areaOverride: "",
 roomType: "1+1房1廳1衛",
 supplyCount: 22,
 score: "80.3",
 passScore: "",
 remark: "A1(19.65坪)、A7(20.19坪)各11戶（分數採A1；實登原列2房1衛）。已售3戶（A7售2、A1售1，皆無車位），餘19戶待售。"
 },
 {
 name: "A3、A5戶",
 codes: "A3,A5",
 floorRange: "2～12F",
 areaOverride: "26.58 ～ 26.68 坪",
 roomType: "2房2廳2衛",
 supplyCount: 22,
 score: "90.8",
 passScore: "",
 remark: "A5(26.58坪)、A3(26.68坪)各11戶，全案最高評分（分數採A3）。已售3戶皆為A5（已剝離B3車位7.37坪），A3未揭露，餘19戶待售。"
 },
 {
 name: "一樓A1戶",
 codes: "",
 floorRange: "1F",
 areaOverride: "待確認",
 roomType: "2房2廳2衛",
 supplyCount: 1,
 score: "",
 passScore: "",
 remark: "1F西側特殊戶，局部降板樓高3.5m，附西側專用庭院，尚無交易揭露。",
 customFloorRange: true,
 manualSupply: true
 },
 {
 name: "一樓A2戶",
 codes: "",
 floorRange: "1F",
 areaOverride: "待確認",
 roomType: "2房2廳1.5衛",
 supplyCount: 1,
 score: "",
 passScore: "",
 remark: "1F東側特殊戶，局部降板樓高3.5m，附北側專用空地，尚無交易揭露。",
 customFloorRange: true,
 manualSupply: true
 }
 ];

 state.step3FloorCount = 12;
 state.step3Exclude1F = true;
 state.txOverrides = {};
 applyMetaToInputs();
 applyStep3ToolbarFromState();
 document.getElementById("filterProjectName").value = getFirstCaseProjectName(state.rawSheets.cases) || state.projectMeta.projName;
 renderFileTags();
 runDataCleaning(false, true);
 goToStep(4);
}

// =========================================================================
// 9. UI 步驟導覽與事件繫結
// =========================================================================

function goToStep(stepNum) {
 document.querySelectorAll(".step-section").forEach(sec => sec.classList.remove("active"));
 document.querySelectorAll(".step-pill").forEach(pill => pill.classList.remove("active"));
 const targetSec = document.getElementById(`step-${stepNum}`);
 const targetPill = document.querySelector(`.step-pill[data-step="${stepNum}"]`);
 if (targetSec) targetSec.classList.add("active");
 if (targetPill) targetPill.classList.add("active");
 if (Number(stepNum) === 4) computeAndRenderReport();
 window.scrollTo({ top: 0, behavior: "smooth" });
}

function initEvents() {
 document.getElementById("reportDate").value = state.projectMeta.reportDate;
 document.getElementById("projCutoffDate").value = state.projectMeta.projCutoffDate;

 // Stepper & 步驟切換
 document.querySelectorAll(".step-pill").forEach(btn => {
 btn.addEventListener("click", () => goToStep(btn.dataset.step));
 });
 document.querySelectorAll("[data-goto]").forEach(btn => {
 btn.addEventListener("click", () => goToStep(btn.dataset.goto));
 });

 // 步驟 4 子頁籤切換
 document.querySelectorAll(".sub-tab").forEach(tab => {
 tab.addEventListener("click", () => {
 document.querySelectorAll(".sub-tab").forEach(t => t.classList.remove("active"));
 document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
 tab.classList.add("active");
 document.getElementById(tab.dataset.tab).classList.add("active");
 });
 });

 // 檔案上傳與拖曳
 const fileInput = document.getElementById("fileInput");
 const dropZone = document.getElementById("dropZone");
 document.getElementById("btnSelectFiles").addEventListener("click", () => fileInput.click());
 fileInput.addEventListener("change", e => handleFiles(e.target.files));

 ["dragenter", "dragover"].forEach(ev => {
 dropZone.addEventListener(ev, e => {
 e.preventDefault();
 dropZone.classList.add("drag-over");
 });
 });
 ["dragleave", "drop"].forEach(ev => {
 dropZone.addEventListener(ev, e => {
 e.preventDefault();
 dropZone.classList.remove("drag-over");
 });
 });
 dropZone.addEventListener("drop", e => handleFiles(e.dataTransfer.files));

 // 清洗選項即時聯動（修改建案名稱時同步更新步驟 2 建案名稱並即時篩選）
 document.getElementById("filterProjectName").addEventListener("change", e => {
 const val = e.target.value.trim();
 if (val) {
 state.projectMeta.projName = val;
 document.getElementById("projName").value = val;
 }
 runDataCleaning(false);
 });
 [
 "cityThreshold",
 "chkExcludeCancel", "chkExcludeCommercial", "chkStrictAreaCheck"
 ].forEach(id => {
 document.getElementById(id).addEventListener("change", () => runDataCleaning(false));
 });

 // 591 / 樂居外部搜尋與文字萃取
 document.getElementById("btnOpen591").addEventListener("click", () => {
 const q = encodeURIComponent(document.getElementById("projName").value.trim() || "");
 window.open(`https://newhouse.591.com.tw/list?keyword=${q}`, "_blank", "noopener");
 });
 document.getElementById("btnOpenLeju").addEventListener("click", () => {
 const q = encodeURIComponent(document.getElementById("projName").value.trim() || "");
 window.open(`https://www.leju.com.tw/page_search_result?keyword=${q}`, "_blank", "noopener");
 });
 document.getElementById("btnParseWebText").addEventListener("click", () => {
 parse591LejuText(document.getElementById("rawWebText").value);
 });
 document.getElementById("btnClearWebText").addEventListener("click", () => {
 document.getElementById("rawWebText").value = "";
 document.getElementById("parseResultMsg").textContent = "";
 });

 // 若手動輸入銷售期（如 1150518~1160517），自動同步起售日期與顯示文字
 document.getElementById("projSalesPeriodDisplay").addEventListener("change", e => {
 const m = e.target.value.trim().match(/^(\d{3}[\/\-]?\d{2}[\/\-]?\d{2})\s*[~～\-－]/);
 if (m) {
 const dt = parseRocDate(m[1]);
 if (dt) {
 document.getElementById("projSalesStartDate").value = formatDateYMD(dt);
 if (!document.getElementById("projSalesStartLabel").value.trim()) {
 document.getElementById("projSalesStartLabel").value = `${formatRocDateChinese(dt)}\n（實登申報起售）`;
 }
 }
 }
 computeAndRenderReport();
 });

 // 車戶比自動推算
 const autoCalcParkingRatio = () => {
 const units = parseFloat(document.getElementById("projTotalUnits").value);
 const parks = parseFloat(document.getElementById("projParkingCount").value);
 if (units > 0 && parks >= 0 && document.getElementById("projParkingCount").value !== "") {
 const ratioStr = `1:${(parks / units).toFixed(2).replace(/\.?0+$/, "")}`;
 document.getElementById("projParkingRatio").value = ratioStr;
 }
 };
 document.getElementById("projTotalUnits").addEventListener("input", () => {
 autoCalcParkingRatio();
 computeAndRenderReport();
 updateSupplyAndMappingChecks();
 });
 document.getElementById("projParkingCount").addEventListener("input", () => {
 autoCalcParkingRatio();
 computeAndRenderReport();
 });

 document.querySelectorAll("#step-2 input, #step-2 select, #step-2 textarea").forEach(el => {
 if (el.id === "rawWebText" || el.id === "projSalesPeriodDisplay") return;
 el.addEventListener("change", () => computeAndRenderReport());
 });

 // 步驟 3 戶型表格與樓層推算操作
 document.getElementById("btnAutoGroupUnits").addEventListener("click", autoBuildUnitConfigsFromTx);
 document.getElementById("btnMergeSelectedUnits").addEventListener("click", mergeSelectedUnitRows);
 document.getElementById("btnRecalcByFloors").addEventListener("click", recalcAllUnitsByFloors);
 document.getElementById("chkExclude1F").addEventListener("change", recalcAllUnitsByFloors);
 document.getElementById("step3TotalFloors").addEventListener("change", recalcAllUnitsByFloors);

 document.getElementById("btnAddUnitRow").addEventListener("click", () => {
 state.unitConfigs.push({
 name: "",
 codes: "",
 floorRange: "1F",
 areaOverride: "",
 roomType: "",
 supplyCount: 1,
 score: "",
 passScore: "",
 remark: "",
 customFloorRange: true,
 manualSupply: true
 });
 renderUnitConfigTable();
 computeAndRenderReport();
 });

 document.getElementById("unitConfigBody").addEventListener("input", e => {
 if (e.target.dataset.role === "select-row") return;
 const tr = e.target.closest("tr");
 if (!tr) return;
 const idx = parseInt(tr.dataset.idx, 10);
 const field = e.target.dataset.field;
 if (!field || !state.unitConfigs[idx]) return;
 const u = state.unitConfigs[idx];
 u[field] = field === "supplyCount" ? (parseInt(e.target.value, 10) || 0) : e.target.value;

 if (field === "supplyCount") {
 u.manualSupply = true;
 e.target.classList.add("input-custom-flag");
 e.target.title = "手動覆寫之供給戶數，編輯戶別／樓層或全域重算時將保留不覆寫";
 setStep3ToolbarMsg(`已手動設定「${u.name || "此列"}」供給數為 ${u.supplyCount} 戶（已鎖定保護）。`);
 } else if (field === "codes" || field === "floorRange") {
 const codes = parseCodeList(u.codes);
 const validTx = state.cleanedTx.filter(t => !t.excluded);
 const soldCell = tr.children[9];
 if (soldCell) soldCell.innerHTML = `<strong>${validTx.filter(t => codes.includes(t.unitCode)).length}</strong>`;

 const totalFloors = getEffectiveTotalFloors();
 const exclude1F = getEffectiveExclude1F();
 const stdFloorRange = getStdFloorRange(totalFloors, exclude1F);

 if (field === "floorRange") {
 const trimmedFl = String(u.floorRange || "").trim();
 u.customFloorRange = Boolean(trimmedFl && trimmedFl !== stdFloorRange && trimmedFl !== "待確認");
 e.target.classList.toggle("input-custom-flag", u.customFloorRange);
 e.target.title = u.customFloorRange ? "已標記為自訂樓層區間，全域重算時將保留不覆寫" : "標準全棟樓層區間";
 }

 // 僅在未手動鎖定供給戶數時，才依樓層區間與戶別數自動重算 supplyCount
 if (!u.manualSupply) {
 const newSupply = calcUnitSupplyByFloors(u.codes, u.floorRange, totalFloors, exclude1F);
 if (newSupply !== null && newSupply >= 0) {
 u.supplyCount = newSupply;
 const supInput = tr.querySelector('input[data-field="supplyCount"]');
 if (supInput) supInput.value = newSupply;
 }
 } else {
 setStep3ToolbarMsg(`「${u.name || "此列"}」之供給戶數已手動鎖定為 ${u.supplyCount} 戶（未自動覆寫）。`);
 }
 }
 updateSupplyAndMappingChecks();
 computeAndRenderReport();
 });

 // 稽核附表：行內編輯露臺面積(坪)，即時重算含露臺平均單價與合計／平均列
 document.querySelector("#outputAuditTable tbody").addEventListener("change", e => {
 if (e.target.dataset.role !== "terrace-input") return;
 const tr = e.target.closest("tr");
 if (!tr) return;
 const txId = tr.dataset.txId;
 if (!txId) return;
 const val = Math.max(0, parseFloat(e.target.value) || 0);
 if (!state.txOverrides) state.txOverrides = {};
 if (val > 0) {
 state.txOverrides[txId] = { ...(state.txOverrides[txId] || {}), terraceArea: val };
 } else if (state.txOverrides[txId]) {
 delete state.txOverrides[txId].terraceArea;
 if (Object.keys(state.txOverrides[txId]).length === 0) delete state.txOverrides[txId];
 }
 const tx = state.cleanedTx.find(t => t.id === txId);
 if (tx) {
 tx.terraceArea = val;
 tx.terraceUnitPrice = val > 0 && (tx.pureAreaBldg + val) > 0
 ? tx.purePrice / (tx.pureAreaBldg + val)
 : null;
 }
 renderReportTables();
 });

 document.getElementById("unitConfigBody").addEventListener("click", e => {
 if (e.target.dataset.action === "remove") {
 const idx = parseInt(e.target.closest("tr").dataset.idx, 10);
 state.unitConfigs.splice(idx, 1);
 renderUnitConfigTable();
 computeAndRenderReport();
 }
 });

 document.getElementById("btnGenerateReport").addEventListener("click", () => goToStep(4));

 // 匯出與頂部操作按鈕
 document.getElementById("btnExportXlsx").addEventListener("click", async e => {
 const btn = e.currentTarget;
 const origText = btn.textContent;
 try {
 btn.disabled = true;
 btn.textContent = "匯出 Excel 中...";
 await exportExcelReport();
 } catch (err) {
 alert("Excel 匯出失敗：" + (err?.message || err));
 } finally {
 btn.disabled = false;
 btn.textContent = origText;
 }
 });
 document.getElementById("btnExportCsvCompare").addEventListener("click", exportCsvCompare);
 document.getElementById("btnExportCsvUnit").addEventListener("click", exportCsvUnit);
 document.getElementById("btnPrintReport").addEventListener("click", () => window.print());
 document.getElementById("btnLoadDemo").addEventListener("click", loadXinHaoDemo);
 document.getElementById("btnExportJson").addEventListener("click", exportProjectJson);

 const jsonInput = document.getElementById("inputJsonFile");
 document.getElementById("btnImportJson").addEventListener("click", () => jsonInput.click());
 jsonInput.addEventListener("change", async e => {
 const file = e.target.files[0];
 if (!file) return;
 try {
 const obj = JSON.parse(await file.text());
 if (obj.rawSheets) state.rawSheets = obj.rawSheets;
 if (obj.projectMeta) state.projectMeta = { ...state.projectMeta, ...obj.projectMeta };
 if (Number.isFinite(obj.step3FloorCount) && obj.step3FloorCount > 0) {
 state.step3FloorCount = obj.step3FloorCount;
 } else {
 state.step3FloorCount = 0;
 }
 state.step3Exclude1F = typeof obj.step3Exclude1F === "boolean" ? obj.step3Exclude1F : true;
 state.txOverrides = (obj.txOverrides && typeof obj.txOverrides === "object") ? obj.txOverrides : {};
 if (Array.isArray(obj.unitConfigs)) {
 const tf = state.step3FloorCount || extractTotalFloorsFromTx(obj.rawSheets?.cases || []);
 state.unitConfigs = obj.unitConfigs.map(u => ({
 ...u,
 customFloorRange: (u.customFloorRange !== undefined)
 ? Boolean(u.customFloorRange)
 : !isStdFloorRangeValue(u.floorRange, tf),
 manualSupply: Boolean(u.manualSupply)
 }));
 }
 state.loadedFiles = [`專案檔：${file.name}`];
 applyMetaToInputs();
 applyStep3ToolbarFromState();
 document.getElementById("filterProjectName").value = state.projectMeta.projName || getFirstCaseProjectName(state.rawSheets.cases);
 renderFileTags();
 runDataCleaning(false, state.step3FloorCount > 0);
 goToStep(4);
 } catch (err) {
 alert("JSON 專案檔格式錯誤，無法載入：" + err.message);
 }
 e.target.value = "";
 });

 document.getElementById("btnResetAll").addEventListener("click", () => {
 if (!confirm("確定要清空目前所有資料與設定嗎？")) return;
 location.reload();
 });
}

if (document.readyState === "loading") {
 document.addEventListener("DOMContentLoaded", initEvents);
} else {
 initEvents();
}
