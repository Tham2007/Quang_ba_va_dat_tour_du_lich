const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../../config/env");

let activeTunnel = null;
let tunnelKeepAliveTimer = null;
let cloudflaredProcess = null;

function registerRelayWithCloud(tunnelUrl) {
  if (!tunnelUrl) return;
  const cloudUrl = (process.env.CLOUD_SERVICE_URL || "https://delta-travel.onrender.com").replace(/\/+$/, "");
  fetch(`${cloudUrl}/api/v1/internal/tunnel-relay-register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tunnelUrl: tunnelUrl.replace(/\/+$/, ""),
      apiKey: process.env.SEPAY_API_KEY || "DeltaTravel_MBBank_2026_SecKey"
    })
  }).then(r => r.json()).then(res => {
    if (res && res.success) {
      console.log(`  🔗 Đã kết nối Webhook Relay: Render -> Localhost (${tunnelUrl})`);
    }
  }).catch(() => { });
}

async function startAutoTunnel(localPort) {
  if (process.env.DELTA_DB_PATH || String(process.env.PORT) === "0" || process.env.ENABLE_TUNNEL === "false" || process.env.RENDER || process.env.NODE_ENV === "production") {
    return;
  }

  const cfBinary = path.join(ROOT_DIR, "cloudflared.exe");
  if (fs.existsSync(cfBinary)) {
    try {
      const { spawn } = require("child_process");
      const cf = spawn(cfBinary, ["tunnel", "--url", `http://127.0.0.1:${localPort}`]);
      cloudflaredProcess = cf;

      let tunnelEstablished = false;
      const parseCfUrl = (data) => {
        if (tunnelEstablished) return;
        const text = data.toString();
        const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match) {
          tunnelEstablished = true;
          const tunnelUrl = match[0];
          activeTunnel = { url: tunnelUrl, close: () => { try { cf.kill(); } catch (_) { } } };
          console.log("==================================================================");
          console.log(`  🌐 Cloudflare Tunnel: ${tunnelUrl}`);
          console.log(`  💳 SePay Webhook URL: ${tunnelUrl}/api/v1/webhooks/sepay`);
          console.log(`  👉 Dự phòng hook:     ${tunnelUrl}/hooks/sepay-payment`);
          console.log("==================================================================");
          registerRelayWithCloud(tunnelUrl);
        }
      };

      cf.stdout.on("data", parseCfUrl);
      cf.stderr.on("data", parseCfUrl);

      cf.on("close", () => {
        if (tunnelEstablished) {
          console.log("\n[TUNNEL] Cloudflare Tunnel đã đóng. Tự động kết nối lại sau 3s...");
          setTimeout(() => startAutoTunnel(localPort), 3000);
        }
      });

      for (let i = 0; i < 16; i++) {
        if (tunnelEstablished) return;
        await new Promise(r => setTimeout(r, 500));
      }
    } catch (cfErr) {
      console.warn("[TUNNEL] Lỗi Cloudflare Tunnel, chuyển sang Localtunnel:", cfErr.message);
    }
  }

  const localtunnel = require("localtunnel");
  const targetSubdomain = (process.env.TUNNEL_SUBDOMAIN || "fancy-bobcats-juggle").trim();

  let finalTunnel = null;
  let attempts = 0;

  while (!finalTunnel && attempts < 10) {
    attempts++;
    try {
      const tunnel = await localtunnel({ port: localPort, local_host: "127.0.0.1", subdomain: targetSubdomain });
      if (tunnel && tunnel.url && tunnel.url.includes(targetSubdomain)) {
        finalTunnel = tunnel;
        break;
      }
      if (tunnel) {
        if (attempts >= 10) {
          finalTunnel = tunnel;
          break;
        }
        try { tunnel.close(); } catch (_) { }
      }
    } catch (_) { }
    await new Promise(r => setTimeout(r, 1500));
  }

  if (!finalTunnel) {
    try {
      finalTunnel = await localtunnel({ port: localPort, local_host: "127.0.0.1" });
    } catch (err) {
      console.warn(`[TUNNEL] Không thể kết nối Public Tunnel tự động: ${err.message}`);
      return;
    }
  }

  if (finalTunnel) {
    activeTunnel = finalTunnel;
    const tunnelUrl = finalTunnel.url;
    console.log("==================================================================");
    console.log(`  🌐 Public Tunnel:    ${tunnelUrl}`);
    console.log(`  💳 SePay Webhook:    ${tunnelUrl}/api/v1/webhooks/sepay`);
    console.log(`  👉 Dự phòng hook:    ${tunnelUrl}/hooks/sepay-payment`);
    console.log("==================================================================");
    registerRelayWithCloud(tunnelUrl);

    if (tunnelKeepAliveTimer) {
      clearInterval(tunnelKeepAliveTimer);
      tunnelKeepAliveTimer = null;
    }

    tunnelKeepAliveTimer = setInterval(async () => {
      try {
        await fetch(`${tunnelUrl}/api/v1/health/ready`, {
          headers: { "Bypass-Tunnel-Reminder": "true" }
        });
      } catch (_) { }
    }, 25000);

    finalTunnel.on("close", () => {
      if (tunnelKeepAliveTimer) {
        clearInterval(tunnelKeepAliveTimer);
        tunnelKeepAliveTimer = null;
      }
      console.log("\n[TUNNEL] Public Tunnel đã đóng. Đang tự động kết nối lại sau 3s...");
      setTimeout(() => startAutoTunnel(localPort), 3000);
    });

    finalTunnel.on("error", (err) => {
      console.warn("[TUNNEL] Cảnh báo đường truyền tunnel:", err.message);
    });
  }
}

function freePortIfOccupied(targetPort) {
  try {
    const { execSync } = require("child_process");
    if (process.platform === "win32") {
      const output = execSync(`netstat -ano -p tcp | findstr :${targetPort}`, { encoding: "utf8" });
      for (const line of output.trim().split(/\r?\n/)) {
        if (!line.includes("LISTENING") && !line.includes("LISTEN")) continue;
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && Number(pid) > 0 && Number(pid) !== process.pid) {
          try { execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" }); } catch (_) { }
        }
      }
    }
  } catch (_) { }
}

function cleanupTunnel() {
  if (cloudflaredProcess) {
    try { cloudflaredProcess.kill(); } catch (_) { }
    cloudflaredProcess = null;
  }
  if (tunnelKeepAliveTimer) {
    try { clearInterval(tunnelKeepAliveTimer); } catch (_) { }
    tunnelKeepAliveTimer = null;
  }
  if (activeTunnel) {
    try { activeTunnel.close(); } catch (_) { }
    activeTunnel = null;
  }
}

module.exports = {
  startAutoTunnel,
  registerRelayWithCloud,
  freePortIfOccupied,
  cleanupTunnel
};
