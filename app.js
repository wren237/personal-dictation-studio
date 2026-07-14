"use strict";

const STORAGE_KEY = "personal-dictation-library-v2";
const ACTIVE_SESSION_STORAGE_KEY = "personal-dictation-active-session-v1";
const PRACTICE_HISTORY_STORAGE_KEY = "personal-dictation-practice-history-v1";
const SUPPORTED_TYPES = new Set(["Word", "Expression"]);
const REVIEW_INTERVAL_DAYS = [0, 1, 3, 7, 14, 30];
const state = {
  library: loadLibrary(),
  activeSession: loadActiveSession(),
  practiceHistory: loadPracticeHistory(),
  extracted: [],
  reviewFilter: "All",
  currentView: "library-view",
  serverOnline: false,
  session: [],
  sessionIndex: 0,
  sessionCorrect: 0,
  answered: false,
  sessionAnswers: [],
  sessionStartedAt: "",
  currentSessionType: "normal",
  lastCompletedSessionId: "",
};
let activeSessionInputSaveTimer = null;
let ctrlPressedAlone = false;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const pageTitles = {
  "library-view": "Library",
  "add-material-view": "Add Material",
  "import-view": "Import material",
  "practice-view": "Dictation practice",
  "review-queue-view": "Review Queue",
};

function loadLibrary() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (error) {
    console.warn("Could not load saved library", error);
    return [];
  }
}

function saveLibrary() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.library));
}

function loadActiveSession() {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    console.warn("Could not load the active practice session", error);
    return null;
  }
}

function saveActiveSession() {
  if (!state.activeSession) {
    localStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
    return;
  }
  localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(state.activeSession));
}

function loadPracticeHistory() {
  try {
    const raw = localStorage.getItem(PRACTICE_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-100) : [];
  } catch (error) {
    console.warn("Could not load practice history", error);
    return [];
  }
}

