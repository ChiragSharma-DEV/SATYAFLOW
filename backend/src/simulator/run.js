require("dotenv").config();
const TransactionSimulator = require("./TransactionSimulator");

const tpsBase = process.env.TPS ? parseInt(process.env.TPS, 10) : 5;
const tpsBurst = 10;  // Keep burst safe for local dev (MongoDB pool = 10)
const burstDurationMs = 30000;

const simulator = new TransactionSimulator({
    ingestUrl: process.env.API_BASE ? `${process.env.API_BASE}/api/transactions/ingest` : "http://127.0.0.1:4005/api/transactions/ingest",
    tps: tpsBase,
    smurfingEnabled: true,
    circularEnabled: true,
    circularWindowHours: 72,
    logger: console
});

console.log(`Starting Transaction Simulator...`);
console.log(`Target: ${simulator.ingestUrl} | Normal TPS: ${simulator.tps}`);

async function waitForBackend(url, maxRetries = 20, delayMs = 3000) {
    for (let i = 1; i <= maxRetries; i++) {
        try {
            const healthUrl = url.replace("/api/transactions/ingest", "/health");
            const res = await fetch(healthUrl);
            if (res.ok) {
                console.log(`Backend is ready (attempt ${i}).`);
                return;
            }
        } catch (_) {
            // not ready yet
        }
        console.log(`Waiting for backend... (attempt ${i}/${maxRetries})`);
        await new Promise((r) => setTimeout(r, delayMs));
    }
    console.error("Backend did not become ready in time. Exiting.");
    process.exit(1);
}

async function boostrap() {
    try {
        console.log("Waiting for backend to be ready...");
        await waitForBackend(simulator.ingestUrl);

        console.log("Bypassing simulator authentication (dev mode)...");
        simulator.setToken("mock-token-not-needed");
        console.log("Authenticated successfully.");

        simulator.start();
    } catch (err) {
        console.error("Simulator failed to start (auth error):", err.message);
        process.exit(1);
    }
}

boostrap();

// Burst Mode Simulation Function
function triggerBurst() {
    console.log(`\n🚨 [BURST MODE ACTIVATED] Scaling TPS to ${tpsBurst} for ${burstDurationMs / 1000} seconds! 🚨\n`);
    
    // Stop the original interval
    simulator.stop();
    // Update TPS
    simulator.tps = tpsBurst;
    // Restart
    simulator.start();

    // Revert back after duration
    setTimeout(() => {
        console.log(`\n📉 [BURST MODE CONCLUDED] Reverting TPS to ${tpsBase}... 📉\n`);
        simulator.stop();
        simulator.tps = tpsBase;
        simulator.start();
    }, burstDurationMs);
}

// Automatically trigger bursts occasionally (every 3 minutes)
setInterval(() => {
    triggerBurst();
}, 3 * 60 * 1000);

// You can also manually call triggerBurst via some UI, but this suffices for the script.

process.on("SIGINT", () => {
    simulator.stop();
    console.log("Transaction Simulator stopped.");
    process.exit(0);
});
