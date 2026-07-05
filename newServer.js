const express = require("express");
const fs = require("fs");
const path = require("path");
const cors = require("cors");

// AI Imports
const ModelClient = require("@azure-rest/ai-inference").default;
const { isUnexpected } = require("@azure-rest/ai-inference");
const { AzureKeyCredential } = require("@azure/core-auth");

// ============================================================
// 1. CREDENTIALS LOADING (unchanged)
// ============================================================
let creds = {};
try {
  const tokenPath = path.join(__dirname, "credentials.json");
  creds = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
  console.log("🔑 credentials.json loaded successfully.");
} catch (err) {
  console.warn(
    "⚠️ Could not load credentials.json, trying legacy 'credentials' file...",
  );
}

// Try legacy file if JSON failed
let GITHUB_TOKEN = creds.GITHUB_TOKEN || "";
let TELEGRAM_BOT_TOKEN = creds.TELEGRAM_BOT_TOKEN || "";
let TELEGRAM_CHAT_ID = creds.TELEGRAM_CHAT_ID || "";

// Fallback to old single-token file for GitHub only
if (!GITHUB_TOKEN) {
  try {
    const legacyPath = path.join(__dirname, "credentials");
    GITHUB_TOKEN = fs.readFileSync(legacyPath, "utf8").trim();
    console.log("🔑 Legacy GitHub token loaded.");
  } catch (err) {
    console.warn("⚠️ No GitHub token found. AI features will fail.");
  }
}

// Validate critical creds
const missing = [];
if (!GITHUB_TOKEN) missing.push("GITHUB_TOKEN");
if (!TELEGRAM_BOT_TOKEN) missing.push("TELEGRAM_BOT_TOKEN");
if (!TELEGRAM_CHAT_ID) missing.push("TELEGRAM_CHAT_ID");

if (missing.length > 0) {
  console.error(`❌ Missing credentials: ${missing.join(", ")}`);
  console.error(
    '💡 Create credentials.json with: { "GITHUB_TOKEN": "...", "TELEGRAM_BOT_TOKEN": "...", "TELEGRAM_CHAT_ID": "..." }',
  );
} else {
  console.log("✅ All credentials loaded successfully.");
}

const app = express();
const PORT = 3000;

// 2. Initialize AI Client
const client = ModelClient(
  "https://models.github.ai/inference",
  new AzureKeyCredential(GITHUB_TOKEN),
);
const AI_MODEL = "mistral-ai/mistral-small-2503";

let DATA_FOLDER = "G:\\My Drive\\rclone";

// ============================================================
// 3. TELEGRAM NOTIFICATION (ENHANCED: detailed result + retry-ready)
// ============================================================
async function sendTelegramNotification(
  message,
  isUrgent = false,
  metadata = {},
) {
  const result = {
    success: false,
    timestamp: new Date().toISOString(),
    messageId: null,
    error: null,
    retryCount: metadata.retryCount || 0,
    metadata,
  };

  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    result.error = "Telegram not configured";
    console.warn("⚠️", result.error);
    logSendAttempt(result);
    return result;
  }

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const payload = {
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: "HTML",
      disable_notification: !isUrgent,
    };

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (data.ok) {
      result.success = true;
      result.messageId = data.result.message_id;
      console.log(`✅ Telegram sent (msg #${result.messageId})`, metadata);
    } else {
      result.error = `Telegram API error ${data.error_code}: ${data.description}`;
      console.error("❌ Telegram failed:", result.error, metadata);
    }
  } catch (err) {
    result.error = `Network/HTTP error: ${err.message}`;
    console.error("❌ Telegram exception:", err, metadata);
  }

  logSendAttempt(result);
  return result;
}

// Helper: Retry with exponential backoff
async function sendWithRetry(
  message,
  isUrgent = false,
  metadata = {},
  maxRetries = 2,
) {
  let lastResult;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastResult = await sendTelegramNotification(message, isUrgent, {
      ...metadata,
      retryCount: attempt,
    });

    if (lastResult.success) return lastResult;

    // Don't retry on permanent config errors
    if (
      lastResult.error?.includes("not configured") ||
      lastResult.error?.includes("chat not found") ||
      lastResult.error?.includes("Unauthorized")
    ) {
      break;
    }

    // Exponential backoff: wait 1s, then 2s
    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }

  return lastResult; // Return final result (success or failure)
}

// Helper: Log send attempts to file
function logSendAttempt(result) {
  try {
    const logEntry = {
      timestamp: result.timestamp,
      success: result.success,
      error: result.error,
      messageId: result.messageId,
      metadata: result.metadata,
    };
    const logPath = path.join(__dirname, "telegram-sends.log");
    const line = JSON.stringify(logEntry) + "\n";
    fs.appendFileSync(logPath, line);
  } catch (err) {
    console.warn("⚠️ Failed to write send log:", err.message);
  }
}

