import { formatCost, type LaunchEstimate } from "../../../src/config/pricing.js";
import type { BotMode, FeedTweet, InstanceView } from "../../../src/dashboard/types.js";
import type { BotAction, BotState } from "../hooks/useBot.js";
import { useNow } from "../hooks/useNow.js";
import { describeBuild, formatDuration, timeAgo } from "../lib/format.js";
import { FeedList } from "./FeedList.js";
import { AlertIcon, CloseIcon, RefreshIcon } from "./Icons.js";
import { Panel } from "./Panel.js";
import { describeDecisions } from "./SettingsPanel.js";

type RunState = "running" | "starting" | "stopping" | "stopped" | "stale";

const STATE_COPY: Record<RunState, string> = {
  running: "Running",
  starting: "Starting…",
  stopping: "Stopping…",
  stopped: "Not running",
  stale: "Not responding",
};

const MODE_COPY: Record<BotMode, string> = { live: "LIVE", "dry-run": "Dry run", paused: "Paused" };

function runState(here: InstanceView | null, busy: BotAction | null): RunState {
  if (!here) return busy === "start" || busy === "restart" ? "starting" : "stopped";
  if (here.stale) return "stale";
  return here.phase;
}

export function ModeBadge({ instance }: { instance: Pick<InstanceView, "mode" | "effectiveMode" | "settings"> }) {
  const requestedLive = instance.mode === "live" && instance.effectiveMode !== "live";
  return (
    <>
      <span className={`badge badge--mode badge--mode-${instance.effectiveMode}`}>
        {MODE_COPY[instance.effectiveMode]}
      </span>
      {requestedLive && (
        <span
          className="badge badge--pending"
          title={instance.settings.liveRefused ?? "live requested, not granted yet"}
        >
          live requested
        </span>
      )}
    </>
  );
}

interface Props {
  bot: BotState;
  /** API-credit estimate for the settings on this state directory, or null while they load. */
  estimate: LaunchEstimate | null;
  /** Off screen but mounted, so nothing here is lost while another view is up. */
  hidden?: boolean;
  /** Opens the manual deploy form for a feed tweet. */
  onDeploy: (tweet: FeedTweet) => void;
}

