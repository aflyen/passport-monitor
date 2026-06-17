/**
 * pass-monitor/monitor.js
 *
 * Sjekker første ledige passtime hos politiet (Qmatic-system)
 * og sender push-varsel via ntfy når en tidligere time dukker opp.
 *
 * Oppsett:
 *   npm install
 *   node monitor.js
 */

import { readFileSync, writeFileSync, existsSync } from "fs";

// ─── KONFIGURASJON ────────────────────────────────────────────────────────────

const CONFIG = {
  BRANCH_ID: process.env.BRANCH_ID,
  SERVICE_PUBLIC_ID: process.env.SERVICE_PUBLIC_ID,
  SLOT_LENGTH: process.env.CUSTOM_SLOT_LENGTH ?? "10",

  NTFY_URL: process.env.NTFY_URL,

  STATE_FILE: "./state.json",
};

const BASE = "https://pass-og-id.politiet.no";
const BOOKING_URL = `${BASE}/timebestilling/index.html`;

const DATES_URL =
  `${BASE}/qmaticwebbooking/rest/schedule/branches/${CONFIG.BRANCH_ID}` +
  `/dates;servicePublicId=${CONFIG.SERVICE_PUBLIC_ID};customSlotLength=${CONFIG.SLOT_LENGTH}`;

const COMMON_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "nb-NO,nb;q=0.9,no;q=0.8,nn;q=0.7,en-US;q=0.6,en;q=0.5",
  Referer: BOOKING_URL,
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-origin",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
};

function requireConfig(name, value) {
  if (!value) {
    throw new Error(`Mangler miljøvariabel: ${name}`);
  }
}

function validatePublicId(name, value) {
  requireConfig(name, value);

  if (value.includes("din-") || value.includes("<")) {
    throw new Error(`${name} er fortsatt en eksempelverdi. Kopier verdien fra Network-kallet i nettleseren.`);
  }

  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error(`${name} ser ugyldig ut. Forventet 64 tegn med hex, f.eks. verdien fra /branches/<id>/dates;servicePublicId=<id>.`);
  }
}

function validateSlotLength(value) {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error("CUSTOM_SLOT_LENGTH må være et positivt heltall, vanligvis 10.");
  }
}

function validateNtfyUrl(value) {
  requireConfig("NTFY_URL", value);

  if (value.includes("ditt-hemmelige-topic") || value.includes("<")) {
    throw new Error("NTFY_URL er fortsatt en eksempelverdi. Sett den til ditt faktiske ntfy-topic.");
  }

  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error();
    }
  } catch {
    throw new Error("NTFY_URL må være en gyldig http- eller https-URL.");
  }
}

function validateConfig() {
  if (!CONFIG.SERVICE_PUBLIC_ID && process.env.SERVICE_ID) {
    throw new Error("SERVICE_ID er erstattet av SERVICE_PUBLIC_ID. Oppdater .env med servicePublicId fra Network-kallet.");
  }

  validatePublicId("BRANCH_ID", CONFIG.BRANCH_ID);
  validatePublicId("SERVICE_PUBLIC_ID", CONFIG.SERVICE_PUBLIC_ID);
  validateSlotLength(CONFIG.SLOT_LENGTH);
  validateNtfyUrl(CONFIG.NTFY_URL);
}

async function apiErrorMessage(res) {
  const body = await res.text();
  const details = body ? ` - ${body.slice(0, 300)}` : "";
  return `Qmatic API feilet: ${res.status} ${res.statusText}${details}`;
}

// ─── SESSION ──────────────────────────────────────────────────────────────────

/**
 * Henter session-cookies ved å besøke siden først.
 * Qmatic krever JSESSIONID + F5-sikkerhetscookies.
 */
async function initSession() {
  const res = await fetch(BOOKING_URL, {
    headers: COMMON_HEADERS,
    redirect: "follow",
  });

  const raw = res.headers.getSetCookie?.() ?? [];
  const cookieString = raw.map((c) => c.split(";")[0]).join("; ");

  if (!cookieString) {
    throw new Error(
      "Fikk ingen cookies fra session-init. Siden kan ha endret seg."
    );
  }

  return cookieString;
}