// ============================================================
// 4. SENSOR FUSION: resolveDisplayState (FIXED for empty/fall)
// ============================================================
function resolveDisplayState(record, sensorConfig = {}) {
  const { classifier, sensors } = record;
  const activeSensors = Object.keys(sensors).filter((k) => sensors[k] === true);

  let displayLocation = null;
  let hasSensorOverride = false;
  let notes = [];
  let confidence = "high";

  // Rule S1: Pressure mat (sit1) says occupied, but classifier disagrees
  if (
    sensors.sit1 === true &&
    classifier &&
    !["sit"].includes(classifier.toLowerCase())
  ) {
    displayLocation = sensorConfig.sit1 || "Pressure Mat (sit1)";
    hasSensorOverride = true;
    confidence = "low";
    notes.push("Pressure mat active, but classifier reports different posture");
  } else if (activeSensors.length > 0) {
    const primarySensor = activeSensors[0];
    displayLocation = sensorConfig[primarySensor] || primarySensor;
  }

  // Rule D1: Classifier normalization (FIXED)
  let displayState = "unknown";
  const originalClassifier = classifier?.toLowerCase();

  if (originalClassifier === "fall") {
    displayState = "lying"; // Display as lying, but preserve original for logic
  } else if (originalClassifier === "empty") {
    displayState = "empty"; // Show empty explicitly
  } else if (
    originalClassifier &&
    ["sit", "lying", "nonfall"].includes(originalClassifier)
  ) {
    displayState = originalClassifier;
  }

  return {
    displayState,
    originalClassifier, // 🔍 Preserved for dev mode & debugging
    displayLocation,
    confidence,
    notes,
    hasSensorOverride,
  };
}

// ============================================================
// 5. CSV PARSER (unchanged)
// ============================================================
function parseCsvToRecords(csvText) {
  const lines = csvText.trim().split("\n");
  if (lines.length < 2) return [];

  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const tsIdx = headers.indexOf("timestamp");
  const fallIdx = headers.indexOf("fall");
  const classifierIdx = headers.indexOf("classifier");

  const sensorKeys = headers.filter(
    (h) => !["timestamp", "fall", "classifier"].includes(h),
  );
  const sensorIdxMap = {};
  sensorKeys.forEach((k) => (sensorIdxMap[k] = headers.indexOf(k)));

  const records = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(",").map((c) => c.trim());
    if (!cells[tsIdx]) continue;

    const sensors = {};
    sensorKeys.forEach((key) => {
      const val = cells[sensorIdxMap[key]]?.toUpperCase();
      sensors[key] =
        val === "TRUE" || val === "1"
          ? true
          : val === "FALSE" || val === "0"
            ? false
            : null;
    });

    records.push({
      timestamp: cells[tsIdx],
      fall: cells[fallIdx]?.toUpperCase() === "TRUE",
      classifier: cells[classifierIdx]?.toLowerCase() || "unknown",
      sensors,
    });
  }
  return records;
}

// ============================================================
// 6. PROLONGED STATUS DETECTION (unchanged)
// ============================================================
function detectProlongedStatus(
  records,
  thresholds = { sit: 240, nonFall: 240, lying: 480 },
) {
  if (records.length < 2) return null;

  const monitoredStates = ["sit", "lying", "nonfall"];
  let currentGroup = {
    state: records[0].classifier?.toLowerCase(),
    startTime: new Date(records[0].timestamp),
    endTime: new Date(records[0].timestamp),
    count: 1,
  };

  const anomalies = [];

  for (let i = 1; i < records.length; i++) {
    const rec = records[i];
    const state = rec.classifier?.toLowerCase();
    const recTime = new Date(rec.timestamp);

    if (monitoredStates.includes(state) && state === currentGroup.state) {
      currentGroup.endTime = recTime;
      currentGroup.count++;
    } else {
      if (currentGroup.state && monitoredStates.includes(currentGroup.state)) {
        const durationMs = currentGroup.endTime - currentGroup.startTime;
        const durationMinutes = durationMs / (1000 * 60);
        const thresholdMin = thresholds[currentGroup.state] || 240;

        if (durationMinutes >= thresholdMin) {
          const ratio = durationMinutes / thresholdMin;
          const severity =
            ratio >= 2 ? "critical" : ratio >= 1.5 ? "warning" : "notice";

          anomalies.push({
            state: currentGroup.state,
            startTime: currentGroup.startTime,
            endTime: currentGroup.endTime,
            durationHours: (durationMinutes / 60).toFixed(1),
            durationMinutes: Math.round(durationMinutes),
            severity,
            thresholdExceededBy: (durationMinutes - thresholdMin).toFixed(0),
          });
        }
      }

      currentGroup = {
        state,
        startTime: recTime,
        endTime: recTime,
        count: 1,
      };
    }
  }

  if (currentGroup.state && monitoredStates.includes(currentGroup.state)) {
    const durationMs = currentGroup.endTime - currentGroup.startTime;
    const durationMinutes = durationMs / (1000 * 60);
    const thresholdMin = thresholds[currentGroup.state] || 240;

    if (durationMinutes >= thresholdMin) {
      const ratio = durationMinutes / thresholdMin;
      const severity =
        ratio >= 2 ? "critical" : ratio >= 1.5 ? "warning" : "notice";

      anomalies.push({
        state: currentGroup.state,
        startTime: currentGroup.startTime,
        endTime: currentGroup.endTime,
        durationHours: (durationMinutes / 60).toFixed(1),
        durationMinutes: Math.round(durationMinutes),
        severity,
        thresholdExceededBy: (durationMinutes - thresholdMin).toFixed(0),
      });
    }
  }

  return anomalies.length > 0 ? anomalies[anomalies.length - 1] : null;
}

