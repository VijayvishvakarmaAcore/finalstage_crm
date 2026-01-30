





const { app, BrowserWindow, ipcMain, powerMonitor, screen } = require("electron");
const path = require("path");

let mainWindow = null;
let trackingInterval = null;

let lastActivityAt = Date.now();
let lastMousePos = null;

let currentState = "ACTIVE"; // ACTIVE | IDLE

// Separate buckets for each state
let activeBucketSeconds = 0;
let idleBucketSeconds = 0;

const IDLE_THRESHOLD_SEC = 30;
const FLUSH_INTERVAL_SEC = 60;

/* =========================
   CREATE WINDOW
========================= */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1350,
    height: 850,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  mainWindow.webContents.session.setPermissionRequestHandler(
    (webContents, permission, callback) => {
      console.log("📡 Permission requested:", permission);
      if (
        permission === "geolocation" ||
        permission === "notifications" ||
        permission === "media"
      ) {
        callback(true);
      } else {
        callback(false);
      }
    }
  );

  mainWindow.loadURL("http://localhost:5173");
  mainWindow.webContents.openDevTools();

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    console.log("✅ ACORE EMPLOYEE PORTAL - READY");
    console.log(`⏱️ IDLE THRESHOLD: ${IDLE_THRESHOLD_SEC} seconds`);
    console.log(`📊 FLUSH INTERVAL: ${FLUSH_INTERVAL_SEC} seconds`);
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    if (trackingInterval) {
      clearInterval(trackingInterval);
      trackingInterval = null;
    }
  });
}

/* =========================
   SAFE SEND TO RENDERER
========================= */
function safeSend(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    console.log(`⚠️ [MAIN] Cannot send ${channel} - window not available`);
    return;
  }

  try {
    mainWindow.webContents.send(channel, payload);
    console.log(`📤 [MAIN] Sent ${channel}:`, JSON.stringify(payload));
  } catch (err) {
    console.error("❌ [MAIN] IPC send failed:", err.message);
  }
}

/* =========================
   LOG TO RENDERER CONSOLE
========================= */
function logToRenderer(message, color = '#3b82f6') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  
  try {
    mainWindow.webContents.executeJavaScript(`
      console.log('%c${message}', 'color: ${color}; font-weight: bold');
    `).catch(() => {});
  } catch (err) {
    // Ignore errors
  }
}

/* =========================
   ACTIVITY DETECTION - FIXED
========================= */
function detectActivity() {
  const now = Date.now();
  const pos = screen.getCursorScreenPoint();
  const timeSinceLastActivity = Math.floor((now - lastActivityAt) / 1000);

  let activityDetected = false;
  let activityReason = "";

  // 1️⃣ Check mouse movement
  if (lastMousePos && (pos.x !== lastMousePos.x || pos.y !== lastMousePos.y)) {
    activityDetected = true;
    activityReason = "Mouse Movement";
  }
  lastMousePos = { x: pos.x, y: pos.y };

  // 2️⃣ Check system idle (keyboard/mouse activity)
  let systemIdle = 0;
  try {
    systemIdle = powerMonitor.getSystemIdleTime();
  } catch (err) {
    systemIdle = 0;
  }

  if (systemIdle < IDLE_THRESHOLD_SEC) {
    activityDetected = true;
    if (!activityReason) {
      activityReason = "System Activity";
    }
  }

  // 3️⃣ Update state based on activity
  if (activityDetected) {
    lastActivityAt = now;
    
    // Transition from IDLE to ACTIVE
    if (currentState === "IDLE") {
      console.log(`▶️ [MAIN] IDLE → ACTIVE (${activityReason})`);
      logToRenderer(`▶️ User ACTIVE (${activityReason})`, '#10b981');
      
      // ✅ Send activity update to frontend IMMEDIATELY
      safeSend("activity-update", {
        isIdle: false,
        reason: activityReason,
        currentApp: 'Active',
        timestamp: new Date().toISOString()
      });
      
      // Flush idle bucket before switching
      if (idleBucketSeconds > 0) {
        flushBucket("IDLE", idleBucketSeconds);
        idleBucketSeconds = 0;
      }
      
      currentState = "ACTIVE";
    }
  } else if (timeSinceLastActivity >= IDLE_THRESHOLD_SEC) {
    // Transition from ACTIVE to IDLE
    if (currentState === "ACTIVE") {
      console.log(`⏸️ [MAIN] ACTIVE → IDLE (${timeSinceLastActivity}s inactive)`);
      logToRenderer(`⏸️ User IDLE (${timeSinceLastActivity}s)`, '#f59e0b');
      
      // ✅ Send activity update to frontend IMMEDIATELY
      safeSend("activity-update", {
        isIdle: true,
        reason: `${timeSinceLastActivity}s inactive`,
        currentApp: 'Idle',
        timestamp: new Date().toISOString()
      });
      
      // Flush active bucket before switching
      if (activeBucketSeconds > 0) {
        flushBucket("ACTIVE", activeBucketSeconds);
        activeBucketSeconds = 0;
      }
      
      currentState = "IDLE";
    }
  }

  // 4️⃣ Increment correct bucket
  if (currentState === "ACTIVE") {
    activeBucketSeconds += 1;
  } else {
    idleBucketSeconds += 1;
  }

  // 5️⃣ Log status every 30 seconds
  const totalSeconds = activeBucketSeconds + idleBucketSeconds;
  if (totalSeconds % 30 === 0 && totalSeconds > 0) {
    console.log(`📊 [MAIN] ${currentState} | Active: ${activeBucketSeconds}s | Idle: ${idleBucketSeconds}s`);
  }

  // 6️⃣ Flush buckets every 60 seconds
  if (totalSeconds > 0 && totalSeconds % FLUSH_INTERVAL_SEC === 0) {
    flushAllBuckets();
  }
}

