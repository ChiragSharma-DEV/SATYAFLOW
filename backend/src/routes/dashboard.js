const express = require("express");
const Transaction = require("../models/Transaction");
const Alert = require("../models/Alert");
const Case = require("../models/Case");

function createDashboardRoutes({ jwtMiddleware } = {}) {
    const router = express.Router();

    // NOTE: overview-metrics is intentionally public (no JWT) so the dashboard
    // can display live KPIs before / without a full auth flow. All mutation
    // endpoints are still protected by jwtMiddleware where needed.
    router.get("/overview-metrics", async (req, res) => {
        try {
            const [
                totalTxCount,
                totalVolumeResult,
                suspiciousCount,
                highRiskAlerts,
                casesTotal,
                casesActive,
                recentAlerts,
                avgRiskResult,
            ] = await Promise.all([
                Transaction.countDocuments({}).maxTimeMS(2000),
                Transaction.aggregate([
                    { $group: { _id: null, total: { $sum: "$amount_usd" } } }
                ]).option({ maxTimeMS: 3000 }),
                Alert.countDocuments({}),
                Alert.countDocuments({ risk_tier: "HIGH" }),
                Case.countDocuments({}),
                Case.countDocuments({ state: { $exists: true, $not: /^CLOSED/ } }),
                Alert.find({}).sort({ created_at: -1 }).limit(5).lean(),
                Alert.aggregate([
                    { $group: { _id: null, avg: { $avg: "$risk_score" } } }
                ]).option({ maxTimeMS: 2000 }),
            ]);

            const totalVolume = totalVolumeResult.length > 0 ? totalVolumeResult[0].total : 0;
            const avgRiskScore = avgRiskResult.length > 0 ? (avgRiskResult[0].avg || 0) : 0;

            res.json({
                total_transactions: totalTxCount,
                total_volume: totalVolume,
                suspicious_count: suspiciousCount,
                high_risk_alerts: highRiskAlerts,
                avg_risk_score: Math.round(avgRiskScore * 10) / 10,
                cases_total: casesTotal,
                cases_active: casesActive,
                recent_alerts: recentAlerts
            });
        } catch (err) {
            console.error("Dashboard metrics failed:", err);
            res.status(500).json({ error: "metrics_failed" });
        }
    });

    router.get("/activity-trends", async (req, res) => {
        try {
            const range = String(req.query.range || "").toLowerCase();
            let days = Math.min(Math.max(Number(req.query.days) || 30, 1), 90);
            let mode = "day";

            if (range === "daily" || range === "24h") {
                mode = "hour";
                days = 1;
            } else if (range === "weekly" || range === "7d") {
                mode = "day";
                days = 7;
            } else if (range === "monthly" || range === "30d") {
                mode = "day";
                days = 30;
            }

            const now = Date.now();
            const start =
                mode === "hour"
                    ? new Date(now - 23 * 60 * 60 * 1000)
                    : new Date(now - (days - 1) * 24 * 60 * 60 * 1000);

            if (mode === "hour") {
                start.setUTCMinutes(0, 0, 0);
            } else {
                start.setUTCHours(0, 0, 0, 0);
            }

            const dateFormat = mode === "hour" ? "%Y-%m-%dT%H" : "%Y-%m-%d";

            const [txBuckets, alertBuckets] = await Promise.all([
                Transaction.aggregate([
                    { $match: { timestamp: { $gte: start } } },
                    {
                        $group: {
                            _id: { $dateToString: { format: dateFormat, date: "$timestamp" } },
                            volume: { $sum: "$amount_usd" },
                            count: { $sum: 1 },
                        },
                    },
                    { $sort: { _id: 1 } },
                ]),
                Alert.aggregate([
                    { $match: { created_at: { $gte: start } } },
                    {
                        $group: {
                            _id: { $dateToString: { format: dateFormat, date: "$created_at" } },
                            alerts: { $sum: 1 },
                        },
                    },
                    { $sort: { _id: 1 } },
                ]),
            ]);

            const txMap = new Map(txBuckets.map((b) => [b._id, b]));
            const alertMap = new Map(alertBuckets.map((b) => [b._id, b.alerts]));

            const points = [];
            if (mode === "hour") {
                for (let i = 23; i >= 0; i--) {
                    const d = new Date(now - i * 60 * 60 * 1000);
                    d.setUTCMinutes(0, 0, 0);
                    const key = d.toISOString().slice(0, 13);
                    const tx = txMap.get(key);
                    points.push({
                        date: key,
                        time: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                        volume: Math.round(((tx ? tx.volume : 0) / 1000) * 10) / 10,
                        count: tx ? tx.count : 0,
                        alerts: alertMap.get(key) || 0,
                    });
                }
            } else {
                for (let i = days - 1; i >= 0; i--) {
                    const d = new Date(now - i * 24 * 60 * 60 * 1000);
                    const key = d.toISOString().slice(0, 10);
                    const tx = txMap.get(key);
                    points.push({
                        date: key,
                        time: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
                        volume: Math.round(((tx ? tx.volume : 0) / 1000) * 10) / 10,
                        count: tx ? tx.count : 0,
                        alerts: alertMap.get(key) || 0,
                    });
                }
            }

            res.json({ range: mode === "hour" ? "daily" : days === 7 ? "weekly" : "monthly", mode, days, points });
        } catch (err) {
            console.error("Dashboard activity-trends failed:", err);
            res.status(500).json({ error: "activity_trends_failed" });
        }
    });

    return router;
}

module.exports = createDashboardRoutes;
