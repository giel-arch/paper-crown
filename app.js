import { MAX_ENTRY_CHARS, MODEL, SHOW_SIZE } from "./challenges.js";
import {
    CRITERIA,
    JUDGE_SYSTEM_PROMPT,
    ROUND_MAX,
    buildJudgePrompt,
    cleanEntry,
    countWords,
    crownFor,
    extractAssistantContent,
    formatDateKey,
    msUntilNextUtcMidnight,
    parseJudgeResponse,
    percentFor,
    pickPracticeShow,
    pickShow,
    sanitizeRounds,
    showKeyFor,
    totalFor,
    utcDateKey,
    validateEntry,
} from "./game-logic.js";

const API_URL = "https://gen.pollinations.ai/v1/chat/completions";
const STORAGE_PREFIX = "paper-crown:v1:daily:";
const APP_URL = "https://paper-crown.pollinations.app";
const REQUEST_TIMEOUT_MS = 45_000;

class AppError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "AppError";
        this.code = code;
    }
}

const dom = {};
let activeMode = "daily";
let apiKey = null;
let busy = false;
let phase = "input";
let uiError = "";
let activeJudgement = null;
let pendingEntry = "";
let toastTimer = null;
let rolloverTimer = null;
let rolloverPending = false;
let daily = { dateKey: utcDateKey(), show: [], rounds: [] };
let practice = null;

function loadDailyRounds(dateKey, show) {
    try {
        const raw = localStorage.getItem(STORAGE_PREFIX + dateKey);
        if (!raw) return [];
        const saved = JSON.parse(raw);
        if (!saved || saved.showKey !== showKeyFor(show)) return [];
        return sanitizeRounds(saved.rounds, show);
    } catch {
        return [];
    }
}

function createDailyState(dateKey) {
    const show = pickShow(dateKey);
    return {
        dateKey,
        show,
        rounds: loadDailyRounds(dateKey, show),
    };
}

function createPracticeState() {
    const excluded = daily?.show?.map((item) => item.id) ?? [];
    return {
        show: pickPracticeShow(excluded, SHOW_SIZE),
        rounds: [],
    };
}

function saveDaily() {
    try {
        localStorage.setItem(
            STORAGE_PREFIX + daily.dateKey,
            JSON.stringify({
                showKey: showKeyFor(daily.show),
                rounds: daily.rounds,
            }),
        );
    } catch {
        // The contest still works when storage is unavailable (private mode, etc.).
    }
}

function activeState() {
    if (activeMode === "daily") return daily;
    if (!practice) practice = createPracticeState();
    return practice;
}

function resetPhaseForState() {
    activeJudgement = null;
    pendingEntry = "";
    uiError = "";
    const state = activeState();
    phase = state.rounds.length >= state.show.length ? "summary" : "input";
    if (dom.entryInput) dom.entryInput.value = "";
}

function applyDailyRollover() {
    if (busy) {
        rolloverPending = true;
        return false;
    }
    rolloverPending = false;
    const nextKey = utcDateKey();
    if (nextKey === daily.dateKey) return false;
    daily = createDailyState(nextKey);
    if (activeMode === "daily") {
        resetPhaseForState();
        render();
        showToast("A new Main Stage has arrived");
    } else {
        render();
    }
    return true;
}

function scheduleDailyRollover() {
    window.clearTimeout(rolloverTimer);
    const delay = msUntilNextUtcMidnight(new Date()) + 1000;
    rolloverTimer = window.setTimeout(() => {
        applyDailyRollover();
        scheduleDailyRollover();
    }, delay);
}

function setError(message) {
    uiError = message;
    renderError();
}

function renderError() {
    if (!dom.entryError) return;
    dom.entryError.hidden = !uiError;
    dom.entryError.textContent = uiError;
    if (uiError) dom.entryInput.setAttribute("aria-invalid", "true");
    else dom.entryInput.removeAttribute("aria-invalid");
}

function errorDetail(payload) {
    const raw =
        payload?.error?.message ??
        payload?.message ??
        payload?.error_description;
    return typeof raw === "string" ? raw : "";
}

