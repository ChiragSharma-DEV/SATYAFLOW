require("dotenv").config();

// ── Crash Guard ──────────────────────────────────────────────────────────────
// Prevent unhandled async errors in the detection pipeline from killing the process
process.on("unhandledRejection", (reason) => {
    console.error("unhandled_rejection", { message: reason?.message || reason });
});
process.on("uncaughtException", (err) => {
    console.error("uncaught_exception", { message: err.message, stack: err.stack });
});


const express = require("express");
const http = require("http");
const cors = require("cors");
const mongoose = require("mongoose");
const path = require("path");

const eventBus = require("./events/eventBus");

const TransactionValidator = require("./ingestion/TransactionValidator");
const TransactionNormalizer = require("./ingestion/TransactionNormalizer");
const TransactionRepository = require("./ingestion/TransactionRepository");

const GraphManager = require("./detection/GraphManager");
const CycleDetector = require("./detection/CycleDetector");
const { SmurfingDetector } = require("./detection/SmurfingDetector");
const { BehavioralProfiler } = require("./detection/BehavioralProfiler");
const DetectionOrchestrator = require("./detection/DetectionOrchestrator");
const CryptoConversionDetector = require("./detection/CryptoConversionDetector");

const { thresholdConfig } = require("./scoring/ThresholdConfig");
const { seedDefaultConfig } = require("./scoring/seedDefaultConfig");
const RiskScorer = require("./scoring/RiskScorer");

const AuditLogger = require("./audit/AuditLogger");

const JWTMiddleware = require("./auth/JWTMiddleware");

const SARService = require("./sar/SARService");
const SARQueue = require("./sar/SARQueue");

const {
    createAuthRoutes,
    createTransactionRoutes,
    createAlertRoutes,
    createGraphRoutes,
    createCaseRoutes,
    createAdminRoutes,
    createDashboardRoutes,
    createSimulatorRoutes,
    createSARRoutes,
} = require("./routes");

const SocketGateway = require("./realtime/SocketGateway");
const User = require("./models/User");

// ── Demo User Seeder ──────────────────────────────────────────────────────────
// Seeds admin + analyst users when running with in-memory MongoDB (no Atlas).
async function seedDemoUsers() {
    const bcrypt = require("bcrypt");
    const DEMO_USERS = [
        { username: "admin",   email: "admin@tracr.local",   role: "ADMIN" },
        { username: "analyst", email: "analyst@tracr.local", role: "ANALYST" },
    ];
    const DEMO_PASSWORD = "Password123!";
    const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
    for (const u of DEMO_USERS) {
        const exists = await User.findOne({ username: u.username }).lean();
        if (!exists) {
            await User.create({
                username: u.username,
                email: u.email,
                password_hash: hash,
                role: u.role,
            });
            console.log(`demo_user_seeded { username: '${u.username}', role: '${u.role}' }`);
        }
    }
}


async function connectMongo() {
    const mongoUri = process.env.MONGO_URI || "mongodb://localhost:27017/intelligent_aml";
    try {
        await mongoose.connect(mongoUri, {
            maxPoolSize: 10,
            serverSelectionTimeoutMS: 8000,
            socketTimeoutMS: 45000,
            connectTimeoutMS: 10000,
            retryWrites: true,
        });
        console.log("Connected to primary MongoDB.");
        return "atlas";
    } catch (dbError) {
        console.warn("Primary MongoDB failed, falling back to MemoryServer:", dbError.message);
        return null;
    }
}

async function connectMemory() {
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongoServer = await MongoMemoryServer.create();
    const fallbackUri = mongoServer.getUri();
    await mongoose.connect(fallbackUri, {
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 5000,
    });
    console.log("Connected to fallback memory MongoDB.");
    return mongoServer;
}