export function BotPanel({ bot, estimate, hidden = false, onDeploy }: Props) {
  const data = bot.data;
  const here = data?.here ?? null;
  const state = runState(here, bot.busy);
  const others = data ? data.instances.filter((i) => !i.here) : [];
  const cwdMismatch = data?.warnings.some((w) => w.code === "cwd") ?? false;
  const failedChecks = here ? here.checks.filter((c) => !c.ok) : [];
  const now = useNow();
  const disabled = bot.busy !== null;

  return (
    <Panel
      title="Bot"
      className="bot"
      hidden={hidden}
      hint={
        <>
          <span className={`badge badge--state badge--state-${state}`}>
            {state === "starting" || state === "stopping" ? <span className="spinner" aria-hidden="true" /> : null}
            {STATE_COPY[state]}
          </span>
          {here && <ModeBadge instance={here} />}
          {bot.busy && bot.busy !== "start" && bot.busy !== "restart" && (
            <span className="muted bot__busy">{bot.busy}…</span>
          )}
        </>
      }
      actions={
        <>
          <button
            className="icon-btn"
            onClick={() => void bot.refresh()}
            title="Refresh bot status"
            aria-label="Refresh bot status"
            disabled={bot.refreshing}
          >
            <RefreshIcon className={bot.refreshing ? "spin" : ""} />
          </button>
          {!here && (
            <button
              className="btn btn--primary"
              onClick={() => void bot.start()}
              disabled={disabled}
              title={`Start the bot from ${data?.dashboard.cwd ?? "this checkout"}`}
            >
              {bot.busy === "start" ? <span className="spinner spinner--light" aria-hidden="true" /> : null}
              Start
            </button>
          )}
          {here && state !== "stale" && here.phase !== "stopping" && (
            <>
              <button
                className="btn btn--ghost"
                onClick={() => void bot.stop(here.pid)}
                disabled={disabled}
                title="Ask the bot to finish in-flight launches and exit"
              >
                Stop
              </button>
              <button
                className={`btn ${cwdMismatch ? "btn--primary" : "btn--ghost"}`}
                onClick={() => void bot.restart()}
                disabled={disabled}
                title={
                  cwdMismatch
                    ? "Stop the running bot and start one from this checkout"
                    : "Stop the bot and start it again from this checkout"
                }
              >
                {bot.busy === "restart" ? <span className="spinner" aria-hidden="true" /> : null}
                {cwdMismatch ? "Restart from here" : "Restart"}
              </button>
            </>
          )}
          {here && (state === "stale" || here.phase === "stopping") && (
            <button
              className="btn btn--danger"
              onClick={() => void bot.kill(here.pid)}
              disabled={disabled}
              title="Terminate the process; only allowed when a stop has overrun or the heartbeat stopped"
            >
              Kill
            </button>
          )}
          {here && state === "stale" && (
            <button
              className="btn btn--ghost"
              onClick={() => void bot.forget(here.pid)}
              disabled={disabled}
              title="Drop this entry from the registry"
            >
              Forget
            </button>
          )}
        </>
      }
    >
      {bot.error && !data && (
        <div className="banner banner--error" role="alert">
          <AlertIcon />
          <span>{bot.error}</span>
        </div>
      )}

      {bot.failure && (
        <div className="banner banner--error bot__failure" role="alert">
          <div className="bot__failure-head">
            <AlertIcon />
            <span>
              {bot.failure.action} failed: {bot.failure.message}
            </span>
            <button className="icon-btn" onClick={bot.dismissFailure} aria-label="Dismiss" title="Dismiss">
              <CloseIcon />
            </button>
          </div>
          {bot.failure.logTail && bot.failure.logTail.length > 0 && (
            <pre className="log log--inline">{bot.failure.logTail.join("\n")}</pre>
          )}
        </div>
      )}

      {data && (
        <>
          {data.warnings.length > 0 && (
            <ul className="bot__warnings">
              {data.warnings.map((w) => (
                <li key={w.code} className="banner banner--warn">
                  <AlertIcon />
                  <span>{w.message}</span>
                </li>
              ))}
            </ul>
          )}

          <dl className="bot__facts">
            <div className="fact">
              <dt>Build</dt>
              <dd>
                {here && (
                  <span className="fact__line">
                    <span className="fact__k">bot</span>
                    <span
                      className="mono"
                      title={`${here.build.sha ?? "unknown commit"} · v${here.build.packageVersion}`}
                    >
                      {describeBuild(here.build)}
                    </span>
                  </span>
                )}
                <span className="fact__line">
                  <span className="fact__k">dashboard</span>
                  <span
                    className="mono"
                    title={`${data.dashboard.build.sha ?? "unknown commit"} · v${data.dashboard.build.packageVersion}`}
                  >
                    {describeBuild(data.dashboard.build)}
                  </span>
                </span>
              </dd>
            </div>
            <div className="fact">
              <dt>Process</dt>
              <dd>
                {here ? (
                  <>
                    <span className="fact__line">
                      pid <span className="mono">{here.pid}</span> · up{" "}
                      {formatDuration(now - Date.parse(here.startedAt))} · heartbeat {timeAgo(here.heartbeatAt, now)}
                    </span>
                    <span className="fact__line mono fact__path" title={here.cwd}>
                      {here.cwd}
                    </span>
                  </>
                ) : (
                  <span className="fact__line muted">
                    Start runs <span className="mono">src/index.ts</span> from{" "}
                    <span className="mono fact__path" title={data.dashboard.cwd}>
                      {data.dashboard.cwd}
                    </span>
                  </span>
                )}
              </dd>
            </div>
            {here && (
              <>
                <div className="fact">
                  <dt>Mode</dt>
                  <dd>
                    <span className="fact__line">
                      {MODE_COPY[here.effectiveMode]}
                      {here.mode !== here.effectiveMode ? ` (requested ${MODE_COPY[here.mode]})` : ""}
                      {!here.envLive ? " · LIVE=false in its .env" : ""}
                    </span>
                    {here.settings.liveRefused && (
                      <span className="fact__line fact__bad">{here.settings.liveRefused}</span>
                    )}
                  </dd>
                </div>
                <div className="fact">
                  <dt>Decides</dt>
                  <dd>
                    <span className="fact__line">
                      {describeDecisions(here)}
                      {here.imageSource === "reuse" || here.imageSource === "rules"
                        ? ` · on a gmgn miss: ${here.reuseMissPolicy === "skip" ? "skip the launch" : "fall back"}`
                        : ""}
                    </span>
                    {estimate && estimate.perLaunch.low !== null && estimate.perLaunch.high !== null && (
                      <span
                        className="fact__line muted"
                        title={`Claude naming ${formatCost(estimate.naming)}, picture check ${formatCost(estimate.vision)} when needed, picture up to ${formatCost(estimate.perLaunch.high - (estimate.naming ?? 0) - (estimate.vision ?? 0))}; list prices as of ${estimate.asOf}`}
                      >
                        ≈ {formatCost(estimate.perLaunch.low)}
                        {estimate.perLaunch.low === estimate.perLaunch.high
                          ? ""
                          : ` to ${formatCost(estimate.perLaunch.high)}`}{" "}
                        in API credits per launch
                        {estimate.perDayMax !== null ? `, at most ≈ ${formatCost(estimate.perDayMax)} a day` : ""}
                      </span>
                    )}
                  </dd>
                </div>
                <div className="fact">
                  <dt>Config</dt>
                  <dd>
                    <span className="fact__line">
                      settings rev {here.settings.revision}
                      {here.settings.appliedAt ? ` applied ${timeAgo(here.settings.appliedAt, now)}` : ""} ·{" "}
                      {here.rules.count} rules{here.rules.valid ? "" : " (file rejected, previous rules in force)"}
                    </span>
                    {here.settings.error && (
                      <span className="fact__line fact__bad">settings: {here.settings.error}</span>
                    )}
                    {here.rules.error && <span className="fact__line fact__bad">rules: {here.rules.error}</span>}
                  </dd>
                </div>
                <div className="fact">
                  <dt>Checks</dt>
                  <dd>
                    {here.checks.length === 0 ? (
                      <span className="fact__line muted">not run yet</span>
                    ) : failedChecks.length === 0 ? (
                      <span className="fact__line fact__ok">{here.checks.length} passed</span>
                    ) : (
                      failedChecks.map((c) => (
                        <span key={c.name} className="fact__line fact__bad" title={c.detail}>
                          {c.name}: {c.detail}
                        </span>
                      ))
                    )}
                  </dd>
                </div>
                {here.lastError && (
                  <div className="fact fact--wide">
                    <dt>Last error</dt>
                    <dd>
                      <span className="fact__line fact__bad">
                        {here.lastError.message} <span className="muted">({timeAgo(here.lastError.at, now)})</span>
                      </span>
                    </dd>
                  </div>
                )}
              </>
            )}
          </dl>

          {/* The feed takes whatever height the facts leave, so it is the one thing in this panel that scrolls. */}
          {here && (
            <section className="bot__feed" aria-label="Feed">
              <p className="bot__feed-status">
                <span className="fact__k">Feed</span>
                {here.feed.connected ? (
                  <span className="fact__ok">connected</span>
                ) : (
                  <span className="fact__bad">disconnected</span>
                )}
                {here.feed.lastTweetAt ? ` · last tweet ${timeAgo(here.feed.lastTweetAt, now)}` : " · no tweets yet"}
                {here.inFlight > 0 ? ` · ${here.inFlight} launch${here.inFlight === 1 ? "" : "es"} in flight` : ""}
                {here.recentTweets.length > 0 ? (
                  <span className="muted"> · last {here.recentTweets.length}, hover one for the post</span>
                ) : null}
              </p>
              <FeedList tweets={here.recentTweets} now={now} onDeploy={onDeploy} />
            </section>
          )}

          {others.length > 0 && (
            <div className="bot__others">
              <h3>Other bots on this machine</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>pid</th>
                      <th>Checkout</th>
                      <th>State dir</th>
                      <th>Mode</th>
                      <th>Build</th>
                      <th>Heartbeat</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {others.map((i) => (
                      <tr key={i.pid}>
                        <td className="mono">{i.pid}</td>
                        <td className="mono fact__path" title={i.cwd}>
                          {i.cwd}
                        </td>
                        <td className="mono fact__path" title={i.stateDir}>
                          {i.stateDir}
                        </td>
                        <td>
                          <ModeBadge instance={i} />
                        </td>
                        <td className="mono">{describeBuild(i.build)}</td>
                        <td>{i.stale ? <span className="fact__bad">stale</span> : timeAgo(i.heartbeatAt, now)}</td>
                        <td className="table__actions">
                          {i.phase !== "stopping" && !i.stale && (
                            <button
                              className="btn btn--ghost btn--sm"
                              onClick={() => void bot.stop(i.pid)}
                              disabled={disabled}
                            >
                              Stop
                            </button>
                          )}
                          {(i.stale || i.phase === "stopping") && (
                            <button
                              className="btn btn--danger btn--sm"
                              onClick={() => void bot.kill(i.pid)}
                              disabled={disabled}
                            >
                              Kill
                            </button>
                          )}
                          {i.stale && (
                            <button
                              className="btn btn--ghost btn--sm"
                              onClick={() => void bot.forget(i.pid)}
                              disabled={disabled}
                            >
                              Forget
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