async function requestJudgement(challenge, entry) {
    if (!apiKey) {
        throw new AppError(
            "connect",
            "Connect your Pollinations account first — use Connect Pollinations in the header.",
        );
    }
    const options = {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: MODEL,
            max_tokens: 320,
            reasoning_effort: "low",
            response_format: { type: "json_object" },
            messages: [
                { role: "system", content: JUDGE_SYSTEM_PROMPT },
                { role: "user", content: buildJudgePrompt(challenge, entry) },
            ],
        }),
    };
    if (typeof AbortSignal.timeout === "function") {
        options.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    }
    let response;
    try {
        response = await fetch(API_URL, options);
    } catch (error) {
        throw new AppError(
            "network",
            error?.name === "TimeoutError" || error?.name === "AbortError"
                ? "The judge took too long to answer. Try submitting again."
                : "Could not reach Pollinations. Check your connection and try again.",
        );
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const detail = errorDetail(payload);
        if (response.status === 401 || response.status === 403) {
            throw new AppError(
                "auth",
                "Pollinations rejected this key. Disconnect and connect again.",
            );
        }
        if (response.status === 402) {
            throw new AppError(
                "balance",
                detail || "Not enough Pollinations balance for this request.",
            );
        }
        if (response.status === 429) {
            throw new AppError(
                "rate",
                detail || "Rate limited by Pollinations. Wait a moment and try again.",
            );
        }
        throw new AppError(
            "api",
            detail || `Pollinations returned HTTP ${response.status}.`,
        );
    }
    try {
        return parseJudgeResponse(extractAssistantContent(payload));
    } catch {
        throw new AppError(
            "invalid",
            "The judge's reply was not a scorecard. Try submitting again.",
        );
    }
}

function highlightConnect() {
    window.scrollTo({ top: 0, behavior: "smooth" });
    dom.connectWrap.classList.remove("pulse-attention");
    // Force a reflow so the animation can replay on consecutive clicks.
    void dom.connectWrap.offsetWidth;
    dom.connectWrap.classList.add("pulse-attention");
    window.setTimeout(
        () => dom.connectWrap.classList.remove("pulse-attention"),
        1000,
    );
}

function renderWordCount() {
    if (phase !== "input") return;
    const state = activeState();
    const challenge = state.show[state.rounds.length];
    if (!challenge) return;
    const words = countWords(dom.entryInput.value);
    dom.wordCount.textContent = `${words} / ${challenge.wordLimit} words`;
    dom.wordCount.classList.toggle("is-over", words > challenge.wordLimit);
}

function handleInput() {
    if (uiError) {
        uiError = "";
        renderError();
    }
    renderWordCount();
}

async function handleSubmit(event) {
    event.preventDefault();
    if (busy || phase !== "input") return;
    if (activeMode === "daily" && utcDateKey() !== daily.dateKey) {
        applyDailyRollover();
        return;
    }
    const state = activeState();
    const challenge = state.show[state.rounds.length];
    if (!challenge) return;
    const entry = cleanEntry(dom.entryInput.value);
    const validation = validateEntry(entry, challenge);
    if (validation) {
        setError(validation);
        dom.entryInput.focus();
        return;
    }
    if (!apiKey) {
        setError(
            "Connect your Pollinations account first — use the Connect Pollinations button in the header.",
        );
        highlightConnect();
        return;
    }
    setError("");
    busy = true;
    phase = "judging";
    pendingEntry = entry;
    render();
    let succeeded = false;
    try {
        const judgement = await requestJudgement(challenge, entry);
        state.rounds.push({
            challengeId: challenge.id,
            text: entry,
            judgement,
        });
        if (state === daily) saveDaily();
        activeJudgement = { challenge, text: entry, judgement };
        phase = "verdict";
        pendingEntry = "";
        dom.entryInput.value = "";
        succeeded = true;
    } catch (error) {
        setError(
            error instanceof AppError
                ? error.message
                : "Something went wrong while the judge was reading. Try again.",
        );
        phase = "input";
        pendingEntry = "";
    } finally {
        busy = false;
        if (rolloverPending) applyDailyRollover();
        render();
        if (succeeded && phase === "verdict") {
            dom.verdictTitle.focus({ preventScroll: true });
        } else if (phase === "input" && uiError) {
            dom.entryInput.focus();
        }
    }
}

function handleNext() {
    if (busy || phase !== "verdict") return;
    activeJudgement = null;
    const state = activeState();
    if (state.rounds.length >= state.show.length) phase = "summary";
    else {
        phase = "input";
        dom.entryInput.value = "";
    }
    render();
    if (phase === "summary") {
        dom.summaryTitle.focus({ preventScroll: true });
    } else {
        dom.entryInput.focus();
    }
}

function switchMode(mode) {
    if (busy || mode === activeMode) return;
    if (mode === "practice" && !practice) practice = createPracticeState();
    activeMode = mode;
    resetPhaseForState();
    render();
    if (phase === "summary") {
        dom.summaryTitle.focus({ preventScroll: true });
    } else if (phase === "input") {
        dom.entryInput.focus();
    }
}

