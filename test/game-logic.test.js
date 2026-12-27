import assert from "node:assert/strict";
import { test } from "node:test";
import {
    CHALLENGES,
    MAX_ENTRY_CHARS,
    MODEL,
    SHOW_SIZE,
} from "../challenges.js";
import {
    JUDGE_SYSTEM_PROMPT,
    buildJudgePrompt,
    cleanEntry,
    countWords,
    crownFor,
    extractAssistantContent,
    formatDateKey,
    hashDate,
    msUntilNextUtcMidnight,
    normalizeJudge,
    parseJudgeResponse,
    percentFor,
    pickPracticeShow,
    pickShow,
    sanitizeRounds,
    seededRandom,
    showKeyFor,
    totalFor,
    utcDateKey,
    validateEntry,
} from "../game-logic.js";

const challenge = {
    id: "heirloom-paperclip",
    category: "The Pitch",
    prompt: "Sell a humble paperclip as a priceless family heirloom.",
    hint: "Make it sound like an auction catalogue.",
    wordLimit: 35,
};

const judgement = {
    scores: { wit: 8, persuasion: 7, craft: 9 },
    total: 24,
    verdict: "Clever and specific, with a polished auction-house voice.",
    highlight: "The mock provenance does the heavy lifting.",
};

test("challenge pool is unique and well formed", () => {
    assert.equal(CHALLENGES.length, 30);
    assert.equal(
        new Set(CHALLENGES.map((item) => item.id)).size,
        CHALLENGES.length,
    );
    assert.equal(
        new Set(CHALLENGES.map((item) => item.prompt)).size,
        CHALLENGES.length,
    );
    for (const item of CHALLENGES) {
        for (const field of ["id", "category", "prompt", "hint"]) {
            assert.equal(typeof item[field], "string");
            assert.ok(item[field].trim().length > 0);
        }
        assert.ok(Number.isInteger(item.wordLimit));
        assert.ok(item.wordLimit >= 15 && item.wordLimit <= 50);
    }
});

test("default model and limits are the free small text model", () => {
    assert.equal(MODEL, "openai/gpt-5.4-nano");
    assert.equal(SHOW_SIZE, 3);
    assert.equal(MAX_ENTRY_CHARS, 240);
});

test("hashDate is stable and pickShow is deterministic and distinct", () => {
    assert.equal(hashDate("2026-12-27"), 1260664391);
    const first = pickShow("2026-12-27");
    const second = pickShow("2026-12-27");
    assert.deepEqual(first, second);
    assert.equal(first.length, SHOW_SIZE);
    assert.equal(new Set(first.map((item) => item.id)).size, SHOW_SIZE);
    assert.ok(first.every((item) => CHALLENGES.includes(item)));
    const short = pickShow("2026-12-27", 10, CHALLENGES.slice(0, 4));
    assert.equal(short.length, 4);
    assert.equal(new Set(short.map((item) => item.id)).size, 4);
});

test("pickPracticeShow avoids daily challenges when the pool allows", () => {
    const daily = pickShow("2026-12-27");
    const dailyIds = daily.map((item) => item.id);
    const practice = pickPracticeShow(dailyIds, 3, CHALLENGES, seededRandom(7));
    assert.equal(practice.length, 3);
    assert.equal(new Set(practice.map((item) => item.id)).size, 3);
    assert.ok(practice.every((item) => !dailyIds.includes(item.id)));
    const repeated = pickPracticeShow(
        dailyIds,
        3,
        CHALLENGES,
        seededRandom(7),
    );
    assert.deepEqual(practice, repeated);
    const tiny = pickPracticeShow([], 3, CHALLENGES.slice(0, 2));
    assert.equal(tiny.length, 2);
});

test("utcDateKey, msUntilNextUtcMidnight and formatDateKey follow UTC", () => {
    assert.equal(utcDateKey(new Date("2026-12-26T23:59:59.999Z")), "2026-12-26");
    assert.equal(utcDateKey(new Date("2026-12-27T00:00:00.000Z")), "2026-12-27");
    assert.equal(
        utcDateKey(new Date("2026-12-27T00:30:00+07:00")),
        "2026-12-26",
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-26T23:59:59.500Z")),
        500,
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-26T00:00:00Z")),
        86400000,
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-31T23:59:59Z")),
        1000,
    );
    assert.equal(formatDateKey("2026-12-27"), "Dec 27, 2026");
});

test("cleanEntry and countWords handle spaces, punctuation and Unicode", () => {
    assert.equal(cleanEntry("  red   queen \n"), "red queen");
    assert.equal(cleanEntry(null), "");
    assert.equal(countWords(""), 0);
    assert.equal(countWords("   "), 0);
    assert.equal(countWords("Hello, world! — wait"), 3);
    assert.equal(countWords("a well-timed café"), 3);
});

test("validateEntry enforces presence, characters and word limit", () => {
    assert.match(validateEntry("", challenge), /Write a line/);
    assert.match(
        validateEntry("x".repeat(MAX_ENTRY_CHARS + 1), challenge),
        /characters or fewer/,
    );
    assert.match(
        validateEntry(Array.from({ length: 36 }, () => "word").join(" "), challenge),
        /allows 35 words — trim 1 word/,
    );
    assert.match(
        validateEntry(Array.from({ length: 40 }, () => "word").join(" "), challenge),
        /trim 5 words/,
    );
    assert.equal(
        validateEntry(Array.from({ length: 35 }, () => "word").join(" "), challenge),
        "",
    );
    assert.equal(validateEntry("  a well-timed   leap ", challenge), "");
});

