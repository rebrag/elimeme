import pino from "pino";

const level = process.env["LOG_LEVEL"] ?? "info";
const pretty = process.stdout.isTTY && process.env["LOG_JSON"] !== "true";

export const logger = pino({
  level,
  redact: {
    paths: ["*.privateKey", "*.token", "*.refreshToken", "*.jwt", "authorization"],
    censor: "[redacted]",
  },
  ...(pretty
    ? { transport: { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss.l" } } }
    : {}),
});

export type Logger = typeof logger;