function handleNewBill() {
    if (busy || activeMode !== "practice") return;
    practice = createPracticeState();
    resetPhaseForState();
    render();
    dom.entryInput.focus();
}

function renderSummaryRounds(rounds, show) {
    const fragment = document.createDocumentFragment();
    rounds.forEach((round, index) => {
        const challenge = show[index];
        const item = document.createElement("li");
        item.className = "summary-round";

        const head = document.createElement("div");
        head.className = "summary-round-head";
        const label = document.createElement("span");
        label.className = "summary-round-label";
        label.textContent = `${index + 1}. ${challenge.category}`;
        const score = document.createElement("strong");
        score.className = "summary-round-score";
        score.textContent = `${round.judgement.total}/${ROUND_MAX}`;
        head.append(label, score);

        const prompt = document.createElement("p");
        prompt.className = "summary-round-prompt";
        prompt.textContent = challenge.prompt;

        const entry = document.createElement("blockquote");
        entry.className = "summary-round-entry";
        entry.textContent = `“${round.text}”`;

        const verdict = document.createElement("p");
        verdict.className = "summary-round-verdict";
        verdict.textContent = round.judgement.verdict;

        item.append(head, prompt, entry, verdict);
        fragment.append(item);
    });
    dom.summaryRounds.replaceChildren(fragment);
}

function renderScorecard(state) {
    const fragment = document.createDocumentFragment();
    state.show.forEach((challenge, index) => {
        const round = state.rounds[index];
        const item = document.createElement("li");
        item.className = "scorecard-row";
        if (round) item.classList.add("is-done");
        else if (index === state.rounds.length && phase !== "summary") {
            item.classList.add("is-current");
        } else {
            item.classList.add("is-upcoming");
        }

        const indexBadge = document.createElement("span");
        indexBadge.className = "scorecard-index";
        indexBadge.textContent = round ? "✓" : String(index + 1);

        const main = document.createElement("div");
        main.className = "scorecard-main";
        const category = document.createElement("span");
        category.className = "scorecard-category";
        category.textContent = challenge.category;
        const status = document.createElement("span");
        status.className = "scorecard-status";
        if (round) status.textContent = `Scored ${round.judgement.total}/${ROUND_MAX}`;
        else if (index === state.rounds.length && phase !== "summary") {
            status.textContent = "On stage now";
        } else {
            status.textContent = "Waiting in the wings";
        }
        main.append(category, status);

        const score = document.createElement("strong");
        score.className = "scorecard-score";
        score.textContent = round ? String(round.judgement.total) : "—";

        item.append(indexBadge, main, score);
        fragment.append(item);
    });
    dom.scorecardList.replaceChildren(fragment);
    const total = totalFor(state.rounds);
    dom.scorecardTotal.textContent = `${total} / ${state.show.length * ROUND_MAX}`;
}

function renderConnection() {
    const online = Boolean(apiKey);
    dom.statusDot.classList.toggle("is-online", online);
    dom.statusLabel.textContent = online ? "Connected" : "Not connected";
    dom.connectionStatus.textContent = online
        ? "Connected. Your judgements are billed to your Pollinations balance or quest credit; the key stays in this tab."
        : "Use Connect Pollinations in the header to start. Your key is held in sessionStorage by the official <polli-connect> widget.";
}

