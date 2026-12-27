// Captures docs/screenshot.png with Playwright.
//
// The app runs unchanged. The clock is pinned to the 2026-12-27 Main Stage so
// the screenshot is deterministic, the judge endpoint returns a fixture
// scorecard, and the account endpoints are stubbed so the connect widget shows
// its signed-in state without needing a secret in CI.
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.SCREENSHOT_PORT || 4173);
const baseUrl = `http://127.0.0.1:${port}/`;
const previewToken = "sk_screenshot_preview";
const fixedNow = new Date("2026-12-27T10:00:00.000Z").getTime();
const entry = "Clock Strikes Thirteen, Declares Time Is Now a Suggestion";
const verdict = {
    scores: { wit: 8, persuasion: 9, craft: 8 },
    verdict:
        "A crackling front page: 'Time Is Now a Suggestion' sells the premise with deadpan authority and a wry wink.",
    highlight:
        "'Declares Time Is Now a Suggestion' is the line that earns the crown.",
};

function startServer() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["scripts/serve.mjs"], {
            cwd: root,
            env: { ...process.env, PORT: String(port) },
            stdio: ["ignore", "pipe", "inherit"],
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error("Static server did not start in time"));
        }, 10_000);
        child.stdout.on("data", (chunk) => {
            if (String(chunk).includes("preview")) {
                clearTimeout(timer);
                resolve(child);
            }
        });
        child.on("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`Static server exited early with code ${code}`));
        });
    });
}

const server = await startServer();
const launchOptions = {};
if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    // Use a system Chromium (for example Termux's chromium-browser) instead of
    // the browser Playwright downloaded.
    launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
}
if (process.env.SCREENSHOT_NO_SANDBOX === "1") {
    // Needed inside unprivileged containers where Chromium's sandbox is unavailable.
    launchOptions.chromiumSandbox = false;
    launchOptions.args = [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
    ];
}
const browser = await chromium.launch(launchOptions);
const pageErrors = [];
const externalRequests = [];

try {
    const context = await browser.newContext({
        viewport: { width: 1600, height: 1200 },
        deviceScaleFactor: 1,
        colorScheme: "light",
    });
    const page = await context.newPage();

    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (message) => {
        if (message.type() === "error") pageErrors.push(message.text());
    });
    page.on("request", (request) => {
        const url = request.url();
        if (!url.startsWith(baseUrl)) externalRequests.push(url);
    });

    await page.addInitScript(
        ({ now, token }) => {
            sessionStorage.setItem("polli::token", token);
            const RealDate = Date;
            class FixedDate extends RealDate {
                constructor(...args) {
                    if (args.length === 0) super(now);
                    else super(...args);
                }
                static now() {
                    return now;
                }
            }
            window.Date = FixedDate;
        },
        { now: fixedNow, token: previewToken },
    );

    await page.route(
        "https://gen.pollinations.ai/v1/chat/completions",
        async (route) => {
            const request = route.request();
            const body = request.postDataJSON();
            const authorization = request.headers().authorization || "";
            const messages = Array.isArray(body.messages) ? body.messages : [];
            const valid =
                request.method() === "POST" &&
                authorization === `Bearer ${previewToken}` &&
                body.model === "openai/gpt-5.4-nano" &&
                body.response_format?.type === "json_object" &&
                messages.length === 2 &&
                messages[0].role === "system" &&
                messages[1].role === "user" &&
                messages[1].content.includes(
                    "Write a dramatic headline about a clock that has decided to run backwards.",
                ) &&
                messages[1].content.includes(JSON.stringify(entry));
            if (!valid) {
                await route.fulfill({
                    status: 400,
                    contentType: "application/json",
                    body: JSON.stringify({
                        error: { message: "Bad fixture request" },
                    }),
                });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    id: "chatcmpl_screenshot_preview",
                    object: "chat.completion",
                    model: "openai/gpt-5.4-nano",
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content: JSON.stringify(verdict),
                            },
                            finish_reason: "stop",
                        },
                    ],
                    usage: {
                        prompt_tokens: 210,
                        completion_tokens: 68,
                        total_tokens: 278,
                    },
                }),
            });
        },
    );

    await page.route(
        "https://enter.pollinations.ai/api/account/**",
        async (route) => {
            const pathname = new URL(route.request().url()).pathname;
            let payload = {};
            if (pathname.endsWith("/profile")) {
                payload = {
                    name: "giel-arch",
                    githubUsername: "giel-arch",
                    image: null,
                };
            } else if (pathname.endsWith("/key")) {
                payload = {
                    id: "key_screenshot_preview",
                    pollenBudget: 0.5,
                    permissions: {
                        models: ["openai/gpt-5.4-nano"],
                    },
                };
            } else if (pathname.endsWith("/balance")) {
                payload = {
                    accountBalance: { paid: 0.25, tier: 0.33 },
                };
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(payload),
            });
        },
    );

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(
        (token) =>
            document.querySelector("polli-connect")?.apiKey === token &&
            document.getElementById("status-label")?.textContent ===
                "Connected",
        previewToken,
        { timeout: 20_000 },
    );

    const challengePrompt = await page.textContent("#challenge-prompt");
    if (
        challengePrompt?.trim() !==
        "Write a dramatic headline about a clock that has decided to run backwards."
    ) {
        throw new Error(`Unexpected daily challenge: ${challengePrompt}`);
    }

    await page.fill("#entry-input", entry);
    await page.click("#judge-button");
    await page.waitForSelector("#verdict-panel:not([hidden])", {
        timeout: 15_000,
    });
    const total = await page.textContent("#verdict-total");
    if (total?.trim() !== "25") {
        throw new Error(`Unexpected verdict total: ${total}`);
    }

    // Let row entrance animations and meter widths settle before capturing.
    await page.waitForTimeout(1200);
    await mkdir(new URL("../docs/", import.meta.url), { recursive: true });
    await page.screenshot({
        path: fileURLToPath(new URL("../docs/screenshot.png", import.meta.url)),
        type: "png",
    });

    console.log("Entry:", entry);
    console.log("Verdict:", `${total}/30`);
    console.log(
        "External requests:",
        [...new Set(externalRequests.map((url) => new URL(url).host))].join(
            ", ",
        ),
    );
    if (pageErrors.length > 0) {
        throw new Error(`Page errors:\n${pageErrors.join("\n")}`);
    }
} finally {
    await browser.close();
    server.kill();
}
