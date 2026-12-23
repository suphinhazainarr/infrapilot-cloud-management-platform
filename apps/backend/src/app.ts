import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { healthRouter } from "./routes/health.routes.js";

export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use("/api/v1/health", healthRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

const handleError: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  switch (err?.status) {
    case 400:
      return res.status(400).json({ error: "Bad request" });
    case 413:
      return res.status(413).json({ error: "Request body too large" });
    case 415:
      return res.status(415).json({ error: "Unsupported media type" });
    default:
      return res.status(500).json({ error: "Internal server error" });
  }
};

app.use(handleError);