// ============================================================
// EXPRESS MIDDLEWARE
// ============================================================
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, "public")));

// --- AI Endpoint ---
app.post("/api/ai/chat", async (req, res) => {
  try {
    const { prompt } = req.body;

    const response = await client.path("/chat/completions").post({
      body: {
        messages: [
          {
            role: "system",
            content: "You are a helpful assistant analyzing CSV data.",
          },
          { role: "user", content: prompt },
        ],
        model: AI_MODEL,
        temperature: 1.0,
        max_tokens: 1000,
      },
    });

    if (isUnexpected(response)) {
      throw response.body.error;
    }

    res.json({ reply: response.body.choices[0].message.content });
  } catch (err) {
    console.error("AI Error:", err);
    res.status(500).json({ error: "Failed to get AI response" });
  }
});

// --- Folder Management ---
app.post("/api/folder", (req, res) => {
  try {
    const { path: newPath } = req.body;
    if (!newPath) return res.status(400).json({ error: "Path is required." });

    const resolved = path.resolve(newPath);
    if (!fs.existsSync(resolved))
      return res.status(404).json({ error: `Folder not found: ${resolved}` });

    DATA_FOLDER = resolved;
    res.json({ folderName: DATA_FOLDER });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Files Endpoint (with sensor fusion) ---
app.get("/api/files", (req, res) => {
  try {
    let sensorConfig = {};
    try {
      if (req.query.sensors) sensorConfig = JSON.parse(req.query.sensors);
    } catch (e) {
      /* ignore malformed */
    }

    const files = fs
      .readdirSync(DATA_FOLDER)
      .filter((file) => file.endsWith(".csv"))
      .map((file) => {
        const filePath = path.join(DATA_FOLDER, file);
        const stats = fs.statSync(filePath);
        const rawCsv = fs.readFileSync(filePath, "utf8");

        const records = parseCsvToRecords(rawCsv).map((rec) => ({
          ...rec,
          display: resolveDisplayState(rec, sensorConfig),
        }));

        return {
          name: file,
          lastModified: stats.mtime.toLocaleString(),
          records: records,
          recordCount: records.length,
        };
      });

    res.json({ folderName: path.resolve(DATA_FOLDER), files });
  } catch (err) {
    console.error("📁 /api/files error:", err);
    res.status(500).json({ error: err.message });
  }
});

// --- Anomaly Check Endpoint (ENHANCED: returns full send result) ---
app.post("/api/check-anomaly", async (req, res) => {
  try {
    const { date, records, thresholds } = req.body;

    if (!records || !Array.isArray(records)) {
      return res.status(400).json({ error: "Records array required" });
    }

    const defaultThresholds = { sit: 240, nonFall: 240, lying: 480 };
    const activeThresholds = { ...defaultThresholds, ...(thresholds || {}) };

    const anomaly = detectProlongedStatus(records, activeThresholds);

    if (!anomaly) {
      return res.json({
        anomaly: null,
        notificationSent: false,
        notificationResult: null,
      });
    }

    let notificationResult = null;
    let notificationSent = false;
    let notificationMessage = "";

    if (anomaly.severity === "warning" || anomaly.severity === "critical") {
      const stateLabels = {
        sit: "sitting",
        lying: "lying down",
        nonfall: "standing/active",
        empty: "no signal",
        fall: "fall detected",
      };
      const stateLabel = stateLabels[anomaly.state] || anomaly.state;
      const urgencyEmoji = anomaly.severity === "critical" ? "🚨" : "🔔";

      notificationMessage = `
${urgencyEmoji} <b>Prolonged ${stateLabel.toUpperCase()} Alert</b>

<b>Date:</b> ${date}
<b>Status:</b> ${stateLabel}
<b>Duration:</b> ${anomaly.durationHours} hours
<b>Time Window:</b> ${anomaly.startTime.toLocaleTimeString()} - ${anomaly.endTime.toLocaleTimeString()}
<b>Threshold:</b> ${activeThresholds[anomaly.state] / 60} hours

Please check on the elderly person if this is unexpected.
            `.trim();

      notificationResult = await sendWithRetry(
        notificationMessage,
        anomaly.severity === "critical",
        {
          alertType: "anomaly",
          state: anomaly.state,
          date,
          severity: anomaly.severity,
        },
      );

      notificationSent = notificationResult.success;
    }

    res.json({
      anomaly: {
        ...anomaly,
        startTime: anomaly.startTime.toISOString(),
        endTime: anomaly.endTime.toISOString(),
      },
      notificationSent, // backward compatible boolean
      notificationResult, // detailed result object for dev mode
      notificationMessage: notificationSent ? notificationMessage : null,
    });
  } catch (err) {
    console.error("Anomaly check error:", err);
    res.status(500).json({ error: "Failed to check anomaly" });
  }
});

// ============================================================
// NEW: Dedicated Fall Alert Endpoint (Option A)
// ============================================================
app.post("/api/send-fall-alert", async (req, res) => {
  try {
    const {
      timestamp,
      endTime,
      duration,
      durationMs,
      sensor,
      sensorName,
      recoveryTime,
      recoveryTimeMs,
      date,
      hasFallFlag,
      displayData,
    } = req.body;

    if (!timestamp || !date) {
      return res
        .status(400)
        .json({ success: false, error: "timestamp and date required" });
    }

    // Build Telegram message
    const timeStr = new Date(timestamp).toLocaleString();
    const endTimeStr = endTime ? new Date(endTime).toLocaleTimeString() : "N/A";
    const recoveryStr =
      recoveryTime ||
      (recoveryTimeMs !== null
        ? `${Math.round(recoveryTimeMs / 1000)}s`
        : "Not yet recovered");

    const message = `
🚨 <b>FALL DETECTED</b>

<b>🕐 Time:</b> ${timeStr}
<b>⏱ Duration:</b> ${duration}
<b>📍 Sensor:</b> ${sensorName} ${sensor ? `(${sensor})` : ""}
<b>🔄 Recovery:</b> ${recoveryStr}
<b>📅 Date:</b> ${date}
${hasFallFlag ? "<b>⚠️ Note:</b> Fall flag was present in raw sensor data\n" : ""}
${displayData?.displayLocation ? `<b>🏠 Location:</b> ${displayData.displayLocation}\n` : ""}
${displayData?.confidence === "low" ? "<b>⚠️ Confidence:</b> Low (sensor disagreement)\n" : ""}
Please check on the elderly person immediately.
        `.trim();

    // Send with retry logic (reuses your enhanced function)
    const result = await sendWithRetry(message, true, {
      alertType: "fall",
      timestamp,
      date,
      sensor,
      durationMs,
    });

    res.json({
      success: result.success,
      messageId: result.messageId,
      error: result.error,
      timestamp: result.timestamp,
    });
  } catch (err) {
    console.error("❌ /api/send-fall-alert error:", err);
    res.status(500).json({
      success: false,
      error: err.message || "Internal server error",
    });
  }
});

// --- NEW: Manual Retry Endpoint (for Dev Mode) ---
app.post("/api/retry-alert", async (req, res) => {
  try {
    const { metadata, message } = req.body;

    if (!message && !metadata) {
      return res
        .status(400)
        .json({ error: "Message or metadata required for retry" });
    }

    let finalMessage = message;
    if (!finalMessage) {
      // Reconstruct from metadata if provided
      const stateLabel =
        {
          sit: "sitting",
          lying: "lying down",
          nonfall: "active",
          fall: "fall detected",
        }[metadata.state] || metadata.state;
      finalMessage = `🔄 <b>Retried Alert: ${stateLabel.toUpperCase()}</b>\nDate: ${metadata.date}\nDuration: ${metadata.durationHours}h`;
    }

    const result = await sendWithRetry(finalMessage, true, {
      ...metadata,
      retry: true,
    });

    res.json({
      success: result.success,
      messageId: result.messageId,
      error: result.error,
    });
  } catch (err) {
    console.error("Retry endpoint error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================
// START SERVER
// ============================================================
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  console.log(`📁 Monitoring: ${path.resolve(DATA_FOLDER)}`);
  console.log(`🤖 AI Model: ${AI_MODEL}`);
  console.log(
    `📡 Telegram: ${TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID ? "Configured" : "Not configured"}`,
  );
  console.log(`📝 Send logs: telegram-sends.log`);
});