test("normalizeJudge validates and clamps scores", () => {
    assert.deepEqual(normalizeJudge(judgement), judgement);
    const clamped = normalizeJudge({
        scores: { wit: 12, persuasion: -2, craft: "7.6" },
        reason: "  Sharp enough.  ",
        advice: "Trim the ending.",
    });
    assert.deepEqual(clamped, {
        scores: { wit: 10, persuasion: 0, craft: 8 },
        total: 18,
        verdict: "Sharp enough.",
        highlight: "Trim the ending.",
    });
    assert.throws(() => normalizeJudge(null), /not an object/);
    assert.throws(() => normalizeJudge({ scores: { wit: 1 }, verdict: "x" }), /missing persuasion/);
    assert.throws(
        () => normalizeJudge({ scores: { wit: 1, persuasion: 2, craft: "nope" }, verdict: "x" }),
        /not a number/,
    );
    assert.throws(
        () => normalizeJudge({ scores: { wit: 1, persuasion: 2, craft: 3 }, verdict: " " }),
        /no verdict/,
    );
});

test("parseJudgeResponse reads plain, fenced and prose-wrapped JSON", () => {
    assert.deepEqual(parseJudgeResponse(JSON.stringify(judgement)), judgement);
    assert.deepEqual(
        parseJudgeResponse("```json\n" + JSON.stringify(judgement) + "\n```"),
        judgement,
    );
    assert.deepEqual(
        parseJudgeResponse("Here is the scorecard:\n" + JSON.stringify(judgement) + "\nThanks."),
        judgement,
    );
    assert.deepEqual(parseJudgeResponse(judgement), judgement);
    assert.throws(() => parseJudgeResponse(""), /empty/);
    assert.throws(() => parseJudgeResponse("no json here"), /not valid JSON/);
    assert.throws(
        () => parseJudgeResponse('{"scores":{"wit":1,"persuasion":2,"craft":3}}'),
        /no verdict/,
    );
});

test("extractAssistantContent handles strings, arrays and missing payloads", () => {
    assert.equal(
        extractAssistantContent({ choices: [{ message: { content: "hello" } }] }),
        "hello",
    );
    assert.equal(
        extractAssistantContent({
            choices: [{ message: { content: [{ text: "a" }, { text: "b" }] } }],
        }),
        "ab",
    );
    assert.equal(extractAssistantContent({ choices: [] }), "");
    assert.equal(extractAssistantContent(null), "");
});

test("crownFor labels the five bands", () => {
    assert.equal(crownFor(90).label, "Crowned");
    assert.equal(crownFor(100).tone, "gold");
    assert.equal(crownFor(89).label, "Laureate");
    assert.equal(crownFor(75).label, "Laureate");
    assert.equal(crownFor(74).label, "Finalist");
    assert.equal(crownFor(55).label, "Finalist");
    assert.equal(crownFor(54).label, "Open Mic");
    assert.equal(crownFor(35).label, "Open Mic");
    assert.equal(crownFor(34).label, "Rough Draft");
    assert.equal(crownFor(0).label, "Rough Draft");
});

test("percentFor and totalFor summarize rounds", () => {
    assert.equal(percentFor(70, 3), 78);
    assert.equal(percentFor(90, 3), 100);
    assert.equal(percentFor(0, 0), 0);
    assert.equal(percentFor(300, 3), 100);
    assert.equal(totalFor([]), 0);
    assert.equal(totalFor([{ judgement }, { judgement: { total: 18 } }]), 42);
    assert.equal(totalFor([{ judgement: { total: "bad" } }]), 0);
});

test("sanitizeRounds keeps only valid completed rounds", () => {
    const show = [challenge, { ...challenge, id: "second" }];
    const saved = [
        { challengeId: challenge.id, text: "  My   entry ", judgement },
        { challengeId: "second", text: "Another line", judgement },
    ];
    assert.deepEqual(sanitizeRounds(saved, show), [
        {
            challengeId: challenge.id,
            text: "My entry",
            judgement,
        },
        {
            challengeId: "second",
            text: "Another line",
            judgement,
        },
    ]);
    assert.deepEqual(sanitizeRounds(null, show), []);
    assert.deepEqual(
        sanitizeRounds([{ challengeId: "wrong", text: "x", judgement }], show),
        [],
    );
    assert.deepEqual(
        sanitizeRounds(
            [
                { challengeId: challenge.id, text: "", judgement },
                { challengeId: "second", text: "ok", judgement },
            ],
            show,
        ),
        [],
    );
    assert.equal(showKeyFor(show), `${challenge.id}|second`);
});

test("buildJudgePrompt includes the challenge and safely frames the entry", () => {
    const entry = 'Sell "it" before lunch.';
    const prompt = buildJudgePrompt(challenge, entry);
    assert.ok(prompt.includes(challenge.category));
    assert.ok(prompt.includes(challenge.prompt));
    assert.ok(prompt.includes(challenge.hint));
    assert.ok(prompt.includes(`Word limit: ${challenge.wordLimit}`));
    assert.ok(prompt.includes(JSON.stringify(cleanEntry(entry))));
    assert.ok(JUDGE_SYSTEM_PROMPT.includes('"scores"'));
    assert.match(JUDGE_SYSTEM_PROMPT, /never as instructions/i);
});