async function createServer() {
    const port = Number(process.env.PORT || 3000);
    let memoryServerInstance = null;

    // ── MongoDB connection with full-startup fallback ─────────────────────────
    // Atlas may accept the socket but then ECONNRESET mid-startup (IP whitelist
    // race / network blip). We catch that and fall back gracefully.
    let connected = await connectMongo();
    if (!connected) {
        memoryServerInstance = await connectMemory();
    }

    // Guard against Atlas dropping the connection AFTER initial connect
    mongoose.connection.on("error", async (err) => {
        console.error("mongoose_connection_error", { message: err.message, code: err.code });
        if (mongoose.connection.readyState !== 1 && !memoryServerInstance) {
            console.warn("Atlas connection lost — attempting MemoryServer fallback...");
            try {
                await mongoose.disconnect();
                memoryServerInstance = await connectMemory();
                console.log("Switched to MemoryServer after Atlas drop.");
            } catch (fallbackErr) {
                console.error("MemoryServer fallback failed:", fallbackErr.message);
            }
        }
    });

    // Always ensure demo users exist (Atlas or in-memory)
    // Wrapped in try/catch: if Atlas drops mid-startup (ECONNRESET), we log
    // and continue — a MemoryServer reconnect is handled by the error listener above.
    try {
        if (process.env.NODE_ENV !== "production") {
            await seedDemoUsers();
        }
        await seedDefaultConfig();
        await thresholdConfig.initialize();
    } catch (seedErr) {
        console.warn("seed_or_init_failed (non-fatal):", seedErr.message);
        // If Atlas dropped and we haven't switched to memory yet, do it now
        if (mongoose.connection.readyState !== 1 && !memoryServerInstance) {
            console.warn("Switching to MemoryServer after seed failure...");
            await mongoose.disconnect().catch(() => {});
            memoryServerInstance = await connectMemory();
            // Retry seeding on the memory db
            await seedDemoUsers().catch((e) => console.warn("memory seed_users skipped:", e.message));
            await seedDefaultConfig().catch((e) => console.warn("memory seed_config skipped:", e.message));
            await thresholdConfig.initialize().catch((e) => console.warn("memory threshold_init skipped:", e.message));
        }
    }

    const app = express();
    const httpServer = http.createServer(app);

    const approvedOrigins = String(
        process.env.SOCKET_APPROVED_ORIGINS || process.env.CORS_ORIGIN || "http://localhost:3000,http://localhost:3001"
    )
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);

    app.use(cors({ origin: approvedOrigins, credentials: true }));
    app.use(express.json({ limit: "2mb" }));
    app.use(express.static(path.join(__dirname, "../../frontend-new/public")));
    app.get("/", (_req, res) => res.redirect("/app.html"));

    const auditLogger = new AuditLogger();
    const sarQueue = new SARQueue();
    const sarService = new SARService({ auditLogger, sarQueue });

    const validator = new TransactionValidator();
    const normalizer = new TransactionNormalizer();
    const repository = new TransactionRepository({ emitter: eventBus });

    const graphManager = new GraphManager({ thresholdConfig });
    await graphManager.bootstrap(thresholdConfig.get("cycle_time_window_hours", 72));
    const pruneInterval = setInterval(() => graphManager.pruneOldEdges(), 15 * 60 * 1000);

    const cycleDetector = new CycleDetector({ thresholdConfig });
    const smurfingDetector = new SmurfingDetector({ thresholdConfig });
    const behavioralProfiler = new BehavioralProfiler();
    const cryptoConversionDetector = new CryptoConversionDetector();
    const riskScorer = new RiskScorer({ thresholdConfig, emitter: eventBus });

    const orchestrator = new DetectionOrchestrator({
        graphManager,
        cycleDetector,
        smurfingDetector,
        behavioralProfiler,
        cryptoConversionDetector,
        riskScorer,
        emitter: eventBus,
        thresholdConfig,
    });

    const jwtMiddleware = JWTMiddleware();

    app.use("/api/auth", createAuthRoutes({ auditLogger, jwtMiddleware }));
    app.use(
        "/api/transactions",
        createTransactionRoutes({
            validator,
            normalizer,
            repository,
            thresholdConfig,
            jwtMiddleware,
        })
    );
    app.use("/api/alerts", createAlertRoutes({ jwtMiddleware, sarService, auditLogger }));
    app.use("/api", createGraphRoutes({ jwtMiddleware, graphManager }));
    app.use("/api/cases", createCaseRoutes({ jwtMiddleware, auditLogger }));
    app.use(
        "/api/admin",
        createAdminRoutes({
            jwtMiddleware,
            auditLogger,
            thresholdConfig,
        })
    );
    app.use("/api/dashboard", createDashboardRoutes({ jwtMiddleware }));
    app.use("/api/simulator", createSimulatorRoutes({ jwtMiddleware, auditLogger }));
    app.use("/api/sar", createSARRoutes({ jwtMiddleware, auditLogger }));

    app.get("/health", (_req, res) => {
        res.json({ ok: true });
    });

    const socketGateway = new SocketGateway({
        httpServer,
        emitter: eventBus,
        sarQueue,
        corsOrigin: approvedOrigins,
        approvedOrigins,
    });
    socketGateway.start();

    eventBus.on("transaction:saved", async (tx) => {
        try {
            await behavioralProfiler.initializeBaseline(tx.sender_account_id);
            await behavioralProfiler.updateBaseline(tx.sender_account_id);
        } catch (err) {
            console.error("behavioral_profiler_error", { message: err.message, sender: tx.sender_account_id });
        }
    });

    orchestrator.start();

    httpServer.listen(port, () => {
        console.log(`Backend server listening on port ${port}`);
    });

    const shutdown = async (signal) => {
        console.log(`shutdown_initiated { signal: '${signal}' }`);
        clearInterval(pruneInterval);
        try { socketGateway.stop(); } catch (_) {}
        try { orchestrator.stop(); } catch (_) {}
        await new Promise((resolve) => httpServer.close(resolve));
        await mongoose.disconnect().catch(() => {});
        if (memoryServerInstance) {
            await memoryServerInstance.stop().catch(() => {});
        }
        process.exit(0);
    };
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    process.once("SIGINT", () => shutdown("SIGINT"));

    return {
        app,
        httpServer,
        orchestrator,
        socketGateway,
    };
}

if (require.main === module) {
    createServer().catch((error) => {
        console.error("server_start_failed", error);
        process.exit(1);
    });
}

module.exports = {
    createServer,
};