function savePracticeHistory() {
  state.practiceHistory = state.practiceHistory.slice(-100);
  localStorage.setItem(PRACTICE_HISTORY_STORAGE_KEY, JSON.stringify(state.practiceHistory));
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeItem(item, sourceFallback = "Manual import") {
  const declaredType = item.mainType || item.type;
  const mainType = ["Word", "Expression", "Sentence"].includes(declaredType)
    ? declaredType
    : inferType(item.text || item.term || "");
  return {
    ...item,
    id: item.id || uid(),
    text: String(item.text || item.term || item.word || item.phrase || item.sentence || "").trim(),
    mainType,
    source: String(item.source || sourceFallback),
    pronunciation: String(item.pronunciation || item.ipa || ""),
    meaning: String(item.meaning || item.simpleMeaning || item.simple_meaning || item.meaningEn || item.definition || item.notes || ""),
    example: String(item.example || item.exampleSentence || ""),
    attemptCount: Math.max(0, Number(item.attemptCount) || 0),
    correctCount: Math.max(0, Number(item.correctCount) || 0),
    incorrectCount: Math.max(0, Number(item.incorrectCount) || 0),
    revealCount: Math.max(0, Number(item.revealCount) || 0),
    lastPracticedAt: String(item.lastPracticedAt || ""),
    lastResult: String(item.lastResult || ""),
    reviewStage: Math.min(5, Math.max(0, Number(item.reviewStage) || 0)),
    nextReviewAt: String(item.nextReviewAt || ""),
    lastReviewedAt: String(item.lastReviewedAt || ""),
    reviewStatus: ["new", "due", "scheduled", "mastered"].includes(item.reviewStatus) ? item.reviewStatus : "new",
    consecutiveReviewCorrect: Math.max(0, Number(item.consecutiveReviewCorrect) || 0),
    totalReviewAttempts: Math.max(0, Number(item.totalReviewAttempts) || 0),
    lastReviewUpdateAnswerId: String(item.lastReviewUpdateAnswerId || ""),
    selected: item.selected !== false,
  };
}

function inferType(text) {
  const words = String(text).match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
  return words.length === 1 ? "Word" : "Expression";
}

function splitTextPronunciation(value) {
  const combined = String(value || "").replace(/\s+/g, " ").trim();
  const match = combined.match(/^(.*?)\s*(\/[^/\r\n]+\/)\s*$/);
  if (!match || !match[1].trim()) return { text: combined, pronunciation: "" };
  return { text: match[1].trim(), pronunciation: match[2].trim() };
}

function supportedLibrary() {
  return state.library.filter((item) => SUPPORTED_TYPES.has(item.mainType));
}

function showView(viewId) {
  state.currentView = viewId;
  $$(".view").forEach((view) => view.classList.toggle("active-view", view.id === viewId));
  $$(".nav-button").forEach((button) => button.classList.toggle("active", button.dataset.view === viewId));
  $("#page-title").textContent = pageTitles[viewId];
  if (viewId === "library-view") renderLibrary();
  if (viewId === "add-material-view") updateManualPreview();
  if (viewId === "practice-view") refreshPracticeOptions();
  if (viewId === "review-queue-view") renderReviewQueue();
}

function uniqueValues(key) {
  return [...new Set(supportedLibrary().map((item) => item[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function fillSelect(select, values, firstLabel) {
  const current = select.value;
  select.innerHTML = `<option value="">${escapeHtml(firstLabel)}</option>` + values
    .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
    .join("");
  if (values.includes(current)) select.value = current;
}

function refreshAllFilterOptions() {
  const topics = uniqueValues("topic");
  const meanings = uniqueValues("meaningGroup");
  const sources = uniqueValues("source");
  fillSelect($("#practice-topic"), topics, "Choose a topic");
  fillSelect($("#practice-meaning"), meanings, "Choose a meaning group");
  fillSelect($("#practice-source"), sources, "Choose a source");
}

function libraryFilters() {
  return {
    search: $("#library-search").value.trim().toLowerCase(),
    type: $("#library-type-filter").value,
  };
}

function filteredLibrary() {
  const f = libraryFilters();
  return supportedLibrary().filter((item) => {
    const haystack = [item.text, item.pronunciation, item.meaning, item.example]
      .join(" ")
      .toLowerCase();
    return (!f.search || haystack.includes(f.search)) &&
      (!f.type || item.mainType === f.type);
  });
}

function renderStats() {
  const items = supportedLibrary();
  $("#stat-total").textContent = items.length;
  $("#stat-words").textContent = items.filter((item) => item.mainType === "Word").length;
  $("#stat-expressions").textContent = items.filter((item) => item.mainType === "Expression").length;
}

function renderLibrary() {
  refreshAllFilterOptions();
  renderStats();
  const items = filteredLibrary();
  const tbody = $("#library-table-body");
  const wrap = tbody.closest(".table-wrap");
  tbody.innerHTML = "";
  wrap.classList.toggle("is-empty", items.length === 0);

  items.forEach((item) => {
    const template = $("#library-row-template").content.cloneNode(true);
    const row = $("tr", template);
    row.dataset.id = item.id;
    $(".library-row-check", row).checked = Boolean(item._selected);
    $(".item-text", row).textContent = item.text;
    $(".item-pronunciation", row).textContent = formatPronunciation(item.pronunciation);
    $(".item-simple-meaning", row).textContent = item.meaning ? `Meaning: ${item.meaning}` : "";
    $(".item-example", row).textContent = item.example ? `Example: ${item.example}` : "";
    $(".item-learning-stats", row).textContent = item.attemptCount
      ? `Practice: ${item.attemptCount} attempts · ${item.correctCount} correct · ${item.incorrectCount} incorrect · ${item.revealCount} revealed`
      : "Not practised yet";
    $(".item-type", row).textContent = item.mainType;
    tbody.appendChild(template);
  });

  $("#library-select-all").checked = items.length > 0 && items.every((item) => item._selected);
  updatePracticeMatchCount();
}

function setNotice(message, kind = "warning") {
  const notice = $("#import-status");
  notice.textContent = message;
  notice.className = `notice ${kind}`;
}

function hideNotice() {
  $("#import-status").className = "notice hidden";
}

function formatPronunciation(value) {
  const pronunciation = String(value || "").trim();
  if (!pronunciation) return "";
  if (pronunciation.startsWith("/") && pronunciation.endsWith("/")) return pronunciation;
  return `/${pronunciation.replace(/^\/+|\/+$/g, "")}/`;
}

function setManualEntryStatus(message, kind = "warning") {
  const status = $("#manual-entry-status");
  status.textContent = message;
  status.className = `notice ${kind}`;
}

function hideManualEntryStatus() {
  $("#manual-entry-status").className = "notice hidden";
}

function updateManualPreview() {
  const text = $("#manual-text").value.trim();
  const pronunciation = $("#manual-pronunciation").value.trim();
  const meaning = $("#manual-meaning").value.trim();
  const example = $("#manual-example").value.trim();
  const values = [
    [$("#manual-preview-text"), text, "Your material"],
    [$("#manual-preview-meaning"), meaning, "Your simple English meaning"],
    [$("#manual-preview-example"), example, "Your English example"],
  ];
  values.forEach(([element, value, placeholder]) => {
    element.textContent = value || placeholder;
    element.classList.toggle("preview-placeholder", !value);
  });
  $("#manual-preview-pronunciation").textContent = formatPronunciation(pronunciation);
}

function updateManualType() {
  updateManualPreview();
}

function clearManualEntry({ focus = true, preserveStatus = false } = {}) {
  $("#manual-text").value = "";
  $("#manual-pronunciation").value = "";
  $("#manual-meaning").value = "";
  $("#manual-example").value = "";
  [$("#manual-text"), $("#manual-meaning")].forEach((input) => input.removeAttribute("aria-invalid"));
  if (!preserveStatus) hideManualEntryStatus();
  updateManualPreview();
  if (focus) $("#manual-text").focus();
}

function saveManualEntry(addAnother = false) {
  const mainType = $("#manual-type").value;
  const text = $("#manual-text").value.trim();
  const meaning = $("#manual-meaning").value.trim();
  const pronunciation = $("#manual-pronunciation").value.trim();
  const example = $("#manual-example").value.trim();

  $("#manual-text").toggleAttribute("aria-invalid", !text);
  $("#manual-meaning").toggleAttribute("aria-invalid", !meaning);
  if (!text || !meaning) {
    setManualEntryStatus(!text && !meaning ? "Text and meaning are required." : !text ? "Text is required." : "Meaning is required.", "error");
    (!text ? $("#manual-text") : $("#manual-meaning")).focus();
    return false;
  }

  const item = {
    id: uid(),
    text,
    mainType,
    pronunciation,
    meaning,
    example,
    attemptCount: 0,
    correctCount: 0,
    incorrectCount: 0,
    revealCount: 0,
    lastPracticedAt: "",
    lastResult: "",
    reviewStage: 0,
    nextReviewAt: "",
    lastReviewedAt: "",
    reviewStatus: "new",
    consecutiveReviewCorrect: 0,
    totalReviewAttempts: 0,
    lastReviewUpdateAnswerId: "",
  };
  state.library.push(item);
  try {
    saveLibrary();
  } catch (error) {
    state.library.pop();
    console.error("Could not save manual entry", error);
    setManualEntryStatus("The item could not be saved. Check the browser's storage settings and try again.", "error");
    return false;
  }

  renderLibrary();
  if (addAnother) {
    setManualEntryStatus(`${mainType} saved. Add another item when ready.`, "success");
    clearManualEntry({ preserveStatus: true });
  } else {
    clearManualEntry({ focus: false });
    showView("library-view");
  }
  return true;
}

async function checkServer() {
  const badge = $("#server-status");
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) throw new Error("Unavailable");
    state.serverOnline = true;
    badge.textContent = "Full extractor ready";
    badge.className = "server-status online";
  } catch (_error) {
    state.serverOnline = false;
    badge.textContent = "Browser extraction mode";
    badge.className = "server-status offline";
  }
}

function extractionOptions() {
  return {
    words: $("#option-words").checked,
    expressions: $("#option-expressions").checked,
    dedupe: $("#option-dedupe").checked,
  };
}

async function extractFile(file) {
  hideNotice();
  setNotice(`Extracting ${file.name}…`, "warning");

  try {
    let items;
    if (state.serverOnline) {
      const form = new FormData();
      form.append("file", file);
      Object.entries(extractionOptions()).forEach(([key, value]) => form.append(key, String(value)));
      const response = await fetch("/api/extract", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The file could not be extracted.");
      items = data.items;
    } else {
      const extension = file.name.split(".").pop().toLowerCase();
      if (!["txt", "csv", "json"].includes(extension)) {
        throw new Error("DOCX, PDF, and spreadsheet extraction requires the included local server. Open README.md and run the start command.");
      }
      const text = await file.text();
      items = extension === "json"
        ? extractJsonInBrowser(text, file.name)
        : extension === "csv"
          ? extractCsvInBrowser(text, file.name)
          : extractTextInBrowser(text, file.name);
    }
    receiveExtracted(items, file.name);
  } catch (error) {
    setNotice(error.message, "error");
  }
}

function extractJsonInBrowser(text, source) {
  const parsed = JSON.parse(text);
  const rows = Array.isArray(parsed) ? parsed : (parsed.items || parsed.data || []);
  if (!Array.isArray(rows)) throw new Error("The JSON file must contain a list of items.");
  return rows
    .map((item) => typeof item === "string" ? normalizeItem({ text: item }, source) : normalizeItem(item, source))
    .filter((item) => SUPPORTED_TYPES.has(item.mainType));
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function extractCsvInBrowser(text, source) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return [];
  const headers = rows[0].map((header, index) => (index === 0 ? header.replace(/^\uFEFF/, "") : header).trim());
  const normalizedHeaders = headers.map((header) => header.toLowerCase().replaceAll("_", "").replaceAll(" ", ""));
  const meaningHeaders = ["meaning", "simplemeaning", "meaningen", "definition"];
  const exampleHeaders = ["example", "examplesentence", "contextsentence"];
  const structured = normalizedHeaders.includes("text") &&
    meaningHeaders.some((header) => normalizedHeaders.includes(header)) &&
    exampleHeaders.some((header) => normalizedHeaders.includes(header));
  if (!structured) return extractTextInBrowser(text, source);
  return rows.slice(1)
    .map((values) => Object.fromEntries(normalizedHeaders.map((header, index) => [header, values[index] || ""])))
    .map((item) => {
      const split = splitTextPronunciation(item.text);
      const declaredType = String(item.maintype || item.type || "").trim().toLowerCase();
      const mainType = declaredType === "word" ? "Word" : declaredType === "expression" ? "Expression" : inferType(split.text);
      return normalizeItem({
        text: split.text,
        mainType,
        pronunciation: item.pronunciation || item.ipa || item.phonetic || split.pronunciation,
        meaning: item.meaning || item.simplemeaning || item.meaningen || item.definition,
        example: item.example || item.examplesentence || item.contextsentence,
        source,
      }, source);
    })
    .filter((item) => SUPPORTED_TYPES.has(item.mainType));
}

function extractTextInBrowser(text, source = "Pasted text") {
  const options = extractionOptions();
  const clean = text.replace(/\r/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const enabledTypes = {
    Word: options.words,
    Expression: options.expressions,
  };
  const segments = clean.split(/\n+/).map((rawLine) => {
    const line = rawLine
      .replace(/^[\s\-•*]+/, "")
      .replace(/^\d+[.)]\s*/, "")
      .trim();
    return line;
  }).filter(Boolean);
  const items = segments.flatMap((segment) => {
    const mainType = inferType(segment);
    return enabledTypes[mainType] ? [normalizeItem({ text: segment, mainType, source }, source)] : [];
  });
  return dedupeItems(items);
}

function dedupeItems(items) {
  const options = extractionOptions();
  const existing = new Set(supportedLibrary().map((item) => `${item.mainType}|${normalizeText(item.text)}`));
  const seen = new Set();
  return items.filter((raw) => {
    const item = normalizeItem(raw);
    const key = `${item.mainType}|${normalizeText(item.text)}`;
    if (!item.text || seen.has(key)) return false;
    if (options.dedupe && existing.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function receiveExtracted(items, source) {
  const normalized = dedupeItems(items.filter((item) => SUPPORTED_TYPES.has(item.mainType || item.type || inferType(item.text || ""))).map((item) => {
    const result = normalizeItem(item, source);
    result.selected = true;
    return result;
  }));
  state.extracted = normalized;
  state.reviewFilter = "All";
  $("#review-panel").classList.toggle("hidden", normalized.length === 0);
  if (normalized.length === 0) {
    setNotice("No supported Word or Expression items were found. Put one entry on each line or check the structured type values.", "warning");
    return;
  }
  setNotice(`${normalized.length} items extracted. Review the classifications before saving.`, "success");
  renderReview();
}

function filteredExtracted() {
  return state.reviewFilter === "All" ? state.extracted : state.extracted.filter((item) => item.mainType === state.reviewFilter);
}

function renderReview() {
  const body = $("#review-table-body");
  const visible = filteredExtracted();
  body.innerHTML = visible.map((item) => `
    <tr data-id="${escapeHtml(item.id)}">
      <td class="check-cell"><input class="review-check" type="checkbox" ${item.selected ? "checked" : ""} /></td>
      <td><input class="review-text-input" data-field="text" type="text" value="${escapeHtml(item.text)}" /></td>
      <td>
        <select data-field="mainType">
          ${["Word", "Expression"].map((value) => `<option ${item.mainType === value ? "selected" : ""}>${value}</option>`).join("")}
        </select>
      </td>
      <td><input data-field="pronunciation" type="text" value="${escapeHtml(item.pronunciation)}" /></td>
      <td><input data-field="meaning" type="text" value="${escapeHtml(item.meaning)}" /></td>
      <td><input data-field="example" type="text" value="${escapeHtml(item.example)}" /></td>
    </tr>
  `).join("");

  const counts = {
    All: state.extracted.length,
    Word: state.extracted.filter((item) => item.mainType === "Word").length,
    Expression: state.extracted.filter((item) => item.mainType === "Expression").length,
  };
  $("#review-count-all").textContent = counts.All;
  $("#review-count-word").textContent = counts.Word;
  $("#review-count-expression").textContent = counts.Expression;
  $("#review-summary").textContent = `${state.extracted.filter((item) => item.selected).length} of ${state.extracted.length} items selected`;
  $$(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.reviewFilter === state.reviewFilter));
}

function updateExtractedItem(id, field, value) {
  const item = state.extracted.find((entry) => entry.id === id);
  if (!item) return;
  item[field] = value;
  renderReview();
}

function saveReviewedItems() {
  const selected = state.extracted.filter((item) => item.selected && item.text.trim());
  if (selected.length === 0) {
    setNotice("Select at least one item before saving.", "warning");
    return;
  }
  const clean = selected.map((item) => {
    const copy = { ...item };
    delete copy.selected;
    return copy;
  });
  state.library.push(...clean);
  saveLibrary();
  const savedCount = clean.length;
  state.extracted = [];
  $("#review-panel").classList.add("hidden");
  $("#file-input").value = "";
  $("#paste-input").value = "";
  setNotice(`${savedCount} items saved to your library.`, "success");
  renderLibrary();
}

function normalizeText(text) {
  return String(text)
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CONTRACTION_EXPANSIONS = {
  "that's": "that is",
  "it's": "it is",
  "i'm": "i am",
  "you're": "you are",
  "we're": "we are",
  "they're": "they are",
  "isn't": "is not",
  "aren't": "are not",
  "wasn't": "was not",
  "weren't": "were not",
  "don't": "do not",
  "doesn't": "does not",
  "didn't": "did not",
  "can't": "cannot",
  "couldn't": "could not",
  "won't": "will not",
  "wouldn't": "would not",
  "shouldn't": "should not",
  "haven't": "have not",
  "hasn't": "has not",
  "hadn't": "had not",
  "i'll": "i will",
  "you'll": "you will",
  "we'll": "we will",
  "they'll": "they will",
  "i've": "i have",
  "you've": "you have",
  "we've": "we have",
  "they've": "they have",
};

const CONTRACTION_PATTERN = new RegExp(`\\b(?:${Object.keys(CONTRACTION_EXPANSIONS).join("|")})\\b`, "g");

function normalizeBasic(text) {
  return String(text ?? "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAnswerForComparison(text) {
  return String(text ?? "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(CONTRACTION_PATTERN, (contraction) => CONTRACTION_EXPANSIONS[contraction])
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function downloadBlob(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function exportJson() {
  const items = supportedLibrary().map(({ text, pronunciation, meaning, example, mainType }) => ({ text, pronunciation, meaning, example, mainType }));
  downloadBlob("dictation-library.json", JSON.stringify(items, null, 2), "application/json");
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function exportCsv() {
  const headers = ["text", "pronunciation", "meaning", "example", "mainType"];
  const rows = supportedLibrary().map((item) => headers.map((key) => csvCell(item[key])).join(","));
  downloadBlob("dictation-library.csv", [headers.join(","), ...rows].join("\n"), "text/csv;charset=utf-8");
}

function exportFullBackup() {
  const backup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    library: state.library,
    activeSession: state.activeSession,
    practiceHistory: state.practiceHistory,
  };
  downloadBlob("dictation-studio-backup.json", JSON.stringify(backup, null, 2), "application/json");
}

async function restoreFullBackup(file) {
  try {
    const backup = JSON.parse(await file.text());
    if (!backup || !Array.isArray(backup.library)) throw new Error("This file is not a Dictation Studio backup.");
    if (!window.confirm("Merge this backup into the current data? Matching IDs will be updated, and no current items will be deleted.")) return;
    const existingById = new Map(state.library.map((item, index) => [item.id, index]));
    backup.library.forEach((rawItem) => {
      const statistics = backup.itemStatistics?.[rawItem.id] || {};
      const restoredItem = normalizeItem({ ...rawItem, ...statistics }, "Backup restore");
      const existingIndex = existingById.get(restoredItem.id);
      if (existingIndex === undefined) {
        existingById.set(restoredItem.id, state.library.length);
        state.library.push(restoredItem);
      } else {
        state.library[existingIndex] = normalizeItem({ ...state.library[existingIndex], ...restoredItem });
      }
    });
    if (Array.isArray(backup.practiceHistory)) {
      const historyById = new Map(state.practiceHistory.map((session) => [session.id, session]));
      backup.practiceHistory.forEach((session) => {
        if (session?.id) historyById.set(session.id, session);
      });
      state.practiceHistory = [...historyById.values()]
        .sort((a, b) => String(a.completedAt || "").localeCompare(String(b.completedAt || "")))
        .slice(-100);
    }
    saveLibrary();
    savePracticeHistory();
    if (backup.activeSession && typeof backup.activeSession === "object") {
      state.activeSession = backup.activeSession;
      saveActiveSession();
      state.session = [];
      restoreActiveSessionState();
    }
    renderLibrary();
    renderPracticeHistory();
    renderPracticeReviewSummary();
    renderReviewQueue();
    window.alert("Backup merged successfully.");
  } catch (error) {
    window.alert(error.message || "The backup could not be restored.");
  } finally {
    $("#restore-backup-input").value = "";
  }
}

function deleteSelectedLibraryItems() {
  const ids = new Set(supportedLibrary().filter((item) => item._selected).map((item) => item.id));
  if (ids.size === 0) return;
  state.library = state.library.filter((item) => !ids.has(item.id));
  saveLibrary();
  renderLibrary();
}

function activeSessionSettings(settings = practiceSettings()) {
  const supportedTypes = Array.isArray(settings.types)
    ? settings.types.filter((type) => SUPPORTED_TYPES.has(type))
    : [];
  const types = supportedTypes.length ? supportedTypes : ["Word", "Expression"];
  return {
    types,
    count: Math.max(1, Number(settings.count) || 20),
    order: settings.order === "saved" ? "saved" : "random",
    rate: Number(settings.rate) || 0.85,
  };
}

function persistActiveSession() {
  if (!state.activeSession || state.session.length === 0) return;
  const answerInput = $("#answer-input");
  const rateInput = $("#voice-rate");
  state.activeSession = {
    ...state.activeSession,
    version: 1,
    status: "active",
    sessionItemIds: state.session.map((item) => item.id),
    currentIndex: state.sessionIndex,
    correctCount: state.sessionCorrect,
    answered: state.answered,
    currentInput: answerInput ? answerInput.value : state.activeSession.currentInput || "",
    answers: state.sessionAnswers.map((answer) => ({ ...answer })),
    sessionType: state.currentSessionType,
    settings: {
      ...state.activeSession.settings,
      rate: rateInput ? Number(rateInput.value) : state.activeSession.settings.rate,
    },
    updatedAt: new Date().toISOString(),
  };
  saveActiveSession();
}

function scheduleActiveSessionInputSave() {
  if (!state.activeSession || state.answered) return;
  clearTimeout(activeSessionInputSaveTimer);
  activeSessionInputSaveTimer = setTimeout(() => {
    activeSessionInputSaveTimer = null;
    persistActiveSession();
  }, 300);
}

function clearActiveSession() {
  clearTimeout(activeSessionInputSaveTimer);
  activeSessionInputSaveTimer = null;
  state.activeSession = null;
  saveActiveSession();
}

function hasUnfinishedSession() {
  return Boolean(state.activeSession && state.activeSession.status === "active" &&
    Array.isArray(state.activeSession.sessionItemIds) && state.activeSession.sessionItemIds.length > 0);
}

function restoreActiveSessionState() {
  const active = state.activeSession;
  if (!active || active.status !== "active" || !Array.isArray(active.sessionItemIds)) {
    if (active) clearActiveSession();
    return false;
  }
  const itemsById = new Map(state.library.map((item) => [item.id, item]));
  const originalIds = active.sessionItemIds;
  const originalIndex = Math.max(0, Number(active.currentIndex) || 0);
  const currentItemId = originalIds[originalIndex];
  const validIds = originalIds.filter((id) => {
    const item = itemsById.get(id);
    return item && SUPPORTED_TYPES.has(item.mainType);
  });
  if (validIds.length === 0) {
    clearActiveSession();
    return false;
  }
  state.session = validIds.map((id) => itemsById.get(id));
  const restoredCurrentIndex = validIds.indexOf(currentItemId);
  const currentItemWasPreserved = restoredCurrentIndex >= 0;
  state.sessionIndex = restoredCurrentIndex >= 0
    ? restoredCurrentIndex
    : Math.min(originalIndex, validIds.length - 1);
  state.answered = currentItemWasPreserved && Boolean(active.answered);
  const validIdSet = new Set(validIds);
  state.sessionAnswers = Array.isArray(active.answers)
    ? active.answers.filter((answer) => validIdSet.has(answer.itemId)).map((answer) => ({ ...answer }))
    : [];
  state.sessionCorrect = state.sessionAnswers.filter((answer) => answer.correct).length;
  state.sessionStartedAt = active.startedAt || new Date().toISOString();
  state.currentSessionType = ["normal", "mistake-round", "scheduled-review"].includes(active.sessionType)
    ? active.sessionType
    : "normal";
  state.activeSession = {
    version: 1,
    status: "active",
    sessionItemIds: validIds,
    currentIndex: state.sessionIndex,
    correctCount: state.sessionCorrect,
    answered: state.answered,
    currentInput: currentItemWasPreserved ? String(active.currentInput || "") : "",
    answers: state.sessionAnswers.map((answer) => ({ ...answer })),
    sessionType: state.currentSessionType,
    settings: activeSessionSettings(active.settings || {}),
    startedAt: state.sessionStartedAt,
    updatedAt: active.updatedAt || state.sessionStartedAt,
  };
  saveActiveSession();
  return true;
}

function applyStoredPracticeSettings(settings = {}) {
  const types = Array.isArray(settings.types) ? settings.types : ["Word", "Expression"];
  $("#practice-type-word").checked = types.includes("Word");
  $("#practice-type-expression").checked = types.includes("Expression");
  $("#practice-count").value = Math.max(1, Number(settings.count) || 20);
  $("#practice-order").value = settings.order === "saved" ? "saved" : "random";
  $("#voice-rate").value = Number(settings.rate) || 0.85;
  $("#voice-rate-output").value = `${Number($("#voice-rate").value).toFixed(2)}×`;
}

function validReviewDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function reviewEligible(item) {
  return ["due", "scheduled"].includes(item.reviewStatus) && validReviewDate(item.nextReviewAt);
}

function reviewBuckets(now = new Date()) {
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startTomorrow = new Date(startToday);
  startTomorrow.setDate(startTomorrow.getDate() + 1);
  const startDayAfterTomorrow = new Date(startTomorrow);
  startDayAfterTomorrow.setDate(startDayAfterTomorrow.getDate() + 1);
  const endNextSevenDays = new Date(startToday);
  endNextSevenDays.setDate(endNextSevenDays.getDate() + 8);
  const eligible = supportedLibrary().filter(reviewEligible);
  return {
    dueNow: eligible.filter((item) => validReviewDate(item.nextReviewAt) <= now),
    dueToday: eligible.filter((item) => {
      const due = validReviewDate(item.nextReviewAt);
      return due > now && due < startTomorrow;
    }),
    dueTomorrow: eligible.filter((item) => {
      const due = validReviewDate(item.nextReviewAt);
      return due >= startTomorrow && due < startDayAfterTomorrow;
    }),
    nextSevenDays: eligible.filter((item) => {
      const due = validReviewDate(item.nextReviewAt);
      return due >= startDayAfterTomorrow && due < endNextSevenDays;
    }),
    mastered: supportedLibrary().filter((item) => item.reviewStatus === "mastered"),
    allWithinSevenDays: eligible.filter((item) => validReviewDate(item.nextReviewAt) < endNextSevenDays),
    nextScheduled: eligible
      .filter((item) => validReviewDate(item.nextReviewAt) > now)
      .sort((a, b) => validReviewDate(a.nextReviewAt) - validReviewDate(b.nextReviewAt))[0] || null,
  };
}

function formatReviewDate(value, now = new Date()) {
  const date = validReviewDate(value);
  if (!date) return "—";
  if (date <= now) return "Due now";
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startTomorrow = new Date(startToday);
  startTomorrow.setDate(startTomorrow.getDate() + 1);
  const startDayAfterTomorrow = new Date(startTomorrow);
  startDayAfterTomorrow.setDate(startDayAfterTomorrow.getDate() + 1);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date < startTomorrow) return `Today, ${time}`;
  if (date < startDayAfterTomorrow) return `Tomorrow, ${time}`;
  return date.toLocaleString([], { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function reviewStatusLabel(item, now = new Date()) {
  if (item.reviewStatus === "mastered") return "Mastered";
  const due = validReviewDate(item.nextReviewAt);
  if (["due", "scheduled"].includes(item.reviewStatus) && due && due <= now) return "Due now";
  if (item.reviewStatus === "scheduled") return "Scheduled";
  if (item.reviewStatus === "due") return "Due";
  return "New";
}

function backfillReviewQueueFromHistory({ notify = false, now = new Date() } = {}) {
  const libraryItems = supportedLibrary();
  const itemsById = new Map(libraryItems.map((item) => [item.id, item]));
  const itemsByNormalizedText = new Map();
  libraryItems.forEach((item) => {
    const key = normalizeText(item.text);
    if (key && !itemsByNormalizedText.has(key)) itemsByNormalizedText.set(key, item);
  });
  const queuedItemIds = new Set();
  state.practiceHistory.forEach((session) => {
    if (!Array.isArray(session.answers)) return;
    session.answers.forEach((answer) => {
      const historicalMistake = answer.correct === false || answer.skipped === true || answer.revealed === true;
      if (!historicalMistake) return;
      let item = answer.itemId ? itemsById.get(answer.itemId) : null;
      if (!item) {
        const targetText = answer.targetText || answer.text || "";
        item = itemsByNormalizedText.get(normalizeText(targetText));
      }
      if (!item || queuedItemIds.has(item.id)) return;
      const hasNoReviewAssignment = item.reviewStatus === "new" && item.reviewStage === 0 &&
        !item.nextReviewAt && !item.lastReviewedAt && item.totalReviewAttempts === 0 &&
        !item.lastReviewUpdateAnswerId;
      if (!hasNoReviewAssignment) return;
      queuedItemIds.add(item.id);
    });
  });
  const dueAt = now.toISOString();
  queuedItemIds.forEach((itemId) => {
    const item = itemsById.get(itemId);
    item.reviewStage = 0;
    item.reviewStatus = "due";
    item.nextReviewAt = dueAt;
    item.consecutiveReviewCorrect = 0;
  });
  if (queuedItemIds.size > 0) saveLibrary();
  renderReviewQueue();
  renderPracticeReviewSummary();
  if (notify) window.alert(`${queuedItemIds.size} past mistake items were added to the review queue.`);
  return queuedItemIds.size;
}

function updateReviewScheduleForAnswer(item, answerRecord, sessionType = state.currentSessionType) {
  if (!answerRecord.id || item.lastReviewUpdateAnswerId === answerRecord.id) return false;
  const failed = !answerRecord.correct || answerRecord.revealed || answerRecord.skipped;
  const isReviewSession = ["mistake-round", "scheduled-review"].includes(sessionType);
  if (!failed && !isReviewSession) return false;
  const answeredAt = validReviewDate(answerRecord.answeredAt) || new Date();
  if (isReviewSession) {
    item.totalReviewAttempts = (Number(item.totalReviewAttempts) || 0) + 1;
    item.lastReviewedAt = answeredAt.toISOString();
  }
  if (failed) {
    item.reviewStage = 0;
    item.reviewStatus = "due";
    item.nextReviewAt = answeredAt.toISOString();
    item.consecutiveReviewCorrect = 0;
  } else if ((Number(item.reviewStage) || 0) >= 5) {
    item.reviewStage = 5;
    item.reviewStatus = "mastered";
    item.nextReviewAt = "";
    item.consecutiveReviewCorrect = (Number(item.consecutiveReviewCorrect) || 0) + 1;
  } else {
    item.reviewStage = Math.min(5, (Number(item.reviewStage) || 0) + 1);
    item.consecutiveReviewCorrect = (Number(item.consecutiveReviewCorrect) || 0) + 1;
    const nextReview = new Date(answeredAt);
    nextReview.setDate(nextReview.getDate() + REVIEW_INTERVAL_DAYS[item.reviewStage]);
    item.nextReviewAt = nextReview.toISOString();
    item.reviewStatus = "scheduled";
  }
  item.lastReviewUpdateAnswerId = answerRecord.id;
  answerRecord.reviewStage = item.reviewStage;
  answerRecord.reviewStatus = item.reviewStatus;
  answerRecord.nextReviewAt = item.nextReviewAt;
  return true;
}

function reviewQueueItemHtml(item) {
  return `
    <article class="review-queue-item">
      <div><strong>${escapeHtml(item.text)}</strong><span class="table-badge">${escapeHtml(item.mainType)}</span></div>
      <dl>
        <div><dt>Review stage</dt><dd>${item.reviewStage}</dd></div>
        <div><dt>Last result</dt><dd>${escapeHtml(item.lastResult || "—")}</dd></div>
        <div><dt>Last reviewed</dt><dd>${escapeHtml(item.lastReviewedAt ? new Date(item.lastReviewedAt).toLocaleString() : "Never")}</dd></div>
        <div><dt>Next review</dt><dd>${escapeHtml(formatReviewDate(item.nextReviewAt))}</dd></div>
        <div><dt>Status</dt><dd>${escapeHtml(reviewStatusLabel(item))}</dd></div>
      </dl>
    </article>`;
}

function renderReviewQueue() {
  const buckets = reviewBuckets();
  const groups = [
    ["Due now", buckets.dueNow],
    ["Due today", buckets.dueToday],
    ["Due tomorrow", buckets.dueTomorrow],
    ["Due in the next 7 days", buckets.nextSevenDays],
    ["Mastered review items", buckets.mastered],
  ];
  $("#review-queue-groups").innerHTML = groups.map(([title, items]) => `
    <section class="review-queue-group">
      <div class="review-group-heading"><h3>${title}</h3><span>${items.length}</span></div>
      ${items.length ? `<div class="review-queue-items">${items.map(reviewQueueItemHtml).join("")}</div>` : `<p class="review-empty">No items in this group.</p>`}
    </section>`).join("");
  const reviewedItems = supportedLibrary().filter((item) => item.reviewStatus !== "new");
  const repeatedlyFailing = reviewedItems.filter((item) => item.totalReviewAttempts >= 2 && item.consecutiveReviewCorrect === 0 && item.reviewStatus !== "mastered");
  const averageStage = reviewedItems.length
    ? reviewedItems.reduce((sum, item) => sum + item.reviewStage, 0) / reviewedItems.length
    : 0;
  $("#analytics-due-now").textContent = buckets.dueNow.length;
  $("#analytics-next-seven").textContent = buckets.allWithinSevenDays.length;
  $("#analytics-failing").textContent = repeatedlyFailing.length;
  $("#analytics-mastered").textContent = buckets.mastered.length;
  $("#analytics-average-stage").textContent = `${averageStage.toFixed(1)} / 5`;
}

function renderPracticeReviewSummary() {
  const buckets = reviewBuckets();
  $("#practice-review-due-now").textContent = buckets.dueNow.length;
  $("#practice-review-due-today").textContent = buckets.dueToday.length;
  $("#practice-review-due-tomorrow").textContent = buckets.dueTomorrow.length;
  $("#practice-next-review").textContent = buckets.nextScheduled
    ? formatReviewDate(buckets.nextScheduled.nextReviewAt)
    : "No review scheduled";
  $("#practice-due-items").disabled = buckets.dueNow.length === 0;
}

function renderPracticeHistory() {
  const history = state.practiceHistory;
  $("#practice-history-count").textContent = `${history.length} session${history.length === 1 ? "" : "s"}`;
  $("#practice-history-empty").classList.toggle("hidden", history.length > 0);
  $("#practice-history-list").innerHTML = [...history].reverse().map((session) => `
    <details class="history-record" data-session-id="${escapeHtml(session.id)}">
      <summary>
        <div class="history-score"><strong>${session.correct} / ${session.total}</strong><span>${session.percentage}% correct · ${escapeHtml(session.sessionType || "normal")}</span></div>
        <div class="history-counts">
          <span>${session.answers.filter((answer) => answer.revealed).length} revealed</span>
          <span>${Number.isFinite(session.incorrect) ? session.incorrect : session.answers.filter((answer) => !answer.correct && !answer.skipped).length} incorrect</span>
          <span>${Number.isFinite(session.skippedCount) ? session.skippedCount : session.answers.filter((answer) => answer.skipped).length} skipped</span>
        </div>
        <time datetime="${escapeHtml(session.completedAt)}">${escapeHtml(new Date(session.completedAt).toLocaleString())}</time>
      </summary>
      <div class="history-record-body">
        <div class="history-actions">
          <button class="button secondary" data-history-action="review" type="button">Review mistakes</button>
          <button class="button secondary" data-history-action="retry" type="button">Practise incorrect items again</button>
          <button class="text-button danger-text" data-history-action="delete" type="button">Delete this record</button>
        </div>
        <div class="history-answers">
          ${session.answers.map((answer) => {
            const targetText = answer.targetText || answer.text || "";
            const mistake = !answer.correct || answer.revealed || answer.skipped;
            const resultLabel = answer.skipped ? "Skipped" : answer.revealed ? "Revealed" : answer.correct ? "Correct" : "Incorrect";
            const resultClass = answer.skipped ? "skipped" : answer.correct ? "correct" : "incorrect";
            return `
              <article class="history-answer ${mistake ? "history-mistake" : ""}" data-mistake="${mistake}">
                <div class="history-answer-heading">
                  <strong>${escapeHtml(targetText)}</strong>
                  <span class="history-result ${resultClass}">${resultLabel}</span>
                </div>
                <p><b>Your answer:</b> ${escapeHtml(answer.userAnswer || "—")}</p>
                <p><b>Pronunciation:</b> ${escapeHtml(formatPronunciation(answer.pronunciation) || "—")}</p>
                <p><b>Meaning:</b> ${escapeHtml(answer.meaning || "—")}</p>
                <p><b>Example:</b> ${escapeHtml(answer.example || "—")}</p>
                ${answer.reviewStatus ? `
                  <div class="history-review-schedule">
                    <p><b>Review status:</b> ${escapeHtml(reviewStatusLabel(answer))}</p>
                    <p><b>Next review:</b> ${escapeHtml(formatReviewDate(answer.nextReviewAt))}</p>
                    <p><b>Review stage:</b> ${Number(answer.reviewStage) || 0}</p>
                  </div>` : ""}
              </article>`;
          }).join("")}
        </div>
      </div>
    </details>
  `).join("");
  $("#clear-practice-history").disabled = history.length === 0;
}

function updateRecoveryPrompt() {
  const recovery = $("#practice-recovery");
  if (!hasUnfinishedSession()) {
    recovery.classList.add("hidden");
    return;
  }
  const active = state.activeSession;
  const total = active.sessionItemIds.length;
  const question = Math.min((Number(active.currentIndex) || 0) + 1, total);
  $("#recovery-summary").textContent = `Question ${question} of ${total} · ${Number(active.correctCount) || 0} correct so far`;
  recovery.classList.remove("hidden");
  $("#practice-builder").classList.add("hidden");
  $("#practice-session").classList.add("hidden");
  $("#session-complete").classList.add("hidden");
}

function practiceSettings() {
  return {
    scope: $("input[name='scope']:checked").value,
    topic: $("#practice-topic").value,
    meaning: $("#practice-meaning").value,
    source: $("#practice-source").value,
    types: [
      $("#practice-type-word").checked ? "Word" : null,
      $("#practice-type-expression").checked ? "Expression" : null,
    ].filter(Boolean),
    count: Math.max(1, Number($("#practice-count").value) || 20),
    order: $("#practice-order").value,
    rate: Number($("#voice-rate").value),
  };
}

function getPracticePool() {
  const settings = practiceSettings();
  return supportedLibrary().filter((item) => {
    if (!settings.types.includes(item.mainType)) return false;
    if (settings.scope === "topic" && (!settings.topic || item.topic !== settings.topic)) return false;
    if (settings.scope === "meaning" && (!settings.meaning || item.meaningGroup !== settings.meaning)) return false;
    if (settings.scope === "source" && (!settings.source || item.source !== settings.source)) return false;
    return true;
  });
}

function updatePracticeMatchCount() {
  if (!$("#practice-match-count")) return;
  const pool = getPracticePool();
  $("#practice-match-count").textContent = `${pool.length} matching item${pool.length === 1 ? "" : "s"}`;
  $("#start-practice").disabled = pool.length === 0;
}

function refreshPracticeOptions() {
  refreshAllFilterOptions();
  updatePracticeMatchCount();
  renderPracticeHistory();
  renderPracticeReviewSummary();
  if (state.session.length === 0) updateRecoveryPrompt();
}

function shuffle(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function startPractice() {
  const settings = practiceSettings();
  let pool = getPracticePool();
  if (settings.order === "random") pool = shuffle(pool);
  beginPracticeSession(pool.slice(0, Math.min(settings.count, pool.length)), settings, "normal");
}

function practiseDueItems() {
  const items = reviewBuckets().dueNow;
  if (items.length === 0) return;
  if (hasUnfinishedSession() && !window.confirm("Replace the unfinished session with a scheduled review?")) return;
  clearActiveSession();
  beginPracticeSession(items, {
    types: [...new Set(items.map((item) => item.mainType))],
    count: items.length,
    order: "saved",
    rate: Number($("#voice-rate").value) || 0.85,
  }, "scheduled-review");
}

function beginPracticeSession(items, settings, sessionType = "normal") {
  if (items.length === 0) return;
  state.session = [...items];
  state.sessionIndex = 0;
  state.sessionCorrect = 0;
  state.answered = false;
  state.sessionAnswers = [];
  state.sessionStartedAt = new Date().toISOString();
  state.currentSessionType = ["normal", "mistake-round", "scheduled-review"].includes(sessionType) ? sessionType : "normal";
  state.activeSession = {
    version: 1,
    status: "active",
    sessionItemIds: state.session.map((item) => item.id),
    currentIndex: 0,
    correctCount: 0,
    answered: false,
    currentInput: "",
    answers: [],
    sessionType: state.currentSessionType,
    settings: activeSessionSettings(settings),
    startedAt: state.sessionStartedAt,
    updatedAt: state.sessionStartedAt,
  };
  saveLibrary();
  saveActiveSession();
  applyStoredPracticeSettings(state.activeSession.settings);
  $("#practice-recovery").classList.add("hidden");
  $("#practice-builder").classList.add("hidden");
  $("#session-complete").classList.add("hidden");
  $("#practice-session").classList.remove("hidden");
  showQuestion();
}

function resumeActiveSession() {
  if (!hasUnfinishedSession()) return;
  if (state.session.length === 0 && !restoreActiveSessionState()) return;
  applyStoredPracticeSettings(state.activeSession.settings);
  $("#practice-recovery").classList.add("hidden");
  $("#practice-builder").classList.add("hidden");
  $("#session-complete").classList.add("hidden");
  $("#practice-session").classList.remove("hidden");
  showQuestion({ restore: true, speak: false });
  persistActiveSession();
}

function startNewSession() {
  if (hasUnfinishedSession() && !window.confirm("Start a new session and discard the unfinished progress?")) return;
  discardActiveSession();
}

function discardActiveSession() {
  clearActiveSession();
  state.session = [];
  state.sessionAnswers = [];
  state.answered = false;
  $("#practice-recovery").classList.add("hidden");
  $("#practice-session").classList.add("hidden");
  $("#session-complete").classList.add("hidden");
  $("#practice-builder").classList.remove("hidden");
  updatePracticeMatchCount();
}

function currentQuestion() {
  return state.session[state.sessionIndex];
}

function showQuestion({ restore = false, speak = true } = {}) {
  if (!restore) state.answered = false;
  const item = currentQuestion();
  $("#session-progress").textContent = `Question ${state.sessionIndex + 1} of ${state.session.length}`;
  $("#session-score").textContent = `${state.sessionCorrect} correct`;
  $("#session-type").textContent = item.mainType;
  const savedAnswer = restore && state.answered
    ? [...state.sessionAnswers].reverse().find((answer) => answer.itemId === item.id)
    : null;
  if (savedAnswer) {
    $("#answer-input").value = savedAnswer.userAnswer;
    $("#answer-input").disabled = true;
    renderAnswerFeedback(item, savedAnswer);
    $("#check-answer").classList.add("hidden");
    $("#next-question").classList.remove("hidden");
    $("#next-question").focus();
  } else {
    state.answered = false;
    $("#answer-input").value = restore ? state.activeSession?.currentInput || "" : "";
    $("#answer-input").disabled = false;
    $("#answer-feedback").className = "answer-feedback hidden";
    $("#check-answer").classList.remove("hidden");
    $("#next-question").classList.add("hidden");
    setTimeout(() => {
      if (speak) speakCurrent();
      $("#answer-input").focus();
    }, 250);
  }
}

function speakCurrent() {
  const item = currentQuestion();
  if (!item || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(item.text);
  utterance.lang = "en-US";
  utterance.rate = Number($("#voice-rate").value);
  const voices = speechSynthesis.getVoices();
  const preferred = voices.find((voice) => voice.lang === "en-US") || voices.find((voice) => voice.lang.startsWith("en"));
  if (preferred) utterance.voice = preferred;
  speechSynthesis.speak(utterance);
}

function renderAnswerFeedback(item, answerRecord) {
  const contractionVariationAccepted = Boolean(answerRecord.contractionVariationAccepted);
  const feedback = $("#answer-feedback");
  feedback.className = `answer-feedback ${answerRecord.correct ? "correct" : "incorrect"}`;
  const pronunciation = formatPronunciation(item.pronunciation);
  feedback.innerHTML = `
    <strong>${answerRecord.correct ? contractionVariationAccepted ? "Correct — contraction variation accepted." : "Correct." : answerRecord.revealed ? "Answer revealed." : "Not quite."}</strong>
    <dl class="feedback-details">
      <div><dt>Text:</dt><dd>${escapeHtml(item.text)}${pronunciation ? ` <span class="feedback-pronunciation">${escapeHtml(pronunciation)}</span>` : ""}</dd></div>
      <div><dt>Meaning:</dt><dd>${escapeHtml(item.meaning || "—")}</dd></div>
      <div><dt>Example:</dt><dd>${escapeHtml(item.example || "—")}</dd></div>
    </dl>`;
}

function updateItemLearningStatistics(item, answerRecord) {
  item.attemptCount = (Number(item.attemptCount) || 0) + 1;
  if (answerRecord.correct) item.correctCount = (Number(item.correctCount) || 0) + 1;
  else item.incorrectCount = (Number(item.incorrectCount) || 0) + 1;
  if (answerRecord.revealed) item.revealCount = (Number(item.revealCount) || 0) + 1;
  item.lastPracticedAt = answerRecord.answeredAt;
  item.lastResult = answerRecord.skipped ? "skipped" : answerRecord.revealed ? "revealed" : answerRecord.correct ? "correct" : "incorrect";
}

function checkAnswer(revealed = false) {
  if (state.answered) return;
  const item = currentQuestion();
  const answer = $("#answer-input").value;
  const exactMatch = normalizeBasic(answer) === normalizeBasic(item.text);
  const equivalentMatch = normalizeAnswerForComparison(answer) === normalizeAnswerForComparison(item.text);
  const correct = !revealed && (exactMatch || equivalentMatch);
  state.answered = true;
  if (correct) state.sessionCorrect += 1;
  const answerRecord = {
    id: uid(),
    itemId: item.id,
    targetText: item.text,
    userAnswer: answer,
    correct,
    exactMatch,
    contractionVariationAccepted: correct && !exactMatch && equivalentMatch,
    revealed: Boolean(revealed),
    skipped: false,
    answeredAt: new Date().toISOString(),
  };
  state.sessionAnswers.push(answerRecord);
  updateItemLearningStatistics(item, answerRecord);
  updateReviewScheduleForAnswer(item, answerRecord);
  saveLibrary();
  renderPracticeReviewSummary();
  renderAnswerFeedback(item, answerRecord);
  $("#answer-input").disabled = true;
  $("#session-score").textContent = `${state.sessionCorrect} correct`;
  $("#check-answer").classList.add("hidden");
  $("#next-question").classList.remove("hidden");
  $("#next-question").focus();
  persistActiveSession();
}

function skipCurrentQuestion() {
  if (!currentQuestion()) return;
  if (state.answered) {
    nextQuestion();
    return;
  }
  const item = currentQuestion();
  const answerRecord = {
    id: uid(),
    itemId: item.id,
    targetText: item.text,
    userAnswer: $("#answer-input").value,
    correct: false,
    exactMatch: false,
    contractionVariationAccepted: false,
    revealed: false,
    skipped: true,
    answeredAt: new Date().toISOString(),
  };
  state.answered = true;
  state.sessionAnswers.push(answerRecord);
  updateItemLearningStatistics(item, answerRecord);
  updateReviewScheduleForAnswer(item, answerRecord);
  saveLibrary();
  renderPracticeReviewSummary();
  $("#answer-input").value = "";
  persistActiveSession();
  nextQuestion();
}

function practiceSessionIsActive() {
  const practiceSession = $("#practice-session");
  return Boolean(practiceSession && !practiceSession.classList.contains("hidden") && currentQuestion());
}

function handlePracticeSessionKeydown(event) {
  if (event.repeat || !practiceSessionIsActive()) return;
  if (document.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) return;
  if (event.key === "Control") {
    ctrlPressedAlone = true;
    return;
  }
  if (event.ctrlKey) ctrlPressedAlone = false;
  if (event.key === "Enter") {
    event.preventDefault();
    state.answered ? nextQuestion() : checkAnswer(false);
  } else if (event.key === "Escape") {
    event.preventDefault();
    skipCurrentQuestion();
  }
}

function handlePracticeSessionKeyup(event) {
  if (event.key !== "Control") return;
  const shouldReplay = ctrlPressedAlone && practiceSessionIsActive() &&
    !document.querySelector("dialog[open], [role='dialog'][aria-modal='true']");
  ctrlPressedAlone = false;
  if (shouldReplay) speakCurrent();
}

function nextQuestion() {
  if (state.sessionIndex + 1 >= state.session.length) {
    completeSession();
    return;
  }
  state.sessionIndex += 1;
  showQuestion();
  persistActiveSession();
}

function completeSession() {
  speechSynthesis.cancel();
  $("#practice-session").classList.add("hidden");
  $("#session-complete").classList.remove("hidden");
  const total = state.session.length;
  const percent = Math.round((state.sessionCorrect / total) * 100);
  const skippedCount = state.sessionAnswers.filter((answer) => answer.skipped).length;
  const incorrect = state.sessionAnswers.filter((answer) => !answer.correct && !answer.skipped).length;
  const completedAt = new Date().toISOString();
  const itemsById = new Map(state.library.map((item) => [item.id, item]));
  const completedAnswers = state.sessionAnswers.map((answer) => {
    const item = itemsById.get(answer.itemId) || {};
    return {
      ...answer,
      pronunciation: item.pronunciation || "",
      meaning: item.meaning || "",
      example: item.example || "",
    };
  });
  const completedSessionId = uid();
  state.practiceHistory.push({
    id: completedSessionId,
    startedAt: state.sessionStartedAt || completedAt,
    completedAt,
    total,
    correct: state.sessionCorrect,
    incorrect,
    skippedCount,
    percentage: percent,
    sessionType: state.currentSessionType,
    settings: { ...state.activeSession.settings },
    answers: completedAnswers,
  });
  state.practiceHistory = state.practiceHistory.slice(-100);
  savePracticeHistory();
  clearActiveSession();
  state.lastCompletedSessionId = completedSessionId;
  renderPracticeHistory();
  renderPracticeReviewSummary();
  $("#completion-score").textContent = `${state.sessionCorrect} / ${total}`;
  $("#completion-title").textContent = percent >= 85 ? "Strong result" : percent >= 60 ? "Useful practice" : "Review recommended";
  $("#completion-message").textContent = `${percent}% correct. Repeat difficult words and expressions to strengthen recall.`;
  renderCompletionMistakeActions(state.practiceHistory[state.practiceHistory.length - 1]);
}

function renderCompletionMistakeActions(completedSession) {
  const mistakeCount = completedSession.sessionType === "normal"
    ? completedSession.answers.filter((answer) => !answer.correct || answer.revealed || answer.skipped).length
    : 0;
  $("#mistake-round-summary").textContent = `You have ${mistakeCount} incorrect item${mistakeCount === 1 ? "" : "s"}.`;
  $("#mistake-round-actions").classList.toggle("hidden", mistakeCount === 0);
}

function startImmediateMistakeRound() {
  const completedSession = state.practiceHistory.find((session) => session.id === state.lastCompletedSessionId);
  if (!completedSession) return;
  startMistakeSessionFromHistory(completedSession);
}

function startMistakeSessionFromHistory(historicalSession) {
  const retryIds = [...new Set(historicalSession.answers
    .filter((answer) => !answer.correct || answer.revealed || answer.skipped)
    .map((answer) => answer.itemId))];
  const itemsById = new Map(state.library.map((item) => [item.id, item]));
  const items = retryIds.map((id) => itemsById.get(id)).filter((item) => item && SUPPORTED_TYPES.has(item.mainType));
  if (items.length === 0) {
    window.alert("No incorrect, revealed, or skipped items from this session remain in the Library.");
    return;
  }
  if (hasUnfinishedSession() && !window.confirm("Replace the unfinished session with this mistake-practice session?")) return;
  clearActiveSession();
  beginPracticeSession(items, {
    types: [...new Set(items.map((item) => item.mainType))],
    count: items.length,
    order: "saved",
    rate: Number(historicalSession.settings?.rate) || 0.85,
  }, "mistake-round");
}

function reviewMistakesLater() {
  state.session = [];
  $("#session-complete").classList.add("hidden");
  showView("review-queue-view");
}

function finishCompletedSession() {
  state.session = [];
  state.sessionAnswers = [];
  $("#session-complete").classList.add("hidden");
  $("#practice-builder").classList.remove("hidden");
  refreshPracticeOptions();
}

function endSession() {
  speechSynthesis.cancel();
  persistActiveSession();
  $("#practice-session").classList.add("hidden");
  $("#session-complete").classList.add("hidden");
  state.session = [];
  if (hasUnfinishedSession()) updateRecoveryPrompt();
  else $("#practice-builder").classList.remove("hidden");
}

function reviewHistoryMistakes(record) {
  record.open = true;
  record.classList.toggle("mistakes-only");
  const button = $("[data-history-action='review']", record);
  button.textContent = record.classList.contains("mistakes-only") ? "Show all answers" : "Review mistakes";
}

function retryIncorrectItems(sessionId) {
  const historicalSession = state.practiceHistory.find((session) => session.id === sessionId);
  if (!historicalSession) return;
  startMistakeSessionFromHistory(historicalSession);
}

function deletePracticeHistoryRecord(sessionId) {
  if (!window.confirm("Delete this practice record?")) return;
  state.practiceHistory = state.practiceHistory.filter((session) => session.id !== sessionId);
  savePracticeHistory();
  renderPracticeHistory();
}

function clearPracticeHistory() {
  if (state.practiceHistory.length === 0 || !window.confirm("Clear all practice history? This cannot be undone.")) return;
  state.practiceHistory = [];
  savePracticeHistory();
  renderPracticeHistory();
}

function bindEvents() {
  $$(".nav-button").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
  $$(".jump-to-add-material").forEach((button) => button.addEventListener("click", () => showView("add-material-view")));
  $$(".jump-to-import").forEach((button) => button.addEventListener("click", () => showView("import-view")));

  $("#manual-entry-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveManualEntry(false);
  });
  $("#manual-save-another").addEventListener("click", () => saveManualEntry(true));
  $("#manual-clear").addEventListener("click", () => clearManualEntry());
  $("#manual-type").addEventListener("change", updateManualType);
  ["manual-text", "manual-pronunciation", "manual-meaning", "manual-example"].forEach((id) => {
    $("#" + id).addEventListener("input", () => {
      $("#" + id).removeAttribute("aria-invalid");
      hideManualEntryStatus();
      updateManualPreview();
    });
  });

  ["library-search", "library-type-filter"]
    .forEach((id) => $("#" + id).addEventListener("input", renderLibrary));

  $("#library-table-body").addEventListener("change", (event) => {
    if (!event.target.classList.contains("library-row-check")) return;
    const id = event.target.closest("tr").dataset.id;
    const item = state.library.find((entry) => entry.id === id);
    if (item) item._selected = event.target.checked;
    renderLibrary();
  });

  $("#library-select-all").addEventListener("change", (event) => {
    const ids = new Set(filteredLibrary().map((item) => item.id));
    state.library.forEach((item) => { if (ids.has(item.id)) item._selected = event.target.checked; });
    renderLibrary();
  });

  $("#delete-library-selected").addEventListener("click", deleteSelectedLibraryItems);
  $("#export-json").addEventListener("click", exportJson);
  $("#export-csv").addEventListener("click", exportCsv);
  $("#export-backup").addEventListener("click", exportFullBackup);
  $("#restore-backup").addEventListener("click", () => $("#restore-backup-input").click());
  $("#restore-backup-input").addEventListener("change", (event) => {
    if (event.target.files[0]) restoreFullBackup(event.target.files[0]);
  });

  const fileInput = $("#file-input");
  fileInput.addEventListener("change", () => fileInput.files[0] && extractFile(fileInput.files[0]));
  const dropZone = $("#drop-zone");
  ["dragenter", "dragover"].forEach((name) => dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  }));
  ["dragleave", "drop"].forEach((name) => dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  }));
  dropZone.addEventListener("drop", (event) => event.dataTransfer.files[0] && extractFile(event.dataTransfer.files[0]));

  $("#extract-pasted-text").addEventListener("click", () => {
    const text = $("#paste-input").value.trim();
    if (!text) {
      setNotice("Paste some text before extracting.", "warning");
      return;
    }
    receiveExtracted(extractTextInBrowser(text, "Pasted text"), "Pasted text");
  });

  $$(".filter-chip").forEach((chip) => chip.addEventListener("click", () => {
    state.reviewFilter = chip.dataset.reviewFilter;
    renderReview();
  }));

  $("#review-table-body").addEventListener("change", (event) => {
    const row = event.target.closest("tr");
    if (!row) return;
    const item = state.extracted.find((entry) => entry.id === row.dataset.id);
    if (!item) return;
    if (event.target.classList.contains("review-check")) item.selected = event.target.checked;
    if (event.target.dataset.field) updateExtractedItem(row.dataset.id, event.target.dataset.field, event.target.value);
    else renderReview();
  });

  $("#review-table-body").addEventListener("input", (event) => {
    if (!event.target.dataset.field) return;
    const row = event.target.closest("tr");
    const item = state.extracted.find((entry) => entry.id === row.dataset.id);
    if (item) item[event.target.dataset.field] = event.target.value;
  });

  $("#review-select-all").addEventListener("click", () => { state.extracted.forEach((item) => item.selected = true); renderReview(); });
  $("#review-select-none").addEventListener("click", () => { state.extracted.forEach((item) => item.selected = false); renderReview(); });
  $("#save-reviewed").addEventListener("click", saveReviewedItems);

  $$('input[name="scope"], #practice-topic, #practice-meaning, #practice-source, #practice-type-word, #practice-type-expression, #practice-count, #practice-order')
    .forEach((element) => element.addEventListener("change", updatePracticeMatchCount));

  $("#voice-rate").addEventListener("input", (event) => {
    $("#voice-rate-output").value = `${Number(event.target.value).toFixed(2)}×`;
    persistActiveSession();
  });

  $("#start-practice").addEventListener("click", startPractice);
  $("#practice-due-items").addEventListener("click", practiseDueItems);
  $("[data-view-action='practise-due']").addEventListener("click", practiseDueItems);
  $("#backfill-review-queue").addEventListener("click", () => backfillReviewQueueFromHistory({ notify: true }));
  $("#resume-session").addEventListener("click", resumeActiveSession);
  $("#start-new-session").addEventListener("click", startNewSession);
  $("#discard-session").addEventListener("click", discardActiveSession);
  $("#play-audio").addEventListener("click", speakCurrent);
  $("#replay-audio").addEventListener("click", speakCurrent);
  $("#check-answer").addEventListener("click", () => checkAnswer(false));
  $("#reveal-answer").addEventListener("click", () => checkAnswer(true));
  $("#next-question").addEventListener("click", nextQuestion);
  $("#end-session").addEventListener("click", endSession);
  $("#restart-practice").addEventListener("click", startPractice);
  $("#return-builder").addEventListener("click", endSession);
  $("#review-mistakes-now").addEventListener("click", startImmediateMistakeRound);
  $("#review-mistakes-later").addEventListener("click", reviewMistakesLater);
  $("#finish-practice").addEventListener("click", finishCompletedSession);
  $("#clear-practice-history").addEventListener("click", clearPracticeHistory);
  $("#practice-history-list").addEventListener("click", (event) => {
    const actionButton = event.target.closest("[data-history-action]");
    if (!actionButton) return;
    event.preventDefault();
    event.stopPropagation();
    const record = actionButton.closest(".history-record");
    const sessionId = record?.dataset.sessionId;
    if (actionButton.dataset.historyAction === "review") reviewHistoryMistakes(record);
    if (actionButton.dataset.historyAction === "retry") retryIncorrectItems(sessionId);
    if (actionButton.dataset.historyAction === "delete") deletePracticeHistoryRecord(sessionId);
  });
  $("#answer-input").addEventListener("input", scheduleActiveSessionInputSave);
  $("#practice-session").addEventListener("keydown", handlePracticeSessionKeydown);
  $("#practice-session").addEventListener("keyup", handlePracticeSessionKeyup);
  window.addEventListener("beforeunload", persistActiveSession);
}

function init() {
  state.library = state.library.map((item) => normalizeItem(item));
  backfillReviewQueueFromHistory();
  restoreActiveSessionState();
  bindEvents();
  if (hasUnfinishedSession()) applyStoredPracticeSettings(state.activeSession.settings);
  updateManualType();
  renderLibrary();
  refreshPracticeOptions();
  renderPracticeHistory();
  renderPracticeReviewSummary();
  renderReviewQueue();
  if (hasUnfinishedSession()) showView("practice-view");
  checkServer();
}

document.addEventListener("DOMContentLoaded", init);