/* =========================
   FLUSH BUCKET
========================= */
function flushBucket(state, seconds) {
  if (seconds <= 0) return;

  console.log(`🔄 [MAIN] Flushing ${seconds}s as ${state}`);
  logToRenderer(`🔄 Flushing ${seconds}s as ${state}`, '#8b5cf6');

  safeSend("work-session-update", {
    state: state,
    seconds: seconds,
    timestamp: new Date().toISOString()
  });
}

/* =========================
   FLUSH ALL BUCKETS
========================= */
function flushAllBuckets() {
  console.log(`📦 [MAIN] Flushing buckets - Active: ${activeBucketSeconds}s, Idle: ${idleBucketSeconds}s`);
  
  if (activeBucketSeconds > 0) {
    flushBucket("ACTIVE", activeBucketSeconds);
    activeBucketSeconds = 0;
  }

  if (idleBucketSeconds > 0) {
    flushBucket("IDLE", idleBucketSeconds);
    idleBucketSeconds = 0;
  }
}

/* =========================
   IPC HANDLERS
========================= */

// 🟢 START TRACKING
ipcMain.handle("ws-start-tracking", async () => {
  if (trackingInterval) {
    console.log("⚠️ [MAIN] Already tracking");
    return { success: true, message: "Already tracking" };
  }

  // Reset state
  lastActivityAt = Date.now();
  lastMousePos = screen.getCursorScreenPoint();
  currentState = "ACTIVE";
  activeBucketSeconds = 0;
  idleBucketSeconds = 0;

  console.log("🔄 [MAIN] Initial position:", lastMousePos);

  // Start tracking every 1 second
  trackingInterval = setInterval(detectActivity, 1000);

  console.log("▶️ [MAIN] TRACKING STARTED");
  logToRenderer("▶️ TRACKING STARTED", '#10b981');
  
  // Send initial active state
  safeSend("activity-update", {
    isIdle: false,
    reason: "Tracking started",
    currentApp: 'Active',
    timestamp: new Date().toISOString()
  });
  
  return { success: true };
});

// 🔴 STOP TRACKING
ipcMain.handle("ws-stop-tracking", async () => {
  if (trackingInterval) {
    clearInterval(trackingInterval);
    trackingInterval = null;
  }

  // Flush remaining seconds
  flushAllBuckets();

  // Reset state
  currentState = "ACTIVE";
  activeBucketSeconds = 0;
  idleBucketSeconds = 0;

  console.log("⏹ [MAIN] TRACKING STOPPED");
  logToRenderer("⏹ TRACKING STOPPED", '#ef4444');
  
  return { success: true };
});

// 📍 GET LOCATION
ipcMain.handle("get-current-location", async () => {
  console.log("📍 [MAIN] Location request received");

  return new Promise(async (resolve) => {
    try {
      console.log("🌍 [MAIN] Trying IP-based geolocation...");

      const ipResponse = await fetch("https://ipapi.co/json/", {
        timeout: 5000,
      });

      if (ipResponse.ok) {
        const ipData = await ipResponse.json();
        console.log("✅ [MAIN] IP Location Success!");

        resolve({
          success: true,
          latitude: ipData.latitude || 22.7494444,
          longitude: ipData.longitude || 75.8991667,
          accuracy: 5000,
          source: "ip-geolocation",
          city: ipData.city,
          region: ipData.region,
          country: ipData.country_name,
        });
        return;
      }
    } catch (ipError) {
      console.log("❌ [MAIN] IP Geolocation Failed:", ipError.message);
    }

    try {
      if (mainWindow) {
        console.log("🌐 [MAIN] Trying Browser Geolocation...");

        const browserLocation = await mainWindow.webContents.executeJavaScript(`
          new Promise((resolveBrowser) => {
            if (!navigator.geolocation) {
              resolveBrowser(null);
              return;
            }
            
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                resolveBrowser({
                  success: true,
                  latitude: pos.coords.latitude,
                  longitude: pos.coords.longitude,
                  accuracy: pos.coords.accuracy,
                  source: 'browser-geo'
                });
              },
              (err) => {
                console.log('Browser geolocation error:', err.message);
                resolveBrowser(null);
              },
              {
                enableHighAccuracy: false,
                timeout: 10000,
                maximumAge: 30000
              }
            );
          })
        `);

        if (browserLocation && browserLocation.success) {
          console.log("✅ [MAIN] Browser Geolocation Success!");
          resolve(browserLocation);
          return;
        }
      }
    } catch (browserError) {
      console.log("❌ [MAIN] Browser Geolocation Failed:", browserError.message);
    }

    console.log("🏢 [MAIN] Using default office location");
    resolve({
      success: true,
      latitude: 22.7494444,
      longitude: 75.8991667,
      accuracy: 1000,
      source: "default-office",
      note: "All location methods failed",
    });
  });
});

/* =========================
   APP LIFECYCLE
========================= */
app.commandLine.appendSwitch("disable-features", "OutOfBlinkCors");
app.commandLine.appendSwitch("disable-web-security");
app.commandLine.appendSwitch("allow-running-insecure-content");

app.whenReady().then(() => {
  console.log("🚀 [MAIN] Electron App Ready");
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});