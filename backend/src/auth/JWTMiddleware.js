const jwt = require("jsonwebtoken");

function JWTMiddleware({ jwtSecret = process.env.JWT_SECRET, logger = console } = {}) {
    return function jwtMiddleware(req, res, next) {
        if (process.env.DISABLE_AUTH === "true") {
            req.user = {
                user_id: "admin",
                role: "ADMIN",
            };
            return next();
        }

        const header = req.headers?.authorization || "";
        const match = /^Bearer\s+(.+)$/i.exec(header);
        if (!match) {
            return res.status(401).json({ error: "missing_token" });
        }

        try {
            const payload = jwt.verify(match[1], jwtSecret);
            req.user = {
                user_id: payload.user_id || payload.sub,
                role: payload.role,
            };
            return next();
        } catch (err) {
            if (err && err.name === "TokenExpiredError") {
                return res.status(401).json({ error: "token_expired" });
            }
            logger.warn("jwt_invalid", { message: err?.message });
            return res.status(401).json({ error: "invalid_token" });
        }
    };
}

module.exports = JWTMiddleware;
