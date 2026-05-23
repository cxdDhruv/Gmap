const express = require("express");
const puppeteer = require("puppeteer");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "client", "dist")));

function getBrowserExecutablePath() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    path.join(process.env.PROGRAMFILES || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.PROGRAMFILES || "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];

  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

function extractCoordinatesFromUrl(url) {
  const placeMatch = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (placeMatch) return { lat: placeMatch[1], lng: placeMatch[2] };

  const centerMatch = url.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (centerMatch) return { lat: centerMatch[1], lng: centerMatch[2] };

  return null;
}

async function dismissConsentIfPresent(page) {
  const clicked = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button, input[type='submit']"));
    const acceptButton = buttons.find((button) => {
      const label = [
        button.innerText,
        button.value,
        button.getAttribute("aria-label"),
      ]
        .filter(Boolean)
        .join(" ")
        .trim();

      return /^(accept all|accept all cookies|i agree|agree)$/i.test(label);
    });

    if (!acceptButton) return false;
    acceptButton.click();
    return true;
  });

  if (clicked) {
    await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 }).catch(() => {});
  }
}

let suggestionBrowser;
let suggestionPage;
let suggestionQueue = Promise.resolve();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getSuggestionPage() {
  if (suggestionBrowser && suggestionBrowser.connected && suggestionPage) {
    return suggestionPage;
  }

  suggestionBrowser = await puppeteer.launch({
    headless: "new",
    executablePath: getBrowserExecutablePath(),
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  suggestionPage = await suggestionBrowser.newPage();
  const defaultUserAgent = await suggestionBrowser.userAgent();
  await suggestionPage.setUserAgent(defaultUserAgent.replace("HeadlessChrome", "Chrome"));
  await suggestionPage.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
  await suggestionPage.goto("https://www.google.com/maps?hl=en", {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await dismissConsentIfPresent(suggestionPage);
  await suggestionPage.waitForSelector("input[role='combobox']", { timeout: 20000 });
  await delay(1000);

  return suggestionPage;
}

async function readGoogleMapsSuggestions(query) {
  const page = await getSuggestionPage();
  await page.bringToFront().catch(() => {});
  await page.click("input[role='combobox']", { clickCount: 3 });
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.type("input[role='combobox']", query, { delay: 40 });
  await delay(800);

  await page
    .waitForFunction(
      () => document.querySelector("[aria-label='Suggestions'] [role='row']"),
      { timeout: 5000 }
    )
    .catch(() => {});

  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("[aria-label='Suggestions'] [role='row']"));
    const seen = new Set();

    return rows
      .map((row) => {
        const lines = row.innerText
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .filter((line) => !/^[^\p{L}\p{N}]+$/u.test(line));

        if (!lines.length) return null;

        const title = lines[0];
        const detail = lines.slice(1).join(", ");
        const value = detail && !/^see locations$/i.test(detail) ? `${title}, ${detail}` : title;

        return { title, detail, value };
      })
      .filter(Boolean)
      .filter((suggestion) => {
        const key = suggestion.value.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
  });
}

function runSuggestionTask(task) {
  const run = suggestionQueue.then(task, task);
  suggestionQueue = run.catch(() => {});
  return run;
}

app.get("/api/suggest", async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (query.length < 2) return res.json({ suggestions: [] });

  try {
    const suggestions = await runSuggestionTask(() => readGoogleMapsSuggestions(query));
    res.json({ suggestions });
  } catch (err) {
    if (suggestionBrowser) await suggestionBrowser.close().catch(() => {});
    suggestionBrowser = null;
    suggestionPage = null;
    res.status(500).json({ error: err.message, suggestions: [] });
  }
});

app.post("/api/extract", async (req, res) => {
  const { query } = req.body;
  if (!query) return res.status(400).json({ error: "Query is required" });

  let browser;
  try {
    browser = await puppeteer.launch({
      headless: "new",
      executablePath: getBrowserExecutablePath(),
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });

    const page = await browser.newPage();
    const defaultUserAgent = await browser.userAgent();
    await page.setUserAgent(defaultUserAgent.replace("HeadlessChrome", "Chrome"));
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

    const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(query)}?hl=en`;
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
    await dismissConsentIfPresent(page);

    await page.waitForFunction(
      () => /(!3d-?\d+(?:\.\d+)?!4d-?\d+(?:\.\d+)?)|(@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)/.test(window.location.href),
      { timeout: 30000 }
    );

    const finalUrl = page.url();
    const coordinates = extractCoordinatesFromUrl(finalUrl);

    if (coordinates) {
      res.json({ ...coordinates, url: finalUrl });
    } else {
      res.status(404).json({ error: "Coordinates not found in URL. Try a more specific location." });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    if (browser) await browser.close();
  }
});

// Fallback to React app for all other routes
app.get("*", (req, res) => {
  const distIndex = path.join(__dirname, "client", "dist", "index.html");
  res.sendFile(distIndex, (err) => {
    if (err) res.send("Run: cd client && npm run build, then restart the server.");
  });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`\n Server running at http://localhost:${PORT}\n`);
});