// ─── API ──────────────────────────────────────────────────────────────────────

/**
 * Henter tilgjengelige datoer fra Qmatic.
 * Responsen er typisk: ["2026-06-10", "2026-06-12", ...]
 */
async function fetchAvailableDates(cookieString) {
  const res = await fetch(DATES_URL, {
    headers: { ...COMMON_HEADERS, Cookie: cookieString },
  });

  if (!res.ok) {
    throw new Error(await apiErrorMessage(res));
  }

  const data = await res.json();

  if (!Array.isArray(data)) {
    throw new Error(
      `Uventet responsformat: ${JSON.stringify(data).slice(0, 200)}`
    );
  }

  return data.map((d) => {
    // API returnerer typisk "YYYY-MM-DD" eller et tall (epoch ms)
    const raw = typeof d === "object" && d !== null ? d.date : d;
    const date = typeof raw === "number" ? new Date(raw) : new Date(String(raw));
    if (isNaN(date.getTime())) {
      throw new Error(`Klarte ikke parse dato: ${JSON.stringify(d)}`);
    }
    return date;
  });
}

// ─── STATE ────────────────────────────────────────────────────────────────────

function readState() {
  if (!existsSync(CONFIG.STATE_FILE)) return { earliestSlot: null };
  try {
    return JSON.parse(readFileSync(CONFIG.STATE_FILE, "utf8"));
  } catch {
    return { earliestSlot: null };
  }
}

function writeState(earliest) {
  writeFileSync(
    CONFIG.STATE_FILE,
    JSON.stringify(
      {
        earliestSlot: earliest?.toISOString() ?? null,
        checkedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
}

// ─── NTFY ─────────────────────────────────────────────────────────────────────

async function sendNtfy(newSlot, previousSlot) {
  const fmt = (d) =>
    d.toLocaleDateString("nb-NO", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });

  const bookingUrl =
    `https://pass-og-id.politiet.no/timebestilling/index.html` +
    `#/preselect/branch/${CONFIG.BRANCH_ID}?preselectFilters=off`;

  const res = await fetch(CONFIG.NTFY_URL, {
    method: "POST",
    body: `Første ledige: ${fmt(newSlot)}\nForrige: ${previousSlot ? fmt(previousSlot) : "ingen"}`,
    headers: {
      Title: "Tidligere passtime ledig!",
      Priority: "high",
      Tags: "passport,calendar",
      Click: bookingUrl,
    },
  });

  if (!res.ok) throw new Error(`ntfy feilet: ${res.status}`);
  console.log(`Varsel sendt: ${fmt(newSlot)}`);
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function run() {
  validateConfig();

  console.log(`[${new Date().toISOString()}] Sjekker ledige timer...`);

  const cookies = await initSession();
  const dates = await fetchAvailableDates(cookies);

  if (dates.length === 0) {
    console.log("Ingen ledige datoer.");
    writeState(null);
    return;
  }

  const earliest = dates.reduce((min, d) => (d < min ? d : min));

  const state = readState();
  const previous = state.earliestSlot ? new Date(state.earliestSlot) : null;

  console.log(
    `Tidligste: ${earliest.toLocaleDateString("nb-NO", { day: "numeric", month: "long", year: "numeric" })}` +
    (previous ? ` (forrige: ${previous.toLocaleDateString("nb-NO", { day: "numeric", month: "long" })})` : "")
  );

  if (!previous || earliest < previous) {
    console.log("Ny tidligere time — sender varsel.");
    try {
      await sendNtfy(earliest, previous);
    } catch (err) {
      console.error(`Varsel feilet (fortsetter): ${err.message}`);
    }
  } else {
    console.log("Ingen endring.");
  }

  writeState(earliest);
}

run().catch((err) => {
  console.error("Feil:", err.message);
  process.exit(1);
});