function render() {
    const state = activeState();
    if (phase === "input" && state.rounds.length >= state.show.length) {
        phase = "summary";
    }
    if (phase === "verdict" && !activeJudgement) {
        phase =
            state.rounds.length >= state.show.length ? "summary" : "input";
    }

    if (activeMode === "daily") {
        dom.heroLabel.textContent = "Today's Main Stage";
        dom.dateLabel.textContent = formatDateKey(daily.dateKey);
    } else {
        dom.heroLabel.textContent = "Open Mic";
        dom.dateLabel.textContent = "a fresh random bill";
    }
    dom.dateLabel.hidden = false;

    dom.dailyTab.classList.toggle("is-active", activeMode === "daily");
    dom.practiceTab.classList.toggle("is-active", activeMode === "practice");
    dom.dailyTab.setAttribute(
        "aria-selected",
        String(activeMode === "daily"),
    );
    dom.practiceTab.setAttribute(
        "aria-selected",
        String(activeMode === "practice"),
    );
    dom.dailyTab.disabled = busy;
    dom.practiceTab.disabled = busy;
    dom.contestPanel.setAttribute(
        "aria-labelledby",
        activeMode === "daily" ? "daily-tab" : "practice-tab",
    );

    if (phase === "summary") {
        dom.modeBadge.textContent = "Final scorecard";
    } else if (phase === "verdict") {
        dom.modeBadge.textContent = `Round ${state.rounds.length} of ${state.show.length}`;
    } else {
        dom.modeBadge.textContent = `Round ${state.rounds.length + 1} of ${state.show.length}`;
    }

    dom.briefPanel.hidden = phase !== "input";
    dom.judgingPanel.hidden = phase !== "judging";
    dom.verdictPanel.hidden = phase !== "verdict";
    dom.summaryPanel.hidden = phase !== "summary";

    if (phase === "input") {
        const challenge = state.show[state.rounds.length];
        dom.categoryLabel.textContent = challenge.category;
        dom.roundLabel.textContent = `Round ${state.rounds.length + 1} of ${state.show.length}`;
        dom.challengePrompt.textContent = challenge.prompt;
        dom.challengeHint.textContent = challenge.hint;
        dom.wordLimit.textContent = `Up to ${challenge.wordLimit} words, ${MAX_ENTRY_CHARS} characters max.`;
        dom.entryInput.maxLength = MAX_ENTRY_CHARS;
        dom.entryInput.disabled = busy;
        dom.judgeButton.disabled = busy;
        dom.judgeLabel.textContent = busy ? "Judging…" : "Submit to the judge";
        dom.connectBanner.hidden = Boolean(apiKey);
        renderWordCount();
        renderError();
    } else if (phase === "judging") {
        dom.judgingEntry.textContent = pendingEntry ? `“${pendingEntry}”` : "";
    } else if (phase === "verdict") {
        const { challenge, text, judgement } = activeJudgement;
        const percent = percentFor(judgement.total, 1);
        const band = crownFor(percent);
        dom.verdictTotal.textContent = String(judgement.total);
        dom.verdictBand.textContent = band.label;
        dom.verdictSeal.dataset.tone = band.tone;
        dom.verdictTitle.textContent = band.title;
        dom.verdictText.textContent = judgement.verdict;
        dom.verdictHighlight.textContent = judgement.highlight;
        dom.verdictHighlightWrap.hidden = !judgement.highlight;
        for (const { key } of CRITERIA) {
            const score = judgement.scores[key];
            dom.criterionScores[key].textContent = String(score);
            dom.criterionBars[key].style.setProperty(
                "--score-width",
                `${score * 10}%`,
            );
        }
        dom.verdictEntryCategory.textContent = `${challenge.category} · Round ${state.rounds.length}`;
        dom.verdictEntryText.textContent = `“${text}”`;
        dom.nextLabel.textContent =
            state.rounds.length >= state.show.length
                ? "See final score"
                : `Next challenge · round ${state.rounds.length + 1}`;
    } else if (phase === "summary") {
        const total = totalFor(state.rounds);
        const percent = percentFor(total, state.rounds.length);
        const band = crownFor(percent);
        dom.summaryTotal.textContent = String(total);
        dom.summaryOut.textContent = `/ ${state.show.length * ROUND_MAX}`;
        dom.summaryBand.textContent = band.label;
        dom.summarySeal.dataset.tone = band.tone;
        dom.summaryKicker.textContent =
            activeMode === "daily" ? "Main Stage complete" : "Open Mic complete";
        dom.summaryTitle.textContent = band.title;
        dom.summaryPercent.textContent = `${percent}%`;
        dom.newBillButton.hidden = activeMode !== "practice";
        dom.summaryNote.hidden = activeMode !== "daily";
        dom.shareButton.textContent =
            activeMode === "daily" ? "Copy result" : "Copy open mic result";
        renderSummaryRounds(state.rounds, state.show);
    }

    renderScorecard(state);
    renderConnection();
}

async function copyText(text) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Fall through to the older copy path.
    }
    try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        return copied;
    } catch {
        return false;
    }
}

async function handleShare() {
    const state = activeState();
    const total = totalFor(state.rounds);
    const percent = percentFor(total, state.rounds.length);
    const band = crownFor(percent);
    const heading =
        activeMode === "daily"
            ? `Paper Crown · Main Stage · ${formatDateKey(daily.dateKey)}`
            : "Paper Crown · Open Mic";
    const scores = state.rounds
        .map((round) => round.judgement.total)
        .join(" + ");
    const text = [
        heading,
        `${scores} = ${total}/${state.show.length * ROUND_MAX} · ${percent}% · ${band.label}`,
        `${band.mark} ${APP_URL}`,
    ].join("\n");
    const copied = await copyText(text);
    showToast(copied ? "Result copied to clipboard" : "Could not copy the result");
}

function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(
        () => dom.toast.classList.remove("is-visible"),
        2600,
    );
}

