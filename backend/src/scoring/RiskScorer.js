const eventBus = require("../events/eventBus");
const Alert = require("../models/Alert");
const GeoRiskEvaluator = require("./GeoRiskEvaluator");
const SegmentAwareThresholdPolicy = require("../policy/SegmentAwareThresholdPolicy");

class RiskScorer {
    constructor({
        alertModel = Alert,
        thresholdConfig,
        geoRiskEvaluator = null,
        thresholdPolicy = null,
        emitter = eventBus,
        logger = console,
    } = {}) {
        this.alertModel = alertModel;
        this.thresholdConfig = thresholdConfig;
        this.geoRiskEvaluator = geoRiskEvaluator || new GeoRiskEvaluator({ thresholdConfig });
        this.thresholdPolicy = thresholdPolicy || new SegmentAwareThresholdPolicy({ thresholdConfig, logger });
        this.emitter = emitter;
        this.logger = logger;
    }

    async compute(detectionResult, geolocation) {
        const cycleScore = this.#extractCycleScore(detectionResult);
        const smurfingScore = Number(detectionResult.smurfing_signal?.smurfing_score || 0);
        const behavioralScore = this.#extractBehavioralScore(detectionResult);
        const geoScore = this.geoRiskEvaluator.score(geolocation);

        const weights = {
            cycle_weight: this.#getWeight("score_weight_cycle", 0.35),
            smurfing_weight: this.#getWeight("score_weight_smurfing", 0.30),
            behavioral_weight: this.#getWeight("score_weight_behavioral", 0.20),
            geographic_weight: this.#getWeight("score_weight_geo", 0.15),
        };

        const normalizedGeoScore = (geoScore / 15) * 100;

        const composite =
            cycleScore * weights.cycle_weight +
            smurfingScore * weights.smurfing_weight +
            behavioralScore * weights.behavioral_weight +
            normalizedGeoScore * weights.geographic_weight;

        const riskScore = Math.max(0, Math.min(100, composite));
        const patternType = this.#inferPatternType(detectionResult);
        const geoBand = geoScore >= 12 ? "HIGH" : geoScore >= 5 ? "MEDIUM" : "LOW";
        const precisionContext = this.thresholdPolicy.resolveWithContext({
            segment: detectionResult.customer_segment,
            patternType,
            geoBand,
        });
        const riskTier = this.#classifyTier(riskScore, precisionContext.thresholds);

        const involvedAccounts = this.#extractInvolvedAccounts(detectionResult);
        const transactionIds = this.#extractTransactionIds(detectionResult);
        const scoreDecomposition = {
            cycle_score: cycleScore,
            smurfing_score: smurfingScore,
            behavioral_score: behavioralScore,
            geographic_score: geoScore,
            ...weights,
        };
        const confidenceLevel = this.#computeConfidenceLevel({
            detectionResult,
            transactionIds,
            involvedAccounts,
            geoScore,
        });
        const xaiNarrative = this.#buildNarrative({
            patternType,
            subjectAccountId: detectionResult.subject_account_id,
            riskScore,
            riskTier,
            transactionIds,
            involvedAccounts,
        });
        const explainabilityPacket = {
            deterministic_evidence: {
                transaction_ids: transactionIds,
                involved_accounts: involvedAccounts,
                window_metadata: detectionResult.cycle_signals?.[0]?.window_metadata || null,
            },
            score_decomposition: scoreDecomposition,
            narrative_mapping: {
                statements: [
                    {
                        claim: xaiNarrative,
                        evidence_refs: {
                            transaction_ids: transactionIds,
                            account_ids: involvedAccounts,
                        },
                    },
                ],
            },
            confidence_level: confidenceLevel,
        };

        const alertDoc = {
            pattern_type: patternType,
            subject_account_id: detectionResult.subject_account_id,
            involved_accounts: involvedAccounts,
            transaction_ids: transactionIds,
            risk_score: riskScore,
            risk_tier: riskTier,
            confidence_level: confidenceLevel,
            score_breakdown: scoreDecomposition,
            cycle_detail: detectionResult.cycle_signals?.[0] || null,
            smurfing_detail: detectionResult.smurfing_signal || null,
            behavioral_detail: detectionResult.behavioral_signal || null,
            xai_narrative: xaiNarrative,
            explainability_packet: explainabilityPacket,
            precision_context: precisionContext,
            verified: !!detectionResult.ground_truth,
            config_version_id: this.#getLineage("config_version_id"),
            published_change_id: this.#getLineage("published_change_id"),
            metadata: { geolocation },
        };

        const saved = await this.alertModel.create(alertDoc);
        const payload = saved.toObject ? saved.toObject() : saved;

        return payload;
    }

    #extractCycleScore(detectionResult) {
        if (!Array.isArray(detectionResult.cycle_signals) || detectionResult.cycle_signals.length === 0) {
            return 0;
        }

        return Math.max(...detectionResult.cycle_signals.map((signal) => Number(signal.cycle_score || 0)));
    }

    #extractBehavioralScore(detectionResult) {
        const anomalies = detectionResult.behavioral_signal?.anomalies || [];
        if (anomalies.length === 0) {
            return 0;
        }

        let score = 0;
        for (const anomaly of anomalies) {
            if (Number.isFinite(Number(anomaly.severity))) {
                score += Number(anomaly.severity);
                continue;
            }

            if (anomaly.anomalyType === "HIGH_VALUE_NEW_COUNTERPARTY") {
                score += 40;
            }
            if (anomaly.anomalyType === "FREQUENCY_SPIKE") {
                score += 35;
            }
            if (anomaly.anomalyType === "FREQUENCY_ELEVATION") {
                score += 20;
            }
        }

        return Math.min(100, score);
    }

    #classifyTier(score, thresholds = { high: 70, medium: 40 }) {
        if (score >= thresholds.high) {
            return "HIGH";
        }
        if (score >= thresholds.medium) {
            return "MEDIUM";
        }
        return "LOW";
    }

    #computeConfidenceLevel({ detectionResult, transactionIds, involvedAccounts, geoScore }) {
        let strength = 0;
        if (Array.isArray(detectionResult.cycle_signals) && detectionResult.cycle_signals.length > 0) strength += 2;
        if (detectionResult.smurfing_signal) strength += 2;
        if ((detectionResult.behavioral_signal?.anomalies || []).length > 0) strength += 1;
        if (geoScore > 0) strength += 1;
        if (transactionIds.length >= 2) strength += 1;
        if (involvedAccounts.length >= 2) strength += 1;
        if (strength >= 5) return "HIGH";
        if (strength >= 2) return "MEDIUM";
        return "LOW";
    }

    #buildNarrative({ patternType, subjectAccountId, riskScore, riskTier, transactionIds, involvedAccounts }) {
        const txPreview = transactionIds.length > 0 ? transactionIds.join(", ") : "none";
        const acctPreview = involvedAccounts.length > 0 ? involvedAccounts.join(", ") : subjectAccountId;
        return `Detected ${patternType} for subject account ${subjectAccountId} (risk ${riskScore.toFixed(1)}, tier ${riskTier}). Evidence transactions: ${txPreview}. Involved accounts: ${acctPreview}.`;
    }

    #inferPatternType(detectionResult) {
        if (Array.isArray(detectionResult.cycle_signals) && detectionResult.cycle_signals.length > 0) {
            return "CIRCULAR_TRADING";
        }
        if (detectionResult.smurfing_signal) {
            return "SMURFING";
        }
        return "BEHAVIORAL_ANOMALY";
    }

    #extractInvolvedAccounts(detectionResult) {
        const ids = new Set();

        ids.add(detectionResult.subject_account_id);

        for (const signal of detectionResult.cycle_signals || []) {
            for (const id of signal.involved_accounts || []) {
                ids.add(id);
            }
        }

        if (detectionResult.smurfing_signal?.subject_account_id) {
            ids.add(detectionResult.smurfing_signal.subject_account_id);
        }

        return Array.from(ids).filter(Boolean);
    }

    #extractTransactionIds(detectionResult) {
        const ids = new Set();

        if (detectionResult.transaction_id) {
            ids.add(detectionResult.transaction_id);
        }

        for (const signal of detectionResult.cycle_signals || []) {
            for (const edge of signal.transaction_sequence || []) {
                if (edge.txId) {
                    ids.add(edge.txId);
                }
            }
        }

        for (const id of detectionResult.smurfing_signal?.transaction_ids || []) {
            ids.add(id);
        }

        return Array.from(ids);
    }

    #getWeight(key, fallback) {
        if (!this.thresholdConfig || typeof this.thresholdConfig.get !== "function") {
            return fallback;
        }

        const value = Number(this.thresholdConfig.get(key));
        if (!Number.isFinite(value)) {
            return fallback;
        }

        return value;
    }

    #getLineage(key) {
        if (!this.thresholdConfig || typeof this.thresholdConfig.get !== "function") {
            return null;
        }

        const value = this.thresholdConfig.get(key, null);
        return typeof value === "string" && value.trim() ? value.trim() : null;
    }
}

module.exports = RiskScorer;