function setApiKey(key) {
    const next = typeof key === "string" && key.length > 0 ? key : null;
    if (next === apiKey) return;
    apiKey = next;
    renderConnection();
    if (apiKey) dom.connectBanner.hidden = true;
    else if (phase === "input") dom.connectBanner.hidden = false;
}

async function setupConnect() {
    try {
        await customElements.whenDefined("polli-connect");
        const widget = document.querySelector("polli-connect");
        if (!widget) return;
        const sync = () =>
            setApiKey(typeof widget.apiKey === "string" ? widget.apiKey : null);
        widget.addEventListener("change", sync);
        sync();
        // The web component hydrates its provider shortly after definition; if a
        // session key arrives without a change event, pick it up here.
        let attempts = 0;
        const timer = window.setInterval(() => {
            attempts += 1;
            if (widget.apiKey) {
                sync();
                window.clearInterval(timer);
            } else if (attempts >= 20) {
                window.clearInterval(timer);
            }
        }, 250);
    } catch {
        // The connect script is optional until the visitor tries to submit.
    }
}

function cacheDom() {
    const byId = (id) => document.getElementById(id);
    Object.assign(dom, {
        connectWrap: document.querySelector(".connect-wrap"),
        heroLabel: byId("hero-label"),
        dateLabel: byId("date-label"),
        dailyTab: byId("daily-tab"),
        practiceTab: byId("practice-tab"),
        modeBadge: byId("mode-badge"),
        contestPanel: byId("contest-panel"),
        briefPanel: byId("brief-panel"),
        categoryLabel: byId("category-label"),
        roundLabel: byId("round-label"),
        challengePrompt: byId("challenge-prompt"),
        challengeHint: byId("challenge-hint"),
        connectBanner: byId("connect-banner"),
        judgeForm: byId("judge-form"),
        entryInput: byId("entry-input"),
        entryError: byId("entry-error"),
        wordCount: byId("word-count"),
        wordLimit: byId("word-limit"),
        judgeButton: byId("judge-button"),
        judgeLabel: byId("judge-label"),
        judgingPanel: byId("judging-panel"),
        judgingEntry: byId("judging-entry"),
        verdictPanel: byId("verdict-panel"),
        verdictSeal: byId("verdict-seal"),
        verdictTotal: byId("verdict-total"),
        verdictBand: byId("verdict-band"),
        verdictTitle: byId("verdict-title"),
        verdictText: byId("verdict-text"),
        verdictHighlightWrap: byId("verdict-highlight-wrap"),
        verdictHighlight: byId("verdict-highlight"),
        verdictEntryCategory: byId("verdict-entry-category"),
        verdictEntryText: byId("verdict-entry-text"),
        nextButton: byId("next-button"),
        nextLabel: byId("next-label"),
        summaryPanel: byId("summary-panel"),
        summarySeal: byId("summary-seal"),
        summaryTotal: byId("summary-total"),
        summaryOut: byId("summary-out"),
        summaryBand: byId("summary-band"),
        summaryKicker: byId("summary-kicker"),
        summaryTitle: byId("summary-title"),
        summaryPercent: byId("summary-percent"),
        summaryRounds: byId("summary-rounds"),
        shareButton: byId("share-button"),
        newBillButton: byId("new-bill-button"),
        summaryNote: byId("summary-note"),
        scorecardList: byId("scorecard-list"),
        scorecardTotal: byId("scorecard-total"),
        statusDot: byId("status-dot"),
        statusLabel: byId("status-label"),
        connectionStatus: byId("connection-status"),
        toast: byId("toast"),
    });
    dom.criterionScores = {};
    dom.criterionBars = {};
    for (const { key } of CRITERIA) {
        dom.criterionScores[key] = byId(`score-${key}`);
        dom.criterionBars[key] = byId(`bar-${key}`);
    }
}

function bindEvents() {
    dom.judgeForm.addEventListener("submit", handleSubmit);
    dom.entryInput.addEventListener("input", handleInput);
    dom.dailyTab.addEventListener("click", () => switchMode("daily"));
    dom.practiceTab.addEventListener("click", () => switchMode("practice"));
    dom.nextButton.addEventListener("click", handleNext);
    dom.newBillButton.addEventListener("click", handleNewBill);
    dom.shareButton.addEventListener("click", handleShare);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) applyDailyRollover();
    });
    window.addEventListener("focus", () => applyDailyRollover());
}

function init() {
    cacheDom();
    bindEvents();
    daily = createDailyState(utcDateKey());
    practice = null;
    resetPhaseForState();
    render();
    scheduleDailyRollover();
    setupConnect();
}

init();
